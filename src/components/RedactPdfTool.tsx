import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Upload,
  Download,
  EyeOff,
  Search,
  Trash2,
  Undo2,
  ChevronLeft,
  ChevronRight,
  Lock,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Sparkles,
  ShieldCheck,
  X,
  Plus,
} from 'lucide-react';
import { formatFileSize, MAX_SAFE_CANVAS_PIXELS } from '../engine/imageEngine';
import { getPdfJs, validatePdfFileSync, validatePdfMagicBytes } from '../engine/pdfEngine';

type MaskColor = '#09090b' | '#ffffff' | '#b91c1c';
type FlattenScope = 'redacted-only' | 'all-pages';
type PiiKind = 'email' | 'phone' | 'ssn' | 'card';

interface RedactionBox {
  id: string;
  pageNumber: number; // 1-based
  xPct: number; // 0..100
  yPct: number; // 0..100
  wPct: number; // 0..100
  hPct: number; // 0..100
  source: 'manual' | 'auto';
  label?: string;
}

interface PdfPageProxyLike {
  getViewport: (opts: { scale: number }) => {
    width: number;
    height: number;
    convertToViewportPoint: (x: number, y: number) => [number, number];
  };
  render: (opts: {
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number };
  }) => { promise: Promise<void> };
  getTextContent: () => Promise<{ items: unknown[] }>;
  cleanup?: () => void;
}

interface PdfDocProxyLike {
  numPages: number;
  getPage: (n: number) => Promise<PdfPageProxyLike>;
  destroy: () => Promise<void>;
}

const MASK_SWATCHES: { hex: MaskColor; label: string }[] = [
  { hex: '#09090b', label: 'Solid Black' },
  { hex: '#ffffff', label: 'Whiteout' },
  { hex: '#b91c1c', label: 'Legal Red' },
];

const PII_PATTERNS: { id: PiiKind; label: string; regex: RegExp }[] = [
  {
    id: 'email',
    label: 'Emails',
    regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
  },
  {
    id: 'phone',
    label: 'Phone Numbers',
    regex: /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3,4}\)?[\s.-]?)\d{3,4}[\s.-]?\d{3,4}\b/g,
  },
  {
    id: 'ssn',
    label: 'SSN / Tax IDs',
    regex: /\b\d{3}[-\s]\d{2}[-\s]\d{4}\b/g,
  },
  {
    id: 'card',
    label: 'Card / Acct #',
    regex: /\b(?:\d[ -]*?){13,16}\b/g,
  },
];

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

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export default function RedactPdfTool() {
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfBytes, setPdfBytes] = useState<ArrayBuffer | null>(null);
  const [pageCount, setPageCount] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Redaction boxes & drawing draft
  const [boxes, setBoxes] = useState<RedactionBox[]>([]);
  const [draftBox, setDraftBox] = useState<{ x: number; y: number; w: number; h: number } | null>(
    null
  );

  // Settings
  const [maskColor, setMaskColor] = useState<MaskColor>('#09090b');
  const [flattenScope, setFlattenScope] = useState<FlattenScope>('redacted-only');
  const [exportDpi, setExportDpi] = useState<150 | 200 | 300>(200);
  const [stripMetadata, setStripMetadata] = useState<boolean>(true);
  const [customKeyword, setCustomKeyword] = useState<string>('');
  const [caseSensitive, setCaseSensitive] = useState<boolean>(false);

  // UI state
  const [isLoadingPdf, setIsLoadingPdf] = useState<boolean>(false);
  const [isRenderingPage, setIsRenderingPage] = useState<boolean>(false);
  const [isScanningPii, setIsScanningPii] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [progressText, setProgressText] = useState<string>('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isGlobalDragging, setIsGlobalDragging] = useState<boolean>(false);
  const [showPrivacyVerify, setShowPrivacyVerify] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const pdfDocProxyRef = useRef<PdfDocProxyLike | null>(null);
  const drawOriginRef = useRef<{ xPct: number; yPct: number } | null>(null);
  const dragDepthRef = useRef<number>(0);
  const loadPdfRef = useRef<(files: FileList | null) => void>(() => {});

  useEffect(() => {
    return () => {
      void pdfDocProxyRef.current?.destroy?.();
      pdfDocProxyRef.current = null;
    };
  }, []);

  const renderPagePreview = useCallback(async (pageNum: number) => {
    const doc = pdfDocProxyRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas) return;

    setIsRenderingPage(true);
    try {
      const page = await doc.getPage(pageNum);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(2, Math.max(1.2, 880 / Math.max(baseVp.width, 1)));
      const vp = page.getViewport({ scale });

      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      page.cleanup?.();
    } catch {
      setErrorMsg('Failed to render PDF page preview.');
    } finally {
      setIsRenderingPage(false);
    }
  }, []);

  useEffect(() => {
    if (pageCount > 0 && currentPage >= 1 && currentPage <= pageCount) {
      void renderPagePreview(currentPage);
    }
  }, [pageCount, currentPage, renderPagePreview]);

  const handleLoadPdf = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    if (fileInputRef.current) fileInputRef.current.value = '';

    const syncErr = validatePdfFileSync(file);
    if (syncErr) {
      setErrorMsg(syncErr);
      return;
    }
    const sigErr = await validatePdfMagicBytes(file);
    if (sigErr) {
      setErrorMsg(sigErr);
      return;
    }

    setErrorMsg(null);
    setStatusMsg(null);
    setIsLoadingPdf(true);
    setBoxes([]);
    setDraftBox(null);

    try {
      const bytes = await file.arrayBuffer();
      const pdfjs = await getPdfJs();

      if (pdfDocProxyRef.current) {
        await pdfDocProxyRef.current.destroy();
        pdfDocProxyRef.current = null;
      }

      const loadingTask = pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)) });
      const proxy = (await loadingTask.promise) as unknown as PdfDocProxyLike;
      if (!proxy || proxy.numPages < 1) {
        throw new Error('This PDF contains no readable pages.');
      }

      pdfDocProxyRef.current = proxy;
      setPdfFile(file);
      setPdfBytes(bytes);
      setPageCount(proxy.numPages);
      setCurrentPage(1);
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (msg.includes('password') || msg.includes('encrypt')) {
        setErrorMsg('This PDF is password-protected. Unlock it first before redacting.');
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Could not open this PDF file.');
      }
    } finally {
      setIsLoadingPdf(false);
    }
  };

  loadPdfRef.current = (files) => {
    void handleLoadPdf(files);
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
      if (e.dataTransfer?.files?.length) loadPdfRef.current(e.dataTransfer.files);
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

  // Interactive Redaction Box Drawing
  const getStagePct = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { xPct: 0, yPct: 0 };
    const xPct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
    return { xPct, yPct };
  };

  const onStageDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isRenderingPage || isExporting) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = getStagePct(e);
    drawOriginRef.current = pt;
    setDraftBox({ x: pt.xPct, y: pt.yPct, w: 0, h: 0 });
    setStatusMsg(null);
  };

  const onStageMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = drawOriginRef.current;
    if (!origin) return;
    const pt = getStagePct(e);
    const x = Math.min(origin.xPct, pt.xPct);
    const y = Math.min(origin.yPct, pt.yPct);
    const w = Math.abs(pt.xPct - origin.xPct);
    const h = Math.abs(pt.yPct - origin.yPct);
    setDraftBox({ x, y, w, h });
  };

  const onStageUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = drawOriginRef.current;
    drawOriginRef.current = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!origin) return;

    const pt = getStagePct(e);
    const x = Math.min(origin.xPct, pt.xPct);
    const y = Math.min(origin.yPct, pt.yPct);
    const w = Math.abs(pt.xPct - origin.xPct);
    const h = Math.abs(pt.yPct - origin.yPct);

    setDraftBox(null);
    if (w >= 0.8 && h >= 0.5) {
      const nextBox: RedactionBox = {
        id: `red_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        pageNumber: currentPage,
        xPct: x,
        yPct: y,
        wPct: w,
        hPct: h,
        source: 'manual',
      };
      setBoxes((prev) => [...prev, nextBox]);
      setErrorMsg(null);
    }
  };

  // Auto-detect text / PII across all pages via PDF.js coordinates
  const runAutoDetect = async (regex: RegExp, label: string) => {
    const doc = pdfDocProxyRef.current;
    if (!doc) return;

    setIsScanningPii(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const foundBoxes: RedactionBox[] = [];
      let firstMatchedPage: number | null = null;

      for (let pNum = 1; pNum <= doc.numPages; pNum++) {
        const page = await doc.getPage(pNum);
        const vp = page.getViewport({ scale: 1 });
        const content = await page.getTextContent();

        for (const raw of content.items) {
          if (!raw || typeof raw !== 'object' || !('str' in raw)) continue;
          const item = raw as {
            str?: string;
            transform?: number[];
            width?: number;
            height?: number;
          };
          const str = item.str ?? '';
          if (!str.trim() || !Array.isArray(item.transform) || item.transform.length < 6) continue;

          regex.lastIndex = 0;
          let match: RegExpExecArray | null;
          while ((match = regex.exec(str)) !== null) {
            if (!match[0]) {
              regex.lastIndex++;
              continue;
            }
            const startFrac = match.index / Math.max(1, str.length);
            const endFrac = (match.index + match[0].length) / Math.max(1, str.length);

            const baseX = item.transform[4];
            const baseY = item.transform[5];
            const fontH =
              (typeof item.height === 'number' && item.height > 0
                ? item.height
                : Math.hypot(item.transform[2] || 0, item.transform[3] || 0)) || 12;
            const totalW = typeof item.width === 'number' && item.width > 0 ? item.width : fontH * str.length * 0.5;

            const segX1 = baseX + totalW * startFrac;
            const segX2 = baseX + totalW * endFrac;
            const segY1 = baseY - fontH * 0.28;
            const segY2 = baseY + fontH * 1.05;

            const [vx1, vy1] = vp.convertToViewportPoint(segX1, segY1);
            const [vx2, vy2] = vp.convertToViewportPoint(segX2, segY2);

            const padX = 2.5;
            const padY = 1.5;
            const left = Math.max(0, Math.min(vx1, vx2) - padX);
            const right = Math.min(vp.width, Math.max(vx1, vx2) + padX);
            const top = Math.max(0, Math.min(vy1, vy2) - padY);
            const bottom = Math.min(vp.height, Math.max(vy1, vy2) + padY);

            const wPct = ((right - left) / Math.max(1, vp.width)) * 100;
            const hPct = ((bottom - top) / Math.max(1, vp.height)) * 100;
            if (wPct < 0.4 || hPct < 0.3) continue;

            if (firstMatchedPage === null) firstMatchedPage = pNum;

            foundBoxes.push({
              id: `auto_${pNum}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              pageNumber: pNum,
              xPct: (left / Math.max(1, vp.width)) * 100,
              yPct: (top / Math.max(1, vp.height)) * 100,
              wPct,
              hPct,
              source: 'auto',
              label,
            });
          }
        }
        page.cleanup?.();
      }

      if (foundBoxes.length === 0) {
        setStatusMsg(`No matches found for "${label}". (Scanned/image PDFs require manual box drawing.)`);
      } else {
        setBoxes((prev) => [...prev, ...foundBoxes]);
        if (firstMatchedPage !== null) setCurrentPage(firstMatchedPage);
        setStatusMsg(
          `Marked ${foundBoxes.length} ${foundBoxes.length === 1 ? 'match' : 'matches'} for "${label}" across the PDF.`
        );
      }
    } catch {
      setErrorMsg('Could not scan text layer on this PDF.');
    } finally {
      setIsScanningPii(false);
    }
  };

  const handleKeywordRedact = () => {
    const clean = customKeyword.trim();
    if (!clean) return;
    const flags = caseSensitive ? 'g' : 'gi';
    void runAutoDetect(new RegExp(escapeRegExp(clean), flags), clean);
  };

  const undoLastBox = () => {
    setBoxes((prev) => prev.slice(0, -1));
  };

  const removeBox = (id: string) => {
    setBoxes((prev) => prev.filter((b) => b.id !== id));
  };

  const clearPageBoxes = () => {
    setBoxes((prev) => prev.filter((b) => b.pageNumber !== currentPage));
  };

  /**
   * True Permanent Redaction Engine:
   * Renders redacted pages onto high-DPI Canvas, burns opaque solid masks into the pixel buffer,
   * eliminates underlying text streams completely, strips document metadata, and rebuilds with pdf-lib.
   */
  const handleExportRedactedPdf = async () => {
    if (!pdfBytes || !pdfFile) return;
    if (boxes.length === 0 && flattenScope === 'redacted-only') {
      setErrorMsg('Draw at least one redaction box or use Auto-Detect before saving.');
      return;
    }

    setIsExporting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setProgressText('Initializing local redaction engine...');

    try {
      const [{ PDFDocument }, pdfjs] = await Promise.all([import('pdf-lib'), getPdfJs()]);
      const srcDoc = await PDFDocument.load(pdfBytes.slice(0), { ignoreEncryption: true });
      const outDoc = await PDFDocument.create();

      const renderDoc = await pdfjs.getDocument({ data: new Uint8Array(pdfBytes.slice(0)) }).promise;
      const total = renderDoc.numPages;
      const targetScale = exportDpi / 72;

      const boxesByPage = new Map<number, RedactionBox[]>();
      for (const b of boxes) {
        const list = boxesByPage.get(b.pageNumber) ?? [];
        list.push(b);
        boxesByPage.set(b.pageNumber, list);
      }

      let flattenedCount = 0;

      try {
        for (let pNum = 1; pNum <= total; pNum++) {
          const pageBoxes = boxesByPage.get(pNum) ?? [];
          const shouldFlatten = flattenScope === 'all-pages' || pageBoxes.length > 0;

          if (!shouldFlatten) {
            setProgressText(`Preserving clean page ${pNum} of ${total}...`);
            const [copied] = await outDoc.copyPages(srcDoc, [pNum - 1]);
            outDoc.addPage(copied);
            continue;
          }

          flattenedCount++;
          setProgressText(`Permanently scrubbing page ${pNum} of ${total}...`);
          const page = await renderDoc.getPage(pNum);
          const vp1x = page.getViewport({ scale: 1 });

          let scale = targetScale;
          const estPixels = vp1x.width * scale * vp1x.height * scale;
          if (estPixels > MAX_SAFE_CANVAS_PIXELS) {
            scale = Math.sqrt(MAX_SAFE_CANVAS_PIXELS / Math.max(1, vp1x.width * vp1x.height));
          }

          const vp = page.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(vp.width));
          canvas.height = Math.max(1, Math.round(vp.height));
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Canvas 2D context unavailable.');

          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
          page.cleanup();

          // Burn solid opaque redaction rectangles directly into the raster buffer
          ctx.fillStyle = maskColor;
          for (const box of pageBoxes) {
            const rx = Math.floor((box.xPct / 100) * canvas.width);
            const ry = Math.floor((box.yPct / 100) * canvas.height);
            const rw = Math.ceil((box.wPct / 100) * canvas.width);
            const rh = Math.ceil((box.hPct / 100) * canvas.height);
            ctx.fillRect(rx, ry, rw, rh);
          }

          const jpgBlob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, 'image/jpeg', 0.92)
          );
          canvas.width = 0;
          canvas.height = 0;

          if (!jpgBlob) throw new Error(`Failed to encode redacted page ${pNum}.`);
          const jpgBytes = new Uint8Array(await jpgBlob.arrayBuffer());
          const embedded = await outDoc.embedJpg(jpgBytes);
          const outPage = outDoc.addPage([vp1x.width, vp1x.height]);
          outPage.drawImage(embedded, {
            x: 0,
            y: 0,
            width: vp1x.width,
            height: vp1x.height,
          });
        }
      } finally {
        await renderDoc.destroy();
      }

      if (stripMetadata) {
        outDoc.setTitle('');
        outDoc.setAuthor('');
        outDoc.setSubject('');
        outDoc.setKeywords([]);
        outDoc.setProducer('');
        outDoc.setCreator('');
      }

      setProgressText('Building scrubbed PDF...');
      const outBytes = await outDoc.save({ useObjectStreams: true });
      const blob = new Blob([outBytes.slice().buffer], { type: 'application/pdf' });
      const baseName = pdfFile.name.replace(/\.pdf$/i, '');
      const outName = `${baseName}_redacted.pdf`;

      triggerDownload(blob, outName);
      setStatusMsg(
        `Saved "${outName}" (${formatFileSize(blob.size)} · ${boxes.length} ${
          boxes.length === 1 ? 'redaction' : 'redactions'
        } permanently burned across ${flattenedCount} flattened ${
          flattenedCount === 1 ? 'page' : 'pages'
        })`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to export redacted PDF.');
    } finally {
      setIsExporting(false);
      setProgressText('');
    }
  };

  const resetAll = () => {
    void pdfDocProxyRef.current?.destroy?.();
    pdfDocProxyRef.current = null;
    setPdfFile(null);
    setPdfBytes(null);
    setPageCount(0);
    setCurrentPage(1);
    setBoxes([]);
    setDraftBox(null);
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const currentPageBoxes = boxes.filter((b) => b.pageNumber === currentPage);
  const redactedPagesCount = new Set(boxes.map((b) => b.pageNumber)).size;

  return (
    <div className="space-y-4 animate-fade-up">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => void handleLoadPdf(e.target.files)}
      />

      {isGlobalDragging && (
        <div className="fixed inset-0 z-50 bg-zinc-950/65 backdrop-blur-md flex items-center justify-center p-6 pointer-events-none animate-scale-in">
          <div className="max-w-md w-full rounded-3xl border border-blue-400/50 bg-white/95 dark:bg-zinc-900/95 p-10 text-center shadow-2xl">
            <div className="w-16 h-16 rounded-2xl bg-blue-600 text-white flex items-center justify-center mx-auto mb-5 shadow-lg">
              <Upload className="w-7 h-7" aria-hidden="true" />
            </div>
            <p className="text-xl font-bold text-zinc-950 dark:text-white">
              Release to Redact PDF Privately
            </p>
          </div>
        </div>
      )}

      <div className="studio-card rounded-3xl overflow-hidden">
        {!pdfFile ? (
          <div className="p-6 sm:p-10">
            <div
              role="button"
              tabIndex={0}
              aria-label="Select PDF document to permanently redact"
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onClick={() => fileInputRef.current?.click()}
              className="group min-h-[320px] sm:min-h-[360px] flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-300 hover:border-blue-500/70 bg-zinc-50/60 hover:bg-blue-50/20 dark:hover:bg-blue-950/15 p-8 text-center cursor-pointer transition-all"
            >
              {isLoadingPdf ? (
                <div className="flex flex-col items-center gap-3">
                  <Loader2 className="w-8 h-8 animate-spin text-blue-600" aria-hidden="true" />
                  <p className="text-sm font-semibold text-zinc-700">Opening PDF locally...</p>
                </div>
              ) : (
                <>
                  <div className="w-16 h-16 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 shadow-sm flex items-center justify-center mb-6 group-hover:-translate-y-1 transition-transform">
                    <EyeOff className="w-7 h-7 text-zinc-900 dark:text-white group-hover:text-blue-600 transition-colors" aria-hidden="true" />
                  </div>
                  <span className="btn-studio-accent inline-flex items-center gap-2 px-7 py-3.5 rounded-2xl font-semibold text-sm sm:text-[15px]">
                    Select PDF to Redact
                  </span>
                  <p className="text-xs sm:text-sm text-zinc-500 mt-4">
                    Drop contracts, court filings, HR files, or bank statements anywhere on screen
                  </p>
                  <p className="text-[11px] font-medium text-zinc-400 mt-3 uppercase tracking-wide">
                    True Pixel Scrub · Auto-Detect PII · Metadata Wipe · 0 Bytes Uploaded
                  </p>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="grid lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-zinc-200/80">
            {/* Left: Interactive PDF Redaction Stage */}
            <div className="lg:col-span-7 bg-zinc-950 p-4 sm:p-6 flex flex-col justify-between gap-4 select-none">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                <span className="truncate font-semibold max-w-[220px]">{pdfFile.name}</span>

                <div className="flex items-center gap-1.5">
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
                  <button
                    type="button"
                    onClick={resetAll}
                    aria-label="Close PDF"
                    className="p-1.5 ml-1 rounded-lg bg-white/10 hover:bg-red-500/80 text-white cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="flex-1 flex flex-col items-center justify-center gap-2.5 min-h-[360px]">
                <p className="text-[11px] text-zinc-400">
                  Click and drag anywhere on the page to draw a permanent redaction mask
                </p>

                <div
                  ref={stageRef}
                  onPointerDown={onStageDown}
                  onPointerMove={onStageMove}
                  onPointerUp={onStageUp}
                  onPointerCancel={onStageUp}
                  className="relative inline-block max-w-full leading-none shadow-2xl rounded-lg overflow-hidden bg-white cursor-crosshair touch-none"
                >
                  <canvas
                    ref={canvasRef}
                    className="block max-h-[62vh] max-w-full w-auto h-auto pointer-events-none"
                  />

                  {isRenderingPage && (
                    <div className="absolute inset-0 bg-zinc-950/35 flex items-center justify-center">
                      <Loader2 className="w-7 h-7 animate-spin text-white" aria-hidden="true" />
                    </div>
                  )}

                  {currentPageBoxes.map((box) => (
                    <div
                      key={box.id}
                      style={{
                        left: `${box.xPct}%`,
                        top: `${box.yPct}%`,
                        width: `${box.wPct}%`,
                        height: `${box.hPct}%`,
                        backgroundColor: maskColor,
                      }}
                      className="group absolute ring-1 ring-blue-400/90"
                    >
                      <button
                        type="button"
                        aria-label="Remove redaction box"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeBox(box.id);
                        }}
                        className="absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center shadow-md opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition cursor-pointer"
                      >
                        <X className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                  ))}

                  {draftBox && (
                    <div
                      style={{
                        left: `${draftBox.x}%`,
                        top: `${draftBox.y}%`,
                        width: `${draftBox.w}%`,
                        height: `${draftBox.h}%`,
                        backgroundColor: maskColor,
                      }}
                      className="pointer-events-none absolute opacity-75 ring-2 ring-blue-500"
                    />
                  )}
                </div>

                {currentPageBoxes.length > 0 && (
                  <div className="flex items-center gap-3 text-[11px] text-zinc-400">
                    <span>
                      {currentPageBoxes.length}{' '}
                      {currentPageBoxes.length === 1 ? 'box' : 'boxes'} on Page {currentPage}
                    </span>
                    <button
                      type="button"
                      onClick={clearPageBoxes}
                      className="text-red-400 hover:underline font-semibold cursor-pointer"
                    >
                      Clear this page
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Right: Auto-PII Finder, Redaction Style & Export */}
            <div className="lg:col-span-5 p-5 sm:p-6 bg-white flex flex-col justify-between gap-5">
              <div className="space-y-5">
                {/* Auto-Detect PII Section */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                      <Sparkles className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                      Auto-Detect PII (All Pages)
                    </span>
                    {isScanningPii && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" aria-hidden="true" />
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    {PII_PATTERNS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        disabled={isScanningPii || isExporting}
                        onClick={() => void runAutoDetect(p.regex, p.label)}
                        className="px-3 py-2 rounded-xl border border-zinc-200 bg-zinc-50 hover:border-blue-500 hover:text-blue-600 disabled:opacity-50 text-xs font-semibold text-zinc-700 transition inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                        <span>{p.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Custom Keyword Search & Redact */}
                <div className="space-y-2">
                  <label
                    htmlFor="redact-keyword"
                    className="block text-[11px] font-bold uppercase tracking-wider text-zinc-500"
                  >
                    Find &amp; Redact Word or Phrase
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      id="redact-keyword"
                      type="text"
                      value={customKeyword}
                      onChange={(e) => setCustomKeyword(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleKeywordRedact();
                        }
                      }}
                      placeholder="Client name, account #, address..."
                      className="flex-1 bg-zinc-50 border border-zinc-300 rounded-xl px-3 py-2 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    />
                    <button
                      type="button"
                      disabled={!customKeyword.trim() || isScanningPii || isExporting}
                      onClick={handleKeywordRedact}
                      className="btn-studio-primary px-3.5 py-2 rounded-xl text-xs font-semibold disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Search className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Mark</span>
                    </button>
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-500 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={caseSensitive}
                      onChange={(e) => setCaseSensitive(e.target.checked)}
                      className="accent-blue-600 rounded"
                    />
                    <span>Match exact case</span>
                  </label>
                </div>

                {/* Mask Color & Flatten Security Controls */}
                <div className="space-y-3 pt-3 border-t border-zinc-200/80">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-zinc-700">Mask Fill</span>
                    <div className="flex items-center gap-1.5">
                      {MASK_SWATCHES.map((sw) => (
                        <button
                          key={sw.hex}
                          type="button"
                          onClick={() => setMaskColor(sw.hex)}
                          className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
                            maskColor === sw.hex
                              ? 'border-blue-600 bg-blue-600/10 text-blue-700 dark:text-blue-400'
                              : 'border-zinc-200 bg-white text-zinc-600'
                          }`}
                        >
                          {sw.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-xs font-semibold text-zinc-700">
                      Permanent Scrub Scope
                    </span>
                    <div className="grid grid-cols-2 bg-zinc-200/70 dark:bg-zinc-800 p-0.5 rounded-xl gap-0.5 text-xs font-semibold">
                      <button
                        type="button"
                        onClick={() => setFlattenScope('redacted-only')}
                        className={`py-1.5 px-2 rounded-[10px] transition cursor-pointer ${
                          flattenScope === 'redacted-only'
                            ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-white shadow-xs'
                            : 'text-zinc-600'
                        }`}
                      >
                        Redacted Pages Only
                      </button>
                      <button
                        type="button"
                        onClick={() => setFlattenScope('all-pages')}
                        className={`py-1.5 px-2 rounded-[10px] transition cursor-pointer ${
                          flattenScope === 'all-pages'
                            ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-white shadow-xs'
                            : 'text-zinc-600'
                        }`}
                      >
                        Flatten Entire PDF
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-zinc-700">Render Sharpness</span>
                    <div className="inline-flex gap-1">
                      {([150, 200, 300] as const).map((dpi) => (
                        <button
                          key={dpi}
                          type="button"
                          onClick={() => setExportDpi(dpi)}
                          className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold tabular-nums cursor-pointer ${
                            exportDpi === dpi
                              ? 'border-blue-600 bg-blue-600/10 text-blue-700 dark:text-blue-400'
                              : 'border-zinc-200 bg-white text-zinc-600'
                          }`}
                        >
                          {dpi} DPI
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="flex items-center justify-between gap-2 text-xs font-semibold text-zinc-700 cursor-pointer">
                    <span>Strip PDF author &amp; hidden metadata</span>
                    <input
                      type="checkbox"
                      checked={stripMetadata}
                      onChange={(e) => setStripMetadata(e.target.checked)}
                      className="w-4 h-4 accent-blue-600 rounded cursor-pointer"
                    />
                  </label>
                </div>

                {/* Active Queue Summary */}
                {boxes.length > 0 && (
                  <div className="rounded-2xl bg-zinc-50 border border-zinc-200/80 p-3 flex items-center justify-between gap-2 text-xs">
                    <span className="text-zinc-600 font-medium tabular-nums">
                      <strong>{boxes.length}</strong>{' '}
                      {boxes.length === 1 ? 'redaction' : 'redactions'} on{' '}
                      <strong>{redactedPagesCount}</strong>{' '}
                      {redactedPagesCount === 1 ? 'page' : 'pages'}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={undoLastBox}
                        className="inline-flex items-center gap-1 text-zinc-600 hover:text-zinc-950 font-semibold cursor-pointer"
                      >
                        <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Undo
                      </button>
                      <button
                        type="button"
                        onClick={() => setBoxes([])}
                        className="text-zinc-500 hover:text-red-600 font-semibold cursor-pointer"
                      >
                        Clear all
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-2.5 pt-3 border-t border-zinc-200/80">
                {statusMsg && (
                  <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 flex items-start gap-1.5">
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{statusMsg}</span>
                  </p>
                )}

                <button
                  type="button"
                  disabled={
                    isExporting || (boxes.length === 0 && flattenScope === 'redacted-only')
                  }
                  onClick={() => void handleExportRedactedPdf()}
                  className="btn-studio-accent w-full py-3 px-5 rounded-xl disabled:opacity-40 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isExporting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      <span>{progressText || 'Scrubbing PDF...'}</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-4 h-4" aria-hidden="true" />
                      <span>Apply Permanent Redaction &amp; Download</span>
                    </>
                  )}
                </button>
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

      {/* Verifiable Zero-Upload Privacy Bar */}
      <div className="flex flex-col items-center gap-2">
        <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-zinc-500">
          <span className="inline-flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
            <span>0 bytes uploaded · True pixel redaction runs 100% locally in your browser</span>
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
            <strong>How to verify zero uploads yourself:</strong> Press{' '}
            <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-[11px] font-semibold">
              F12
            </kbd>{' '}
            → open the <strong>Network</strong> tab (or disconnect your Wi-Fi right now), then load
            and redact your PDF. Zero bytes of your document ever leave your device, and redacted
            pages are rasterized and scrubbed so underlying text cannot be selected, copied, or
            recovered.
          </div>
        )}
      </div>
    </div>
  );
}
