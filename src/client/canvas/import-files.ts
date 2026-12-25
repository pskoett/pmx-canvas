import { attachDocumentFromClient, createNodeFromClient } from '../state/intent-bridge';
import { activeBoardId } from '../state/boards-store';
import { showToast } from '../state/attention-bridge';
import { isBoxWorkbench } from '../state/workbench-transport';
import { IMAGE_MIME_MAP } from '../../shared/workbench-images';

const MD_EXTS = new Set(['md', 'mdx', 'markdown']);

async function readImage(file: File, mime: string): Promise<string | null> {
  const src = await new Promise<string | null>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file.type === mime ? file : file.slice(0, file.size, mime));
  });
  if (!src) return null;
  const image = new Image();
  image.src = src;
  try {
    await image.decode();
    return src;
  } catch {
    return null;
  }
}

/** The file's text, or null when showing it as text would lose bytes. */
async function readText(file: File): Promise<string | null> {
  // Media files have a zero byte near the start, so a large video is not read twice.
  if ((await file.slice(0, 4096).text()).includes('\0')) return null;
  const text = await file.text();
  return /[\0\uFFFD]/.test(text) ? null : text;
}

/**
 * Turn local files into nodes laid out in a grid around a world point — the
 * one implementation behind the viewport's drop zone and the empty state's
 * file picker. Images become image nodes (data URI), markdown becomes
 * markdown, other UTF-8 text a file node with the text inlined, and anything
 * else an attachment that keeps the original bytes.
 */
export async function importFiles(
  files: File[],
  baseWx: number,
  baseWy: number,
  placement: 'auto' | 'click' = 'auto',
): Promise<void> {
  const boardId = activeBoardId.value;
  const box = isBoxWorkbench();
  const nodeW = 400;
  const nodeH = 300;
  const spacing = 20;
  // Attachments are 440x360, larger than images; a mixed drop must keep them apart.
  const cellW = 440;
  const cellH = 360;
  const cols = Math.ceil(Math.sqrt(files.length));

  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const centerX = baseWx + (col - (cols - 1) / 2) * (cellW + spacing);
    const centerY = baseWy + row * (cellH + spacing);
    const wx = centerX - nodeW / 2;
    const wy = centerY - nodeH / 2;

    const fileName = file.name;
    const ext = fileName.split('.').pop()!.toLowerCase();
    const mime = Object.hasOwn(IMAGE_MIME_MAP, ext) ? IMAGE_MIME_MAP[ext] : undefined;

    const attach = box || /\.(pdf|pptx?|xlsx?|docx?|od[pts])$/i.test(fileName);
    const text = mime || attach ? null : await readText(file);
    if (attach || (!mime && text === null)) {
      if (!boardId || file.size === 0 || file.size > 20 * 1024 * 1024) {
        showToast('remove', 'File not attached', 'Open a board and choose a nonempty file under 20 MiB.');
        continue;
      }
      if (!mime) {
        await attachDocumentFromClient(file, boardId, centerX - 220, centerY - 180, placement);
        continue;
      }
    }
    if (activeBoardId.value !== boardId) return;
    if (mime) {
      if (fileName.length > 255 || file.size === 0) {
        showToast('remove', 'File not attached', 'Choose a nonempty image with a name of at most 255 characters.');
        continue;
      }
      const dataUri = await readImage(file, mime);
      if (activeBoardId.value !== boardId) return;
      if (!dataUri) {
        showToast('remove', 'File not attached', `Cannot read ${fileName} as an image.`);
        continue;
      }
      await createNodeFromClient({
        type: 'image',
        title: fileName,
        content: dataUri,
        x: wx,
        y: wy,
        width: nodeW,
        height: nodeH,
        ...(boardId && (box ? { expectedBoardId: boardId } : { boardId })),
      });
    } else if (text !== null) {
      if (activeBoardId.value !== boardId) return;
      await createNodeFromClient({
        type: MD_EXTS.has(ext) ? 'markdown' : 'file',
        title: fileName,
        content: text,
        x: wx,
        y: wy,
        width: 720,
        height: 500,
        ...(boardId ? { boardId } : {}),
      });
    }
  }
}
