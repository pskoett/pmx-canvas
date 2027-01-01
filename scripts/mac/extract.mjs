// One short-lived, permission-restricted Node process per read. No paths from the document.
import { buffer } from 'node:stream/consumers';
import * as xlsx from '@e965/xlsx';
import mammoth from 'mammoth';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const bytes = await buffer(process.stdin);
const [, , format, start] = process.argv;
const offset = Number(start);
let text;
if (format === 'xlsx') {
  const book = xlsx.read(bytes, { type: 'buffer', cellFormula: false, cellHTML: false });
  text = book.SheetNames.map((name) => {
    const sheet = book.Sheets[name];
    const { s, e } = xlsx.utils.decode_range(sheet['!ref'] ?? 'A1');
    if ((e.c - s.c + 1) * (e.r - s.r + 1) > 5000000) throw new Error('Sheet too large');
    return `Sheet: ${name}\n${xlsx.utils.sheet_to_csv(sheet, { blankrows: false })}`;
  }).join('\n\n');
} else if (format === 'docx') {
  text = (await mammoth.extractRawText({ buffer: bytes })).value;
} else if (format === 'pdf') {
  const pdf = await getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    pages.push(`Page ${i}\n${(await page.getTextContent()).items.map((item) => item.str).join(' ')}`);
    page.cleanup();
  }
  text = pages.join('\n\n');
} else {
  text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.includes('\0')) throw new Error('Not text');
}
if (!text.trim()) throw new Error('No text');
process.stdout.write(JSON.stringify({ length: text.length, offset, text: text.slice(offset, offset + 24000) }));
