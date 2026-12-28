#!/usr/bin/env python3
"""Offline upgrade for the dedicated Linux installations in docs/hosting-reference.md."""
import argparse
import hashlib
import http.client
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def run(*cmd, **options):
    return subprocess.run(cmd, check=True, **options)


def read(*cmd):
    return run(*cmd, stdout=subprocess.PIPE, text=True).stdout.strip()


def unit(name, field):
    return read('systemctl', 'show', '--value', '-p', field, name)


def require_fence(name, path):
    bus = 'org.freedesktop.systemd1'
    obj = json.loads(read('busctl', '--json=short', 'call', bus, '/org/freedesktop/systemd1',
                          bus + '.Manager', 'GetUnit', 's', name))['data'][0]
    conditions = json.loads(read('busctl', '--json=short', 'get-property', bus, obj, bus + '.Unit', 'Conditions'))['data']
    require(any(row[:4] == ['ConditionPathExists', False, True, str(path)] for row in conditions),
            f'{name} requires ConditionPathExists=!{path}')


def control(action, name):
    run('sudo', '-n', 'systemctl', action, name)
    expected = 'active' if action == 'start' else 'inactive'
    require(unit(name, 'ActiveState') == expected, f'{name} not {expected}')


def probe(port):
    def get(path, status):
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
        try:
            conn.request('GET', path)
            response = conn.getresponse()
            require(response.status == status, f'{path}: expected {status}, got {response.status}')
            return response.getheader('Location'), response.read()
        finally:
            conn.close()

    health = json.loads(get('/health', 200)[1])
    require(health.get('ok') is True and health.get('configured') is True and not health.get('warning'),
            'Unhealthy storage or unconfigured host')
    require(get('/', 303)[0] == '/auth/signin', 'Unexpected landing page')
    get('/api/canvas/boards', 401)
    login = urlsplit(get('/auth/signin', 303)[0] or '')
    params = parse_qs(login.query)
    require(login.scheme == 'https' and login.hostname and params.get('client_id') and params.get('redirect_uri'),
            'Expected a single HTTPS sign-in provider')
    return login.netloc, login.path, params['client_id'], params['redirect_uri']


def digest(path):
    with path.open('rb') as file:
        return hashlib.file_digest(file, 'sha256').hexdigest()


def verify_archive(archive):
    # Exercise extraction and SQLite recovery (including any WAL) on a private copy.
    with tempfile.TemporaryDirectory(dir=archive.parent) as tmp, tarfile.open(archive) as tar:
        for member in tar:
            require((member.isfile() or member.isdir()) and member.name.split('/')[0] == 'live'
                    and '..' not in Path(member.name).parts, 'Unsupported entry in data directory')
            tar.extract(member, tmp, filter='data')
        for name in ('.pmx-canvas/canvas.db', 'grants.sqlite', 'writers.sqlite'):
            path = Path(tmp) / 'live' / name
            require(path.is_file() and path.stat().st_size, f'Missing or empty {name}')
            db = sqlite3.connect(path)
            try:
                require(db.execute('PRAGMA quick_check').fetchall() == [('ok',)], f'Invalid {name}')
            finally:
                db.close()


def upgrade(args, root, snapshot, marker):
    env = root / 'canvas.env'
    require(env.is_file() and not env.is_symlink() and not env.stat().st_mode & 0o077,
            'Expected a private canvas.env (chmod 600)')
    old = read('git', 'rev-parse', 'HEAD')
    target = args.revision
    require(re.fullmatch('[a-f0-9]{40}', target) and read('git', 'rev-parse', '--verify', target + '^{commit}') == target,
            'Fetch and review the full commit ID first')
    require(old != target, 'Already at that revision')
    run('git', 'merge-base', '--is-ancestor', old, target)
    require((root / '.git').is_dir() and read('git', 'rev-parse', '--show-toplevel') == str(root),
            'Run at the root of a dedicated clone')
    require(not read('git', 'status', '--porcelain', '--', '.', ':(exclude)dist'), 'Unexpected checkout changes')
    require(unit(args.proxy, 'ActiveState') == 'active' and not unit(args.proxy, 'TriggeredBy'),
            'Expected a running dedicated proxy without socket activation')
    require_fence(args.proxy, marker)
    hold = marker.with_name('hold')
    login = probe(args.port)
    compose = args.mode == 'compose'
    command = ['docker', 'compose', '-f', 'docker-compose.yml']
    image_tag = 'pmx-upgrade:' + snapshot.name
    if compose:
        require(args.port == 4313 and not any(k.startswith('COMPOSE_') or k in ('DOCKER_HOST', 'DOCKER_CONTEXT') for k in os.environ)
                and read('docker', 'context', 'show') == 'default', 'Use the default local Compose installation')
        cid = read(*command, 'ps', '-q', 'canvas')
        info = json.loads(read('docker', 'inspect', cid))[0]
        labels = info['Config']['Labels']
        require(labels['com.docker.compose.project.working_dir'] == str(root) and
                labels['com.docker.compose.project.config_files'] == str(root / 'docker-compose.yml') and
                info['NetworkSettings']['Ports'].get('4313/tcp') == [{'HostIp': '127.0.0.1', 'HostPort': '4313'}]
                and 'PMX_CANVAS_DATA_DIR=/data/live' in info['Config']['Env'], 'Unexpected Compose installation')
        [mount] = info['Mounts']
        volume = mount['Name']
        project = labels['com.docker.compose.project']
        require(mount['Destination'] == '/data' and volume == project + '_canvas-data', 'Unexpected volume')
        command += ['-p', project]
        settings = json.loads(read(*command, 'config', '--format', 'json'))['services']['canvas']['environment']
        require(info['HostConfig']['RestartPolicy']['Name'] == 'unless-stopped', 'Unexpected restart policy')
        original = info['Image']
        tag = project + '-canvas'
        require(read('docker', 'image', 'inspect', '--format', '{{.Id}}', tag) == original, 'Running image differs from tag')
        run('docker', 'tag', original, image_tag + '-previous')
        storage = ['docker', 'run', '--rm', '-i', '--network', 'none', '-v', volume + ':/data',
                   '-w', '/data', '--entrypoint', 'sh', original, '-ec']
    else:
        data = args.data_dir.resolve(strict=True)
        require(data.name == 'live' and not args.data_dir.is_symlink() and not data.is_relative_to(root)
                and not root.is_relative_to(data) and not data.is_mount(), 'Expected a separate live directory')
        require(args.service != args.proxy and not unit(args.service, 'TriggeredBy'), 'Expected a dedicated Bun service')
        require_fence(args.service, hold)
        storage = ['sh', '-ec']

    def check_config(config, environment):
        require(config['Entrypoint'] == ['pmx-canvas'] and config['Cmd'] == ['serve'] and
                'PMX_CANVAS_DATA_DIR=/data/live' in config['Env'] and
                all(f'{key}={value}' in config['Env'] for key, value in environment.items()),
                'Unexpected Compose command, configuration or data path')

    def check_process(image=None):
        if compose:
            current = json.loads(read('docker', 'inspect', read(*command, 'ps', '-q', 'canvas')))[0]
            check_config(current['Config'], settings)
            require(current['NetworkSettings']['Ports'] == info['NetworkSettings']['Ports'] and
                    current['Image'] == image and current['Mounts'] == [mount] and current['State']['Running'],
                    'Wrong running image or volume')
        else:
            proc = Path('/proc') / unit(args.service, 'MainPID')
            require((proc / 'cwd').resolve(strict=True) == root and
                    (proc / 'cmdline').read_bytes().split(b'\0')[1:] == [b'--env-file=canvas.env', b'src/cli/index.ts',
                    b'serve', b'--data-dir', os.fsencode(data), b'--host', b'127.0.0.1', b'--port', str(args.port).encode(), b''],
                    'Bun service does not match the documented checkout and data path')

    def offline():
        require(unit(args.proxy, 'ActiveState') == 'inactive', 'Proxy is not stopped')
        if compose:
            require(not read('docker', 'ps', '-q', '--filter', 'volume=' + volume), 'Volume still in use')
        else:
            require(unit(args.service, 'ActiveState') == 'inactive', 'Bun service is not stopped')
        try:
            http.client.HTTPConnection('127.0.0.1', args.port, timeout=2).connect()
        except ConnectionRefusedError:
            return
        raise RuntimeError('Listener still running')

    def stop():
        if compose:
            run(*command, 'stop', 'canvas')
        else:
            hold.touch()
            os.sync()
            control('stop', args.service)
        offline()

    def start(image=None):
        offline()
        if compose:
            run('docker', 'tag', image, tag)
            run(*command, 'create', '--no-build', '--pull', 'never', '--force-recreate', 'canvas')
            container = read(*command, 'ps', '-aq', 'canvas')
            run('docker', 'update', '--restart=no', container)
            run('docker', 'start', container)
        else:
            # Only permit starts once the checkout and data are a matched pair.
            os.sync()
            hold.unlink()
            control('start', args.service)
        for _ in range(30):
            try:
                require(probe(args.port) == login, 'Sign-in configuration changed')
                check_process(image)
                if compose:
                    run('docker', 'update', '--restart=unless-stopped', container)
                return
            except (ConnectionRefusedError, ConnectionResetError, http.client.RemoteDisconnected):
                time.sleep(1)
        raise RuntimeError('Server did not start')

    def store(script, **streams):
        run(*storage, script, cwd=root if compose else data.parent, **streams)

    def reopen():
        os.sync()
        marker.unlink()
        os.sync()
        control('start', args.proxy)

    check_process(original if compose else None)
    candidate = snapshot / 'candidate'
    previous = snapshot / 'previous'
    archive = snapshot / 'data.tar'
    print(f'Preparing {old} → {target}. Recovery directory: {snapshot}', flush=True)
    run('git', 'clone', '--no-hardlinks', '--no-checkout', '--quiet', root, candidate)
    run('git', 'remote', 'set-url', 'origin', read('git', 'remote', 'get-url', 'origin'), cwd=candidate)
    # Docker COPY keeps source modes. The image runs as bun, not its root builder.
    run('git', 'checkout', '--quiet', '--detach', target, cwd=candidate, umask=0o022)
    require(not (candidate / 'canvas.env').exists() and not (candidate / 'canvas.env').is_symlink(), 'Target supplies canvas.env')
    image = None
    if compose:
        require((root / 'docker-compose.yml').read_bytes() == (candidate / 'docker-compose.yml').read_bytes(),
                'Compose definition changed; review and upgrade manually')
        run('docker', 'build', '-t', image_tag, '.', cwd=candidate)
        image = read('docker', 'image', 'inspect', '--format', '{{.Id}}', image_tag)
        defaults = json.loads(read('docker', 'image', 'inspect', image))[0]['Config']
        check_config(defaults, {})
        run('docker', 'run', '--rm', '--network', 'none', image, '--version')
    else:
        run('bun', 'install', '--frozen-lockfile', cwd=candidate)
        run('bun', 'run', 'build', cwd=candidate)
    require((candidate / 'hosted/serve.ts').is_file(), 'Missing hosted runtime')
    (snapshot / 'revision').write_text(old + '\n')
    shutil.copy2(env, snapshot / 'canvas.env')
    shutil.copy2(env, candidate / 'canvas.env')
    config = digest(env)
    marker.write_text(str(snapshot) + '\n')
    os.sync()
    control('stop', args.proxy)
    stop()
    if compose:
        require(read('docker', 'inspect', '--format', '{{.State.ExitCode}}', cid) == '0', 'Unclean container shutdown')
    else:
        require(unit(args.service, 'Result') == 'success', 'Unclean service shutdown')
    with archive.open('xb') as file:
        store('tar -cf - live', stdout=file)
        os.fsync(file.fileno())
    verify_archive(archive)
    with archive.open('rb') as file:
        store('tar -df -', stdin=file)
    checksum = digest(archive)
    (snapshot / 'SHA256SUMS').write_text(f'{checksum}  data.tar\n{config}  canvas.env\n')
    require(all(digest(p / 'canvas.env') == config for p in [root, candidate, snapshot]), 'Configuration changed')
    os.sync()
    offline()
    print('Verified full backup. Switching installation.', flush=True)
    os.chdir(root.parent)
    root.rename(previous)
    candidate.rename(root)
    os.chdir(root)
    try:
        start(image)
    except Exception as error:
        print(f'Candidate failed ({error}); stopping before rollback.', file=sys.stderr)
        stop()
        require(digest(archive) == checksum and digest(previous / 'canvas.env') == config and
                digest(snapshot / 'canvas.env') == config and read('git', '-C', previous, 'rev-parse', 'HEAD') == old,
                'Recovery material changed; refusing rollback')
        if compose:
            require(read('docker', 'image', 'inspect', '--format', '{{.Id}}', image_tag + '-previous') == original,
                    'Missing original image')
        stage = 'recovery-' + snapshot.name
        with archive.open('rb') as file:
            store(f'mkdir -m700 {stage} && tar -C {stage} -xpf -', stdin=file)
        with archive.open('rb') as file:
            store(f'tar -C {stage} -df -', stdin=file)
        offline()
        store(f'mv -T live {stage}/failed && mv -T {stage}/live live')
        os.chdir(root.parent)
        root.rename(snapshot / 'failed')
        previous.rename(root)
        os.chdir(root)
        try:
            start(original if compose else None)
        except Exception:
            stop()
            raise
        reopen()
        raise SystemExit(f'Rolled back and verified {old}. Failed data: {stage}/failed') from error
    reopen()
    print(f'Upgraded and verified {target}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['bun', 'compose'])
    parser.add_argument('revision', help='full reviewed Git commit ID')
    parser.add_argument('--proxy', required=True, help='dedicated systemd reverse proxy service')
    parser.add_argument('--service', default='pmx-canvas.service')
    parser.add_argument('--data-dir', type=Path, default=Path.home() / 'pmx-data/live')
    parser.add_argument('--port', type=int, default=4313)
    args = parser.parse_args()
    if os.geteuid() == 0 or not all(re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_.@-]*\.service', name)
                                   for name in [args.proxy, args.service]):
        parser.error('Run as the deployment user and name explicit .service units')
    os.umask(0o077)
    root = Path.cwd()
    lock = root.parent / ('.' + root.name + '-upgrade')
    try:
        lock.mkdir()
    except FileExistsError:
        sys.exit(f'Upgrade active or interrupted. Inspect {lock} before continuing.')
    marker = lock / 'offline'
    try:
        snapshot = Path(tempfile.mkdtemp(prefix='pmx-', dir=root.parent))
        upgrade(args, root, snapshot, marker)
    except Exception as error:
        raise SystemExit(f'Stopped: {error}. Check service state and recovery directory before reopening traffic.') from error
    finally:
        if not marker.exists():
            lock.rmdir()
