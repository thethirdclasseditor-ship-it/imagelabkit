import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  Upload,
  Download,
  Archive,
  Trash2,
  ArrowUp,
  ArrowDown,
  Hash,
  Lock,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ShieldCheck,
  FileText,
  FileSpreadsheet,
  Layers,
  Plus,
} from 'lucide-react';
import { formatFileSize } from '../engine/imageEngine';
import { validatePdfFileSync, validatePdfMagicBytes } from '../engine/pdfEngine';

type StampPosition =
  | 'bottom-right'
  | 'bottom-center'
  | 'bottom-left'
  | 'top-right'
  | 'top-center'
  | 'top-left';

type FontChoice = 'helvetica' | 'courier' | 'times';
type OutputMode = 'zip' | 'merged';

interface QueuedPdf {
  id: string;
  file: File;
  bytes: ArrayBuffer;
  pageCount: number;
}

const POSITION_OPTIONS: { id: StampPosition; label: string }[] = [
  { id: 'top-left', label: 'Top Left' },
  { id: 'top-center', label: 'Top Center' },
  { id: 'top-right', label: 'Top Right' },
  { id: 'bottom-left', label: 'Bottom Left' },
  { id: 'bottom-center', label: 'Bottom Center' },
  { id: 'bottom-right', label: 'Bottom Right' },
];

const INK_COLORS = [
  { hex: '#09090b', label: 'Black' },
  { hex: '#1e3a8a', label: 'Navy' },
  { hex: '#b91c1c', label: 'Legal Red' },
  { hex: '#52525b', label: 'Slate' },
];

/** pdf-lib StandardFonts use WinAnsi encoding; strip unsupported characters safely */
function toWinAnsiSafe(input: string): string {
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
}

function hexToRgbUnit(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return { r: 0, g: 0, b: 0 };
  return {
    r: ((num >> 16) & 255) / 255,
    g: ((num >> 8) & 255) / 255,
    b: (num & 255) / 255,
  };
}

function formatBatesCode(
  prefix: string,
  num: number,
  digits: number,
  suffix: string
): string {
  const padded = String(Math.max(0, Math.floor(num))).padStart(digits, '0');
  return toWinAnsiSafe(`${prefix}${padded}${suffix}`);
}

function sanitizeFileSegment(val: string): string {
  return val
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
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

function getOppositeHorizontalPosition(pos: StampPosition): StampPosition {
  const [v, h] = pos.split('-') as ['top' | 'bottom', 'left' | 'center' | 'right'];
  if (h === 'right') return `${v}-left`;
  if (h === 'left') return `${v}-right`;
  return v === 'bottom' ? 'top-center' : 'bottom-center';
}

export default function BatesNumberingTool() {
  const [queue, setQueue] = useState<QueuedPdf[]>([]);

  // Bates numbering rules
  const [prefix, setPrefix] = useState<string>('PLAINTIFF-');
  const [startNumber, setStartNumber] = useState<number>(1);
  const [digits, setDigits] = useState<number>(6);
  const [suffix, setSuffix] = useState<string>('');
  const [continuousAcrossFiles, setContinuousAcrossFiles] = useState<boolean>(true);
  const [skipFirstPagePerFile, setSkipFirstPagePerFile] = useState<boolean>(false);

  // Optional secondary confidentiality / exhibit stamp
  const [secondaryText, setSecondaryText] = useState<string>('');

  // Appearance & placement
  const [position, setPosition] = useState<StampPosition>('bottom-right');
  const [fontChoice, setFontChoice] = useState<FontChoice>('courier');
  const [fontSize, setFontSize] = useState<number>(10);
  const [isBold, setIsBold] = useState<boolean>(true);
  const [marginPt, setMarginPt] = useState<number>(24);
  const [textColor, setTextColor] = useState<string>('#09090b');
  const [whiteBacking, setWhiteBacking] = useState<boolean>(true);

  // Export behavior
  const [outputMode, setOutputMode] = useState<OutputMode>('zip');
  const [renameWithBates, setRenameWithBates] = useState<boolean>(true);

  // UI state
  const [isLoadingFiles, setIsLoadingFiles] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [progressText, setProgressText] = useState<string>('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isGlobalDragging, setIsGlobalDragging] = useState<boolean>(false);
  const [showPrivacyVerify, setShowPrivacyVerify] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef<number>(0);
  const addFilesRef = useRef<(files: FileList | null) => void>(() => {});

  const handleAddFiles = async (incoming: FileList | null) => {
    if (!incoming || incoming.length === 0) return;
    const files = Array.from(incoming);
    if (fileInputRef.current) fileInputRef.current.value = '';

    setErrorMsg(null);
    setStatusMsg(null);
    setIsLoadingFiles(true);

    try {
      const { PDFDocument } = await import('pdf-lib');
      const added: QueuedPdf[] = [];
      const errors: string[] = [];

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
          const doc = await PDFDocument.load(bytes.slice(0), { ignoreEncryption: false });
          const count = doc.getPageCount();
          if (count < 1) {
            errors.push(`"${file.name}" has 0 pages.`);
            continue;
          }
          added.push({
            id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            file,
            bytes,
            pageCount: count,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          if (/encrypt|password/i.test(msg)) {
            errors.push(`"${file.name}" is password-protected. Unlock it first.`);
          } else {
            errors.push(`Could not read "${file.name}".`);
          }
        }
      }

      if (added.length > 0) {
        setQueue((prev) => [...prev, ...added]);
      }
      if (errors.length > 0) {
        setErrorMsg(errors[0]);
      }
    } finally {
      setIsLoadingFiles(false);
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

  // Compute exact Bates range per queued PDF live
  const productionPlan = useMemo(() => {
    let cursor = Math.max(0, Math.floor(startNumber) || 0);
    return queue.map((item) => {
      if (!continuousAcrossFiles) {
        cursor = Math.max(0, Math.floor(startNumber) || 0);
      }
      const stampedPages = skipFirstPagePerFile
        ? Math.max(0, item.pageCount - 1)
        : item.pageCount;
      const firstNum = stampedPages > 0 ? cursor : null;
      const lastNum = stampedPages > 0 ? cursor + stampedPages - 1 : null;
      if (stampedPages > 0) {
        cursor += stampedPages;
      }
      return {
        ...item,
        stampedPages,
        firstNum,
        lastNum,
        startLabel:
          firstNum !== null ? formatBatesCode(prefix, firstNum, digits, suffix) : 'Skipped',
        endLabel:
          lastNum !== null ? formatBatesCode(prefix, lastNum, digits, suffix) : 'Skipped',
      };
    });
  }, [queue, prefix, startNumber, digits, suffix, continuousAcrossFiles, skipFirstPagePerFile]);

  const totalPages = useMemo(
    () => queue.reduce((sum, item) => sum + item.pageCount, 0),
    [queue]
  );

  const sampleBates = useMemo(
    () => formatBatesCode(prefix, Math.max(0, Math.floor(startNumber) || 0), digits, suffix),
    [prefix, startNumber, digits, suffix]
  );

  const moveItem = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= queue.length) return;
    setStatusMsg(null);
    setQueue((prev) => {
      const copy = [...prev];
      const temp = copy[idx];
      copy[idx] = copy[nextIdx];
      copy[nextIdx] = temp;
      return copy;
    });
  };

  const removeItem = (id: string) => {
    setStatusMsg(null);
    setQueue((prev) => prev.filter((item) => item.id !== id));
  };

  const clearAll = () => {
    setQueue([]);
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const handleExportCsvIndex = () => {
    if (productionPlan.length === 0) return;
    const escapeCsv = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const rows = [
      ['Order', 'Original Filename', 'Total Pages', 'Stamped Pages', 'Bates Start', 'Bates End'],
      ...productionPlan.map((row, idx) => [
        idx + 1,
        row.file.name,
        row.pageCount,
        row.stampedPages,
        row.startLabel,
        row.endLabel,
      ]),
    ];
    const csv = rows.map((r) => r.map(escapeCsv).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const safePrefix = sanitizeFileSegment(prefix || 'bates') || 'bates';
    triggerDownload(blob, `${safePrefix}_production_index.csv`);
  };

  const handleApplyBates = async () => {
    if (productionPlan.length === 0) return;

    setIsExporting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setProgressText('Preparing Bates numbering engine...');

    try {
      const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');

      const fontKey =
        fontChoice === 'helvetica'
          ? isBold
            ? StandardFonts.HelveticaBold
            : StandardFonts.Helvetica
          : fontChoice === 'times'
          ? isBold
            ? StandardFonts.TimesRomanBold
            : StandardFonts.TimesRoman
          : isBold
          ? StandardFonts.CourierBold
          : StandardFonts.Courier;

      const { r, g, b } = hexToRgbUnit(textColor);
      const color = rgb(r, g, b);
      const white = rgb(1, 1, 1);
      const cleanSecondary = toWinAnsiSafe(secondaryText.trim());
      const secPos = getOppositeHorizontalPosition(position);

      const stampLabelOnPage = (
        page: ReturnType<Awaited<ReturnType<typeof PDFDocument.load>>['getPages']>[number],
        font: Awaited<ReturnType<Awaited<ReturnType<typeof PDFDocument.load>>['embedFont']>>,
        label: string,
        pos: StampPosition,
        size: number
      ) => {
        if (!label) return;
        const box = page.getCropBox();
        const textWidth = font.widthOfTextAtSize(label, size);
        const [vPos, hPos] = pos.split('-') as ['top' | 'bottom', 'left' | 'center' | 'right'];

        let x = box.x + marginPt;
        if (hPos === 'center') {
          x = box.x + (box.width - textWidth) / 2;
        } else if (hPos === 'right') {
          x = box.x + box.width - marginPt - textWidth;
        }

        const y =
          vPos === 'top' ? box.y + box.height - marginPt - size : box.y + marginPt;

        const safeX = Math.max(box.x + 6, Math.min(box.x + box.width - textWidth - 6, x));
        const safeY = Math.max(box.y + 6, Math.min(box.y + box.height - size - 6, y));

        if (whiteBacking) {
          const padX = 4;
          const padY = 2.5;
          page.drawRectangle({
            x: safeX - padX,
            y: safeY - padY,
            width: textWidth + padX * 2,
            height: size + padY * 2,
            color: white,
            opacity: 0.92,
          });
        }

        page.drawText(label, {
          x: safeX,
          y: safeY,
          size,
          font,
          color,
        });
      };

      const outputs: { name: string; blob: Blob }[] = [];
      let mergedDoc: Awaited<ReturnType<typeof PDFDocument.create>> | null = null;
      let mergedFont: Awaited<
        ReturnType<Awaited<ReturnType<typeof PDFDocument.create>>['embedFont']>
      > | null = null;

      if (outputMode === 'merged') {
        mergedDoc = await PDFDocument.create();
        mergedFont = await mergedDoc.embedFont(fontKey);
      }

      for (let fIdx = 0; fIdx < productionPlan.length; fIdx++) {
        const entry = productionPlan[fIdx];
        setProgressText(`Stamping file ${fIdx + 1} of ${productionPlan.length}: ${entry.file.name}`);

        const srcDoc = await PDFDocument.load(entry.bytes.slice(0), { ignoreEncryption: false });

        if (outputMode === 'merged' && mergedDoc && mergedFont) {
          const copiedPages = await mergedDoc.copyPages(srcDoc, srcDoc.getPageIndices());
          let curNum = entry.firstNum ?? 0;

          copiedPages.forEach((page, pIdx) => {
            const shouldStamp = !(skipFirstPagePerFile && pIdx === 0);
            if (shouldStamp && entry.firstNum !== null) {
              const code = formatBatesCode(prefix, curNum, digits, suffix);
              stampLabelOnPage(page, mergedFont!, code, position, fontSize);
              if (cleanSecondary) {
                stampLabelOnPage(page, mergedFont!, cleanSecondary, secPos, Math.max(8, fontSize - 1));
              }
              curNum++;
            }
            mergedDoc!.addPage(page);
          });
        } else {
          const font = await srcDoc.embedFont(fontKey);
          const pages = srcDoc.getPages();
          let curNum = entry.firstNum ?? 0;

          pages.forEach((page, pIdx) => {
            const shouldStamp = !(skipFirstPagePerFile && pIdx === 0);
            if (shouldStamp && entry.firstNum !== null) {
              const code = formatBatesCode(prefix, curNum, digits, suffix);
              stampLabelOnPage(page, font, code, position, fontSize);
              if (cleanSecondary) {
                stampLabelOnPage(page, font, cleanSecondary, secPos, Math.max(8, fontSize - 1));
              }
              curNum++;
            }
          });

          const saved = await srcDoc.save({ useObjectStreams: true });
          const blob = new Blob([saved.slice().buffer], { type: 'application/pdf' });
          const origBase = entry.file.name.replace(/\.pdf$/i, '');

          let outName = `${origBase}_bates.pdf`;
          if (renameWithBates && entry.firstNum !== null && entry.lastNum !== null) {
            const rangeTag =
              entry.startLabel === entry.endLabel
                ? sanitizeFileSegment(entry.startLabel)
                : `${sanitizeFileSegment(entry.startLabel)}_to_${sanitizeFileSegment(entry.endLabel)}`;
            outName = `${rangeTag}_${origBase}.pdf`;
          }
          outputs.push({ name: outName, blob });
        }
      }

      if (outputMode === 'merged' && mergedDoc) {
        setProgressText('Building combined Bates production PDF...');
        const saved = await mergedDoc.save({ useObjectStreams: true });
        const blob = new Blob([saved.slice().buffer], { type: 'application/pdf' });
        const firstStamped = productionPlan.find((p) => p.firstNum !== null);
        const lastStamped = [...productionPlan].reverse().find((p) => p.lastNum !== null);
        const rangeName =
          firstStamped && lastStamped
            ? `${sanitizeFileSegment(firstStamped.startLabel)}_to_${sanitizeFileSegment(lastStamped.endLabel)}`
            : 'bates_production';
        const fileName = `${rangeName}_combined.pdf`;
        triggerDownload(blob, fileName);
        setStatusMsg(
          `Saved "${fileName}" (${totalPages} total pages · ${formatFileSize(blob.size)})`
        );
      } else if (outputs.length === 1) {
        triggerDownload(outputs[0].blob, outputs[0].name);
        setStatusMsg(
          `Saved "${outputs[0].name}" (${formatFileSize(outputs[0].blob.size)})`
        );
      } else {
        setProgressText('Packaging Bates-stamped PDFs into ZIP...');
        const { default: JSZip } = await import('jszip');
        const zip = new JSZip();
        const usedNames = new Set<string>();

        outputs.forEach((out, idx) => {
          let finalName = out.name;
          if (usedNames.has(finalName.toLowerCase())) {
            finalName = `${idx + 1}_${finalName}`;
          }
          usedNames.add(finalName.toLowerCase());
          zip.file(finalName, out.blob);
        });

        const zipBlob = await zip.generateAsync({ type: 'blob' });
        const safePrefix = sanitizeFileSegment(prefix || 'bates') || 'bates';
        const zipName = `${safePrefix}_production_${outputs.length}files.zip`;
        triggerDownload(zipBlob, zipName);
        setStatusMsg(
          `Downloaded "${zipName}" (${outputs.length} PDFs · ${totalPages} pages · ${formatFileSize(zipBlob.size)})`
        );
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Failed to apply Bates numbers. Try removing special Unicode characters from prefix/suffix.'
      );
    } finally {
      setIsExporting(false);
      setProgressText('');
    }
  };

  // Visual preview placement helper
  const previewPosClass: Record<StampPosition, string> = {
    'top-left': 'top-3 left-3 text-left',
    'top-center': 'top-3 left-1/2 -translate-x-1/2 text-center',
    'top-right': 'top-3 right-3 text-right',
    'bottom-left': 'bottom-3 left-3 text-left',
    'bottom-center': 'bottom-3 left-1/2 -translate-x-1/2 text-center',
    'bottom-right': 'bottom-3 right-3 text-right',
  };

  const previewFontFamily =
    fontChoice === 'courier'
      ? 'ui-monospace, SFMono-Regular, Menlo, monospace'
      : fontChoice === 'times'
      ? 'Georgia, "Times New Roman", serif'
      : 'Inter, system-ui, sans-serif';

  const secondaryPos = getOppositeHorizontalPosition(position);

  return (
    <div className="space-y-4 animate-fade-up">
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
              Release to Queue PDFs for Bates Stamping
            </p>
          </div>
        </div>
      )}

      <div className="studio-card rounded-3xl overflow-hidden">
        {queue.length === 0 ? (
          <div className="p-6 sm:p-10">
            <div
              role="button"
              tabIndex={0}
              aria-label="Select PDF documents for batch Bates numbering"
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onClick={() => fileInputRef.current?.click()}
              className="group min-h-[320px] sm:min-h-[360px] flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-300 hover:border-blue-500/70 bg-zinc-50/60 hover:bg-blue-50/20 dark:hover:bg-blue-950/15 p-8 text-center cursor-pointer transition-all"
            >
              {isLoadingFiles ? (
                <div className="flex flex-col items-center gap-3">
                  <Loader2 className="w-8 h-8 animate-spin text-blue-600" aria-hidden="true" />
                  <p className="text-sm font-semibold text-zinc-700">Reading PDF page counts...</p>
                </div>
              ) : (
                <>
                  <div className="w-16 h-16 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 shadow-sm flex items-center justify-center mb-6 group-hover:-translate-y-1 transition-transform">
                    <Hash className="w-7 h-7 text-zinc-900 dark:text-white group-hover:text-blue-600 transition-colors" aria-hidden="true" />
                  </div>
                  <span className="btn-studio-accent inline-flex items-center gap-2 px-7 py-3.5 rounded-2xl font-semibold text-sm sm:text-[15px]">
                    Select One or Multiple PDFs
                  </span>
                  <p className="text-xs sm:text-sm text-zinc-500 mt-4">
                    Drop discovery sets, exhibits, contracts, or medical records anywhere on screen
                  </p>
                  <p className="text-[11px] font-medium text-zinc-400 mt-3 uppercase tracking-wide">
                    Continuous Batch Numbering · Auto Bates Filename · CSV Index Export · 0 Bytes Uploaded
                  </p>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="grid lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-zinc-200/80">
            {/* Left: Production Queue + Live Visual Stamp Preview */}
            <div className="lg:col-span-6 p-5 sm:p-6 bg-zinc-50/60 flex flex-col justify-between gap-5">
              {/* Queued Files List */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-zinc-500">
                      Production Queue ({queue.length} {queue.length === 1 ? 'file' : 'files'} ·{' '}
                      {totalPages} pages)
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isLoadingFiles || isExporting}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 bg-white hover:border-blue-500 text-xs font-semibold text-zinc-700 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                      <span>Add PDFs</span>
                    </button>
                    <button
                      type="button"
                      disabled={isExporting}
                      onClick={clearAll}
                      className="text-xs font-semibold text-zinc-500 hover:text-red-600 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <div className="space-y-2 max-h-[300px] overflow-y-auto pr-1">
                  {productionPlan.map((item, idx) => (
                    <div
                      key={item.id}
                      className="rounded-2xl border border-zinc-200/90 bg-white p-3 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="w-9 h-9 rounded-xl bg-blue-600/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                          <FileText className="w-4 h-4" aria-hidden="true" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-zinc-900 truncate">
                            {idx + 1}. {item.file.name}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px]">
                            <span className="text-zinc-500 tabular-nums">
                              {item.pageCount} {item.pageCount === 1 ? 'pg' : 'pgs'} ·{' '}
                              {formatFileSize(item.file.size)}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-700 dark:text-blue-300 font-mono font-semibold text-[10.5px]">
                              {item.startLabel === item.endLabel
                                ? item.startLabel
                                : `${item.startLabel} → ${item.endLabel}`}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0 || isExporting}
                          onClick={() => moveItem(idx, -1)}
                          aria-label="Move file up"
                          className="p-1.5 rounded-lg hover:bg-zinc-100 disabled:opacity-25 text-zinc-600 cursor-pointer"
                        >
                          <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === queue.length - 1 || isExporting}
                          onClick={() => moveItem(idx, 1)}
                          aria-label="Move file down"
                          className="p-1.5 rounded-lg hover:bg-zinc-100 disabled:opacity-25 text-zinc-600 cursor-pointer"
                        >
                          <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={isExporting}
                          onClick={() => removeItem(item.id)}
                          aria-label="Remove file"
                          className="p-1.5 rounded-lg hover:bg-red-500/10 text-zinc-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Live Page Mockup Preview */}
              <div className="space-y-2 pt-2 border-t border-zinc-200/80">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold uppercase tracking-wider text-zinc-400 text-[11px]">
                    Live Stamp Placement Preview
                  </span>
                  <span className="font-mono text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                    {sampleBates || '000001'}
                  </span>
                </div>

                <div className="flex justify-center py-2">
                  <div className="relative w-52 aspect-[8.5/11] rounded-lg bg-white border border-zinc-300 shadow-md p-5 flex flex-col justify-center gap-2 overflow-hidden">
                    <div className="h-2.5 w-2/3 rounded bg-zinc-200" />
                    <div className="h-1.5 w-full rounded bg-zinc-100" />
                    <div className="h-1.5 w-5/6 rounded bg-zinc-100" />
                    <div className="h-1.5 w-full rounded bg-zinc-100" />
                    <div className="h-1.5 w-3/4 rounded bg-zinc-100 mb-2" />
                    <div className="h-1.5 w-full rounded bg-zinc-100" />
                    <div className="h-1.5 w-4/5 rounded bg-zinc-100" />

                    {/* Bates Stamp Preview */}
                    <span
                      style={{
                        color: textColor,
                        fontFamily: previewFontFamily,
                        fontWeight: isBold ? 700 : 400,
                        fontSize: `${Math.max(8, Math.min(13, fontSize * 0.9))}px`,
                      }}
                      className={`absolute max-w-[85%] truncate leading-none ${
                        whiteBacking ? 'bg-white/95 px-1 py-0.5 rounded-xs shadow-2xs' : ''
                      } ${previewPosClass[position]}`}
                    >
                      {sampleBates || '000001'}
                    </span>

                    {/* Optional Secondary Stamp Preview */}
                    {secondaryText.trim() && (
                      <span
                        style={{
                          color: textColor,
                          fontFamily: previewFontFamily,
                          fontWeight: isBold ? 700 : 400,
                          fontSize: `${Math.max(7, Math.min(11, (fontSize - 1) * 0.85))}px`,
                        }}
                        className={`absolute max-w-[80%] truncate leading-none ${
                          whiteBacking ? 'bg-white/95 px-1 py-0.5 rounded-xs shadow-2xs' : ''
                        } ${previewPosClass[secondaryPos]}`}
                      >
                        {toWinAnsiSafe(secondaryText.trim())}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Right: Bates Configuration & Export */}
            <div className="lg:col-span-6 p-5 sm:p-6 bg-white flex flex-col justify-between gap-5">
              <div className="space-y-4">
                <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                  Bates Number Format
                </p>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="sm:col-span-2 space-y-1">
                    <label htmlFor="bates-prefix" className="block text-xs font-semibold text-zinc-700">
                      Prefix
                    </label>
                    <input
                      id="bates-prefix"
                      type="text"
                      value={prefix}
                      onChange={(e) => setPrefix(e.target.value)}
                      placeholder="PLAINTIFF-"
                      className="w-full bg-zinc-50 border border-zinc-300 rounded-xl px-3 py-2 text-xs font-mono font-semibold"
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="bates-start" className="block text-xs font-semibold text-zinc-700">
                      Start #
                    </label>
                    <input
                      id="bates-start"
                      type="number"
                      min={0}
                      value={startNumber}
                      onChange={(e) => setStartNumber(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full bg-zinc-50 border border-zinc-300 rounded-xl px-3 py-2 text-xs font-mono font-semibold tabular-nums"
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="bates-digits" className="block text-xs font-semibold text-zinc-700">
                      Digits
                    </label>
                    <select
                      id="bates-digits"
                      value={digits}
                      onChange={(e) => setDigits(Number(e.target.value))}
                      className="w-full bg-zinc-50 border border-zinc-300 rounded-xl px-2.5 py-2 text-xs font-semibold"
                    >
                      {[4, 5, 6, 7, 8].map((d) => (
                        <option key={d} value={d}>
                          {d} ({'0'.repeat(d - 1)}1)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <label htmlFor="bates-suffix" className="block text-xs font-semibold text-zinc-700">
                      Suffix (Optional)
                    </label>
                    <input
                      id="bates-suffix"
                      type="text"
                      value={suffix}
                      onChange={(e) => setSuffix(e.target.value)}
                      placeholder="-CONF"
                      className="w-full bg-zinc-50 border border-zinc-300 rounded-xl px-3 py-2 text-xs font-mono font-semibold"
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="bates-sec" className="block text-xs font-semibold text-zinc-700">
                      Opposite Corner Stamp (Optional)
                    </label>
                    <input
                      id="bates-sec"
                      type="text"
                      value={secondaryText}
                      onChange={(e) => setSecondaryText(e.target.value)}
                      placeholder="CONFIDENTIAL"
                      className="w-full bg-zinc-50 border border-zinc-300 rounded-xl px-3 py-2 text-xs font-semibold"
                    />
                  </div>
                </div>

                {/* Position Selector */}
                <div className="space-y-1.5 pt-2 border-t border-zinc-200/80">
                  <span className="block text-xs font-semibold text-zinc-700">Stamp Position</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {POSITION_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setPosition(opt.id)}
                        className={`py-1.5 px-2 rounded-xl border text-[11px] font-semibold transition cursor-pointer ${
                          position === opt.id
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-zinc-50 border-zinc-200 text-zinc-700 hover:border-blue-500'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Font, Size, Margin, Color */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <div className="space-y-1">
                    <label htmlFor="bates-font" className="block text-xs font-semibold text-zinc-700">
                      Font
                    </label>
                    <select
                      id="bates-font"
                      value={fontChoice}
                      onChange={(e) => setFontChoice(e.target.value as FontChoice)}
                      className="w-full bg-zinc-50 border border-zinc-300 rounded-xl px-2.5 py-2 text-xs font-semibold"
                    >
                      <option value="courier">Courier (Mono)</option>
                      <option value="helvetica">Helvetica</option>
                      <option value="times">Times Roman</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="bates-size" className="block text-xs font-semibold text-zinc-700">
                      Size ({fontSize}pt)
                    </label>
                    <input
                      id="bates-size"
                      type="range"
                      min={7}
                      max={18}
                      value={fontSize}
                      onChange={(e) => setFontSize(Number(e.target.value))}
                      className="w-full mt-2"
                    />
                  </div>

                  <div className="col-span-2 sm:col-span-1 space-y-1">
                    <label htmlFor="bates-margin" className="block text-xs font-semibold text-zinc-700">
                      Margin ({marginPt}pt)
                    </label>
                    <input
                      id="bates-margin"
                      type="range"
                      min={10}
                      max={54}
                      value={marginPt}
                      onChange={(e) => setMarginPt(Number(e.target.value))}
                      className="w-full mt-2"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-zinc-700 mr-1">Ink</span>
                    {INK_COLORS.map((c) => (
                      <button
                        key={c.hex}
                        type="button"
                        title={c.label}
                        aria-label={`Ink color ${c.label}`}
                        onClick={() => setTextColor(c.hex)}
                        style={{ backgroundColor: c.hex }}
                        className={`w-5 h-5 rounded-full border-2 cursor-pointer transition ${
                          textColor === c.hex ? 'border-blue-500 scale-110' : 'border-zinc-300'
                        }`}
                      />
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-zinc-700">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isBold}
                        onChange={(e) => setIsBold(e.target.checked)}
                        className="accent-blue-600 rounded"
                      />
                      <span>Bold</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={whiteBacking}
                        onChange={(e) => setWhiteBacking(e.target.checked)}
                        className="accent-blue-600 rounded"
                      />
                      <span>White backing</span>
                    </label>
                  </div>
                </div>

                {/* Production Behavior Toggles */}
                <div className="space-y-2 pt-2 border-t border-zinc-200/80 text-xs">
                  <label className="flex items-center justify-between gap-2 font-semibold text-zinc-700 cursor-pointer">
                    <span>Continue sequence seamlessly across all PDFs</span>
                    <input
                      type="checkbox"
                      checked={continuousAcrossFiles}
                      onChange={(e) => setContinuousAcrossFiles(e.target.checked)}
                      className="w-4 h-4 accent-blue-600 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 font-semibold text-zinc-700 cursor-pointer">
                    <span>Skip cover page (page 1) on each file</span>
                    <input
                      type="checkbox"
                      checked={skipFirstPagePerFile}
                      onChange={(e) => setSkipFirstPagePerFile(e.target.checked)}
                      className="w-4 h-4 accent-blue-600 rounded"
                    />
                  </label>
                  {outputMode === 'zip' && (
                    <label className="flex items-center justify-between gap-2 font-semibold text-zinc-700 cursor-pointer">
                      <span>Auto-rename output PDFs with Bates range</span>
                      <input
                        type="checkbox"
                        checked={renameWithBates}
                        onChange={(e) => setRenameWithBates(e.target.checked)}
                        className="w-4 h-4 accent-blue-600 rounded"
                      />
                    </label>
                  )}
                </div>

                {/* Export Mode Switcher */}
                <div className="grid grid-cols-2 bg-zinc-200/70 dark:bg-zinc-800 p-0.5 rounded-xl gap-0.5 text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setOutputMode('zip')}
                    className={`inline-flex items-center justify-center gap-1.5 py-2 px-2 rounded-[10px] transition cursor-pointer ${
                      outputMode === 'zip'
                        ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-white shadow-xs'
                        : 'text-zinc-600'
                    }`}
                  >
                    <Archive className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Individual PDFs {queue.length > 1 ? '(ZIP)' : ''}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setOutputMode('merged')}
                    className={`inline-flex items-center justify-center gap-1.5 py-2 px-2 rounded-[10px] transition cursor-pointer ${
                      outputMode === 'merged'
                        ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-white shadow-xs'
                        : 'text-zinc-600'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Single Merged PDF</span>
                  </button>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="space-y-2.5 pt-3 border-t border-zinc-200/80">
                {statusMsg && (
                  <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 flex items-start gap-1.5">
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{statusMsg}</span>
                  </p>
                )}

                <div className="flex flex-col sm:flex-row gap-2">
                  <button
                    type="button"
                    disabled={isExporting || queue.length === 0}
                    onClick={handleExportCsvIndex}
                    title="Download a CSV production log listing every file and its Bates range"
                    className="sm:w-auto py-3 px-4 rounded-xl border border-zinc-200 bg-white hover:bg-zinc-100 disabled:opacity-40 text-xs font-semibold text-zinc-700 inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600" aria-hidden="true" />
                    <span>Index .CSV</span>
                  </button>

                  <button
                    type="button"
                    disabled={isExporting || queue.length === 0}
                    onClick={() => void handleApplyBates()}
                    className="btn-studio-accent flex-1 py-3 px-5 rounded-xl disabled:opacity-40 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {isExporting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        <span>{progressText || 'Stamping PDFs...'}</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-4 h-4" aria-hidden="true" />
                        <span>
                          {outputMode === 'merged'
                            ? `Stamp & Merge (${totalPages} Pages)`
                            : queue.length > 1
                            ? `Apply Bates & Download ZIP (${queue.length})`
                            : 'Apply Bates & Download PDF'}
                        </span>
                      </>
                    )}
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

      {/* Verifiable Zero-Upload Privacy Bar */}
      <div className="flex flex-col items-center gap-2">
        <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-zinc-500">
          <span className="inline-flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
            <span>0 bytes uploaded · Lossless vector Bates stamping runs 100% locally</span>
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
            <strong>Built for attorney-client privilege &amp; NDA compliance:</strong> Press{' '}
            <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-[11px] font-semibold">
              F12
            </kbd>{' '}
            → open the <strong>Network</strong> tab (or turn off your Wi-Fi), then Bates-stamp an
            entire discovery set. Zero bytes are ever uploaded, and original vector text stays
            completely crisp and searchable.
          </div>
        )}
      </div>
    </div>
  );
}
