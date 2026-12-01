import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Upload,
  Download,
  Archive,
  CreditCard,
  Scissors,
  Lock,
  Unlock,
  KeyRound,
  Eye,
  EyeOff,
  RotateCw,
  ChevronLeft,
  ChevronRight,
  Trash2,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Printer,
  ShieldCheck,
  Move,
} from 'lucide-react';
import {
  formatFileSize,
  MAX_SAFE_CANVAS_PIXELS,
  normalizeImageBlob,
} from '../engine/imageEngine';
import { getPdfJs, validatePdfMagicBytes } from '../engine/pdfEngine';

type CardPresetId = 'bd-nid' | 'in-eaadhaar' | 'in-epic' | 'custom';
type CutGuideStyle = 'dashed' | 'border' | 'none';
type SheetOutput = 'a4-pdf' | '4x6-jpg' | 'pvc-zip';

interface CropBox {
  pageNumber: number; // 1-based
  xPct: number; // 0..100
  yPct: number; // 0..100
  wPct: number; // 5..98
  hPct: number; // 5..98
  rotation: 0 | 90 | 180 | 270;
}

interface PdfPageProxyLike {
  getViewport: (opts: { scale: number }) => { width: number; height: number };
  render: (opts: {
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number };
  }) => { promise: Promise<void> };
  cleanup?: () => void;
}

interface PdfDocProxyLike {
  numPages: number;
  getPage: (n: number) => Promise<PdfPageProxyLike>;
  destroy: () => Promise<void>;
}

// ISO/IEC 7810 ID-1 (CR80 PVC Card Standard)
const CR80_W_MM = 85.6;
const CR80_H_MM = 54.0;
const CR80_ASPECT = CR80_W_MM / CR80_H_MM; // ~1.5852
const DPI = 300;
const MM_PER_INCH = 25.4;
const CR80_W_PX = Math.round((CR80_W_MM / MM_PER_INCH) * DPI); // 1011 px
const CR80_H_PX = Math.round((CR80_H_MM / MM_PER_INCH) * DPI); // 638 px

const SUPPORTED_IMAGE_EXT = /\.(jpe?g|jfif|png|webp|avif|gif|bmp|heic|heif)$/i;

const CARD_PRESETS: {
  id: CardPresetId;
  label: string;
  sub: string;
  front: Omit<CropBox, 'rotation'>;
  back: Omit<CropBox, 'rotation'>;
}[] = [
  {
    id: 'bd-nid',
    label: 'BD NID / Smart Card',
    sub: 'Online PDF or Scan',
    front: { pageNumber: 1, xPct: 7, yPct: 12, wPct: 41, hPct: 18.3 },
    back: { pageNumber: 1, xPct: 52, yPct: 12, wPct: 41, hPct: 18.3 },
  },
  {
    id: 'in-eaadhaar',
    label: 'India e-Aadhaar PDF',
    sub: 'Bottom A4 Cutout',
    front: { pageNumber: 1, xPct: 6.5, yPct: 69.5, wPct: 41.5, hPct: 18.5 },
    back: { pageNumber: 1, xPct: 52, yPct: 69.5, wPct: 41.5, hPct: 18.5 },
  },
  {
    id: 'in-epic',
    label: 'Voter ID / PAN / Ayushman',
    sub: 'Stacked Front & Back',
    front: { pageNumber: 1, xPct: 24, yPct: 14, wPct: 52, hPct: 23.2 },
    back: { pageNumber: 1, xPct: 24, yPct: 44, wPct: 52, hPct: 23.2 },
  },
  {
    id: 'custom',
    label: 'Custom ID / License',
    sub: 'Free Placement',
    front: { pageNumber: 1, xPct: 10, yPct: 15, wPct: 42, hPct: 18.8 },
    back: { pageNumber: 1, xPct: 10, yPct: 42, wPct: 42, hPct: 18.8 },
  },
];

function mmToPx(mm: number): number {
  return Math.round((mm / MM_PER_INCH) * DPI);
}

function mmToPt(mm: number): number {
  return (mm / MM_PER_INCH) * 72;
}

function triggerDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function clampBoxToAspect(box: CropBox, pageAspect: number, lockRatio: boolean): CropBox {
  let w = Math.max(8, Math.min(96, box.wPct));
  let h = lockRatio ? (w * pageAspect) / CR80_ASPECT : Math.max(6, Math.min(96, box.hPct));

  if (h > 96) {
    h = 96;
    if (lockRatio) w = Math.max(8, Math.min(96, (h * CR80_ASPECT) / Math.max(0.1, pageAspect)));
  }

  const x = Math.max(0, Math.min(100 - w, box.xPct));
  const y = Math.max(0, Math.min(100 - h, box.yPct));
  return { ...box, xPct: x, yPct: y, wPct: w, hPct: h };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export default function IdCardCutterTool() {
  const [presetId, setPresetId] = useState<CardPresetId>('bd-nid');
  const [sourceKind, setSourceKind] = useState<'pdf' | 'image' | null>(null);
  const [sourceName, setSourceName] = useState<string>('');
  const [pageCount, setPageCount] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageAspect, setPageAspect] = useState<number>(0.707);

  // Password prompt for encrypted PDFs (e-Aadhaar, NID, etc.)
  const [lockedPdfBytes, setLockedPdfBytes] = useState<ArrayBuffer | null>(null);
  const [pdfPassword, setPdfPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);

  // Front & Back Crop Regions
  const [frontBox, setFrontBox] = useState<CropBox>({
    ...CARD_PRESETS[0].front,
    rotation: 0,
  });
  const [backBox, setBackBox] = useState<CropBox>({
    ...CARD_PRESETS[0].back,
    rotation: 0,
  });
  const [includeBack, setIncludeBack] = useState<boolean>(true);
  const [lockAspect, setLockAspect] = useState<boolean>(true);
  const [activeSide, setActiveSide] = useState<'front' | 'back'>('front');

  // Output styling
  const [cutGuide, setCutGuide] = useState<CutGuideStyle>('dashed');
  const [roundedCorners, setRoundedCorners] = useState<boolean>(false);

  // Live cropped card previews
  const [frontPreviewUrl, setFrontPreviewUrl] = useState<string>('');
  const [backPreviewUrl, setBackPreviewUrl] = useState<string>('');

  // Status & UI
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isRenderingPage, setIsRenderingPage] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportLabel, setExportLabel] = useState<string>('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isGlobalDragging, setIsGlobalDragging] = useState<boolean>(false);
  const [showPrivacyVerify, setShowPrivacyVerify] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  const pdfDocRef = useRef<PdfDocProxyLike | null>(null);
  const sourceImageRef = useRef<HTMLImageElement | null>(null);
  const sourceImgUrlRef = useRef<string>('');
  const frontUrlRef = useRef<string>('');
  const backUrlRef = useRef<string>('');
  const dragDepthRef = useRef<number>(0);

  const dragOpRef = useRef<{
    side: 'front' | 'back';
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    orig: CropBox;
  } | null>(null);

  const handleFileRef = useRef<(file: File) => void>(() => {});

  useEffect(() => {
    return () => {
      void pdfDocRef.current?.destroy?.();
      pdfDocRef.current = null;
      if (sourceImgUrlRef.current) URL.revokeObjectURL(sourceImgUrlRef.current);
      if (frontUrlRef.current) URL.revokeObjectURL(frontUrlRef.current);
      if (backUrlRef.current) URL.revokeObjectURL(backUrlRef.current);
    };
  }, []);

  const applyPreset = (id: CardPresetId, aspect = pageAspect) => {
    setPresetId(id);
    const p = CARD_PRESETS.find((x) => x.id === id) ?? CARD_PRESETS[0];
    setFrontBox(clampBoxToAspect({ ...p.front, rotation: 0 }, aspect, lockAspect));
    setBackBox(clampBoxToAspect({ ...p.back, rotation: 0 }, aspect, lockAspect));
    setStatusMsg(null);
  };

  /** Renders the currently visible page or image onto the main stage canvas */
  const renderStageCanvas = useCallback(async () => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !sourceKind) return;

    setIsRenderingPage(true);
    try {
      if (sourceKind === 'pdf' && pdfDocRef.current) {
        const page = await pdfDocRef.current.getPage(currentPage);
        const baseVp = page.getViewport({ scale: 1 });
        const scale = Math.min(2.2, Math.max(1.2, 920 / Math.max(baseVp.width, 1)));
        const vp = page.getViewport({ scale });

        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        const aspect = vp.width / Math.max(1, vp.height);
        setPageAspect(aspect);

        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
        }
        page.cleanup?.();
      } else if (sourceKind === 'image' && sourceImageRef.current) {
        const img = sourceImageRef.current;
        const maxW = 1200;
        const scale = Math.min(1, maxW / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        setPageAspect(canvas.width / Math.max(1, canvas.height));

        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        }
      }
    } catch {
      setErrorMsg('Failed to render document preview.');
    } finally {
      setIsRenderingPage(false);
    }
  }, [sourceKind, currentPage]);

  useEffect(() => {
    if (sourceKind && pageCount > 0) {
      void renderStageCanvas();
    }
  }, [sourceKind, pageCount, currentPage, renderStageCanvas]);

  /** Helper: renders a high-res source canvas for a specific page (300 DPI safe) */
  const renderHighResSourcePage = useCallback(
    async (pageNumber: number, targetDpi: number): Promise<HTMLCanvasElement> => {
      if (sourceKind === 'pdf' && pdfDocRef.current) {
        const safePage = Math.max(1, Math.min(pdfDocRef.current.numPages, pageNumber));
        const page = await pdfDocRef.current.getPage(safePage);
        const vp1x = page.getViewport({ scale: 1 });
        let scale = targetDpi / 72;
        const estPixels = vp1x.width * scale * vp1x.height * scale;
        if (estPixels > MAX_SAFE_CANVAS_PIXELS) {
          scale = Math.sqrt(MAX_SAFE_CANVAS_PIXELS / Math.max(1, vp1x.width * vp1x.height));
        }

        const vp = page.getViewport({ scale });
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(vp.width));
        c.height = Math.max(1, Math.round(vp.height));
        const ctx = c.getContext('2d');
        if (!ctx) throw new Error('Canvas unavailable.');

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        page.cleanup?.();
        return c;
      }

      if (sourceKind === 'image' && sourceImageRef.current) {
        const img = sourceImageRef.current;
        const c = document.createElement('canvas');
        c.width = img.naturalWidth || img.width;
        c.height = img.naturalHeight || img.height;
        const ctx = c.getContext('2d');
        if (!ctx) throw new Error('Canvas unavailable.');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        return c;
      }

      throw new Error('No document loaded.');
    },
    [sourceKind]
  );

  /** Crops a CropBox out of a rendered source canvas into exact CR80 dimensions */
  const cropCardFromSource = (
    srcCanvas: HTMLCanvasElement,
    box: CropBox,
    outW: number,
    outH: number,
    applyRadius: boolean
  ): HTMLCanvasElement => {
    const sx = Math.max(0, Math.round((box.xPct / 100) * srcCanvas.width));
    const sy = Math.max(0, Math.round((box.yPct / 100) * srcCanvas.height));
    const sw = Math.max(1, Math.min(srcCanvas.width - sx, Math.round((box.wPct / 100) * srcCanvas.width)));
    const sh = Math.max(1, Math.min(srcCanvas.height - sy, Math.round((box.hPct / 100) * srcCanvas.height)));

    const out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    const ctx = out.getContext('2d');
    if (!ctx) return out;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    ctx.save();
    if (applyRadius) {
      // Standard CR80 corner radius = 3.18 mm (~37 px @ 300 DPI)
      const rad = Math.round((3.18 / CR80_W_MM) * outW);
      drawRoundedRectPath(ctx, 0, 0, outW, outH, rad);
      ctx.clip();
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, outW, outH);
    }

    ctx.translate(outW / 2, outH / 2);
    ctx.rotate((box.rotation * Math.PI) / 180);

    if (box.rotation === 90 || box.rotation === 270) {
      ctx.drawImage(srcCanvas, sx, sy, sw, sh, -outH / 2, -outW / 2, outH, outW);
    } else {
      ctx.drawImage(srcCanvas, sx, sy, sw, sh, -outW / 2, -outH / 2, outW, outH);
    }
    ctx.restore();
    return out;
  };

  // Debounced live cropped Front & Back card thumbnail preview
  useEffect(() => {
    if (!sourceKind || pageCount === 0) return;

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const pageCache = new Map<number, HTMLCanvasElement>();
      try {
        const getPageCanvas = async (pNum: number) => {
          let c = pageCache.get(pNum);
          if (!c) {
            c = await renderHighResSourcePage(pNum, 144);
            pageCache.set(pNum, c);
          }
          return c;
        };

        const fSrc = await getPageCanvas(frontBox.pageNumber);
        const fCard = cropCardFromSource(fSrc, frontBox, 440, 278, roundedCorners);
        const fBlob = await new Promise<Blob | null>((res) =>
          fCard.toBlob(res, roundedCorners ? 'image/png' : 'image/jpeg', 0.88)
        );
        fCard.width = 0;
        fCard.height = 0;

        let bBlob: Blob | null = null;
        if (includeBack) {
          const bSrc = await getPageCanvas(backBox.pageNumber);
          const bCard = cropCardFromSource(bSrc, backBox, 440, 278, roundedCorners);
          bBlob = await new Promise<Blob | null>((res) =>
            bCard.toBlob(res, roundedCorners ? 'image/png' : 'image/jpeg', 0.88)
          );
          bCard.width = 0;
          bCard.height = 0;
        }

        if (cancelled) return;

        if (fBlob) {
          const nextF = URL.createObjectURL(fBlob);
          if (frontUrlRef.current) URL.revokeObjectURL(frontUrlRef.current);
          frontUrlRef.current = nextF;
          setFrontPreviewUrl(nextF);
        }

        if (bBlob) {
          const nextB = URL.createObjectURL(bBlob);
          if (backUrlRef.current) URL.revokeObjectURL(backUrlRef.current);
          backUrlRef.current = nextB;
          setBackPreviewUrl(nextB);
        } else {
          if (backUrlRef.current) {
            URL.revokeObjectURL(backUrlRef.current);
            backUrlRef.current = '';
          }
          setBackPreviewUrl('');
        }
      } catch {
        // Ignore transient preview errors while dragging
      } finally {
        pageCache.forEach((c) => {
          c.width = 0;
          c.height = 0;
        });
      }
    }, 140);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sourceKind, pageCount, frontBox, backBox, includeBack, roundedCorners, renderHighResSourcePage]);

  const openPdfBytes = async (bytes: ArrayBuffer, fileName: string, password?: string) => {
    setIsLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const pdfjs = await getPdfJs();
      const loadingTask = pdfjs.getDocument({
        data: new Uint8Array(bytes.slice(0)),
        ...(password ? { password } : {}),
      });
      const proxy = (await loadingTask.promise) as unknown as PdfDocProxyLike;
      if (!proxy || proxy.numPages < 1) {
        throw new Error('This PDF contains no readable pages.');
      }

      if (pdfDocRef.current) {
        await pdfDocRef.current.destroy();
      }
      pdfDocRef.current = proxy;
      sourceImageRef.current = null;
      setLockedPdfBytes(null);
      setPdfPassword('');

      const firstPage = await proxy.getPage(1);
      const vp1 = firstPage.getViewport({ scale: 1 });
      const aspect = vp1.width / Math.max(1, vp1.height);
      firstPage.cleanup?.();

      setSourceKind('pdf');
      setSourceName(fileName);
      setPageCount(proxy.numPages);
      setCurrentPage(1);
      setPageAspect(aspect);

      const preset = CARD_PRESETS.find((x) => x.id === presetId) ?? CARD_PRESETS[0];
      setFrontBox(clampBoxToAspect({ ...preset.front, rotation: 0 }, aspect, lockAspect));
      setBackBox(
        clampBoxToAspect(
          {
            ...preset.back,
            pageNumber: proxy.numPages === 2 && presetId === 'custom' ? 2 : 1,
            rotation: 0,
          },
          aspect,
          lockAspect
        )
      );
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (name === 'PasswordException' || msg.includes('password') || msg.includes('encrypt')) {
        setLockedPdfBytes(bytes);
        setSourceName(fileName);
        if (password) {
          setErrorMsg('Incorrect password (case-sensitive). Try again.');
        } else {
          setErrorMsg(null);
        }
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Could not open this PDF.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleLoadFile = async (file: File) => {
    setErrorMsg(null);
    setStatusMsg(null);
    setLockedPdfBytes(null);

    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    const isImg = file.type.startsWith('image/') || SUPPORTED_IMAGE_EXT.test(file.name);

    if (!isPdf && !isImg) {
      setErrorMsg('Upload a PDF (NID, e-Aadhaar, Voter ID) or an image (JPG, PNG, WEBP, HEIC).');
      return;
    }

    if (isPdf) {
      const sigErr = await validatePdfMagicBytes(file);
      if (sigErr) {
        setErrorMsg(sigErr);
        return;
      }
      const bytes = await file.arrayBuffer();
      await openPdfBytes(bytes, file.name);
      return;
    }

    // Image input flow
    setIsLoading(true);
    let url = '';
    try {
      const normalized = await normalizeImageBlob(file);
      url = URL.createObjectURL(normalized);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode image.'));
        el.src = url;
      });

      if (pdfDocRef.current) {
        await pdfDocRef.current.destroy();
        pdfDocRef.current = null;
      }
      if (sourceImgUrlRef.current) URL.revokeObjectURL(sourceImgUrlRef.current);
      sourceImgUrlRef.current = url;
      sourceImageRef.current = img;

      const aspect = (img.naturalWidth || 1) / Math.max(1, img.naturalHeight || 1);
      setSourceKind('image');
      setSourceName(file.name || 'id-card.jpg');
      setPageCount(1);
      setCurrentPage(1);
      setPageAspect(aspect);

      const preset = CARD_PRESETS.find((x) => x.id === presetId) ?? CARD_PRESETS[0];
      setFrontBox(clampBoxToAspect({ ...preset.front, pageNumber: 1, rotation: 0 }, aspect, lockAspect));
      setBackBox(clampBoxToAspect({ ...preset.back, pageNumber: 1, rotation: 0 }, aspect, lockAspect));
    } catch {
      if (url) URL.revokeObjectURL(url);
      setErrorMsg('Could not read this image file.');
    } finally {
      setIsLoading(false);
    }
  };

  handleFileRef.current = (f) => {
    void handleLoadFile(f);
  };

  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      Boolean(e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files'));

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setIsGlobalDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setIsGlobalDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsGlobalDragging(false);
      const f = e.dataTransfer?.files?.[0];
      if (f) handleFileRef.current(f);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  // Drag & Resize Crop Box Handlers
  const startBoxDrag = (
    side: 'front' | 'back',
    mode: 'move' | 'resize',
    e: React.PointerEvent
  ) => {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setActiveSide(side);
    const orig = side === 'front' ? frontBox : backBox;
    dragOpRef.current = {
      side,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      orig: { ...orig },
    };
  };

  const onBoxPointerMove = (e: React.PointerEvent) => {
    const op = dragOpRef.current;
    const stage = stageRef.current;
    if (!op || !stage) return;

    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dxPct = ((e.clientX - op.startX) / rect.width) * 100;
    const dyPct = ((e.clientY - op.startY) / rect.height) * 100;

    let next: CropBox;
    if (op.mode === 'move') {
      next = {
        ...op.orig,
        xPct: Math.max(0, Math.min(100 - op.orig.wPct, op.orig.xPct + dxPct)),
        yPct: Math.max(0, Math.min(100 - op.orig.hPct, op.orig.yPct + dyPct)),
      };
    } else {
      const nextW = Math.max(8, Math.min(100 - op.orig.xPct, op.orig.wPct + dxPct));
      const nextH = lockAspect
        ? (nextW * pageAspect) / CR80_ASPECT
        : Math.max(6, Math.min(100 - op.orig.yPct, op.orig.hPct + dyPct));
      next = clampBoxToAspect(
        { ...op.orig, wPct: nextW, hPct: nextH },
        pageAspect,
        lockAspect
      );
    }

    if (op.side === 'front') setFrontBox(next);
    else setBackBox(next);
  };

  const endBoxDrag = (e: React.PointerEvent) => {
    dragOpRef.current = null;
    if ((e.currentTarget as HTMLElement).hasPointerCapture?.(e.pointerId)) {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    }
  };

  /** Full 300 DPI Export (A4 Print PDF, 4×6 Photo Lab JPG, or CR80 PVC PNG ZIP) */
  const handleExport = async (kind: SheetOutput) => {
    if (!sourceKind) return;

    setIsExporting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setExportLabel('Rendering 300 DPI CR80 cutouts...');

    const pageCache = new Map<number, HTMLCanvasElement>();
    let frontCanvas: HTMLCanvasElement | null = null;
    let backCanvas: HTMLCanvasElement | null = null;
    let sheetCanvas: HTMLCanvasElement | null = null;

    try {
      const getPage300 = async (pNum: number) => {
        let c = pageCache.get(pNum);
        if (!c) {
          c = await renderHighResSourcePage(pNum, DPI);
          pageCache.set(pNum, c);
        }
        return c;
      };

      const fSrc = await getPage300(frontBox.pageNumber);
      frontCanvas = cropCardFromSource(fSrc, frontBox, CR80_W_PX, CR80_H_PX, roundedCorners);

      if (includeBack) {
        const bSrc = await getPage300(backBox.pageNumber);
        backCanvas = cropCardFromSource(bSrc, backBox, CR80_W_PX, CR80_H_PX, roundedCorners);
      }

      const base = sourceName.replace(/\.[^/.]+$/, '') || 'id_card';

      if (kind === 'pvc-zip') {
        setExportLabel('Packaging 300 DPI CR80 PNGs...');
        const fBlob = await new Promise<Blob | null>((res) => frontCanvas!.toBlob(res, 'image/png'));
        if (!fBlob) throw new Error('Failed to encode front card.');

        if (!backCanvas) {
          triggerDownload(fBlob, `${base}_front_cr80_300dpi.png`);
          setStatusMsg(`Saved CR80 Front PNG (1011×638 px @ 300 DPI · ${formatFileSize(fBlob.size)})`);
          return;
        }

        const bBlob = await new Promise<Blob | null>((res) => backCanvas!.toBlob(res, 'image/png'));
        if (!bBlob) throw new Error('Failed to encode back card.');

        const { default: JSZip } = await import('jszip');
        const zip = new JSZip();
        zip.file(`${base}_front_cr80_300dpi.png`, fBlob);
        zip.file(`${base}_back_cr80_300dpi.png`, bBlob);
        const zipBlob = await zip.generateAsync({ type: 'blob' });
        triggerDownload(zipBlob, `${base}_cr80_pvc_300dpi.zip`);
        setStatusMsg(
          `Saved "${base}_cr80_pvc_300dpi.zip" (Front & Back · 85.6×54 mm @ 300 DPI · ${formatFileSize(zipBlob.size)})`
        );
        return;
      }

      // Build Printable Sheet (A4 or 4×6 inch at exact 300 DPI mm accuracy)
      const isA4 = kind === 'a4-pdf';
      const sheetWmm = isA4 ? 210 : 101.6; // A4 portrait or 4×6 portrait
      const sheetHmm = isA4 ? 297 : 152.4;
      const sheetWpx = mmToPx(sheetWmm);
      const sheetHpx = mmToPx(sheetHmm);

      sheetCanvas = document.createElement('canvas');
      sheetCanvas.width = sheetWpx;
      sheetCanvas.height = sheetHpx;
      const sCtx = sheetCanvas.getContext('2d');
      if (!sCtx) throw new Error('Canvas unavailable.');

      sCtx.fillStyle = '#ffffff';
      sCtx.fillRect(0, 0, sheetWpx, sheetHpx);
      sCtx.imageSmoothingEnabled = true;
      sCtx.imageSmoothingQuality = 'high';

      const cards = backCanvas ? [frontCanvas, backCanvas] : [frontCanvas];
      const gapPx = mmToPx(isA4 ? 10 : 8);

      // A4: place side-by-side cleanly near top (saves paper & matches studio/print shop standard)
      // 4×6: stack vertically centered (fits 2 exact 85.6×54mm cards cleanly inside 101.6×152.4mm)
      const positions: { x: number; y: number }[] = [];
      if (isA4 && cards.length === 2) {
        const totalW = CR80_W_PX * 2 + gapPx;
        const startX = Math.round((sheetWpx - totalW) / 2);
        const startY = mmToPx(22);
        positions.push({ x: startX, y: startY });
        positions.push({ x: startX + CR80_W_PX + gapPx, y: startY });
      } else {
        const totalH = cards.length * CR80_H_PX + Math.max(0, cards.length - 1) * gapPx;
        const startX = Math.round((sheetWpx - CR80_W_PX) / 2);
        const startY = isA4 ? mmToPx(22) : Math.round((sheetHpx - totalH) / 2);
        cards.forEach((_, idx) => {
          positions.push({ x: startX, y: startY + idx * (CR80_H_PX + gapPx) });
        });
      }

      cards.forEach((card, idx) => {
        const pos = positions[idx];
        sCtx.drawImage(card, pos.x, pos.y, CR80_W_PX, CR80_H_PX);

        if (cutGuide !== 'none') {
          sCtx.save();
          sCtx.strokeStyle = cutGuide === 'dashed' ? '#71717a' : '#a1a1aa';
          sCtx.lineWidth = 2;
          if (cutGuide === 'dashed') sCtx.setLineDash([12, 8]);
          if (roundedCorners) {
            drawRoundedRectPath(
              sCtx,
              pos.x,
              pos.y,
              CR80_W_PX,
              CR80_H_PX,
              Math.round((3.18 / CR80_W_MM) * CR80_W_PX)
            );
            sCtx.stroke();
          } else {
            sCtx.strokeRect(pos.x, pos.y, CR80_W_PX, CR80_H_PX);
          }
          sCtx.restore();
        }
      });

      if (kind === '4x6-jpg') {
        setExportLabel('Encoding 4×6" 300 DPI JPG...');
        const jpgBlob = await new Promise<Blob | null>((res) =>
          sheetCanvas!.toBlob(res, 'image/jpeg', 0.96)
        );
        if (!jpgBlob) throw new Error('Failed to encode 4×6 JPG.');
        triggerDownload(jpgBlob, `${base}_cr80_4x6_300dpi.jpg`);
        setStatusMsg(
          `Saved "${base}_cr80_4x6_300dpi.jpg" (4×6" 300 DPI print sheet · ${formatFileSize(jpgBlob.size)})`
        );
      } else {
        setExportLabel('Building 100% scale A4 PDF...');
        const jpgBlob = await new Promise<Blob | null>((res) =>
          sheetCanvas!.toBlob(res, 'image/jpeg', 0.96)
        );
        if (!jpgBlob) throw new Error('Failed to encode A4 sheet.');

        const { PDFDocument } = await import('pdf-lib');
        const pdfDoc = await PDFDocument.create();
        const embedded = await pdfDoc.embedJpg(await jpgBlob.arrayBuffer());
        const pageWpt = mmToPt(sheetWmm);
        const pageHpt = mmToPt(sheetHmm);
        const page = pdfDoc.addPage([pageWpt, pageHpt]);
        page.drawImage(embedded, { x: 0, y: 0, width: pageWpt, height: pageHpt });

        const pdfBytes = await pdfDoc.save({ useObjectStreams: true });
        const pdfBlob = new Blob([pdfBytes.slice().buffer], { type: 'application/pdf' });
        triggerDownload(pdfBlob, `${base}_cr80_a4_print.pdf`);
        setStatusMsg(
          `Saved "${base}_cr80_a4_print.pdf" (Exact 85.6×54 mm on A4 — print at 100% scale · ${formatFileSize(pdfBlob.size)})`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed. Please try again.');
    } finally {
      pageCache.forEach((c) => {
        c.width = 0;
        c.height = 0;
      });
      if (frontCanvas) {
        frontCanvas.width = 0;
        frontCanvas.height = 0;
      }
      if (backCanvas) {
        backCanvas.width = 0;
        backCanvas.height = 0;
      }
      if (sheetCanvas) {
        sheetCanvas.width = 0;
        sheetCanvas.height = 0;
      }
      setIsExporting(false);
      setExportLabel('');
    }
  };

  const resetAll = () => {
    void pdfDocRef.current?.destroy?.();
    pdfDocRef.current = null;
    sourceImageRef.current = null;
    if (sourceImgUrlRef.current) {
      URL.revokeObjectURL(sourceImgUrlRef.current);
      sourceImgUrlRef.current = '';
    }
    setSourceKind(null);
    setSourceName('');
    setPageCount(0);
    setCurrentPage(1);
    setLockedPdfBytes(null);
    setPdfPassword('');
    setFrontPreviewUrl('');
    setBackPreviewUrl('');
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const showFrontOnCurrentPage = frontBox.pageNumber === currentPage;
  const showBackOnCurrentPage = includeBack && backBox.pageNumber === currentPage;

  return (
    <div className="space-y-5 animate-fade-up">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf,image/*,.heic,.heif,.avif,.jfif"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            void handleLoadFile(f);
            e.target.value = '';
          }
        }}
      />

      {isGlobalDragging && (
        <div className="fixed inset-0 z-50 bg-zinc-950/65 backdrop-blur-md flex items-center justify-center p-6 pointer-events-none animate-scale-in">
          <div className="max-w-md w-full rounded-3xl border border-blue-400/50 bg-white/95 dark:bg-zinc-900/95 p-10 text-center shadow-2xl">
            <div className="w-16 h-16 rounded-2xl bg-blue-600 text-white flex items-center justify-center mx-auto mb-5 shadow-lg">
              <Upload className="w-7 h-7" aria-hidden="true" />
            </div>
            <p className="text-xl font-bold text-zinc-950 dark:text-white">
              Release to Cut CR80 PVC ID Card
            </p>
          </div>
        </div>
      )}

      {/* Template Presets */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {CARD_PRESETS.map((p) => {
          const active = presetId === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              className={`px-3.5 py-3 rounded-2xl border text-left transition cursor-pointer ${
                active
                  ? 'border-blue-600 bg-blue-600/8 dark:bg-blue-500/15 ring-1 ring-blue-600/30'
                  : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 hover:border-zinc-300 dark:hover:border-zinc-700'
              }`}
            >
              <div
                className={`text-xs font-bold ${
                  active ? 'text-blue-600 dark:text-blue-400' : 'text-zinc-900 dark:text-zinc-100'
                }`}
              >
                {p.label}
              </div>
              <div className="text-[11px] text-zinc-500 mt-0.5">{p.sub}</div>
            </button>
          );
        })}
      </div>

      {/* Password Unlock Prompt for Encrypted e-Aadhaar / NID PDFs */}
      {lockedPdfBytes && (
        <div className="studio-card rounded-3xl p-6 max-w-xl mx-auto space-y-4 border-2 border-blue-500/40 animate-scale-in">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-600/10 text-blue-600 flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-zinc-950 dark:text-zinc-100">
                Password-Protected PDF Detected
              </h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                Enter the password for <strong>{sourceName}</strong> to unlock &amp; crop it 100% locally in your browser (e.g. e-Aadhaar: first 4 letters of name in CAPS + Birth Year).
              </p>
            </div>
          </div>

          <div className="flex gap-2">
            <div className="relative flex-1">
              <KeyRound className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={pdfPassword}
                onChange={(e) => setPdfPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && pdfPassword) {
                    e.preventDefault();
                    void openPdfBytes(lockedPdfBytes, sourceName, pdfPassword);
                  }
                }}
                placeholder="Enter PDF password..."
                autoFocus
                className="w-full bg-zinc-50 border border-zinc-300 rounded-xl pl-9 pr-10 py-2.5 text-sm font-medium"
              />
              <button
                type="button"
                aria-label="Toggle password"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-zinc-500 cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            <button
              type="button"
              disabled={!pdfPassword || isLoading}
              onClick={() => void openPdfBytes(lockedPdfBytes, sourceName, pdfPassword)}
              className="btn-studio-accent px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer shrink-0"
            >
              {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Unlock className="w-4 h-4" />}
              <span>Unlock</span>
            </button>
          </div>

          <button
            type="button"
            onClick={resetAll}
            className="text-xs font-semibold text-zinc-500 hover:text-zinc-900 cursor-pointer"
          >
            ← Choose a different file
          </button>
        </div>
      )}

      {/* Main Card Container */}
      {!lockedPdfBytes && (
        <div className="studio-card rounded-3xl overflow-hidden">
          {!sourceKind ? (
            <div className="p-6 sm:p-10">
              <div
                role="button"
                tabIndex={0}
                aria-label="Select ID Card PDF or image"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onClick={() => fileInputRef.current?.click()}
                className="group min-h-[310px] sm:min-h-[350px] flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-300 hover:border-blue-500/70 bg-zinc-50/60 hover:bg-blue-50/20 dark:hover:bg-blue-950/15 p-8 text-center cursor-pointer transition-all"
              >
                {isLoading ? (
                  <div className="flex flex-col items-center gap-3">
                    <Loader2 className="w-8 h-8 animate-spin text-blue-600" aria-hidden="true" />
                    <p className="text-sm font-semibold text-zinc-700">Opening document locally...</p>
                  </div>
                ) : (
                  <>
                    <div className="w-16 h-16 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 shadow-sm flex items-center justify-center mb-6 group-hover:-translate-y-1 transition-transform">
                      <CreditCard className="w-7 h-7 text-zinc-900 dark:text-white group-hover:text-blue-600 transition-colors" aria-hidden="true" />
                    </div>
                    <span className="btn-studio-accent inline-flex items-center gap-2 px-7 py-3.5 rounded-2xl font-semibold text-sm sm:text-[15px]">
                      Select ID Card PDF or Image
                    </span>
                    <p className="text-xs sm:text-sm text-zinc-500 mt-4">
                      Drop NID, e-Aadhaar (password-protected supported), Voter ID, or PAN PDFs anywhere
                    </p>
                    <p className="text-[11px] font-medium text-zinc-400 mt-3 uppercase tracking-wide">
                      ISO CR80 (85.6 × 54 mm) · 300 DPI (1011×638 px) · A4 / 4×6 / PVC PNG · 0 Bytes Uploaded
                    </p>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="grid lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-zinc-200/80">
              {/* Left: Interactive Document Stage with Front & Back Crop Boxes */}
              <div className="lg:col-span-7 bg-zinc-950 p-4 sm:p-6 flex flex-col justify-between gap-4 select-none">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                  <span className="truncate font-semibold max-w-[220px]">{sourceName}</span>

                  <div className="flex items-center gap-1.5">
                    {pageCount > 1 && (
                      <>
                        <button
                          type="button"
                          disabled={currentPage <= 1 || isRenderingPage}
                          onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                          aria-label="Previous page"
                          className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-30 text-white cursor-pointer"
                        >
                          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                        </button>
                        <span className="px-2 font-semibold text-zinc-200 tabular-nums">
                          Page {currentPage} / {pageCount}
                        </span>
                        <button
                          type="button"
                          disabled={currentPage >= pageCount || isRenderingPage}
                          onClick={() => setCurrentPage((p) => Math.min(pageCount, p + 1))}
                          aria-label="Next page"
                          className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-30 text-white cursor-pointer"
                        >
                          <ChevronRight className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={resetAll}
                      aria-label="Close document"
                      className="p-1.5 ml-1 rounded-lg bg-white/10 hover:bg-red-500/80 text-white cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="flex-1 flex flex-col items-center justify-center gap-2.5 min-h-[360px]">
                  <p className="text-[11px] text-zinc-400 inline-flex items-center gap-1.5 text-center">
                    <Move className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />
                    <span>
                      Drag <strong className="text-blue-400">Front</strong> &amp;{' '}
                      <strong className="text-emerald-400">Back</strong> boxes over the ID card · Pull corner dot to resize
                    </span>
                  </p>

                  <div
                    ref={stageRef}
                    className="relative inline-block max-w-full leading-none shadow-2xl rounded-lg overflow-hidden bg-white"
                  >
                    <canvas
                      ref={previewCanvasRef}
                      className="block max-h-[62vh] max-w-full w-auto h-auto pointer-events-none"
                    />

                    {isRenderingPage && (
                      <div className="absolute inset-0 bg-zinc-950/35 flex items-center justify-center">
                        <Loader2 className="w-7 h-7 animate-spin text-white" aria-hidden="true" />
                      </div>
                    )}

                    {/* FRONT Crop Box (Blue) */}
                    {showFrontOnCurrentPage && (
                      <div
                        onPointerDown={(e) => startBoxDrag('front', 'move', e)}
                        onPointerMove={onBoxPointerMove}
                        onPointerUp={endBoxDrag}
                        onPointerCancel={endBoxDrag}
                        style={{
                          left: `${frontBox.xPct}%`,
                          top: `${frontBox.yPct}%`,
                          width: `${frontBox.wPct}%`,
                          height: `${frontBox.hPct}%`,
                        }}
                        className={`absolute cursor-move touch-none border-2 border-blue-500 bg-blue-500/12 ${
                          activeSide === 'front' ? 'z-20 ring-2 ring-blue-400/60' : 'z-10'
                        }`}
                      >
                        <span className="pointer-events-none absolute -top-5 left-0 px-1.5 py-0.5 rounded bg-blue-600 text-white text-[10px] font-bold uppercase tracking-wide shadow">
                          Front
                        </span>
                        <div
                          title="Resize Front crop"
                          onPointerDown={(e) => startBoxDrag('front', 'resize', e)}
                          onPointerMove={onBoxPointerMove}
                          onPointerUp={endBoxDrag}
                          onPointerCancel={endBoxDrag}
                          className="absolute -bottom-2.5 -right-2.5 w-5 h-5 rounded-full bg-blue-600 border-2 border-white shadow-md cursor-nwse-resize touch-none"
                        />
                      </div>
                    )}

                    {/* BACK Crop Box (Emerald) */}
                    {showBackOnCurrentPage && (
                      <div
                        onPointerDown={(e) => startBoxDrag('back', 'move', e)}
                        onPointerMove={onBoxPointerMove}
                        onPointerUp={endBoxDrag}
                        onPointerCancel={endBoxDrag}
                        style={{
                          left: `${backBox.xPct}%`,
                          top: `${backBox.yPct}%`,
                          width: `${backBox.wPct}%`,
                          height: `${backBox.hPct}%`,
                        }}
                        className={`absolute cursor-move touch-none border-2 border-emerald-500 bg-emerald-500/12 ${
                          activeSide === 'back' ? 'z-20 ring-2 ring-emerald-400/60' : 'z-10'
                        }`}
                      >
                        <span className="pointer-events-none absolute -top-5 left-0 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold uppercase tracking-wide shadow">
                          Back
                        </span>
                        <div
                          title="Resize Back crop"
                          onPointerDown={(e) => startBoxDrag('back', 'resize', e)}
                          onPointerMove={onBoxPointerMove}
                          onPointerUp={endBoxDrag}
                          onPointerCancel={endBoxDrag}
                          className="absolute -bottom-2.5 -right-2.5 w-5 h-5 rounded-full bg-emerald-600 border-2 border-white shadow-md cursor-nwse-resize touch-none"
                        />
                      </div>
                    )}
                  </div>

                  {/* Multi-page assignment helpers */}
                  {pageCount > 1 && (
                    <div className="flex flex-wrap items-center justify-center gap-2 text-[11px]">
                      {!showFrontOnCurrentPage && (
                        <button
                          type="button"
                          onClick={() => setFrontBox((b) => ({ ...b, pageNumber: currentPage }))}
                          className="px-2.5 py-1 rounded-lg bg-blue-600 text-white font-semibold cursor-pointer"
                        >
                          Move Front Box to Page {currentPage}
                        </button>
                      )}
                      {includeBack && !showBackOnCurrentPage && (
                        <button
                          type="button"
                          onClick={() => setBackBox((b) => ({ ...b, pageNumber: currentPage }))}
                          className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold cursor-pointer"
                        >
                          Move Back Box to Page {currentPage}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Right: Live CR80 Card Previews, Controls & Print Exports */}
              <div className="lg:col-span-5 p-5 sm:p-6 bg-white flex flex-col justify-between gap-5">
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                      Live CR80 Cutout (85.6 × 54 mm)
                    </span>
                    <span className="text-[11px] font-mono font-semibold text-blue-600">
                      1011×638 px · 300 DPI
                    </span>
                  </div>

                  {/* Live Cropped Front & Back Cards */}
                  <div className={`grid gap-3 ${includeBack ? 'grid-cols-2' : 'grid-cols-1'}`}>
                    <div className="rounded-2xl border border-blue-200/90 bg-zinc-50 p-2.5 space-y-2">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-bold text-blue-700">Front (Pg {frontBox.pageNumber})</span>
                        <button
                          type="button"
                          onClick={() =>
                            setFrontBox((b) => ({
                              ...b,
                              rotation: (((b.rotation + 90) % 360) as 0 | 90 | 180 | 270),
                            }))
                          }
                          title="Rotate Front 90°"
                          className="inline-flex items-center gap-0.5 text-zinc-500 hover:text-blue-600 font-semibold cursor-pointer"
                        >
                          <RotateCw className="w-3 h-3" aria-hidden="true" />
                          <span>90°</span>
                        </button>
                      </div>
                      <div className="aspect-[85.6/54] rounded-lg bg-white border border-zinc-200 overflow-hidden flex items-center justify-center">
                        {frontPreviewUrl ? (
                          <img
                            src={frontPreviewUrl}
                            alt="Cropped CR80 Front"
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <Loader2 className="w-4 h-4 animate-spin text-zinc-400" />
                        )}
                      </div>
                    </div>

                    {includeBack && (
                      <div className="rounded-2xl border border-emerald-200/90 bg-zinc-50 p-2.5 space-y-2">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-bold text-emerald-700">Back (Pg {backBox.pageNumber})</span>
                          <button
                            type="button"
                            onClick={() =>
                              setBackBox((b) => ({
                                ...b,
                                rotation: (((b.rotation + 90) % 360) as 0 | 90 | 180 | 270),
                              }))
                            }
                            title="Rotate Back 90°"
                            className="inline-flex items-center gap-0.5 text-zinc-500 hover:text-emerald-600 font-semibold cursor-pointer"
                          >
                            <RotateCw className="w-3 h-3" aria-hidden="true" />
                            <span>90°</span>
                          </button>
                        </div>
                        <div className="aspect-[85.6/54] rounded-lg bg-white border border-zinc-200 overflow-hidden flex items-center justify-center">
                          {backPreviewUrl ? (
                            <img
                              src={backPreviewUrl}
                              alt="Cropped CR80 Back"
                              className="w-full h-full object-contain"
                            />
                          ) : (
                            <Loader2 className="w-4 h-4 animate-spin text-zinc-400" />
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Cutter Options */}
                  <div className="space-y-2.5 pt-2 border-t border-zinc-200/80 text-xs">
                    <label className="flex items-center justify-between gap-2 font-semibold text-zinc-700 cursor-pointer">
                      <span>Include Back Side cutout</span>
                      <input
                        type="checkbox"
                        checked={includeBack}
                        onChange={(e) => setIncludeBack(e.target.checked)}
                        className="w-4 h-4 accent-blue-600 rounded"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-2 font-semibold text-zinc-700 cursor-pointer">
                      <span>Lock exact CR80 ratio (85.6 × 54 mm)</span>
                      <input
                        type="checkbox"
                        checked={lockAspect}
                        onChange={(e) => {
                          const nextLock = e.target.checked;
                          setLockAspect(nextLock);
                          if (nextLock) {
                            setFrontBox((b) => clampBoxToAspect(b, pageAspect, true));
                            setBackBox((b) => clampBoxToAspect(b, pageAspect, true));
                          }
                        }}
                        className="w-4 h-4 accent-blue-600 rounded"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-2 font-semibold text-zinc-700 cursor-pointer">
                      <span>Rounded PVC corners (3.18 mm)</span>
                      <input
                        type="checkbox"
                        checked={roundedCorners}
                        onChange={(e) => setRoundedCorners(e.target.checked)}
                        className="w-4 h-4 accent-blue-600 rounded"
                      />
                    </label>

                    <div className="space-y-1.5 pt-1">
                      <span className="block font-semibold text-zinc-700">Print Sheet Cut Guides</span>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'dashed', label: 'Dashed' },
                            { id: 'border', label: 'Solid Line' },
                            { id: 'none', label: 'None' },
                          ] as const
                        ).map((g) => (
                          <button
                            key={g.id}
                            type="button"
                            onClick={() => setCutGuide(g.id)}
                            className={`py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                              cutGuide === g.id
                                ? 'bg-blue-600 text-white border-blue-600'
                                : 'bg-zinc-50 border-zinc-200 text-zinc-700'
                            }`}
                          >
                            {g.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Export Actions */}
                <div className="space-y-2.5 pt-3 border-t border-zinc-200/80">
                  {statusMsg && (
                    <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 flex items-start gap-1.5">
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{statusMsg}</span>
                    </p>
                  )}

                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => void handleExport('a4-pdf')}
                    className="btn-studio-accent w-full py-3 px-4 rounded-xl disabled:opacity-40 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {isExporting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        <span>{exportLabel || 'Exporting...'}</span>
                      </>
                    ) : (
                      <>
                        <Printer className="w-4 h-4" aria-hidden="true" />
                        <span>Download A4 Print Sheet (PDF · Exact mm)</span>
                      </>
                    )}
                  </button>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={isExporting}
                      onClick={() => void handleExport('4x6-jpg')}
                      className="py-2.5 px-3 rounded-xl border border-zinc-200 bg-white hover:border-blue-500 disabled:opacity-40 text-xs font-semibold text-zinc-700 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                      <span>4×6" Sheet JPG</span>
                    </button>

                    <button
                      type="button"
                      disabled={isExporting}
                      onClick={() => void handleExport('pvc-zip')}
                      className="py-2.5 px-3 rounded-xl border border-zinc-200 bg-white hover:border-blue-500 disabled:opacity-40 text-xs font-semibold text-zinc-700 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {includeBack ? (
                        <Archive className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                      ) : (
                        <Scissors className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                      )}
                      <span>{includeBack ? 'PVC PNGs (ZIP)' : 'PVC PNG'}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="mx-5 sm:mx-7 mb-5 flex items-center gap-2 p-3.5 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-700 dark:text-red-400 text-xs font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>
      )}

      {/* Verifiable Zero-Upload Privacy Bar */}
      <div className="flex flex-col items-center gap-2">
        <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-zinc-500">
          <span className="inline-flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
            <span>0 bytes uploaded · NID, e-Aadhaar &amp; Voter ID PDFs never leave your device</span>
          </span>
          <button
            type="button"
            onClick={() => setShowPrivacyVerify((v) => !v)}
            className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 font-semibold hover:underline cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{showPrivacyVerify ? 'Hide verification' : 'Verify privacy'}</span>
          </button>
        </div>

        {showPrivacyVerify && (
          <div className="max-w-2xl w-full rounded-2xl border border-emerald-500/25 bg-emerald-50/70 dark:bg-emerald-950/20 px-4 py-3 text-xs text-zinc-700 dark:text-zinc-300 leading-relaxed animate-scale-in">
            <strong>Built for sensitive government IDs:</strong> Unlike cyber-cafe web croppers that
            upload your Aadhaar/NID PDF and password to a third-party server, ImageLabKit unlocks
            and cuts your card strictly inside local browser memory. Press{' '}
            <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-[11px] font-semibold">
              F12
            </kbd>{' '}
            → <strong>Network</strong> tab to verify zero uploads.
          </div>
        )}
      </div>
    </div>
  );
}
