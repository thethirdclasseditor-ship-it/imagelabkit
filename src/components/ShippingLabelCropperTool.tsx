import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  Upload,
  Download,
  Scissors,
  Printer,
  ArrowUpDown,
  Lock,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ShieldCheck,
  Trash2,
  FileSpreadsheet,
  Package,
  Sparkles,
  Move,
  ChevronLeft,
  ChevronRight,
  Plus,
} from 'lucide-react';
import { formatFileSize } from '../engine/imageEngine';
import { getPdfJs, validatePdfFileSync, validatePdfMagicBytes } from '../engine/pdfEngine';

type PlatformPresetId = 'meesho' | 'flipkart' | 'amazon' | 'daraz' | 'custom';
type SortMode = 'original' | 'sku' | 'courier-sku';
type OutputPaper = '4x6' | '4x4' | 'a6' | 'a4-4up';

interface CropRectPct {
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
}

interface SourcePdfEntry {
  id: string;
  file: File;
  bytes: ArrayBuffer;
  pageCount: number;
}

interface IndexedLabelPage {
  id: string;
  docId: string;
  docIndex: number;
  fileName: string;
  pageIndex: number; // 0-based inside its source PDF
  globalIndex: number; // 1-based display order
  sku: string;
  courier: string;
  hasText: boolean;
}

interface PdfPageProxyLike {
  getViewport: (opts: { scale: number }) => { width: number; height: number };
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

const PLATFORM_PRESETS: {
  id: PlatformPresetId;
  label: string;
  sub: string;
  crop: CropRectPct;
}[] = [
  {
    id: 'meesho',
    label: 'Meesho',
    sub: 'Top A4 Label (Trim Invoice)',
    crop: { xPct: 2, yPct: 1.5, wPct: 96, hPct: 43 },
  },
  {
    id: 'flipkart',
    label: 'Flipkart',
    sub: 'Center-Top Thermal Cut',
    crop: { xPct: 28.5, yPct: 2.5, wPct: 43, hPct: 47 },
  },
  {
    id: 'amazon',
    label: 'Amazon',
    sub: 'Standard 4×6 / A4 Label',
    crop: { xPct: 4, yPct: 3, wPct: 50, hPct: 48 },
  },
  {
    id: 'daraz',
    label: 'Daraz / BD Couriers',
    sub: 'Pathao · Steadfast · RedX',
    crop: { xPct: 3, yPct: 2.5, wPct: 48, hPct: 48 },
  },
  {
    id: 'custom',
    label: 'Custom / Shopify',
    sub: 'Free Drag & Auto-Fit',
    crop: { xPct: 5, yPct: 4, wPct: 90, hPct: 90 },
  },
];

const PAPER_SPECS: Record<OutputPaper, { label: string; sub: string; wPt: number; hPt: number }> = {
  '4x6': { label: '4×6" Thermal', sub: '100 × 150 mm', wPt: 288, hPt: 432 },
  '4x4': { label: '4×4" Thermal', sub: '100 × 100 mm', wPt: 288, hPt: 288 },
  a6: { label: 'A6 Thermal', sub: '105 × 148 mm', wPt: 297.64, hPt: 419.53 },
  'a4-4up': { label: 'A4 (4-Up Grid)', sub: '4 Labels / A4 Sheet', wPt: 595.28, hPt: 841.89 },
};

const COURIER_MATCHERS: { name: string; re: RegExp }[] = [
  { name: 'Valmo', re: /\bvalmo\b/i },
  { name: 'Delhivery', re: /\bdelhivery\b/i },
  { name: 'Shadowfax', re: /\bshadowfax\b/i },
  { name: 'XpressBees', re: /\bxpress\s*bees?\b/i },
  { name: 'Ekart', re: /\bekart\b/i },
  { name: 'Ecom Express', re: /\becom\s*express\b/i },
  { name: 'Blue Dart', re: /\bblue\s*dart\b/i },
  { name: 'Amazon ATS', re: /\b(amazon\s*transportation|atspl|easy\s*ship)\b/i },
  { name: 'Pathao', re: /\bpathao\b/i },
  { name: 'Steadfast', re: /\bsteadfast\b/i },
  { name: 'RedX', re: /\bredx\b/i },
  { name: 'Daraz DEX', re: /\b(daraz\s*express|dex)\b/i },
  { name: 'Paperfly', re: /\bpaperfly\b/i },
  { name: 'eCourier', re: /\becourier\b/i },
  { name: 'USPS', re: /\busps\b/i },
  { name: 'UPS', re: /\bups\b/i },
  { name: 'FedEx', re: /\bfedex\b/i },
  { name: 'DHL', re: /\bdhl\b/i },
];

function extractCourier(text: string): string {
  for (const m of COURIER_MATCHERS) {
    if (m.re.test(text)) return m.name;
  }
  return 'Standard';
}

function extractSku(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return 'UNASSIGNED';

  const patterns = [
    /(?:seller\s*sku|sku\s*id|sku\s*code|sku)\s*[:#|-]?\s*([A-Z0-9][A-Z0-9._/-]{1,36})/i,
    /\b(?:asin|fsn)\s*[:#|-]?\s*([A-Z0-9]{8,18})\b/i,
    /\b(B0[A-Z0-9]{8})\b/,
    /(?:item\s*code|style\s*code|product\s*id)\s*[:#|-]?\s*([A-Z0-9][A-Z0-9._/-]{2,32})/i,
  ];

  for (const re of patterns) {
    const match = clean.match(re);
    if (match && match[1]) {
      const candidate = match[1].replace(/[,.;:]+$/, '').trim();
      if (
        candidate.length >= 2 &&
        !/^(qty|size|color|price|total|free|name|code|desc|description|order|date)$/i.test(candidate)
      ) {
        return candidate.toUpperCase();
      }
    }
  }

  return 'UNASSIGNED';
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

export default function ShippingLabelCropperTool() {
  const [presetId, setPresetId] = useState<PlatformPresetId>('meesho');
  const [crop, setCrop] = useState<CropRectPct>(PLATFORM_PRESETS[0].crop);
  const [paper, setPaper] = useState<OutputPaper>('4x6');
  const [sortMode, setSortMode] = useState<SortMode>('sku');
  const [stampCounter, setStampCounter] = useState<boolean>(false);
  const [skipEmptyPages, setSkipEmptyPages] = useState<boolean>(false);

  const [docs, setDocs] = useState<SourcePdfEntry[]>([]);
  const [pages, setPages] = useState<IndexedLabelPage[]>([]);
  const [previewIdx, setPreviewIdx] = useState<number>(0);

  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isRendering, setIsRendering] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [progressText, setProgressText] = useState<string>('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isGlobalDragging, setIsGlobalDragging] = useState<boolean>(false);
  const [showPrivacyVerify, setShowPrivacyVerify] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pdfProxiesRef = useRef<Map<string, any>>(new Map());
  const dragDepthRef = useRef<number>(0);
  const dragOpRef = useRef<{
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    orig: CropRectPct;
  } | null>(null);
  const addFilesRef = useRef<(files: FileList | null) => void>(() => {});

  useEffect(() => {
    return () => {
      pdfProxiesRef.current.forEach((proxy) => {
        void proxy.destroy?.();
      });
      pdfProxiesRef.current.clear();
    };
  }, []);

  const selectPreset = (id: PlatformPresetId) => {
    setPresetId(id);
    const p = PLATFORM_PRESETS.find((x) => x.id === id);
    if (p) setCrop({ ...p.crop });
    setStatusMsg(null);
  };

  /** Renders the selected label page onto the preview canvas */
  const renderPreview = useCallback(async () => {
    const canvas = canvasRef.current;
    const target = pages[previewIdx];
    if (!canvas || !target) return;

    const proxy = pdfProxiesRef.current.get(target.docId);
    if (!proxy) return;

    setIsRendering(true);
    try {
      const page = await proxy.getPage(target.pageIndex + 1);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(2, Math.max(1.1, 860 / Math.max(baseVp.width, 1)));
      const vp = page.getViewport({ scale });

      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
      }
      page.cleanup?.();
    } catch {
      setErrorMsg('Could not render label preview.');
    } finally {
      setIsRendering(false);
    }
  }, [pages, previewIdx]);

  useEffect(() => {
    if (pages.length > 0 && previewIdx < pages.length) {
      void renderPreview();
    }
  }, [pages, previewIdx, renderPreview]);

  /** Smart ink-bound detector: tightly snaps crop box to non-white content on the active preview page */
  const handleAutoTrimBounds = () => {
    const canvas = canvasRef.current;
    if (!canvas || canvas.width < 10 || canvas.height < 10) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const { width: w, height: h } = canvas;
    const data = ctx.getImageData(0, 0, w, h).data;

    let minX = w;
    let minY = h;
    let maxX = 0;
    let maxY = 0;
    let found = false;

    const step = 2;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const idx = (y * w + x) * 4;
        if (data[idx] < 242 || data[idx + 1] < 242 || data[idx + 2] < 242) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
          found = true;
        }
      }
    }

    if (!found || maxX <= minX || maxY <= minY) return;

    const padX = Math.max(4, Math.round(w * 0.012));
    const padY = Math.max(4, Math.round(h * 0.012));
    const x1 = Math.max(0, minX - padX);
    const y1 = Math.max(0, minY - padY);
    const x2 = Math.min(w, maxX + padX);
    const y2 = Math.min(h, maxY + padY);

    setPresetId('custom');
    setCrop({
      xPct: Number(((x1 / w) * 100).toFixed(1)),
      yPct: Number(((y1 / h) * 100).toFixed(1)),
      wPct: Number((((x2 - x1) / w) * 100).toFixed(1)),
      hPct: Number((((y2 - y1) / h) * 100).toFixed(1)),
    });
    setStatusMsg('Auto-fitted crop box to visible label borders.');
  };

  const handleAddFiles = async (incoming: FileList | null) => {
    if (!incoming || incoming.length === 0) return;
    const files = Array.from(incoming);
    if (fileInputRef.current) fileInputRef.current.value = '';

    setErrorMsg(null);
    setStatusMsg(null);
    setIsLoading(true);
    setProgressText('Reading shipping label PDFs...');

    try {
      const pdfjs = await getPdfJs();
      const newDocs: SourcePdfEntry[] = [];
      const newPages: IndexedLabelPage[] = [];
      const errors: string[] = [];

      let nextDocIndex = docs.length;
      let nextGlobalIndex = pages.length + 1;

      for (const file of files) {
        const syncErr = validatePdfFileSync(file);
        if (syncErr) {
          errors.push(syncErr);
          continue;
        }
        const sigErr = await validatePdfMagicBytes(file);
        if (sigErr) {
          errors.push(sigErr);
          continue;
        }

        try {
          const bytes = await file.arrayBuffer();
          const proxy = (await pdfjs.getDocument({
            data: new Uint8Array(bytes.slice(0)),
          }).promise) as unknown as PdfDocProxyLike;

          if (!proxy || proxy.numPages < 1) {
            await proxy?.destroy?.();
            errors.push(`"${file.name}" has 0 pages.`);
            continue;
          }

          const docId = `lbl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          pdfProxiesRef.current.set(docId, proxy);

          newDocs.push({
            id: docId,
            file,
            bytes,
            pageCount: proxy.numPages,
          });

          for (let p = 1; p <= proxy.numPages; p++) {
            if (p === 1 || p % 10 === 0 || p === proxy.numPages) {
              setProgressText(`Scanning SKUs & Couriers (${file.name}: page ${p}/${proxy.numPages})...`);
            }
            const page = await proxy.getPage(p);
            const content = await page.getTextContent();
            const text = (content.items as { str?: string }[])
              .map((it) => it.str ?? '')
              .join(' ')
              .trim();
            page.cleanup?.();

            newPages.push({
              id: `${docId}_p${p}`,
              docId,
              docIndex: nextDocIndex,
              fileName: file.name,
              pageIndex: p - 1,
              globalIndex: nextGlobalIndex++,
              sku: extractSku(text),
              courier: extractCourier(text),
              hasText: text.length > 8,
            });
          }
          nextDocIndex++;
        } catch (err) {
          const msg = err instanceof Error ? err.message.toLowerCase() : '';
          if (msg.includes('password') || msg.includes('encrypt')) {
            errors.push(`"${file.name}" is password-protected. Unlock it first.`);
          } else {
            errors.push(`Could not read "${file.name}".`);
          }
        }
      }

      if (newDocs.length > 0) {
        setDocs((prev) => [...prev, ...newDocs]);
        setPages((prev) => [...prev, ...newPages]);
      }
      if (errors.length > 0) {
        setErrorMsg(errors[0]);
      }
    } finally {
      setIsLoading(false);
      setProgressText('');
    }
  };

  addFilesRef.current = (files) => {
    void handleAddFiles(files);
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
      if (e.dataTransfer?.files?.length) addFilesRef.current(e.dataTransfer.files);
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

  // Drag & Resize Crop Box
  const startCropDrag = (mode: 'move' | 'resize', e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragOpRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      orig: { ...crop },
    };
  };

  const onCropMove = (e: React.PointerEvent) => {
    const op = dragOpRef.current;
    const stage = stageRef.current;
    if (!op || !stage) return;

    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dxPct = ((e.clientX - op.startX) / rect.width) * 100;
    const dyPct = ((e.clientY - op.startY) / rect.height) * 100;

    if (op.mode === 'move') {
      setCrop({
        ...op.orig,
        xPct: Number(Math.max(0, Math.min(100 - op.orig.wPct, op.orig.xPct + dxPct)).toFixed(1)),
        yPct: Number(Math.max(0, Math.min(100 - op.orig.hPct, op.orig.yPct + dyPct)).toFixed(1)),
      });
    } else {
      setCrop({
        ...op.orig,
        wPct: Number(Math.max(10, Math.min(100 - op.orig.xPct, op.orig.wPct + dxPct)).toFixed(1)),
        hPct: Number(Math.max(10, Math.min(100 - op.orig.yPct, op.orig.hPct + dyPct)).toFixed(1)),
      });
    }
  };

  const endCropDrag = (e: React.PointerEvent) => {
    dragOpRef.current = null;
    if ((e.currentTarget as HTMLElement).hasPointerCapture?.(e.pointerId)) {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    }
  };

  // Active filtered & sorted page order
  const orderedPages = useMemo(() => {
    const filtered = skipEmptyPages ? pages.filter((p) => p.hasText) : [...pages];
    if (sortMode === 'original') return filtered;

    return [...filtered].sort((a, b) => {
      if (sortMode === 'courier-sku') {
        const cCmp = a.courier.localeCompare(b.courier);
        if (cCmp !== 0) return cCmp;
      }
      // Put real detected SKUs before UNASSIGNED
      if (a.sku === 'UNASSIGNED' && b.sku !== 'UNASSIGNED') return 1;
      if (a.sku !== 'UNASSIGNED' && b.sku === 'UNASSIGNED') return -1;
      const sCmp = a.sku.localeCompare(b.sku, undefined, { numeric: true });
      if (sCmp !== 0) return sCmp;
      return a.globalIndex - b.globalIndex;
    });
  }, [pages, sortMode, skipEmptyPages]);

  const skuSummary = useMemo(() => {
    const map = new Map<string, { sku: string; count: number; couriers: Set<string> }>();
    for (const p of orderedPages) {
      const entry = map.get(p.sku) ?? { sku: p.sku, count: 0, couriers: new Set<string>() };
      entry.count++;
      entry.couriers.add(p.courier);
      map.set(p.sku, entry);
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [orderedPages]);

  const detectedSkuCount = useMemo(
    () => orderedPages.filter((p) => p.sku !== 'UNASSIGNED').length,
    [orderedPages]
  );

  const handleExportPicklistCsv = () => {
    if (skuSummary.length === 0) return;
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const rows = [
      ['SKU', 'Order Count', 'Couriers'],
      ...skuSummary.map((row) => [row.sku, row.count, Array.from(row.couriers).join(' / ')]),
    ];
    const csv = rows.map((r) => r.map(esc).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    triggerDownload(blob, `imagelabkit_${presetId}_picklist_${orderedPages.length}orders.csv`);
  };

  /** Lossless Vector Crop & Thermal / A4 4-Up PDF Generator via pdf-lib */
  const handleExportLabelsPdf = async () => {
    if (orderedPages.length === 0 || docs.length === 0) return;

    setIsExporting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setProgressText('Loading source PDFs for lossless vector cropping...');

    try {
      const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');

      const loadedSrcDocs = new Map<string, Awaited<ReturnType<typeof PDFDocument.load>>>();
      for (const d of docs) {
        const parsed = await PDFDocument.load(d.bytes.slice(0), { ignoreEncryption: true });
        loadedSrcDocs.set(d.id, parsed);
      }

      const outDoc = await PDFDocument.create();
      const counterFont = stampCounter ? await outDoc.embedFont(StandardFonts.HelveticaBold) : null;
      const spec = PAPER_SPECS[paper];
      const pad = 6; // subtle 6pt safety margin for thermal print heads

      if (paper === 'a4-4up') {
        const a4W = spec.wPt;
        const a4H = spec.hPt;
        const cellW = (a4W - 24) / 2;
        const cellH = (a4H - 24) / 2;
        let currentSheet = outDoc.addPage([a4W, a4H]);

        for (let i = 0; i < orderedPages.length; i++) {
          if (i > 0 && i % 4 === 0) {
            currentSheet = outDoc.addPage([a4W, a4H]);
          }
          if (i === 0 || i % 10 === 0 || i === orderedPages.length - 1) {
            setProgressText(`Cropping label ${i + 1} of ${orderedPages.length}...`);
          }

          const entry = orderedPages[i];
          const srcDoc = loadedSrcDocs.get(entry.docId);
          if (!srcDoc) continue;
          const srcPage = srcDoc.getPage(entry.pageIndex);
          const box = srcPage.getCropBox();

          const left = box.x + (crop.xPct / 100) * box.width;
          const right = box.x + ((crop.xPct + crop.wPct) / 100) * box.width;
          const top = box.y + box.height - (crop.yPct / 100) * box.height;
          const bottom = box.y + box.height - ((crop.yPct + crop.hPct) / 100) * box.height;

          const embedded = await outDoc.embedPage(srcPage, { left, bottom, right, top });
          const embW = Math.max(1, right - left);
          const embH = Math.max(1, top - bottom);
          const scale = Math.min((cellW - pad * 2) / embW, (cellH - pad * 2) / embH);
          const drawW = embW * scale;
          const drawH = embH * scale;

          const slot = i % 4;
          const col = slot % 2;
          const row = Math.floor(slot / 2); // 0 = top row, 1 = bottom row
          const cellX = 8 + col * (cellW + 8);
          const cellY = row === 0 ? a4H - 8 - cellH : 8;

          currentSheet.drawPage(embedded, {
            x: cellX + (cellW - drawW) / 2,
            y: cellY + (cellH - drawH) / 2,
            width: drawW,
            height: drawH,
          });

          if (counterFont) {
            const tag = `${i + 1}/${orderedPages.length}${entry.sku !== 'UNASSIGNED' ? ` · ${entry.sku}` : ''}`;
            currentSheet.drawText(tag.slice(0, 32), {
              x: cellX + 6,
              y: cellY + 4,
              size: 7.5,
              font: counterFont,
              color: rgb(0.25, 0.25, 0.28),
            });
          }
        }
      } else {
        for (let i = 0; i < orderedPages.length; i++) {
          if (i === 0 || i % 10 === 0 || i === orderedPages.length - 1) {
            setProgressText(`Cropping thermal label ${i + 1} of ${orderedPages.length}...`);
          }

          const entry = orderedPages[i];
          const srcDoc = loadedSrcDocs.get(entry.docId);
          if (!srcDoc) continue;
          const srcPage = srcDoc.getPage(entry.pageIndex);
          const box = srcPage.getCropBox();

          const left = box.x + (crop.xPct / 100) * box.width;
          const right = box.x + ((crop.xPct + crop.wPct) / 100) * box.width;
          const top = box.y + box.height - (crop.yPct / 100) * box.height;
          const bottom = box.y + box.height - ((crop.yPct + crop.hPct) / 100) * box.height;

          const embedded = await outDoc.embedPage(srcPage, { left, bottom, right, top });
          const embW = Math.max(1, right - left);
          const embH = Math.max(1, top - bottom);

          const outPage = outDoc.addPage([spec.wPt, spec.hPt]);
          const bottomReserve = counterFont ? 14 : pad;
          const scale = Math.min(
            (spec.wPt - pad * 2) / embW,
            (spec.hPt - pad - bottomReserve) / embH
          );
          const drawW = embW * scale;
          const drawH = embH * scale;

          outPage.drawPage(embedded, {
            x: (spec.wPt - drawW) / 2,
            y: bottomReserve + (spec.hPt - pad - bottomReserve - drawH) / 2,
            width: drawW,
            height: drawH,
          });

          if (counterFont) {
            const tag = `#${i + 1}/${orderedPages.length}${entry.sku !== 'UNASSIGNED' ? ` · ${entry.sku}` : ''}`;
            outPage.drawText(tag.slice(0, 38), {
              x: pad + 2,
              y: 4,
              size: 7.5,
              font: counterFont,
              color: rgb(0.2, 0.2, 0.24),
            });
          }
        }
      }

      setProgressText('Saving crisp vector thermal PDF...');
      const outBytes = await outDoc.save({ useObjectStreams: true });
      const blob = new Blob([outBytes.slice().buffer], { type: 'application/pdf' });
      const fileName = `imagelabkit_${presetId}_${paper}_${orderedPages.length}labels.pdf`;
      triggerDownload(blob, fileName);

      setStatusMsg(
        `Saved "${fileName}" (${orderedPages.length} lossless vector labels · ${formatFileSize(blob.size)})`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to crop shipping labels.');
    } finally {
      setIsExporting(false);
      setProgressText('');
    }
  };

  const resetAll = () => {
    pdfProxiesRef.current.forEach((proxy) => {
      void proxy.destroy?.();
    });
    pdfProxiesRef.current.clear();
    setDocs([]);
    setPages([]);
    setPreviewIdx(0);
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const activePreviewPage = pages[previewIdx] ?? null;

  return (
    <div className="space-y-5 animate-fade-up">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        className="hidden"
        onChange={(e) => void handleAddFiles(e.target.files)}
      />

      {isGlobalDragging && (
        <div className="fixed inset-0 z-50 bg-zinc-950/65 backdrop-blur-md flex items-center justify-center p-6 pointer-events-none animate-scale-in">
          <div className="max-w-md w-full rounded-3xl border border-blue-400/50 bg-white/95 dark:bg-zinc-900/95 p-10 text-center shadow-2xl">
            <div className="w-16 h-16 rounded-2xl bg-blue-600 text-white flex items-center justify-center mx-auto mb-5 shadow-lg">
              <Upload className="w-7 h-7" aria-hidden="true" />
            </div>
            <p className="text-xl font-bold text-zinc-950 dark:text-white">
              Release to Crop 4×6 Shipping Labels
            </p>
          </div>
        </div>
      )}

      {/* Marketplace Presets */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
        {PLATFORM_PRESETS.map((p) => {
          const active = presetId === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => selectPreset(p.id)}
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
              <div className="text-[11px] text-zinc-500 mt-0.5 truncate">{p.sub}</div>
            </button>
          );
        })}
      </div>

      {/* Main Studio Card */}
      <div className="studio-card rounded-3xl overflow-hidden">
        {pages.length === 0 ? (
          <div className="p-6 sm:p-10">
            <div
              role="button"
              tabIndex={0}
              aria-label="Select marketplace shipping label PDFs"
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
                  <p className="text-sm font-semibold text-zinc-700">
                    {progressText || 'Loading shipping labels...'}
                  </p>
                </div>
              ) : (
                <>
                  <div className="w-16 h-16 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 shadow-sm flex items-center justify-center mb-6 group-hover:-translate-y-1 transition-transform">
                    <Package className="w-7 h-7 text-zinc-900 dark:text-white group-hover:text-blue-600 transition-colors" aria-hidden="true" />
                  </div>
                  <span className="btn-studio-accent inline-flex items-center gap-2 px-7 py-3.5 rounded-2xl font-semibold text-sm sm:text-[15px]">
                    Select Shipping Label PDF(s)
                  </span>
                  <p className="text-xs sm:text-sm text-zinc-500 mt-4">
                    Drop Meesho, Flipkart, Amazon, or Daraz A4 label PDFs anywhere — unlimited pages
                  </p>
                  <p className="text-[11px] font-medium text-zinc-400 mt-3 uppercase tracking-wide">
                    Lossless Vector Barcodes · 4×6" Thermal &amp; A4 4-Up · SKU Auto-Sort · 0 Bytes Uploaded
                  </p>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="grid lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-zinc-200/80">
            {/* Left: Interactive Crop Box Preview */}
            <div className="lg:col-span-7 bg-zinc-950 p-4 sm:p-6 flex flex-col justify-between gap-4 select-none">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="truncate font-semibold max-w-[180px] text-zinc-200">
                    {activePreviewPage?.fileName}
                  </span>
                  {activePreviewPage && (
                    <span className="px-2 py-0.5 rounded bg-blue-600/20 text-blue-300 font-mono text-[10.5px]">
                      {activePreviewPage.courier}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={previewIdx <= 0 || isRendering}
                    onClick={() => setPreviewIdx((i) => Math.max(0, i - 1))}
                    aria-label="Previous label"
                    className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-30 text-white cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <span className="px-2 font-semibold text-zinc-200 tabular-nums">
                    Label {previewIdx + 1} / {pages.length}
                  </span>
                  <button
                    type="button"
                    disabled={previewIdx >= pages.length - 1 || isRendering}
                    onClick={() => setPreviewIdx((i) => Math.min(pages.length - 1, i + 1))}
                    aria-label="Next label"
                    className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-30 text-white cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    title="Add more label PDFs"
                    className="p-1.5 ml-1 rounded-lg bg-white/10 hover:bg-blue-600 text-white cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={resetAll}
                    aria-label="Clear all PDFs"
                    className="p-1.5 rounded-lg bg-white/10 hover:bg-red-500/80 text-white cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="flex-1 flex flex-col items-center justify-center gap-2.5 min-h-[360px]">
                <div className="flex flex-wrap items-center justify-center gap-3 text-[11px] text-zinc-400">
                  <span className="inline-flex items-center gap-1.5">
                    <Move className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                    <span>Drag blue crop box over the shipping label (applied to all {orderedPages.length} pages)</span>
                  </span>
                  <button
                    type="button"
                    onClick={handleAutoTrimBounds}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600/20 hover:bg-blue-600/35 text-blue-300 font-semibold cursor-pointer transition"
                  >
                    <Sparkles className="w-3 h-3" aria-hidden="true" />
                    <span>Auto-Trim Whitespace</span>
                  </button>
                </div>

                <div
                  ref={stageRef}
                  className="relative inline-block max-w-full leading-none shadow-2xl rounded-lg overflow-hidden bg-white"
                >
                  <canvas
                    ref={canvasRef}
                    className="block max-h-[62vh] max-w-full w-auto h-auto pointer-events-none"
                  />

                  {isRendering && (
                    <div className="absolute inset-0 bg-zinc-950/35 flex items-center justify-center">
                      <Loader2 className="w-7 h-7 animate-spin text-white" aria-hidden="true" />
                    </div>
                  )}

                  {/* Interactive Thermal Label Crop Box */}
                  <div
                    onPointerDown={(e) => startCropDrag('move', e)}
                    onPointerMove={onCropMove}
                    onPointerUp={endCropDrag}
                    onPointerCancel={endCropDrag}
                    style={{
                      left: `${crop.xPct}%`,
                      top: `${crop.yPct}%`,
                      width: `${crop.wPct}%`,
                      height: `${crop.hPct}%`,
                    }}
                    className="absolute cursor-move touch-none border-2 border-blue-500 bg-blue-500/12 shadow-[0_0_0_9999px_rgba(9,9,11,0.38)]"
                  >
                    <span className="pointer-events-none absolute -top-5 left-0 px-1.5 py-0.5 rounded bg-blue-600 text-white text-[10px] font-bold uppercase tracking-wide shadow">
                      Crop Area ({Math.round(crop.wPct)}% × {Math.round(crop.hPct)}%)
                    </span>
                    <div
                      title="Drag corner to resize crop area"
                      onPointerDown={(e) => startCropDrag('resize', e)}
                      onPointerMove={onCropMove}
                      onPointerUp={endCropDrag}
                      onPointerCancel={endCropDrag}
                      className="absolute -bottom-2.5 -right-2.5 w-5 h-5 rounded-full bg-blue-600 border-2 border-white shadow-md cursor-nwse-resize touch-none"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Right: Output Format, SKU Sorter & Packing Picklist */}
            <div className="lg:col-span-5 p-5 sm:p-6 bg-white flex flex-col justify-between gap-5">
              <div className="space-y-4">
                {/* Output Thermal Paper Size */}
                <div className="space-y-2">
                  <span className="block text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                    1. Output Printer Size
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    {(Object.keys(PAPER_SPECS) as OutputPaper[]).map((id) => {
                      const sp = PAPER_SPECS[id];
                      const active = paper === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setPaper(id)}
                          className={`px-3 py-2.5 rounded-2xl border text-left transition cursor-pointer ${
                            active
                              ? 'border-blue-600 bg-blue-600/8 text-blue-700'
                              : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-blue-500'
                          }`}
                        >
                          <div className="text-xs font-bold">{sp.label}</div>
                          <div className="text-[11px] text-zinc-500">{sp.sub}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* SKU & Courier Sorting */}
                <div className="space-y-2 pt-2 border-t border-zinc-200/80">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                      <ArrowUpDown className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                      2. Smart Order Sorting
                    </span>
                    <span className="text-[11px] font-semibold text-emerald-700">
                      {detectedSkuCount}/{orderedPages.length} SKUs detected
                    </span>
                  </div>

                  <div className="grid grid-cols-3 bg-zinc-200/70 dark:bg-zinc-800 p-0.5 rounded-xl gap-0.5 text-[11.5px] font-semibold">
                    {(
                      [
                        { id: 'sku', label: 'By SKU' },
                        { id: 'courier-sku', label: 'Courier + SKU' },
                        { id: 'original', label: 'Original' },
                      ] as const
                    ).map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSortMode(s.id)}
                        className={`py-1.5 px-2 rounded-[10px] transition cursor-pointer ${
                          sortMode === s.id
                            ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-white shadow-xs'
                            : 'text-zinc-600'
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Live SKU Picklist Preview */}
                {skuSummary.length > 0 && (
                  <div className="rounded-2xl border border-zinc-200/90 bg-zinc-50/70 p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-zinc-700">
                        Packing Summary ({skuSummary.length}{' '}
                        {skuSummary.length === 1 ? 'group' : 'groups'})
                      </span>
                      <button
                        type="button"
                        onClick={handleExportPicklistCsv}
                        className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-semibold text-[11px] cursor-pointer"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Picklist .CSV</span>
                      </button>
                    </div>
                    <div className="space-y-1 max-h-32 overflow-y-auto pr-1 text-[11.5px]">
                      {skuSummary.slice(0, 12).map((row) => (
                        <div
                          key={row.sku}
                          className="flex items-center justify-between gap-2 bg-white px-2.5 py-1.5 rounded-lg border border-zinc-200/70"
                        >
                          <span className="font-mono font-semibold text-zinc-800 truncate">
                            {row.sku}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-700 font-bold tabular-nums shrink-0">
                            ×{row.count}
                          </span>
                        </div>
                      ))}
                      {skuSummary.length > 12 && (
                        <p className="text-[11px] text-zinc-400 text-center pt-1">
                          +{skuSummary.length - 12} more SKUs in CSV picklist
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {/* Extra Options */}
                <div className="space-y-2 pt-2 border-t border-zinc-200/80 text-xs">
                  <label className="flex items-center justify-between gap-2 font-semibold text-zinc-700 cursor-pointer">
                    <span>Stamp footer order count &amp; SKU (#1/{orderedPages.length})</span>
                    <input
                      type="checkbox"
                      checked={stampCounter}
                      onChange={(e) => setStampCounter(e.target.checked)}
                      className="w-4 h-4 accent-blue-600 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 font-semibold text-zinc-700 cursor-pointer">
                    <span>Skip blank / non-text pages automatically</span>
                    <input
                      type="checkbox"
                      checked={skipEmptyPages}
                      onChange={(e) => setSkipEmptyPages(e.target.checked)}
                      className="w-4 h-4 accent-blue-600 rounded"
                    />
                  </label>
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
                  disabled={isExporting || orderedPages.length === 0}
                  onClick={() => void handleExportLabelsPdf()}
                  className="btn-studio-accent w-full py-3 px-5 rounded-xl disabled:opacity-40 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isExporting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      <span>{progressText || 'Cropping labels...'}</span>
                    </>
                  ) : (
                    <>
                      {paper === 'a4-4up' ? (
                        <Printer className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Scissors className="w-4 h-4" aria-hidden="true" />
                      )}
                      <span>
                        Crop &amp; Download {orderedPages.length}{' '}
                        {orderedPages.length === 1 ? 'Label' : 'Labels'} ({PAPER_SPECS[paper].label})
                      </span>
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
            <span>0 bytes uploaded · Customer names, phones &amp; addresses stay 100% private</span>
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
            <strong>Protect your customer PII &amp; seller data:</strong> Server-based label croppers
            receive full customer names, phone numbers, and home addresses on every batch.
            ImageLabKit crops vector barcodes and sorts SKUs strictly inside browser memory — press{' '}
            <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-[11px] font-semibold">
              F12
            </kbd>{' '}
            → <strong>Network</strong> tab to confirm zero uploads.
          </div>
        )}
      </div>
    </div>
  );
}
