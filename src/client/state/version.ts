import { signal } from '@preact/signals';
import { showToast } from './attention-bridge';

declare global {
  interface Window {
    __PMX_BOOT_SERVER_VERSION?: string;
    __PMX_BOOT_BUNDLE_STAMP?: string;
  }
}

export const reloadAvailable = signal(false);

function known(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value !== 'unknown';
}

// A rollback or a build with the same package version also needs fresh assets.
export function observeBuild(version: unknown, stamp: unknown) {
  const bootVersion = window.__PMX_BOOT_SERVER_VERSION;
  const bootStamp = window.__PMX_BOOT_BUNDLE_STAMP;
  const versions = known(version) && known(bootVersion);
  const stamps = known(stamp) && known(bootStamp);
  const changed = (versions && version !== bootVersion) || (stamps && stamp !== bootStamp);
  if (changed && !reloadAvailable.value)
    showToast('context', 'Canvas build changed', 'Open Settings → Version & updates.');
  if (changed || (versions && stamps)) reloadAvailable.value = changed;
  return changed || (versions && stamps);
}

// Only compare stable npm releases. An unrecognized tag must never suggest a downgrade.
export function packageStatus(current: unknown, latest: unknown) {
  const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  if (!known(current) || !known(latest) || !stable.test(current) || !stable.test(latest)) {
    return { message: 'Cannot compare versions. Check npm manually.' };
  }
  const installed = current.split('.');
  for (const [i, part] of latest.split('.').entries()) {
    if (part !== installed[i])
      return BigInt(part) > BigInt(installed[i]!)
        ? { message: `Update available: ${latest}`, update: latest }
        : { message: `Ahead of npm (${latest}).` };
  }
  return { message: `Matches npm (${latest}).` };
}
