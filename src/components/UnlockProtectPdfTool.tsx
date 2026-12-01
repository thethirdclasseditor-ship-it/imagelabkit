import React, { useState, useRef, useEffect } from 'react';
import {
  Upload,
  Download,
  Archive,
  Lock,
  Unlock,
  Eye,
  EyeOff,
  Trash2,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ShieldCheck,
  FileText,
  Plus,
  KeyRound,
} from 'lucide-react';
import qpdfWasmUrl from '@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url';
import { formatFileSize } from '../engine/imageEngine';
import { validatePdfFileSync, validatePdfMagicBytes } from '../engine/pdfEngine';

export type SecurityMode = 'unlock' | 'protect';
type PrintPerm = 'full' | 'low' | 'none';
type ModifyPerm = 'all' | 'annotate' | 'form' | 'assembly' | 'none';

interface QpdfModuleLike {
  FS: {
    writeFile: (path: string, data: Uint8Array) => void;
    readFile: (path: string) => Uint8Array;
    unlink: (path: string) => void;
    analyzePath?: (path: string) => { exists: boolean };
  };
  callMain: (args: string[]) => number;
}

type QpdfFactory = (opts: {
  locateFile: (path: string) => string;
  noInitialRun?: boolean;
}) => Promise<QpdfModuleLike>;

interface SecurityFileItem {
  id: string;
  file: File;
  status: 'ready' | 'processing' | 'done' | 'error';
  outputBlob?: Blob;
  outputName?: string;
  error?: string;
}

interface UnlockProtectPdfToolProps {
  initialMode?: SecurityMode;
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

function generateRandomOwnerKey(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
  const buf = new Uint8Array(20);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(buf, (b) => chars[b % chars.length]).join('');
}

function getPasswordStrength(pw: string): { label: string; pct: number; color: string } {
  if (!pw) return { label: '', pct: 0, color: 'bg-zinc-200' };
  let score = 0;
  if (pw.length >= 6) score += 25;
  if (pw.length >= 10) score += 20;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score += 20;
  if (/\d/.test(pw)) score += 15;
  if (/[^A-Za-z0-9]/.test(pw)) score += 20;

  if (score < 45) return { label: 'Weak', pct: Math.max(20, score), color: 'bg-red-500' };
  if (score < 75) return { label: 'Good', pct: score, color: 'bg-amber-500' };
  return { label: 'Strong (AES-256)', pct: 100, color: 'bg-emerald-500' };
}

/** Runs QPDF in a fresh isolated Emscripten instance per file so passwords never leak across runs */
async function runQpdfTask(inputBytes: Uint8Array, args: string[]): Promise<Uint8Array> {
  const mod = (await import('@neslinesli93/qpdf-wasm')) as unknown as {
    default?: QpdfFactory;
  };
  const createQpdf: QpdfFactory =
    typeof mod === 'function' ? (mod as unknown as QpdfFactory) : (mod.default as QpdfFactory);

  if (typeof createQpdf !== 'function') {
    throw new Error('Could not initialize local QPDF WebAssembly module.');
  }

  const qpdf = await createQpdf({
    locateFile: () => qpdfWasmUrl,
    noInitialRun: true,
  });

  const inPath = '/input.pdf';
  const outPath = '/output.pdf';
  qpdf.FS.writeFile(inPath, inputBytes);

  let exitCode = 0;
  try {
    exitCode = qpdf.callMain(args);
  } catch (err) {
    const maybeStatus = (err as { status?: number })?.status;
    if (typeof maybeStatus === 'number') {
      exitCode = maybeStatus;
    } else {
      throw err;
    }
  }

  // QPDF returns 0 for clean success and 3 for succeeded-with-warnings
  if (exitCode !== 0 && exitCode !== 3) {
    throw new Error(`QPDF_EXIT_${exitCode}`);
  }

  const outData = qpdf.FS.readFile(outPath);
  const copy = new Uint8Array(outData.byteLength);
  copy.set(outData);

  try {
    qpdf.FS.unlink(inPath);
    qpdf.FS.unlink(outPath);
  } catch {
    // ignore MEMFS cleanup errors
  }

  if (copy.byteLength === 0) {
    throw new Error('QPDF_EMPTY_OUTPUT');
  }
  return copy;
}

export default function UnlockProtectPdfTool({
  initialMode = 'unlock',
}: UnlockProtectPdfToolProps) {
  const [mode, setMode] = useState<SecurityMode>(initialMode);
  const [items, setItems] = useState<SecurityFileItem[]>([]);

  // Unlock settings
  const [unlockPassword, setUnlockPassword] = useState<string>('');
  const [showUnlockPass, setShowUnlockPass] = useState<boolean>(false);

  // Protect (AES-256) settings
  const [userPassword, setUserPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [ownerPassword, setOwnerPassword] = useState<string>('');
  const [currentPdfPassword, setCurrentPdfPassword] = useState<string>('');
  const [showProtectPass, setShowProtectPass] = useState<boolean>(false);
  const [printPerm, setPrintPerm] = useState<PrintPerm>('full');
  const [modifyPerm, setModifyPerm] = useState<ModifyPerm>('all');
  const [allowExtract, setAllowExtract] = useState<boolean>(true);
  const [allowAnnotate, setAllowAnnotate] = useState<boolean>(true);

  // UI state
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [isZipping, setIsZipping] = useState<boolean>(false);
  const [progressText, setProgressText] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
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

    const valid: SecurityFileItem[] = [];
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
      valid.push({
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        status: 'ready',
      });
    }

    if (valid.length > 0) {
      setItems((prev) => [...prev, ...valid]);
    }
    if (errors.length > 0) {
      setErrorMsg(errors[0]);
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

  const switchMode = (nextMode: SecurityMode) => {
    if (isProcessing) return;
    setMode(nextMode);
    setErrorMsg(null);
    setStatusMsg(null);
    setItems((prev) =>
      prev.map((it) => ({
        ...it,
        status: 'ready',
        outputBlob: undefined,
        outputName: undefined,
        error: undefined,
      }))
    );
  };

  const removeItem = (id: string) => {
    setItems((prev) => prev.filter((it) => it.id !== id));
  };

  const clearAll = () => {
    setItems([]);
    setErrorMsg(null);
    setStatusMsg(null);
  };

  const handleRunSecurity = async () => {
    if (items.length === 0) return;
    setErrorMsg(null);
    setStatusMsg(null);

    if (mode === 'protect') {
      if (!userPassword) {
        setErrorMsg('Enter an open password to encrypt your PDF with AES-256.');
        return;
      }
      if (userPassword !== confirmPassword) {
        setErrorMsg('Passwords do not match. Please confirm your password.');
        return;
      }
      if (userPassword.startsWith('-') || ownerPassword.startsWith('-')) {
        setErrorMsg('For QPDF compatibility, passwords cannot start with a hyphen (-).');
        return;
      }
    }

    setIsProcessing(true);
    let successCount = 0;
    const processedResults: { name: string; blob: Blob }[] = [];

    const hasRestrictions =
      printPerm !== 'full' || modifyPerm !== 'all' || !allowExtract || !allowAnnotate;
    const effectiveOwnerPass =
      ownerPassword || (hasRestrictions ? generateRandomOwnerKey() : userPassword);

    for (let i = 0; i < items.length; i++) {
      const target = items[i];
      setProgressText(
        `${mode === 'unlock' ? 'Unlocking' : 'Encrypting (AES-256)'} ${i + 1} of ${items.length}: ${target.file.name}`
      );
      setItems((prev) =>
        prev.map((it) =>
          it.id === target.id ? { ...it, status: 'processing', error: undefined } : it
        )
      );

      try {
        const inputBytes = new Uint8Array(await target.file.arrayBuffer());
        const baseName = target.file.name.replace(/\.pdf$/i, '');

        let args: string[];
        let outName: string;

        if (mode === 'unlock') {
          args = unlockPassword
            ? [`--password=${unlockPassword}`, '--decrypt', '/input.pdf', '/output.pdf']
            : ['--decrypt', '/input.pdf', '/output.pdf'];
          outName = `${baseName}_unlocked.pdf`;
        } else {
          args = [
            ...(currentPdfPassword ? [`--password=${currentPdfPassword}`] : []),
            '/input.pdf',
            '--encrypt',
            userPassword,
            effectiveOwnerPass,
            '256',
            `--print=${printPerm}`,
            `--modify=${modifyPerm}`,
            `--extract=${allowExtract ? 'y' : 'n'}`,
            `--annotate=${allowAnnotate ? 'y' : 'n'}`,
            `--form=${allowAnnotate ? 'y' : 'n'}`,
            '--',
            '/output.pdf',
          ];
          outName = `${baseName}_protected.pdf`;
        }

        const outBytes = await runQpdfTask(inputBytes, args);
        const blob = new Blob([outBytes.slice().buffer], { type: 'application/pdf' });
        successCount++;
        processedResults.push({ name: outName, blob });

        setItems((prev) =>
          prev.map((it) =>
            it.id === target.id
              ? { ...it, status: 'done', outputBlob: blob, outputName: outName, error: undefined }
              : it
          )
        );
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : '';
        let friendly: string;
        if (mode === 'unlock') {
          friendly = unlockPassword
            ? 'Incorrect password (passwords are case-sensitive) or unsupported certificate encryption.'
            : 'This PDF requires a user open password. Enter the password above and try again.';
        } else if (rawMsg.includes('QPDF_EXIT_')) {
          friendly =
            'Could not encrypt this PDF. If it is already password-protected, enter its current password under Advanced.';
        } else {
          friendly = 'Could not process this PDF locally. Verify the file is not corrupted.';
        }

        setItems((prev) =>
          prev.map((it) =>
            it.id === target.id ? { ...it, status: 'error', error: friendly } : it
          )
        );
      }
    }

    setIsProcessing(false);
    setProgressText('');

    if (successCount === 1 && items.length === 1 && processedResults.length === 1) {
      triggerDownload(processedResults[0].blob, processedResults[0].name);
      setStatusMsg(
        `${mode === 'unlock' ? 'Unlocked' : 'Protected with AES-256'}: "${processedResults[0].name}" (${formatFileSize(processedResults[0].blob.size)})`
      );
    } else if (successCount > 0) {
      setStatusMsg(
        `Completed ${successCount} of ${items.length} PDFs locally. Download individual files or all as ZIP below.`
      );
    }
  };

  const completedItems = items.filter((it) => it.status === 'done' && it.outputBlob && it.outputName);

  const handleDownloadAllZip = async () => {
    if (completedItems.length === 0) return;
    if (completedItems.length === 1) {
      triggerDownload(completedItems[0].outputBlob!, completedItems[0].outputName!);
      return;
    }
    setIsZipping(true);
    try {
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      const used = new Set<string>();
      completedItems.forEach((it, idx) => {
        let name = it.outputName!;
        if (used.has(name.toLowerCase())) name = `${idx + 1}_${name}`;
        used.add(name.toLowerCase());
        zip.file(name, it.outputBlob!);
      });
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      triggerDownload(
        zipBlob,
        `imagelabkit_${mode === 'unlock' ? 'unlocked' : 'protected'}_pdfs.zip`
      );
    } finally {
      setIsZipping(false);
    }
  };

  const strength = getPasswordStrength(userPassword);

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
              Release to {mode === 'unlock' ? 'Unlock' : 'Protect'} PDF Locally
            </p>
          </div>
        </div>
      )}

      {/* Mode Switcher */}
      <div className="flex justify-center">
        <div className="inline-flex bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 p-1 rounded-2xl gap-1">
          <button
            type="button"
            onClick={() => switchMode('unlock')}
            className={`inline-flex items-center gap-1.5 px-5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition cursor-pointer ${
              mode === 'unlock'
                ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-white shadow-xs'
                : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-white'
            }`}
          >
            <Unlock className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
            <span>Unlock PDF</span>
          </button>
          <button
            type="button"
            onClick={() => switchMode('protect')}
            className={`inline-flex items-center gap-1.5 px-5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition cursor-pointer ${
              mode === 'protect'
                ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-white shadow-xs'
                : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-white'
            }`}
          >
            <Lock className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
            <span>Protect PDF (AES-256)</span>
          </button>
        </div>
      </div>

      <div className="studio-card rounded-3xl overflow-hidden">
        {items.length === 0 ? (
          <div className="p-6 sm:p-10">
            <div
              role="button"
              tabIndex={0}
              aria-label={mode === 'unlock' ? 'Select locked PDF files' : 'Select PDF files to password protect'}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onClick={() => fileInputRef.current?.click()}
              className="group min-h-[300px] sm:min-h-[340px] flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-300 hover:border-blue-500/70 bg-zinc-50/60 hover:bg-blue-50/20 dark:hover:bg-blue-950/15 p-8 text-center cursor-pointer transition-all"
            >
              <div className="w-16 h-16 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 shadow-sm flex items-center justify-center mb-6 group-hover:-translate-y-1 transition-transform">
                {mode === 'unlock' ? (
                  <Unlock className="w-7 h-7 text-zinc-900 dark:text-white group-hover:text-blue-600 transition-colors" aria-hidden="true" />
                ) : (
                  <Lock className="w-7 h-7 text-zinc-900 dark:text-white group-hover:text-blue-600 transition-colors" aria-hidden="true" />
                )}
              </div>
              <span className="btn-studio-accent inline-flex items-center gap-2 px-7 py-3.5 rounded-2xl font-semibold text-sm sm:text-[15px]">
                {mode === 'unlock' ? 'Select Locked PDF(s)' : 'Select PDF(s) to Protect'}
              </span>
              <p className="text-xs sm:text-sm text-zinc-500 mt-4">
                {mode === 'unlock'
                  ? 'Drop bank statements, e-Aadhaar, NID, or credit card PDFs anywhere on screen'
                  : 'Drop confidential contracts, payslips, or tax returns to lock with AES-256'}
              </p>
              <p className="text-[11px] font-medium text-zinc-400 mt-3 uppercase tracking-wide">
                Powered by Local QPDF WebAssembly · Unlimited Batch · 0 Bytes Uploaded
              </p>
            </div>
          </div>
        ) : (
          <div className="grid lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-zinc-200/80">
            {/* Left: File Queue */}
            <div className="lg:col-span-6 p-5 sm:p-6 bg-zinc-50/60 flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-zinc-500">
                    PDF Queue ({items.length})
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isProcessing}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 bg-white hover:border-blue-500 text-xs font-semibold text-zinc-700 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                      <span>Add PDFs</span>
                    </button>
                    <button
                      type="button"
                      disabled={isProcessing}
                      onClick={clearAll}
                      className="text-xs font-semibold text-zinc-500 hover:text-red-600 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                  {items.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-2xl border border-zinc-200/90 bg-white p-3.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <div className="w-9 h-9 rounded-xl bg-blue-600/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                            <FileText className="w-4 h-4" aria-hidden="true" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-bold text-zinc-900 truncate">
                              {item.file.name}
                            </p>
                            <p className="text-[11px] text-zinc-500 tabular-nums">
                              {formatFileSize(item.file.size)}
                              {item.status === 'done' && item.outputBlob
                                ? ` → ${formatFileSize(item.outputBlob.size)}`
                                : ''}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {item.status === 'processing' && (
                            <Loader2 className="w-4 h-4 animate-spin text-blue-600" aria-hidden="true" />
                          )}
                          {item.status === 'done' && item.outputBlob && item.outputName && (
                            <button
                              type="button"
                              onClick={() => triggerDownload(item.outputBlob!, item.outputName!)}
                              className="btn-studio-primary inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Save</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isProcessing}
                            onClick={() => removeItem(item.id)}
                            aria-label={`Remove ${item.file.name}`}
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-red-600 hover:bg-red-500/10 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      {item.status === 'error' && item.error && (
                        <p className="text-[11.5px] text-red-600 dark:text-red-400 flex items-start gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                          <span>{item.error}</span>
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {completedItems.length > 1 && (
                <button
                  type="button"
                  disabled={isZipping}
                  onClick={() => void handleDownloadAllZip()}
                  className="btn-studio-primary w-full py-2.5 px-4 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isZipping ? (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Archive className="w-4 h-4" aria-hidden="true" />
                  )}
                  <span>Download All {completedItems.length} PDFs as ZIP</span>
                </button>
              )}
            </div>

            {/* Right: Password & Encryption Controls */}
            <div className="lg:col-span-6 p-5 sm:p-6 bg-white flex flex-col justify-between gap-5">
              {mode === 'unlock' ? (
                <div className="space-y-4">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                      Unlock Settings
                    </p>
                    <p className="text-xs text-zinc-500 mt-1 leading-relaxed">
                      Enter the PDF open password to permanently remove encryption. Leave blank if
                      the file opens without a password and only blocks printing or copying (owner lock).
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="unlock-pass"
                      className="block text-xs font-semibold text-zinc-700"
                    >
                      PDF Password (Optional for Owner-Locked PDFs)
                    </label>
                    <div className="relative">
                      <KeyRound
                        className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                        aria-hidden="true"
                      />
                      <input
                        id="unlock-pass"
                        type={showUnlockPass ? 'text' : 'password'}
                        value={unlockPassword}
                        onChange={(e) => setUnlockPassword(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleRunSecurity();
                          }
                        }}
                        placeholder="Enter DOB / PAN / statement password..."
                        autoComplete="off"
                        className="w-full bg-zinc-50 border border-zinc-300 rounded-xl pl-9 pr-10 py-2.5 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                      />
                      <button
                        type="button"
                        aria-label="Toggle password visibility"
                        onClick={() => setShowUnlockPass((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-zinc-500 hover:text-zinc-900 cursor-pointer"
                      >
                        {showUnlockPass ? (
                          <EyeOff className="w-4 h-4" aria-hidden="true" />
                        ) : (
                          <Eye className="w-4 h-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="rounded-2xl bg-blue-50/70 dark:bg-blue-950/25 border border-blue-200/80 dark:border-blue-900/50 p-3.5 text-xs text-blue-900 dark:text-blue-200 space-y-1">
                    <p className="font-bold">Common Bank &amp; e-Aadhaar Password Tips:</p>
                    <p className="text-[11.5px] opacity-90">
                      • <strong>e-Aadhaar:</strong> First 4 letters of name in CAPS + Birth Year (e.g. <code>RAVI1996</code>)<br />
                      • <strong>Bank Statements:</strong> Usually Date of Birth (<code>DDMMYYYY</code>) or Account/Customer ID
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                      AES-256 Encryption
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowProtectPass((v) => !v)}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline cursor-pointer"
                    >
                      {showProtectPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      <span>{showProtectPass ? 'Hide' : 'Show'} passwords</span>
                    </button>
                  </div>

                  <div className="grid sm:grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <label htmlFor="protect-pw" className="block text-xs font-semibold text-zinc-700">
                        Open Password *
                      </label>
                      <input
                        id="protect-pw"
                        type={showProtectPass ? 'text' : 'password'}
                        value={userPassword}
                        onChange={(e) => setUserPassword(e.target.value)}
                        placeholder="Required to open PDF"
                        autoComplete="new-password"
                        className="w-full bg-zinc-50 border border-zinc-300 rounded-xl px-3 py-2 text-xs font-medium"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="protect-pw2" className="block text-xs font-semibold text-zinc-700">
                        Confirm Password *
                      </label>
                      <input
                        id="protect-pw2"
                        type={showProtectPass ? 'text' : 'password'}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="Re-enter password"
                        autoComplete="new-password"
                        className="w-full bg-zinc-50 border border-zinc-300 rounded-xl px-3 py-2 text-xs font-medium"
                      />
                    </div>
                  </div>

                  {userPassword && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-500 font-medium">Password Strength</span>
                        <span className="font-bold text-zinc-700">{strength.label}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                        <div
                          className={`h-full transition-all ${strength.color}`}
                          style={{ width: `${strength.pct}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Granular PDF Permissions */}
                  <div className="space-y-2.5 pt-2 border-t border-zinc-200/80">
                    <span className="block text-xs font-semibold text-zinc-700">
                      Document Permissions
                    </span>
                    <div className="grid grid-cols-2 gap-2.5 text-xs">
                      <div className="space-y-1">
                        <label htmlFor="perm-print" className="block text-[11px] font-semibold text-zinc-500">
                          Printing
                        </label>
                        <select
                          id="perm-print"
                          value={printPerm}
                          onChange={(e) => setPrintPerm(e.target.value as PrintPerm)}
                          className="w-full bg-zinc-50 border border-zinc-300 rounded-xl px-2.5 py-2 text-xs font-semibold"
                        >
                          <option value="full">Allow High-Res Print</option>
                          <option value="low">Low-Res Print Only</option>
                          <option value="none">Disable Printing</option>
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label htmlFor="perm-mod" className="block text-[11px] font-semibold text-zinc-500">
                          Editing
                        </label>
                        <select
                          id="perm-mod"
                          value={modifyPerm}
                          onChange={(e) => setModifyPerm(e.target.value as ModifyPerm)}
                          className="w-full bg-zinc-50 border border-zinc-300 rounded-xl px-2.5 py-2 text-xs font-semibold"
                        >
                          <option value="all">Allow All Edits</option>
                          <option value="form">Fill Forms Only</option>
                          <option value="annotate">Comments &amp; Forms</option>
                          <option value="none">Lock All Editing</option>
                        </select>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-4 text-xs font-semibold text-zinc-700 pt-1">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={allowExtract}
                          onChange={(e) => setAllowExtract(e.target.checked)}
                          className="accent-blue-600 rounded"
                        />
                        <span>Allow text copying</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={allowAnnotate}
                          onChange={(e) => setAllowAnnotate(e.target.checked)}
                          className="accent-blue-600 rounded"
                        />
                        <span>Allow annotations &amp; forms</span>
                      </label>
                    </div>
                  </div>

                  {/* Advanced Optional Owner / Existing Password */}
                  <details className="rounded-2xl border border-zinc-200/80 bg-zinc-50/70 px-3.5 py-2.5 text-xs">
                    <summary className="font-semibold text-zinc-600 cursor-pointer select-none">
                      Advanced: Separate Owner Password / Re-encrypt Locked PDF
                    </summary>
                    <div className="grid sm:grid-cols-2 gap-2.5 pt-3">
                      <div className="space-y-1">
                        <label htmlFor="owner-pw" className="block text-[11px] font-semibold text-zinc-500">
                          Owner Password (Optional)
                        </label>
                        <input
                          id="owner-pw"
                          type={showProtectPass ? 'text' : 'password'}
                          value={ownerPassword}
                          onChange={(e) => setOwnerPassword(e.target.value)}
                          placeholder="Auto-generated if restricted"
                          className="w-full bg-white border border-zinc-300 rounded-xl px-2.5 py-1.5 text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <label htmlFor="cur-pw" className="block text-[11px] font-semibold text-zinc-500">
                          Current Password (If Already Locked)
                        </label>
                        <input
                          id="cur-pw"
                          type={showProtectPass ? 'text' : 'password'}
                          value={currentPdfPassword}
                          onChange={(e) => setCurrentPdfPassword(e.target.value)}
                          placeholder="Leave blank if unlocked"
                          className="w-full bg-white border border-zinc-300 rounded-xl px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    </div>
                  </details>
                </div>
              )}

              {/* Execute Button */}
              <div className="space-y-2.5 pt-3 border-t border-zinc-200/80">
                {statusMsg && (
                  <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 flex items-start gap-1.5">
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{statusMsg}</span>
                  </p>
                )}

                <button
                  type="button"
                  disabled={isProcessing || items.length === 0}
                  onClick={() => void handleRunSecurity()}
                  className="btn-studio-accent w-full py-3 px-5 rounded-xl disabled:opacity-40 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isProcessing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      <span>{progressText || 'Running QPDF locally...'}</span>
                    </>
                  ) : mode === 'unlock' ? (
                    <>
                      <Unlock className="w-4 h-4" aria-hidden="true" />
                      <span>
                        Unlock {items.length} {items.length === 1 ? 'PDF' : 'PDFs'} Locally
                      </span>
                    </>
                  ) : (
                    <>
                      <Lock className="w-4 h-4" aria-hidden="true" />
                      <span>
                        Encrypt {items.length} {items.length === 1 ? 'PDF' : 'PDFs'} with AES-256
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
            <span>0 bytes uploaded · Passwords &amp; PDFs stay 100% inside your browser RAM</span>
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
            <strong>Why never type banking passwords into server-based PDF tools:</strong> Press{' '}
            <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-[11px] font-semibold">
              F12
            </kbd>{' '}
            → open the <strong>Network</strong> tab (or switch on Airplane Mode after the QPDF
            WebAssembly module loads). Neither your PDF file nor your password is ever transmitted
            over the internet.
          </div>
        )}
      </div>
    </div>
  );
}
