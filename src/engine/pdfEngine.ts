import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  encodeCanvasWithCodec,
  MAX_SAFE_CANVAS_PIXELS,
  type SupportedFormat,
} from './imageEngine';

export type PdfCompressLevel = 'balanced' | 'strong' | 'lossless';

export interface PdfRenderedPage {
  pageNumber: number;
  blob: Blob;
  url: string;
  fileName: string;
  width: number;
  height: number;
  size: number;
  encoderUsed: string;
}

export interface PdfCompressResult {
  blob: Blob;
  fileName: string;
  originalSize: number;
  newSize: number;
  pageCount: number;
  savedPercent: number;
}

function ensurePromiseWithResolvers() {
  const P = Promise as unknown as {
    withResolvers?: <T>() => {
      promise: Promise<T>;
      resolve: (value: T | PromiseLike<T>) => void;
      reject: (reason?: unknown) => void;
    };
  };
  if (typeof P.withResolvers !== 'function') {
    P.withResolvers = function <T>() {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
  }
}

export async function getPdfJs() {
  ensurePromiseWithResolvers();
  const pdfjs = await import('pdfjs-dist');
  if (pdfjs.GlobalWorkerOptions.workerSrc !== pdfWorkerUrl) {
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  }
  return pdfjs;
}

function extractTextFromDocxXml(xmlText: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Could not parse Word document XML.');
  }

  const lines: string[] = [];
  const paragraphs = Array.from(doc.getElementsByTagName('*')).filter(
    (el) => el.localName === 'p'
  );

  const walkNode = (node: Node, buf: string[]) => {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      const name = el.localName;
      if (name === 't' || name === 'delText') {
        if (name === 't' && el.textContent) buf.push(el.textContent);
        return;
      }
      if (name === 'tab') {
        buf.push('\t');
        return;
      }
      if (name === 'br' || name === 'cr') {
        buf.push('\n');
        return;
      }
      if (name === 'instrText' || name === 'fldData') {
        return;
      }
      for (const child of Array.from(el.childNodes)) {
        walkNode(child, buf);
      }
    }
  };

  for (const p of paragraphs) {
    const buf: string[] = [];
    walkNode(p, buf);
    lines.push(buf.join(''));
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function extractTextFromOdtXml(xmlText: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Could not parse OpenDocument XML.');
  }

  const blocks = Array.from(doc.getElementsByTagName('*')).filter(
    (el) => el.localName === 'p' || el.localName === 'h'
  );
  const lines = blocks.map((el) => (el.textContent ?? '').trimEnd());
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Safely extracts readable text from .txt, .md, code files, Word (.docx),
 * OpenDocument (.odt), and digital .pdf files locally in the browser.
 * Blocks raw binary files cleanly instead of dumping garbled bytes.
 */
export async function extractDocumentText(file: File): Promise<string> {
  if (file.size === 0) return '';

  const lowerName = file.name.toLowerCase();
  const headBytes = new Uint8Array(await file.slice(0, 4096).arrayBuffer());

  const isZipSig =
    headBytes.length >= 4 &&
    headBytes[0] === 0x50 &&
    headBytes[1] === 0x4b &&
    (headBytes[2] === 0x03 || headBytes[2] === 0x05 || headBytes[2] === 0x07);

  const isOle2Sig =
    headBytes.length >= 4 &&
    headBytes[0] === 0xd0 &&
    headBytes[1] === 0xcf &&
    headBytes[2] === 0x11 &&
    headBytes[3] === 0xe0;

  const headAscii = new TextDecoder('ascii').decode(headBytes.slice(0, 1024));
  const isPdf = headAscii.includes('%PDF-') || lowerName.endsWith('.pdf') || file.type === 'application/pdf';

  // 1. PDF document (local CSP-safe PDF.js worker)
  if (isPdf) {
    const pdfjs = await getPdfJs();
    const bytes = new Uint8Array(await file.arrayBuffer());
    let pdfDoc: Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>;
    try {
      pdfDoc = await pdfjs.getDocument({ data: bytes }).promise;
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (msg.includes('password') || msg.includes('encrypt')) {
        throw new Error(`"${file.name}" is password-protected. Unlock it first.`);
      }
      throw new Error(`Could not read PDF "${file.name}".`);
    }

    try {
      const pageTexts: string[] = [];
      for (let i = 1; i <= pdfDoc.numPages; i++) {
        const page = await pdfDoc.getPage(i);
        const content = await page.getTextContent();
        let line = '';
        let lastY: number | null = null;
        const lines: string[] = [];

        for (const raw of content.items as unknown[]) {
          if (!raw || typeof raw !== 'object' || !('str' in raw)) continue;
          const item = raw as { str?: string; hasEOL?: boolean; transform?: number[] };
          const str = item.str ?? '';
          const y = Array.isArray(item.transform) ? item.transform[5] : lastY;
          if (lastY !== null && y !== null && Math.abs(y - lastY) > 5) {
            lines.push(line.trimEnd());
            line = '';
          }
          if (str) {
            if (line && !line.endsWith(' ') && !str.startsWith(' ')) line += ' ';
            line += str;
          }
          if (item.hasEOL) {
            lines.push(line.trimEnd());
            line = '';
          }
          if (y !== null) lastY = y;
        }
        if (line.trim()) lines.push(line.trimEnd());
        const joined = lines.join('\n').trim();
        if (joined) pageTexts.push(joined);
        page.cleanup();
      }

      const full = pageTexts.join('\n\n').trim();
      if (!full) {
        throw new Error(
          `"${file.name}" looks like a scanned PDF with no selectable text. Use Image to Text (OCR) instead.`
        );
      }
      return full;
    } finally {
      await pdfDoc.destroy();
    }
  }

  // 2. Legacy binary .doc (OLE2)
  if (isOle2Sig || lowerName.endsWith('.doc')) {
    throw new Error(
      `"${file.name}" is a legacy binary .doc file. Please save it as .docx or .txt first.`
    );
  }

  // 3. Modern Word (.docx) or OpenDocument (.odt)
  if (isZipSig || lowerName.endsWith('.docx') || lowerName.endsWith('.odt')) {
    const { default: JSZip } = await import('jszip');
    let zip: InstanceType<typeof JSZip>;
    try {
      zip = await JSZip.loadAsync(await file.arrayBuffer());
    } catch {
      throw new Error(`Could not open "${file.name}". The file may be corrupted.`);
    }

    const docxXml = zip.file('word/document.xml');
    if (docxXml) {
      const xmlText = await docxXml.async('text');
      const extracted = extractTextFromDocxXml(xmlText);
      if (!extracted) {
        throw new Error(`No readable text found inside "${file.name}".`);
      }
      return extracted;
    }

    const odtXml = zip.file('content.xml');
    if (odtXml) {
      const xmlText = await odtXml.async('text');
      const extracted = extractTextFromOdtXml(xmlText);
      if (!extracted) {
        throw new Error(`No readable text found inside "${file.name}".`);
      }
      return extracted;
    }

    throw new Error(
      `"${file.name}" is a compressed archive (e.g. .zip, .xlsx, .pptx) and cannot be opened as plain text.`
    );
  }

  // 4. UTF-16 BOM check (Windows Notepad Unicode files)
  if (headBytes.length >= 2) {
    if (headBytes[0] === 0xff && headBytes[1] === 0xfe) {
      return new TextDecoder('utf-16le').decode(await file.arrayBuffer()).replace(/^\uFEFF/, '');
    }
    if (headBytes[0] === 0xfe && headBytes[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(await file.arrayBuffer()).replace(/^\uFEFF/, '');
    }
  }

  // 5. Reject unknown binary files (contains NUL bytes in header)
  for (let i = 0; i < headBytes.length; i++) {
    if (headBytes[i] === 0x00) {
      throw new Error(
        `"${file.name}" appears to be a binary file. Please upload a .txt, .md, .docx, .pdf, .csv, or code file.`
      );
    }
  }

  return (await file.text()).replace(/^\uFEFF/, '');
}

export function validatePdfFileSync(file: File): string | null {
  const isPdfMime = file.type === 'application/pdf';
  const isPdfExt = /\.pdf$/i.test(file.name);
  if (!isPdfMime && !isPdfExt) {
    return `"${file.name}" is not a PDF file.`;
  }
  if (file.size === 0) {
    return `"${file.name}" is empty.`;
  }
  return null;
}

/** Verifies the actual %PDF- signature inside the first 1KB */
export async function validatePdfMagicBytes(file: File): Promise<string | null> {
  try {
    const headerBytes = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
    const text = new TextDecoder('ascii').decode(headerBytes);
    if (!text.includes('%PDF-')) {
      return `"${file.name}" does not have a valid PDF header.`;
    }
    return null;
  } catch {
    return null;
  }
}

export async function inspectPdfPageCount(file: File): Promise<number> {
  const syncErr = validatePdfFileSync(file);
  if (syncErr) throw new Error(syncErr);
  const sigErr = await validatePdfMagicBytes(file);
  if (sigErr) throw new Error(sigErr);

  const { PDFDocument } = await import('pdf-lib');
  const bytes = await file.arrayBuffer();
  try {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: false });
    return doc.getPageCount();
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/encrypt/i.test(msg)) {
      throw new Error(`"${file.name}" is password-protected. Unlock it before processing.`);
    }
    throw new Error(`Could not read "${file.name}". The PDF may be corrupted.`);
  }
}

/** Parses human page expressions like "1-3, 5, 8-10" into 0-based indices */
export function parsePageRangeExpression(
  expr: string,
  totalPages: number
): { indices: number[]; error?: string } {
  const clean = expr.trim();
  if (!clean) {
    return { indices: Array.from({ length: totalPages }, (_, i) => i) };
  }

  const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);
  const seen = new Set<number>();
  const result: number[] = [];

  for (const part of parts) {
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (start < 1 || end < 1 || start > totalPages || end > totalPages) {
        return {
          indices: [],
          error: `Page range "${part}" is out of bounds (PDF has ${totalPages} pages).`,
        };
      }
      const step = start <= end ? 1 : -1;
      for (let p = start; step > 0 ? p <= end : p >= end; p += step) {
        const idx = p - 1;
        if (!seen.has(idx)) {
          seen.add(idx);
          result.push(idx);
        }
      }
    } else if (/^\d+$/.test(part)) {
      const p = Number(part);
      if (p < 1 || p > totalPages) {
        return {
          indices: [],
          error: `Page "${p}" is out of bounds (PDF has ${totalPages} pages).`,
        };
      }
      const idx = p - 1;
      if (!seen.has(idx)) {
        seen.add(idx);
        result.push(idx);
      }
    } else {
      return {
        indices: [],
        error: `Invalid page syntax "${part}". Use numbers and ranges like "1-3, 5".`,
      };
    }
  }

  if (result.length === 0) {
    return { indices: [], error: 'Select at least one valid page.' };
  }
  return { indices: result };
}

/** 1. Merge multiple PDFs losslessly */
export async function mergePdfFiles(
  files: File[],
  onProgress?: (text: string) => void
): Promise<{ blob: Blob; totalPages: number }> {
  const { PDFDocument } = await import('pdf-lib');
  const merged = await PDFDocument.create();

  for (let i = 0; i < files.length; i++) {
    onProgress?.(`Merging PDF ${i + 1} of ${files.length}...`);
    const file = files[i];
    const sigErr = await validatePdfMagicBytes(file);
    if (sigErr) throw new Error(sigErr);

    const bytes = await file.arrayBuffer();
    let src: Awaited<ReturnType<typeof PDFDocument.load>>;
    try {
      src = await PDFDocument.load(bytes, { ignoreEncryption: false });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/encrypt/i.test(msg)) {
        throw new Error(`"${file.name}" is password-protected and cannot be merged.`);
      }
      throw new Error(`Could not read "${file.name}".`);
    }

    const copiedPages = await merged.copyPages(src, src.getPageIndices());
    copiedPages.forEach((p) => merged.addPage(p));
  }

  onProgress?.('Finalizing merged PDF...');
  const saved = await merged.save({ useObjectStreams: true });
  return {
    blob: new Blob([saved.slice().buffer], { type: 'application/pdf' }),
    totalPages: merged.getPageCount(),
  };
}

/** 2. Split or Extract selected pages from a PDF */
export async function splitPdfPages(
  file: File,
  pageIndices: number[],
  outputMode: 'combined' | 'individual',
  onProgress?: (text: string) => void
): Promise<{ files: { name: string; blob: Blob }[] }> {
  const { PDFDocument } = await import('pdf-lib');
  const bytes = await file.arrayBuffer();
  const src = await PDFDocument.load(bytes, { ignoreEncryption: false });
  const baseName = file.name.replace(/\.pdf$/i, '');

  if (outputMode === 'combined') {
    onProgress?.(`Extracting ${pageIndices.length} pages...`);
    const outDoc = await PDFDocument.create();
    const pages = await outDoc.copyPages(src, pageIndices);
    pages.forEach((p) => outDoc.addPage(p));
    const saved = await outDoc.save({ useObjectStreams: true });
    return {
      files: [
        {
          name: `${baseName}_extracted.pdf`,
          blob: new Blob([saved.slice().buffer], { type: 'application/pdf' }),
        },
      ],
    };
  }

  const outFiles: { name: string; blob: Blob }[] = [];
  for (let i = 0; i < pageIndices.length; i++) {
    const pageIdx = pageIndices[i];
    onProgress?.(`Splitting page ${i + 1} of ${pageIndices.length}...`);
    const single = await PDFDocument.create();
    const [copied] = await single.copyPages(src, [pageIdx]);
    single.addPage(copied);
    const saved = await single.save({ useObjectStreams: true });
    outFiles.push({
      name: `${baseName}_page_${pageIdx + 1}.pdf`,
      blob: new Blob([saved.slice().buffer], { type: 'application/pdf' }),
    });
  }

  return { files: outFiles };
}

/** 3. Compress PDF (Lossless structure repack OR MozJPEG page optimization) */
export async function compressPdfFile(
  file: File,
  level: PdfCompressLevel,
  onProgress?: (text: string) => void
): Promise<PdfCompressResult> {
  const sigErr = await validatePdfMagicBytes(file);
  if (sigErr) throw new Error(sigErr);

  const { PDFDocument } = await import('pdf-lib');
  const baseName = file.name.replace(/\.pdf$/i, '');
  const origBytes = await file.arrayBuffer();

  if (level === 'lossless') {
    onProgress?.('Optimizing PDF streams & stripping unused objects...');
    const src = await PDFDocument.load(origBytes, { ignoreEncryption: false });
    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, src.getPageIndices());
    copied.forEach((p) => out.addPage(p));
    out.setTitle('');
    out.setAuthor('');
    out.setSubject('');
    out.setKeywords([]);
    out.setProducer('');
    out.setCreator('');

    const saved = await out.save({ useObjectStreams: true, addDefaultPage: false });
    const blob = new Blob([saved.slice().buffer], { type: 'application/pdf' });
    const savedPercent = Math.round(((file.size - blob.size) / file.size) * 100);
    return {
      blob,
      fileName: `${baseName}_compressed.pdf`,
      originalSize: file.size,
      newSize: blob.size,
      pageCount: out.getPageCount(),
      savedPercent,
    };
  }

  // Balanced (144 DPI / Q72) or Strong (108 DPI / Q52) MozJPEG re-compression
  const targetScale = level === 'strong' ? 1.5 : 2.0; // 1.0 = 72 DPI -> 1.5 = 108 DPI, 2.0 = 144 DPI
  const jpegQuality = level === 'strong' ? 0.52 : 0.72;

  const pdfjs = await getPdfJs();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(origBytes.slice(0)) });
  const pdfDoc = await loadingTask.promise;

  try {
    const outDoc = await PDFDocument.create();
    const numPages = pdfDoc.numPages;

    for (let pNum = 1; pNum <= numPages; pNum++) {
      onProgress?.(`Compressing page ${pNum} of ${numPages}...`);
      const page = await pdfDoc.getPage(pNum);
      const vp1x = page.getViewport({ scale: 1 });

      let renderScale = targetScale;
      const estPixels = vp1x.width * renderScale * vp1x.height * renderScale;
      if (estPixels > MAX_SAFE_CANVAS_PIXELS) {
        renderScale = Math.sqrt(MAX_SAFE_CANVAS_PIXELS / (vp1x.width * vp1x.height));
      }

      const vp = page.getViewport({ scale: renderScale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas unavailable.');

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      page.cleanup();

      const encoded = await encodeCanvasWithCodec(canvas, 'image/jpeg', jpegQuality);
      canvas.width = 0;
      canvas.height = 0;

      const jpgBytes = new Uint8Array(await encoded.blob.arrayBuffer());
      const embeddedImg = await outDoc.embedJpg(jpgBytes);
      const newPage = outDoc.addPage([vp1x.width, vp1x.height]);
      newPage.drawImage(embeddedImg, {
        x: 0,
        y: 0,
        width: vp1x.width,
        height: vp1x.height,
      });
    }

    onProgress?.('Building compressed PDF...');
    const saved = await outDoc.save({ useObjectStreams: true });
    const blob = new Blob([saved.slice().buffer], { type: 'application/pdf' });
    const savedPercent = Math.round(((file.size - blob.size) / file.size) * 100);

    return {
      blob,
      fileName: `${baseName}_compressed.pdf`,
      originalSize: file.size,
      newSize: blob.size,
      pageCount: numPages,
      savedPercent,
    };
  } finally {
    await pdfDoc.destroy();
  }
}

/** 4. Convert PDF pages to crisp JPG / PNG / WEBP images */
export async function renderPdfToImages(
  file: File,
  options: {
    format: SupportedFormat;
    quality: number; // 0.1 to 1.0
    scale: number;   // 1.5, 2.0, or 3.0
    pageIndices: number[];
  },
  onProgress?: (text: string) => void
): Promise<PdfRenderedPage[]> {
  const sigErr = await validatePdfMagicBytes(file);
  if (sigErr) throw new Error(sigErr);

  const origBytes = await file.arrayBuffer();
  const pdfjs = await getPdfJs();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(origBytes.slice(0)) });
  const pdfDoc = await loadingTask.promise;

  const baseName = file.name.replace(/\.pdf$/i, '');
  const ext =
    options.format === 'image/png' ? 'png' : options.format === 'image/webp' ? 'webp' : 'jpg';
  const results: PdfRenderedPage[] = [];

  try {
    for (let i = 0; i < options.pageIndices.length; i++) {
      const pNum = options.pageIndices[i] + 1;
      onProgress?.(`Rendering page ${i + 1} of ${options.pageIndices.length}...`);

      const page = await pdfDoc.getPage(pNum);
      const vp1x = page.getViewport({ scale: 1 });
      let renderScale = options.scale;
      const estPixels = vp1x.width * renderScale * vp1x.height * renderScale;
      if (estPixels > MAX_SAFE_CANVAS_PIXELS) {
        renderScale = Math.sqrt(MAX_SAFE_CANVAS_PIXELS / (vp1x.width * vp1x.height));
      }

      const vp = page.getViewport({ scale: renderScale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas unavailable.');

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      page.cleanup();

      const outW = canvas.width;
      const outH = canvas.height;
      const encoded = await encodeCanvasWithCodec(canvas, options.format, options.quality);
      canvas.width = 0;
      canvas.height = 0;

      results.push({
        pageNumber: pNum,
        blob: encoded.blob,
        url: URL.createObjectURL(encoded.blob),
        fileName: `${baseName}_page_${pNum}.${ext}`,
        width: outW,
        height: outH,
        size: encoded.blob.size,
        encoderUsed: encoded.encoderUsed,
      });
    }
    return results;
  } finally {
    await pdfDoc.destroy();
  }
}
