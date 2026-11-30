import type {
  EncodeWorkerRequest,
  EncodeWorkerResponse,
  EncoderName,
} from './codec.worker';

export type SupportedFormat =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'image/avif'
  | 'image/bmp'
  | 'image/x-icon';

export type FitMode = 'contain' | 'cover' | 'stretch';

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EnhanceFilters {
  brightness: number; // 50 to 150 (default 100)
  contrast: number;   // 50 to 150 (default 100)
  saturate: number;   // 0 to 200 (default 100)
  sharpness?: number; // 0 to 100 (default 0)
  warmth?: number;    // -50 to 50 (default 0)
  grayscale?: number; // 0 to 100 (default 0)
}

export interface ProcessOptions {
  format?: SupportedFormat;
  quality?: number;               // 0.1 to 1.0
  targetSizeKB?: number;          // Max target KB (works for JPG, WEBP, PNG, AVIF)
  width?: number;
  height?: number;
  maxSide?: number;               // Optional max longest-side cap (e.g. 2000 for PDFs)
  fitMode?: FitMode;
  cropRect?: CropRect;
  rotation?: 0 | 90 | 180 | 270;
  flipH?: boolean;
  flipV?: boolean;
  filters?: Partial<EnhanceFilters>;
}

export interface ProcessedImageResult {
  id: string;
  blob: Blob;
  url: string;
  originalUrl: string;
  fileName: string;
  originalName: string;
  sourceFormat: string;
  outputFormat: string;
  encoderUsed: EncoderName | 'Canvas' | 'AVIF' | 'BMP' | 'ICO';
  originalSize: number;
  newSize: number;
  width: number;
  height: number;
  savedPercent: number;
  targetMissed?: boolean;
  targetSizeKB?: number;
  warning?: string;
}

// Safe under iOS Safari's ~16.7M pixel hardware canvas cap (auto-scales smoothly without rejecting files)
export const MAX_SAFE_CANVAS_PIXELS = 16_000_000;
const IMAGE_EXT_REGEX = /\.(jpe?g|jfif|png|webp|avif|gif|bmp|ico|svg|heic|heif)$/i;

// ================= LAZY WEB WORKER BRIDGE =================
let codecWorker: Worker | null = null;
let workerDisabled = false;
let jobCounter = 1;
const pendingJobs = new Map<
  number,
  {
    resolve: (res: EncodeWorkerResponse) => void;
    reject: (err: Error) => void;
  }
>();

function getCodecWorker(): Worker | null {
  if (workerDisabled || typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  if (!codecWorker) {
    try {
      codecWorker = new Worker(new URL('./codec.worker.ts', import.meta.url), {
        type: 'module',
      });
      codecWorker.onmessage = (e: MessageEvent<EncodeWorkerResponse>) => {
        const res = e.data;
        const job = pendingJobs.get(res.id);
        if (!job) return;
        pendingJobs.delete(res.id);
        job.resolve(res);
      };
      codecWorker.onerror = () => {
        workerDisabled = true;
        codecWorker = null;
        pendingJobs.forEach((job) => job.reject(new Error('Worker unavailable')));
        pendingJobs.clear();
      };
    } catch {
      workerDisabled = true;
      return null;
    }
  }
  return codecWorker;
}

// ================= PURE-TS BMP & ICO BINARY ENCODERS =================
function encodeCanvasToBmp(canvas: HTMLCanvasElement): Blob {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Browser Canvas 2D context is unavailable.');
  const { data } = ctx.getImageData(0, 0, w, h);

  const rowStride = Math.ceil((w * 3) / 4) * 4;
  const pixelArraySize = rowStride * h;
  const fileSize = 54 + pixelArraySize;
  const buffer = new ArrayBuffer(fileSize);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  // BITMAPFILEHEADER (14 bytes)
  view.setUint8(0, 0x42); // 'B'
  view.setUint8(1, 0x4d); // 'M'
  view.setUint32(2, fileSize, true);
  view.setUint32(6, 0, true);
  view.setUint32(10, 54, true);

  // BITMAPINFOHEADER (40 bytes)
  view.setUint32(14, 40, true);
  view.setInt32(18, w, true);
  view.setInt32(22, h, true); // positive = bottom-up
  view.setUint16(26, 1, true); // planes
  view.setUint16(28, 24, true); // 24-bit BGR
  view.setUint32(30, 0, true); // BI_RGB (uncompressed)
  view.setUint32(34, pixelArraySize, true);
  view.setInt32(38, 2835, true); // ~72 DPI X
  view.setInt32(42, 2835, true); // ~72 DPI Y
  view.setUint32(46, 0, true);
  view.setUint32(50, 0, true);

  for (let y = 0; y < h; y++) {
    const srcRow = (h - 1 - y) * w * 4;
    const dstRow = 54 + y * rowStride;
    for (let x = 0; x < w; x++) {
      const si = srcRow + x * 4;
      const di = dstRow + x * 3;
      const alpha = data[si + 3] / 255;
      bytes[di] = Math.round(data[si + 2] * alpha + 255 * (1 - alpha));     // B
      bytes[di + 1] = Math.round(data[si + 1] * alpha + 255 * (1 - alpha)); // G
      bytes[di + 2] = Math.round(data[si] * alpha + 255 * (1 - alpha));     // R
    }
  }

  return new Blob([buffer], { type: 'image/bmp' });
}

async function encodeCanvasToIco(canvas: HTMLCanvasElement): Promise<Blob> {
  let icoCanvas = canvas;
  let tempCanvas: HTMLCanvasElement | null = null;

  // ICO specification supports dimensions up to 256x256
  if (canvas.width > 256 || canvas.height > 256) {
    const scale = 256 / Math.max(canvas.width, canvas.height);
    const nw = Math.max(1, Math.min(256, Math.round(canvas.width * scale)));
    const nh = Math.max(1, Math.min(256, Math.round(canvas.height * scale)));
    tempCanvas = document.createElement('canvas');
    tempCanvas.width = nw;
    tempCanvas.height = nh;
    const tCtx = tempCanvas.getContext('2d');
    if (!tCtx) throw new Error('Browser Canvas 2D context is unavailable.');
    tCtx.imageSmoothingEnabled = true;
    tCtx.imageSmoothingQuality = 'high';
    tCtx.drawImage(canvas, 0, 0, nw, nh);
    icoCanvas = tempCanvas;
  }

  const w = icoCanvas.width;
  const h = icoCanvas.height;
  const pngBlob = await canvasToBlob(icoCanvas, 'image/png', 1);

  if (tempCanvas) {
    tempCanvas.width = 0;
    tempCanvas.height = 0;
  }

  const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
  const totalSize = 22 + pngBytes.byteLength;
  const buffer = new ArrayBuffer(totalSize);
  const view = new DataView(buffer);
  const out = new Uint8Array(buffer);

  // ICONDIR (6 bytes)
  view.setUint16(0, 0, true); // Reserved
  view.setUint16(2, 1, true); // Type 1 = ICO
  view.setUint16(4, 1, true); // 1 image entry

  // ICONDIRENTRY (16 bytes)
  view.setUint8(6, w >= 256 ? 0 : w); // 0 represents 256px in ICO header
  view.setUint8(7, h >= 256 ? 0 : h);
  view.setUint8(8, 0); // Color palette count
  view.setUint8(9, 0); // Reserved
  view.setUint16(10, 1, true); // Color planes
  view.setUint16(12, 32, true); // Bits per pixel
  view.setUint32(14, pngBytes.byteLength, true); // PNG payload size
  view.setUint32(18, 22, true); // Offset to PNG payload

  out.set(pngBytes, 22);
  return new Blob([buffer], { type: 'image/x-icon' });
}

export async function encodeCanvasWithCodec(
  canvas: HTMLCanvasElement,
  format: SupportedFormat,
  quality: number,
  targetBytes?: number
): Promise<{
  blob: Blob;
  encoderUsed: EncoderName | 'Canvas' | 'AVIF' | 'BMP' | 'ICO';
  targetHit: boolean;
}> {
  if (format === 'image/bmp') {
    const blob = encodeCanvasToBmp(canvas);
    return {
      blob,
      encoderUsed: 'BMP',
      targetHit: !targetBytes || blob.size <= targetBytes,
    };
  }

  if (format === 'image/x-icon') {
    const blob = await encodeCanvasToIco(canvas);
    return {
      blob,
      encoderUsed: 'ICO',
      targetHit: !targetBytes || blob.size <= targetBytes,
    };
  }

  if (format === 'image/avif') {
    const probe = await canvasToBlob(canvas, 'image/avif', quality);
    if (probe.type === 'image/avif') {
      if (targetBytes && targetBytes > 0) {
        const avifRes = await nativeCanvasFallback(canvas, 'image/avif', quality, targetBytes);
        return { ...avifRes, encoderUsed: 'AVIF' };
      }
      return { blob: probe, encoderUsed: 'AVIF', targetHit: true };
    }
    // Browser lacks native AVIF encoding: fall back cleanly to LibWebP WASM
    return encodeCanvasWithCodec(canvas, 'image/webp', quality, targetBytes);
  }

  const worker = getCodecWorker();
  if (worker) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const rgbaCopy = imgData.data.slice().buffer;
      const id = jobCounter++;

      const req: EncodeWorkerRequest = {
        id,
        rgbaBuffer: rgbaCopy,
        width: canvas.width,
        height: canvas.height,
        format,
        quality,
        targetBytes,
      };

      try {
        const res = await new Promise<EncodeWorkerResponse>((resolve, reject) => {
          pendingJobs.set(id, { resolve, reject });
          worker.postMessage(req, [rgbaCopy]);
        });

        if (res.ok && res.buffer && res.mime && res.encoderUsed) {
          return {
            blob: new Blob([res.buffer], { type: res.mime }),
            encoderUsed: res.encoderUsed,
            targetHit: res.targetHit ?? true,
          };
        }
      } catch {
        // Fall through to native Canvas fallback
      }
    }
  }

  const fallback = await nativeCanvasFallback(canvas, format, quality, targetBytes);
  return { ...fallback, encoderUsed: 'Canvas' };
}

// ================= HELPERS & SECURITY VALIDATION =================
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function detectSourceFormat(file: File): string {
  const name = file.name.toLowerCase();
  if (name.endsWith('.heic') || name.endsWith('.heif') || file.type.includes('heic')) return 'HEIC';
  if (file.type === 'image/avif' || name.endsWith('.avif')) return 'AVIF';
  if (file.type === 'image/webp' || name.endsWith('.webp')) return 'WEBP';
  if (file.type === 'image/png' || name.endsWith('.png')) return 'PNG';
  if (name.endsWith('.jfif')) return 'JFIF';
  if (file.type === 'image/jpeg' || name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'JPG';
  if (file.type === 'image/gif' || name.endsWith('.gif')) return 'GIF';
  if (file.type === 'image/bmp' || name.endsWith('.bmp')) return 'BMP';
  if (
    file.type === 'image/x-icon' ||
    file.type === 'image/vnd.microsoft.icon' ||
    name.endsWith('.ico')
  ) {
    return 'ICO';
  }
  if (file.type === 'image/svg+xml' || name.endsWith('.svg')) return 'SVG';
  return 'IMG';
}

export function validateImageFile(file: File): string | null {
  const isImageMime = file.type.startsWith('image/');
  const isImageExt = IMAGE_EXT_REGEX.test(file.name);
  if (!isImageMime && !isImageExt) {
    return `"${file.name}" is not a supported image file.`;
  }
  if (file.size === 0) {
    return `"${file.name}" is empty.`;
  }
  return null;
}

/** Verifies actual magic-byte file headers (including ICO and SVG XML verification) */
export async function validateMagicBytes(file: File): Promise<string | null> {
  try {
    const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
    if (isSvg) {
      const snippet = new TextDecoder('utf-8', { fatal: false }).decode(
        await file.slice(0, 2048).arrayBuffer()
      );
      if (!/<svg[\s>]/i.test(snippet)) {
        return `"${file.name}" does not contain a valid <svg> header.`;
      }
      return null;
    }

    const headerBuf = await file.slice(0, 24).arrayBuffer();
    const b = new Uint8Array(headerBuf);
    if (b.length < 4) return `"${file.name}" is not a valid image file.`;

    const isJpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    const isPng =
      b.length >= 8 &&
      b[0] === 0x89 &&
      b[1] === 0x50 &&
      b[2] === 0x4e &&
      b[3] === 0x47 &&
      b[4] === 0x0d &&
      b[5] === 0x0a &&
      b[6] === 0x1a &&
      b[7] === 0x0a;
    const isGif =
      b.length >= 6 &&
      b[0] === 0x47 &&
      b[1] === 0x49 &&
      b[2] === 0x46 &&
      b[3] === 0x38 &&
      (b[4] === 0x37 || b[4] === 0x39) &&
      b[5] === 0x61;
    const isBmp = b[0] === 0x42 && b[1] === 0x4d;
    const isIco =
      b[0] === 0x00 &&
      b[1] === 0x00 &&
      (b[2] === 0x01 || b[2] === 0x02) &&
      b[3] === 0x00;
    const isWebp =
      b.length >= 12 &&
      b[0] === 0x52 &&
      b[1] === 0x49 &&
      b[2] === 0x46 &&
      b[3] === 0x46 &&
      b[8] === 0x57 &&
      b[9] === 0x45 &&
      b[10] === 0x42 &&
      b[11] === 0x50;
    const isIsoBmff =
      b.length >= 12 &&
      b[4] === 0x66 &&
      b[5] === 0x74 &&
      b[6] === 0x79 &&
      b[7] === 0x70;

    if (!isJpeg && !isPng && !isGif && !isBmp && !isIco && !isWebp && !isIsoBmff) {
      return `"${file.name}" does not match a valid image signature (renamed or unsupported file).`;
    }

    if (isPng && b.length >= 24) {
      const view = new DataView(headerBuf);
      const pngW = view.getUint32(16, false);
      const pngH = view.getUint32(20, false);
      if (pngW === 0 || pngH === 0) {
        return `"${file.name}" has corrupted image dimensions.`;
      }
    }

    return null;
  } catch {
    return null;
  }
}

/** Sanitizes SVG markup and ensures explicit pixel dimensions for reliable Canvas rendering */
async function sanitizeSvgToBlob(file: File): Promise<Blob> {
  const raw = await file.text();
  const parser = new DOMParser();
  const doc = parser.parseFromString(raw, 'image/svg+xml');
  if (doc.querySelector('parsererror')) {
    throw new Error(`Could not parse SVG "${file.name}".`);
  }

  const svgEl = doc.documentElement;
  if (!svgEl || svgEl.localName.toLowerCase() !== 'svg') {
    throw new Error(`"${file.name}" is not a valid SVG document.`);
  }

  // Strip executable scripts and inline event handlers
  svgEl.querySelectorAll('script, foreignObject').forEach((n) => n.remove());
  svgEl.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      if (/^on/i.test(attr.name) || /^\s*javascript:/i.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  });

  if (!svgEl.getAttribute('xmlns')) {
    svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }

  const parsePx = (val: string | null): number => {
    if (!val || val.includes('%')) return 0;
    const n = parseFloat(val);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  let w = parsePx(svgEl.getAttribute('width'));
  let h = parsePx(svgEl.getAttribute('height'));
  const vb = (svgEl.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);

  if ((!w || !h) && vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    w = vb[2];
    h = vb[3];
  }
  if (!w || !h) {
    w = 1024;
    h = 1024;
  }

  // Upscale tiny vector icons (e.g., 24x24) to crisp 1024px longest edge for clean raster exports
  const longest = Math.max(w, h);
  if (longest < 512) {
    const scale = 1024 / longest;
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }

  svgEl.setAttribute('width', String(Math.round(w)));
  svgEl.setAttribute('height', String(Math.round(h)));

  return new Blob([new XMLSerializer().serializeToString(svgEl)], {
    type: 'image/svg+xml;charset=utf-8',
  });
}

/** Normalizes HEIC/HEIF (native fast-path or heic-to/csp) and SVG files into Canvas-safe Blobs */
export async function normalizeImageBlob(file: File): Promise<Blob> {
  const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  if (isSvg) {
    return sanitizeSvgToBlob(file);
  }

  const isHeic =
    /\.(heic|heif)$/i.test(file.name) ||
    file.type === 'image/heic' ||
    file.type === 'image/heif';

  if (!isHeic) return file;

  // Native fast-path (works directly on Safari/iOS/macOS with zero extra WASM download)
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      bitmap.close();
      return file;
    } catch {
      // Fall through to libheif WASM decoder
    }
  }

  const { heicTo } = await import('heic-to/csp');
  return heicTo({
    blob: file,
    type: 'image/jpeg',
    quality: 0.95,
  });
}

function loadImage(blob: Blob, fileName = 'image'): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Could not decode "${fileName}". File may be corrupt or unsupported.`));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  format: SupportedFormat,
  quality: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode image in browser Canvas.'));
      },
      format,
      quality
    );
  });
}

function getExtensionFromMime(mime: string): string {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/avif') return 'avif';
  if (mime === 'image/bmp') return 'bmp';
  if (mime === 'image/x-icon' || mime === 'image/vnd.microsoft.icon') return 'ico';
  return 'jpg';
}

// ================= PIXEL-ACCURATE FILTERS (WORKS ON ALL BROWSERS + SAFARI) =================
function applyPixelAdjustments(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  filters: Partial<EnhanceFilters>
): void {
  const b = (filters.brightness ?? 100) / 100;
  const c = (filters.contrast ?? 100) / 100;
  const s = (filters.saturate ?? 100) / 100;
  const warmth = filters.warmth ?? 0;
  const grayAmt = (filters.grayscale ?? 0) / 100;
  const sharpness = (filters.sharpness ?? 0) / 100;

  const needsColorPass =
    b !== 1 || c !== 1 || s !== 1 || warmth !== 0 || grayAmt !== 0;

  if (!needsColorPass && sharpness <= 0) return;

  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  if (needsColorPass) {
    const warmShift = warmth * 0.6;
    for (let i = 0; i < d.length; i += 4) {
      let r = d[i] * b + warmShift;
      let g = d[i + 1] * b;
      let bl = d[i + 2] * b - warmShift;

      r = (r - 128) * c + 128;
      g = (g - 128) * c + 128;
      bl = (bl - 128) * c + 128;

      if (s !== 1 || grayAmt > 0) {
        const gray = 0.299 * r + 0.587 * g + 0.114 * bl;
        if (s !== 1) {
          r = gray + (r - gray) * s;
          g = gray + (g - gray) * s;
          bl = gray + (bl - gray) * s;
        }
        if (grayAmt > 0) {
          r = r + (gray - r) * grayAmt;
          g = g + (gray - g) * grayAmt;
          bl = bl + (gray - bl) * grayAmt;
        }
      }

      d[i] = r < 0 ? 0 : r > 255 ? 255 : r;
      d[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      d[i + 2] = bl < 0 ? 0 : bl > 255 ? 255 : bl;
    }
  }

  if (sharpness > 0 && w > 2 && h > 2) {
    const src = new Uint8ClampedArray(d);
    const amt = sharpness * 0.85;
    const stride = w * 4;

    for (let y = 1; y < h - 1; y++) {
      const row = y * stride;
      for (let x = 1; x < w - 1; x++) {
        const idx = row + x * 4;
        for (let ch = 0; ch < 3; ch++) {
          const center = src[idx + ch];
          const neighbors =
            (src[idx - 4 + ch] +
              src[idx + 4 + ch] +
              src[idx - stride + ch] +
              src[idx + stride + ch]) *
            0.25;
          const val = center + (center - neighbors) * amt;
          d[idx + ch] = val < 0 ? 0 : val > 255 ? 255 : val;
        }
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
}

function renderToCanvas(
  img: HTMLImageElement,
  targetW: number,
  targetH: number,
  format: SupportedFormat,
  options: {
    fitMode?: FitMode;
    hasExplicitBothDims: boolean;
    cropRect?: CropRect;
    rotation?: 0 | 90 | 180 | 270;
    flipH?: boolean;
    flipV?: boolean;
    filters?: Partial<EnhanceFilters>;
  }
): HTMLCanvasElement {
  const sxBase = options.cropRect ? Math.max(0, Math.round(options.cropRect.x)) : 0;
  const syBase = options.cropRect ? Math.max(0, Math.round(options.cropRect.y)) : 0;
  const swBase = options.cropRect
    ? Math.min(img.naturalWidth - sxBase, Math.round(options.cropRect.width))
    : img.naturalWidth;
  const shBase = options.cropRect
    ? Math.min(img.naturalHeight - syBase, Math.round(options.cropRect.height))
    : img.naturalHeight;

  const rot = options.rotation ?? 0;
  const isRotated90 = rot === 90 || rot === 270;
  const canvasW = isRotated90 ? targetH : targetW;
  const canvasH = isRotated90 ? targetW : targetH;

  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Browser Canvas 2D context is unavailable.');

  if (format === 'image/jpeg' || format === 'image/bmp' || options.fitMode === 'contain') {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvasW, canvasH);
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  ctx.save();
  ctx.translate(canvasW / 2, canvasH / 2);
  if (rot) ctx.rotate((rot * Math.PI) / 180);
  ctx.scale(options.flipH ? -1 : 1, options.flipV ? -1 : 1);
  ctx.translate(-targetW / 2, -targetH / 2);

  if (options.hasExplicitBothDims && options.fitMode === 'contain') {
    const scale = Math.min(targetW / swBase, targetH / shBase);
    const dw = Math.round(swBase * scale);
    const dh = Math.round(shBase * scale);
    const dx = Math.round((targetW - dw) / 2);
    const dy = Math.round((targetH - dh) / 2);
    ctx.drawImage(img, sxBase, syBase, swBase, shBase, dx, dy, dw, dh);
  } else if (options.hasExplicitBothDims && options.fitMode === 'cover') {
    const srcRatio = swBase / shBase;
    const dstRatio = targetW / targetH;
    let sx = sxBase;
    let sy = syBase;
    let sw = swBase;
    let sh = shBase;

    if (srcRatio > dstRatio) {
      sw = Math.round(shBase * dstRatio);
      sx = sxBase + Math.round((swBase - sw) / 2);
    } else {
      sh = Math.round(swBase / dstRatio);
      // Slight top-bias (0.28) to protect faces/heads in portraits
      sy = syBase + Math.round((shBase - sh) * 0.28);
    }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, targetW, targetH);
  } else {
    ctx.drawImage(img, sxBase, syBase, swBase, shBase, 0, 0, targetW, targetH);
  }

  ctx.restore();

  if (options.filters) {
    applyPixelAdjustments(ctx, canvasW, canvasH, options.filters);
  }

  return canvas;
}

async function nativeCanvasFallback(
  canvas: HTMLCanvasElement,
  format: SupportedFormat,
  quality: number,
  targetBytes?: number
): Promise<{ blob: Blob; targetHit: boolean }> {
  if (targetBytes && targetBytes > 0 && format !== 'image/png') {
    let lo = 0.08;
    let hi = 0.95;
    let smallest = await canvasToBlob(canvas, format, lo);
    if (smallest.size > targetBytes) return { blob: smallest, targetHit: false };

    let best = smallest;
    for (let i = 0; i < 6; i++) {
      const mid = (lo + hi) / 2;
      const attempt = await canvasToBlob(canvas, format, mid);
      if (attempt.size < smallest.size) smallest = attempt;
      if (attempt.size <= targetBytes) {
        best = attempt;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return { blob: best, targetHit: true };
  }

  const blob = await canvasToBlob(canvas, format, quality);
  return { blob, targetHit: true };
}

/** Downscale large photos before on-device AI without turning transparent PNG backgrounds black */
export async function downscaleForAI(file: File, maxSide = 2048): Promise<Blob> {
  const sigErr = await validateMagicBytes(file);
  if (sigErr) throw new Error(sigErr);

  const normalized = await normalizeImageBlob(file);
  const img = await loadImage(normalized, file.name);
  const { naturalWidth: w, naturalHeight: h } = img;
  if (Math.max(w, h) <= maxSide) return normalized;

  const scale = maxSide / Math.max(w, h);
  const nw = Math.round(w * scale);
  const nh = Math.round(h * scale);

  const canvas = document.createElement('canvas');
  canvas.width = nw;
  canvas.height = nh;
  const ctx = canvas.getContext('2d');
  if (!ctx) return normalized;

  const mayHaveAlpha =
    normalized.type === 'image/png' ||
    normalized.type === 'image/webp' ||
    normalized.type === 'image/gif' ||
    normalized.type === 'image/svg+xml' ||
    /\.(png|webp|gif|svg|ico)$/i.test(file.name);

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, nw, nh);

  const blob = await canvasToBlob(
    canvas,
    mayHaveAlpha ? 'image/png' : 'image/jpeg',
    mayHaveAlpha ? 1 : 0.92
  );
  canvas.width = 0;
  canvas.height = 0;
  return blob;
}

// ================= MAIN PROCESSING PIPELINE =================
export async function processImage(
  file: File,
  options: ProcessOptions = {}
): Promise<ProcessedImageResult> {
  const error = validateImageFile(file);
  if (error) throw new Error(error);

  const sigErr = await validateMagicBytes(file);
  if (sigErr) throw new Error(sigErr);

  const sourceFormat = detectSourceFormat(file);
  const normalizedBlob = await normalizeImageBlob(file);
  const img = await loadImage(normalizedBlob, file.name);

  const origW = options.cropRect ? Math.round(options.cropRect.width) : img.naturalWidth;
  const origH = options.cropRect ? Math.round(options.cropRect.height) : img.naturalHeight;

  const hasExplicitW = Boolean(options.width && options.width > 0);
  const hasExplicitH = Boolean(options.height && options.height > 0);
  const lockDimensions = hasExplicitW || hasExplicitH;

  let targetW = options.width || origW;
  let targetH = options.height || origH;

  if (hasExplicitW && !hasExplicitH) {
    targetH = Math.round((targetW * origH) / origW);
  } else if (hasExplicitH && !hasExplicitW) {
    targetW = Math.round((targetH * origW) / origH);
  }

  const format: SupportedFormat =
    options.format ||
    (file.type === 'image/png' || file.type === 'image/webp'
      ? (file.type as SupportedFormat)
      : 'image/jpeg');

  let icoScaledNote = false;
  if (format === 'image/x-icon' && Math.max(targetW, targetH) > 256) {
    const s = 256 / Math.max(targetW, targetH);
    targetW = Math.max(1, Math.min(256, Math.round(targetW * s)));
    targetH = Math.max(1, Math.min(256, Math.round(targetH * s)));
    icoScaledNote = true;
  }

  // Optional longest-side cap (used by Image to PDF to prevent mobile OOM)
  if (!lockDimensions && options.maxSide && options.maxSide > 0) {
    const longest = Math.max(targetW, targetH);
    if (longest > options.maxSide) {
      const s = options.maxSide / longest;
      targetW = Math.max(1, Math.round(targetW * s));
      targetH = Math.max(1, Math.round(targetH * s));
    }
  }

  // Enforce safe pixel cap (iOS Safari 16.7MP limit)
  if (targetW * targetH > MAX_SAFE_CANVAS_PIXELS) {
    const scale = Math.sqrt(MAX_SAFE_CANVAS_PIXELS / (targetW * targetH));
    targetW = Math.max(1, Math.floor(targetW * scale));
    targetH = Math.max(1, Math.floor(targetH * scale));
  }

  const quality = options.quality ?? 0.85;
  const targetBytes =
    options.targetSizeKB && options.targetSizeKB > 0 ? options.targetSizeKB * 1024 : undefined;

  let canvas = renderToCanvas(img, targetW, targetH, format, {
    fitMode: options.fitMode,
    hasExplicitBothDims: hasExplicitW && hasExplicitH,
    cropRect: options.cropRect,
    rotation: options.rotation,
    flipH: options.flipH,
    flipV: options.flipV,
    filters: options.filters,
  });

  let encoded = await encodeCanvasWithCodec(canvas, format, quality, targetBytes);
  let finalW = canvas.width;
  let finalH = canvas.height;
  let targetMissed = false;

  // Smart proportional downscale estimator (converges in 1–3 passes instead of 9 blind loops)
  if (targetBytes && !encoded.targetHit && !lockDimensions) {
    let currW = targetW;
    let currH = targetH;
    let smallestSoFar = encoded;

    for (let pass = 0; pass < 6; pass++) {
      const ratio = Math.sqrt(targetBytes / Math.max(1, smallestSoFar.blob.size)) * 0.92;
      const stepScale = Math.max(0.45, Math.min(0.86, ratio));
      const nextW = Math.round(currW * stepScale);
      const nextH = Math.round(currH * stepScale);
      if (Math.min(nextW, nextH) < 96) break;

      canvas.width = 0;
      canvas.height = 0;
      currW = nextW;
      currH = nextH;

      canvas = renderToCanvas(img, currW, currH, format, {
        hasExplicitBothDims: false,
        cropRect: options.cropRect,
        rotation: options.rotation,
        flipH: options.flipH,
        flipV: options.flipV,
        filters: options.filters,
      });

      const attempt = await encodeCanvasWithCodec(canvas, format, quality, targetBytes);
      if (attempt.blob.size < smallestSoFar.blob.size) {
        smallestSoFar = attempt;
        finalW = canvas.width;
        finalH = canvas.height;
      }
      if (attempt.targetHit) {
        smallestSoFar = attempt;
        finalW = canvas.width;
        finalH = canvas.height;
        break;
      }
    }
    encoded = smallestSoFar;
  }

  if (targetBytes && !encoded.targetHit) {
    targetMissed = true;
  }

  canvas.width = 0;
  canvas.height = 0;

  const actualMime = encoded.blob.type || format;
  let warning: string | undefined;
  if (format === 'image/avif' && actualMime !== 'image/avif') {
    warning = `Browser does not support native AVIF encoding — saved as ${getExtensionFromMime(actualMime).toUpperCase()} instead.`;
  } else if (format === 'image/webp' && actualMime !== 'image/webp') {
    warning = `Browser fallback saved as ${getExtensionFromMime(actualMime).toUpperCase()}.`;
  } else if (icoScaledNote && lockDimensions) {
    warning = `ICO supports up to 256×256px — scaled to ${finalW}×${finalH}.`;
  }

  const ext = getExtensionFromMime(actualMime);
  const baseName = file.name.replace(/\.[^/.]+$/, '');
  const fileName = `${baseName}_imagelab.${ext}`;
  const savedPercent = Math.round(((file.size - encoded.blob.size) / file.size) * 100);

  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    blob: encoded.blob,
    url: URL.createObjectURL(encoded.blob),
    originalUrl: URL.createObjectURL(normalizedBlob),
    fileName,
    originalName: file.name,
    sourceFormat,
    outputFormat: ext.toUpperCase(),
    encoderUsed: encoded.encoderUsed,
    originalSize: file.size,
    newSize: encoded.blob.size,
    width: finalW,
    height: finalH,
    savedPercent,
    targetMissed,
    targetSizeKB: options.targetSizeKB,
    warning,
  };
}
