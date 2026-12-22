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

/**
 * Turn local files into nodes laid out in a grid around a world point — the
 * one implementation behind the viewport's drop zone and the empty state's
 * file picker. Images become image nodes (data URI), markdown becomes
 * markdown, everything else a file node with the text inlined.
 */
export async function importFiles(files: File[], baseWx: number, baseWy: number): Promise<void> {
  const boardId = activeBoardId.value;
  const box = isBoxWorkbench();
  const nodeW = 400;
  const nodeH = 300;
  const spacing = 20;
  const cols = Math.ceil(Math.sqrt(files.length));

  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const wx = baseWx - nodeW / 2 + (col - (cols - 1) / 2) * (nodeW + spacing);
    const wy = baseWy - nodeH / 2 + row * (nodeH + spacing);

    const fileName = file.name;
    const ext = fileName.split('.').pop()!.toLowerCase();
    const mime = Object.hasOwn(IMAGE_MIME_MAP, ext) ? IMAGE_MIME_MAP[ext] : undefined;

    if (box || /\.(pdf|pptx?|xlsx?|docx?|od[pts])$/i.test(fileName)) {
      if (!boardId || file.size === 0 || file.size > 20 * 1024 * 1024) {
        showToast('remove', 'File not attached', 'Open a board and choose a nonempty file under 20 MiB.');
        continue;
      }
      if (!mime) {
        await attachDocumentFromClient(file, boardId, wx, wy);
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
    } else {
      const text = await file.text();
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
