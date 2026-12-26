import { isUtf8 } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { extname } from 'node:path';
import { readBoundedBody } from '../src/server/canvas-assets.js';
import { MAX_ATTACHMENT_BYTES } from '../src/server/document-import.js';
import { OperationError } from '../src/server/operations/types.js';
import { IMAGE_MIME_MAP } from '../src/shared/workbench-images.js';

const LIFETIME_MS = 10 * 60_000;
// An image card keeps its pixels in the board row and in the change history, several times over.
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const uploadPath = '/agent/upload/';

const ascii = (at: number, ...marks: string[]) => {
  return (b: Buffer) => marks.some((mark) => b.toString('latin1', at, at + mark.length) === mark);
};
const text = (b: Buffer) => isUtf8(b) && !b.includes(0);
const zip = (part: string) => (b: Buffer) =>
  ascii(0, 'PK\x03\x04')(b) && b.includes('[Content_Types].xml') && b.includes(part);
const riff = (kind: string) => (b: Buffer) => ascii(0, 'RIFF')(b) && ascii(8, kind)(b);
// MPEG audio starts with an ID3 tag or an 11-bit frame sync.
const mpeg = (b: Buffer) => ascii(0, 'ID3')(b) || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0);
const ftyp = ascii(4, 'ftyp');
const ogg = ascii(0, 'OggS');
const office = 'application/vnd.openxmlformats-officedocument.';

/** Every type an agent may upload, with a check that the bytes are what the name says. */
const types: Record<string, [mime: string, matches: (bytes: Buffer) => boolean]> = {
  txt: ['text/plain', text],
  md: ['text/markdown', text],
  csv: ['text/csv', text],
  pdf: ['application/pdf', ascii(0, '%PDF-')],
  docx: [`${office}wordprocessingml.document`, zip('word/document.xml')],
  xlsx: [`${office}spreadsheetml.sheet`, zip('xl/workbook.xml')],
  glb: ['model/gltf-binary', ascii(0, 'glTF')],
  mp4: ['video/mp4', ftyp],
  m4v: ['video/mp4', ftyp],
  mov: ['video/quicktime', ascii(4, 'ftyp', 'moov', 'mdat', 'wide', 'free', 'skip')],
  webm: ['video/webm', ascii(0, '\x1a\x45\xdf\xa3')],
  mp3: ['audio/mpeg', mpeg],
  m4a: ['audio/mp4', ftyp],
  wav: ['audio/wav', riff('WAVE')],
  ogg: ['audio/ogg', ogg],
  opus: ['audio/ogg', ogg],
  flac: ['audio/flac', ascii(0, 'fLaC')],
  png: [IMAGE_MIME_MAP.png!, ascii(0, '\x89PNG')],
  jpg: [IMAGE_MIME_MAP.jpg!, ascii(0, '\xff\xd8\xff')],
  jpeg: [IMAGE_MIME_MAP.jpeg!, ascii(0, '\xff\xd8\xff')],
  gif: [IMAGE_MIME_MAP.gif!, ascii(0, 'GIF8')],
  webp: [IMAGE_MIME_MAP.webp!, riff('WEBP')],
  avif: [IMAGE_MIME_MAP.avif!, (b) => ftyp(b) && /avi[fs]/.test(b.toString('latin1', 8, 64))],
  svg: [IMAGE_MIME_MAP.svg!, (b) => text(b) && /<svg[\s>]/i.test(b.toString())],
};

export const uploadTypes = Object.keys(types).join(', ').toUpperCase();

/** The declared type of a filename, refused before any bytes are sent. */
export function uploadType(name: string) {
  const ext = extname(name).slice(1).toLowerCase();
  const type = Object.hasOwn(types, ext) ? types[ext] : undefined;
  if (!type) throw new OperationError(`Unsupported file type. Use ${uploadTypes}.`);
  const [mime, matches] = type;
  return {
    mime,
    check(bytes: Buffer) {
      if (!matches(bytes))
        throw new OperationError(
          mime.startsWith('text/') ? `Save ${name} as UTF-8 text.` : `Use ${name} with matching contents.`,
        );
      if (mime.startsWith('image/') && bytes.length > MAX_IMAGE_BYTES)
        throw new OperationError('Image exceeds 3 MiB. Resize or compress it first.');
    },
  };
}

export type UploadUrl = (save: (bytes: Buffer) => unknown) => { uploadUrl: string; expiresAt: string };

/**
 * Upload links for files too large for a tool argument. A link stands for one tool call: `save`
 * keeps its writer, board and requestId, and checks access again when the bytes arrive. The
 * requestId makes a repeated upload return the first card, so a lost response can be retried.
 */
export function agentUploads(origin: string) {
  const links = new Map<string, { expires: number; save: (bytes: Buffer) => unknown }>();
  const prune = () => {
    for (const [token, { expires }] of links) if (expires <= Date.now()) links.delete(token);
  };
  const issue: UploadUrl = (save) => {
    prune();
    const token = randomBytes(32).toString('base64url');
    const expires = Date.now() + LIFETIME_MS;
    links.set(token, { expires, save });
    return { uploadUrl: `${origin}${uploadPath}${token}`, expiresAt: new Date(expires).toISOString() };
  };
  return {
    issue,
    /** Null when the request is not an upload. */
    async receive(req: Request): Promise<Response | null> {
      const path = new URL(req.url).pathname;
      if (!path.startsWith(uploadPath)) return null;
      const reply = (body: unknown, status: number) =>
        Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
      if (req.method !== 'PUT') return new Response(null, { status: 405, headers: { allow: 'PUT' } });
      prune();
      const link = links.get(path.slice(uploadPath.length));
      if (!link) return reply({ ok: false, error: 'Upload link expired. Call canvas_upload_file again.' }, 404);
      const tooLarge = () => reply({ ok: false, error: 'File exceeds the 20 MiB limit.' }, 413);
      if (Number(req.headers.get('content-length') ?? 0) > MAX_ATTACHMENT_BYTES) return tooLarge();
      const bytes = await readBoundedBody(req, MAX_ATTACHMENT_BYTES);
      if (!bytes) return tooLarge();
      if (!bytes.byteLength) return reply({ ok: false, error: 'File is empty.' }, 400);
      try {
        return reply(await link.save(Buffer.from(bytes)), 201);
      } catch (error) {
        if (error instanceof OperationError) return reply({ ok: false, error: error.message }, error.status);
        throw error;
      }
    },
  };
}
