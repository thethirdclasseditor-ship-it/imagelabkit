import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Upload,
  Download,
  Sparkles,
  Lock,
  Loader2,
  AlertCircle,
  ShieldCheck,
  Trash2,
  SlidersHorizontal,
  Layers,
  Cpu,
  RotateCcw,
  Eye,
  Scissors,
  Palette,
} from 'lucide-react';
import {
  formatFileSize,
  MAX_SAFE_CANVAS_PIXELS,
  normalizeImageBlob,
} from '../engine/imageEngine';
import ContinueToMenu from './ContinueToMenu';

type BackdropMode = 'transparent' | 'color' | 'blur';
type ExportFormat = 'image/png' | 'image/jpeg' | 'image/webp';

interface AlphaMaskData {
  width: number;
  height: number;
  data: Float32Array;
}

interface SourceInfo {
  name: string;
  width: number;
  height: number;
  sizeBytes: number;
}

interface TransformersModuleLike {
  AutoModel: {
    from_pretrained: (
      modelId: string,
      opts?: Record<string, unknown>
    ) => Promise<(inputs: Record<string, unknown>) => Promise<Record<string, unknown>>>;
  };
  AutoProcessor: {
    from_pretrained: (
      modelId: string,
      opts?: Record<string, unknown>
    ) => Promise<(image: unknown) => Promise<{ pixel_values: unknown }>>;
  };
  RawImage: {
    fromURL: (url: string) => Promise<unknown>;
  };
  env: {
    allowLocalModels: boolean;
    useBrowserCache: boolean;
    backends?: {
      onnx?: {
        wasm?: {
          numThreads?: number;
        };
      };
    };
  };
}

interface LoadedEngine {
  model: (inputs: Record<string, unknown>) => Promise<Record<string, unknown>>;
  processor: (image: unknown) => Promise<{ pixel_values: unknown }>;
  RawImage: { fromURL: (url: string) => Promise<unknown> };
  backend: 'webgpu' | 'wasm';
}

const MODEL_ID = 'Xenova/modnet';
const TRANSFORMERS_CDN_URLS = [
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/transformers.min.js',
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3/+esm',
];
const SUPPORTED_IMAGE_EXT = /\.(jpe?g|jfif|png|webp|avif|gif|bmp|heic|heif)$/i;

const COLOR_SWATCHES: { hex: string; label: string }[] = [
  { hex: '#ffffff', label: 'Pure White (Passport / Amazon)' },
  { hex: '#dceeff', label: 'ID Studio Blue' },
  { hex: '#e4e4e7', label: 'Studio Light Grey' },
  { hex: '#09090b', label: 'Studio Black' },
  { hex: '#fef3c7', label: 'Warm Cream' },
  { hex: '#dcfce7', label: 'Mint' },
];

// Singleton caches so repeated photos run instantly without reloading the runtime or weights
let transformersCache: TransformersModuleLike | null = null;
let engineCache: LoadedEngine | null = null;
let enginePromise: Promise<LoadedEngine> | null = null;

function isSupportedImageFile(file: File): boolean {
  return file.type.startsWith('image/') || SUPPORTED_IMAGE_EXT.test(file.name);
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

async function loadTransformersRuntime(): Promise<TransformersModuleLike> {
  if (transformersCache) return transformersCache;

  let lastErr: unknown = null;
  for (const url of TRANSFORMERS_CDN_URLS) {
    try {
      const mod = (await import(/* @vite-ignore */ url)) as unknown as TransformersModuleLike;
      if (mod && mod.AutoModel && mod.AutoProcessor && mod.RawImage && mod.env) {
        transformersCache = mod;
        return mod;
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error('Failed to load browser AI runtime from CDN.');
}

async function detectWebGpu(): Promise<boolean> {
  try {
    const nav = navigator as Navigator & {
      gpu?: { requestAdapter: () => Promise<unknown | null> };
    };
    if (!nav.gpu) return false;
    const adapter = await nav.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function getBackgroundEngine(
  onProgress: (pct: number, label: string) => void
): Promise<LoadedEngine> {
  if (engineCache) return engineCache;
  if (enginePromise) return enginePromise;

  enginePromise = (async () => {
    onProgress(5, 'Initializing local AI runtime...');
    const { AutoModel, AutoProcessor, RawImage, env } = await loadTransformersRuntime();

    env.allowLocalModels = false;
    env.useBrowserCache = true;

    // Keep single-threaded WASM when not Cross-Origin Isolated (preserves Safari & AdSense compatibility)
    if (env.backends?.onnx?.wasm && !window.crossOriginIsolated) {
      env.backends.onnx.wasm.numThreads = 1;
    }

    const fileProgress = new Map<string, { loaded: number; total: number }>();
    const progress_callback = (info: {
      status?: string;
      file?: string;
      progress?: number;
      loaded?: number;
      total?: number;
    }) => {
      if (info.status === 'progress' && info.file) {
        if (typeof info.loaded === 'number' && typeof info.total === 'number' && info.total > 0) {
          fileProgress.set(info.file, { loaded: info.loaded, total: info.total });
          let sumLoaded = 0;
          let sumTotal = 0;
          fileProgress.forEach((v) => {
            sumLoaded += v.loaded;
            sumTotal += v.total;
          });
          const pct = Math.max(8, Math.min(96, Math.round((sumLoaded / sumTotal) * 100)));
          const mbLoaded = (sumLoaded / (1024 * 1024)).toFixed(1);
          const mbTotal = (sumTotal / (1024 * 1024)).toFixed(1);
          onProgress(
            pct,
            `Downloading local AI model (${mbLoaded} / ${mbTotal} MB · cached after 1st run)...`
          );
        } else if (typeof info.progress === 'number') {
          onProgress(
            Math.max(8, Math.min(96, Math.round(info.progress))),
            `Downloading local AI model (${Math.round(info.progress)}%)...`
          );
        }
      } else if (info.status === 'ready') {
        onProgress(98, 'Warming up neural segmentation...');
      }
    };

    const processor = await AutoProcessor.from_pretrained(MODEL_ID, {
      progress_callback,
    });

    const hasWebGpu = await detectWebGpu();
    let backend: 'webgpu' | 'wasm' = hasWebGpu ? 'webgpu' : 'wasm';
    let model: LoadedEngine['model'];

    if (hasWebGpu) {
      try {
        model = await AutoModel.from_pretrained(MODEL_ID, {
          device: 'webgpu',
          dtype: 'fp32',
          progress_callback,
        });
      } catch {
        backend = 'wasm';
        onProgress(85, 'Switching to universal WebAssembly engine...');
        model = await AutoModel.from_pretrained(MODEL_ID, {
          device: 'wasm',
          dtype: 'fp32',
          progress_callback,
        });
      }
    } else {
      model = await AutoModel.from_pretrained(MODEL_ID, {
        device: 'wasm',
        dtype: 'fp32',
        progress_callback,
      });
    }

    const loaded: LoadedEngine = {
      model,
      processor,
      RawImage,
      backend,
    };
    engineCache = loaded;
    return loaded;
  })();

  try {
    return await enginePromise;
  } catch (err) {
    enginePromise = null;
    throw err;
  }
}

export default function BackgroundRemoverTool() {
  const [sourceImg, setSourceImg] = useState<HTMLImageElement | null>(null);
  const [sourceInfo, setSourceInfo] = useState<SourceInfo | null>(null);
  const [sourcePreviewUrl, setSourcePreviewUrl] = useState<string>('');
  const [alphaMask, setAlphaMask] = useState<AlphaMaskData | null>(null);
  const [activeBackend, setActiveBackend] = useState<'webgpu' | 'wasm' | null>(null);

  // Studio Backdrop & Edge Refine Controls (all real-time, zero re-inference!)
  const [backdrop, setBackdrop] = useState<BackdropMode>('transparent');
  const [bgColor, setBgColor] = useState<string>('#ffffff');
  const [blurStrength, setBlurStrength] = useState<number>(14);
  const [edgeContrast, setEdgeContrast] = useState<number>(15); // -20..60
  const [edgeFeather, setEdgeFeather] = useState<number>(0); // 0..5 px
  const [autoTrim, setAutoTrim] = useState<boolean>(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat>('image/png');

  // Compare & Output state
  const [compareMode, setCompareMode] = useState<boolean>(false);
  const [splitPct, setSplitPct] = useState<number>(50);
  const [outputUrl, setOutputUrl] = useState<string>('');
  const [outputBlob, setOutputBlob] = useState<Blob | null>(null);
  const [outputDims, setOutputDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [inferenceMs, setInferenceMs] = useState<number>(0);

  // Loading & Error state
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [loadPct, setLoadPct] = useState<number>(0);
  const [statusLabel, setStatusLabel] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isGlobalDragging, setIsGlobalDragging] = useState<boolean>(false);
  const [showPrivacyVerify, setShowPrivacyVerify] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const sourceUrlRef = useRef<string>('');
  const outputUrlRef = useRef<string>('');
  const dragDepthRef = useRef<number>(0);
  const runSeqRef = useRef<number>(0);
  const loadHandlerRef = useRef<(file: File) => void>(() => {});

  useEffect(() => {
    return () => {
      runSeqRef.current++;
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
      if (outputUrlRef.current) URL.revokeObjectURL(outputUrlRef.current);
    };
  }, []);

  /** Runs local MODNet neural inference on an uploaded image (full-res preserved for compositing) */
  const handleLoadImage = useCallback(async (file: File) => {
    setErrorMsg(null);
    if (!isSupportedImageFile(file)) {
      setErrorMsg('Please upload a valid photo (JPG, PNG, WEBP, AVIF, HEIC, or BMP).');
      return;
    }

    const seq = ++runSeqRef.current;
    setIsProcessing(true);
    setAlphaMask(null);
    setOutputBlob(null);
    setLoadPct(4);
    setStatusLabel('Decoding image locally...');

    let nextSrcUrl = '';
    let inferUrl = '';

    try {
      const normalized = await normalizeImageBlob(file);
      nextSrcUrl = URL.createObjectURL(normalized);

      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode this image file.'));
        el.src = nextSrcUrl;
      });

      if (runSeqRef.current !== seq) {
        URL.revokeObjectURL(nextSrcUrl);
        return;
      }

      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
      sourceUrlRef.current = nextSrcUrl;
      setSourceImg(img);
      setSourcePreviewUrl(nextSrcUrl);
      setSourceInfo({
        name: file.name || 'photo.png',
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        sizeBytes: file.size,
      });

      // Downscale input copy to <=1024px strictly for neural mask inference (saves mobile RAM, full res kept for export)
      const inferMaxSide = 1024;
      const inferScale = Math.min(
        1,
        inferMaxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1)
      );
      const inferCanvas = document.createElement('canvas');
      inferCanvas.width = Math.max(1, Math.round(img.naturalWidth * inferScale));
      inferCanvas.height = Math.max(1, Math.round(img.naturalHeight * inferScale));
      const iCtx = inferCanvas.getContext('2d');
      if (!iCtx) throw new Error('Canvas 2D context unavailable.');
      iCtx.drawImage(img, 0, 0, inferCanvas.width, inferCanvas.height);

      const inferBlob = await new Promise<Blob | null>((res) =>
        inferCanvas.toBlob(res, 'image/jpeg', 0.94)
      );
      inferCanvas.width = 0;
      inferCanvas.height = 0;
      if (!inferBlob) throw new Error('Could not prepare image for AI segmentation.');
      inferUrl = URL.createObjectURL(inferBlob);

      const engine = await getBackgroundEngine((pct, label) => {
        if (runSeqRef.current === seq) {
          setLoadPct(pct);
          setStatusLabel(label);
        }
      });

      if (runSeqRef.current !== seq) return;
      setActiveBackend(engine.backend);
      setLoadPct(99);
      setStatusLabel(
        engine.backend === 'webgpu'
          ? 'Cutting background on your GPU (WebGPU)...'
          : 'Cutting background locally (WebAssembly)...'
      );

      const t0 = performance.now();
      const rawImg = await engine.RawImage.fromURL(inferUrl);
      const { pixel_values } = await engine.processor(rawImg);

      let outputs: Record<string, unknown>;
      try {
        outputs = await engine.model({ input: pixel_values });
      } catch (inferErr) {
        // Automatic fallback if WebGPU execution fails on a specific mobile/desktop driver
        if (engine.backend === 'webgpu') {
          engineCache = null;
          enginePromise = null;
          setStatusLabel('Retrying on universal WebAssembly engine...');
          const transformers = await loadTransformersRuntime();
          const wasmModel = await transformers.AutoModel.from_pretrained(MODEL_ID, {
            device: 'wasm',
            dtype: 'fp32',
          });
          engine.model = wasmModel;
          engine.backend = 'wasm';
          engineCache = engine;
          setActiveBackend('wasm');
          outputs = await wasmModel({ input: pixel_values });
        } else {
          throw inferErr;
        }
      }

      const elapsed = Math.round(performance.now() - t0);
      if (runSeqRef.current !== seq) return;

      const outTensor = (outputs.output ?? Object.values(outputs)[0]) as
        | { data: Float32Array | Uint8Array | number[]; dims: number[] }
        | undefined;

      if (!outTensor || !outTensor.dims || outTensor.dims.length < 2) {
        throw new Error('Unexpected AI mask output format.');
      }

      const dims = outTensor.dims;
      const maskH = dims[dims.length - 2];
      const maskW = dims[dims.length - 1];
      const rawData = outTensor.data;

      let minV = Infinity;
      let maxV = -Infinity;
      for (let i = 0; i < rawData.length; i++) {
        const v = Number(rawData[i]);
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }

      const is255 = maxV > 30;
      const isLogits = !is255 && (minV < -0.1 || maxV > 1.5);
      const alphaFloats = new Float32Array(maskW * maskH);

      for (let i = 0; i < alphaFloats.length; i++) {
        const v = Number(rawData[i]);
        let a: number;
        if (is255) a = v / 255;
        else if (isLogits) a = 1 / (1 + Math.exp(-v));
        else a = v;
        alphaFloats[i] = Math.max(0, Math.min(1, a));
      }

      setInferenceMs(elapsed);
      setAlphaMask({ width: maskW, height: maskH, data: alphaFloats });
    } catch (err) {
      if (runSeqRef.current === seq) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.toLowerCase().includes('fetch') || msg.toLowerCase().includes('network')) {
          setErrorMsg(
            'Could not download the local AI model (~25 MB). Check your internet connection for the first-time cache download and try again.'
          );
        } else {
          setErrorMsg(msg || 'Failed to remove background. Please try another photo.');
        }
      }
    } finally {
      if (inferUrl) URL.revokeObjectURL(inferUrl);
      if (runSeqRef.current === seq) {
        setIsProcessing(false);
        setStatusLabel('');
      }
    }
  }, []);

  loadHandlerRef.current = (f) => {
    void handleLoadImage(f);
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
      if (f) loadHandlerRef.current(f);
    };
    const onPaste = (e: ClipboardEvent) => {
      const f = e.clipboardData?.files?.[0];
      if (f && isSupportedImageFile(f)) {
        e.preventDefault();
        loadHandlerRef.current(f);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('paste', onPaste);
    };
  }, []);

  // Real-Time Full-Resolution Compositor (Backdrop, Edge Refine, Feather, Auto-Trim)
  useEffect(() => {
    if (!sourceImg || !alphaMask) return;

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const rawW = sourceImg.naturalWidth || sourceImg.width;
      const rawH = sourceImg.naturalHeight || sourceImg.height;

      // Guard iOS Safari canvas pixel limit safely while preserving up to 4K resolution
      let scale = 1;
      if (rawW * rawH > MAX_SAFE_CANVAS_PIXELS) {
        scale = Math.sqrt(MAX_SAFE_CANVAS_PIXELS / Math.max(1, rawW * rawH));
      }
      const fullW = Math.max(1, Math.round(rawW * scale));
      const fullH = Math.max(1, Math.round(rawH * scale));

      const smallMaskCanvas = document.createElement('canvas');
      const scaledMaskCanvas = document.createElement('canvas');
      const fgCanvas = document.createElement('canvas');
      const finalCanvas = document.createElement('canvas');

      try {
        // 1. Build refined alpha mask on small canvas
        smallMaskCanvas.width = alphaMask.width;
        smallMaskCanvas.height = alphaMask.height;
        const smCtx = smallMaskCanvas.getContext('2d');
        if (!smCtx) return;

        const maskImgData = smCtx.createImageData(alphaMask.width, alphaMask.height);
        const md = maskImgData.data;

        const gain = 1 + edgeContrast / 25;
        let minMX = alphaMask.width;
        let minMY = alphaMask.height;
        let maxMX = 0;
        let maxMY = 0;
        let hasOpaque = false;

        for (let y = 0; y < alphaMask.height; y++) {
          for (let x = 0; x < alphaMask.width; x++) {
            const idx = y * alphaMask.width + x;
            let a = (alphaMask.data[idx] - 0.5) * gain + 0.5;
            if (a < 0.03) a = 0;
            else if (a > 0.97) a = 1;
            const byte = Math.round(a * 255);
            const p = idx * 4;
            md[p] = 255;
            md[p + 1] = 255;
            md[p + 2] = 255;
            md[p + 3] = byte;

            if (byte > 14) {
              if (x < minMX) minMX = x;
              if (y < minMY) minMY = y;
              if (x > maxMX) maxMX = x;
              if (y > maxMY) maxMY = y;
              hasOpaque = true;
            }
          }
        }
        smCtx.putImageData(maskImgData, 0, 0);

        // 2. Smoothly upscale alpha mask to full resolution (with optional edge feather)
        scaledMaskCanvas.width = fullW;
        scaledMaskCanvas.height = fullH;
        const scCtx = scaledMaskCanvas.getContext('2d');
        if (!scCtx) return;
        scCtx.imageSmoothingEnabled = true;
        scCtx.imageSmoothingQuality = 'high';
        if (edgeFeather > 0) {
          scCtx.filter = `blur(${edgeFeather}px)`;
        }
        scCtx.drawImage(smallMaskCanvas, 0, 0, fullW, fullH);
        scCtx.filter = 'none';

        // 3. Cut full-resolution foreground using GPU destination-in compositing
        fgCanvas.width = fullW;
        fgCanvas.height = fullH;
        const fgCtx = fgCanvas.getContext('2d');
        if (!fgCtx) return;
        fgCtx.imageSmoothingEnabled = true;
        fgCtx.imageSmoothingQuality = 'high';
        fgCtx.drawImage(sourceImg, 0, 0, fullW, fullH);
        fgCtx.globalCompositeOperation = 'destination-in';
        fgCtx.drawImage(scaledMaskCanvas, 0, 0, fullW, fullH);
        fgCtx.globalCompositeOperation = 'source-over';

        // 4. Optional Auto-Trim transparent padding
        let sx = 0;
        let sy = 0;
        let sw = fullW;
        let sh = fullH;

        if (autoTrim && backdrop === 'transparent' && hasOpaque && maxMX > minMX && maxMY > minMY) {
          const pad = Math.max(6, Math.round(Math.min(fullW, fullH) * 0.015));
          const x1 = Math.max(0, Math.floor((minMX / alphaMask.width) * fullW) - pad);
          const y1 = Math.max(0, Math.floor((minMY / alphaMask.height) * fullH) - pad);
          const x2 = Math.min(fullW, Math.ceil(((maxMX + 1) / alphaMask.width) * fullW) + pad);
          const y2 = Math.min(fullH, Math.ceil(((maxMY + 1) / alphaMask.height) * fullH) + pad);
          if (x2 - x1 > 16 && y2 - y1 > 16) {
            sx = x1;
            sy = y1;
            sw = x2 - x1;
            sh = y2 - y1;
          }
        }

        // 5. Composite selected backdrop + foreground
        finalCanvas.width = sw;
        finalCanvas.height = sh;
        const outCtx = finalCanvas.getContext('2d');
        if (!outCtx) return;
        outCtx.imageSmoothingEnabled = true;
        outCtx.imageSmoothingQuality = 'high';

        const effectiveMime: ExportFormat =
          backdrop === 'transparent' && exportFormat === 'image/jpeg'
            ? 'image/png'
            : exportFormat;

        if (backdrop === 'color') {
          outCtx.fillStyle = bgColor;
          outCtx.fillRect(0, 0, sw, sh);
        } else if (backdrop === 'blur') {
          outCtx.save();
          outCtx.filter = `blur(${blurStrength}px)`;
          const bleed = Math.round(blurStrength * 1.4);
          outCtx.drawImage(sourceImg, -bleed, -bleed, sw + bleed * 2, sh + bleed * 2);
          outCtx.restore();
        } else if (effectiveMime === 'image/jpeg') {
          outCtx.fillStyle = '#ffffff';
          outCtx.fillRect(0, 0, sw, sh);
        }

        outCtx.drawImage(fgCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

        const quality = effectiveMime === 'image/png' ? undefined : 0.94;
        const blob = await new Promise<Blob | null>((res) =>
          finalCanvas.toBlob(res, effectiveMime, quality)
        );
        if (cancelled || !blob) return;

        const nextUrl = URL.createObjectURL(blob);
        if (outputUrlRef.current) URL.revokeObjectURL(outputUrlRef.current);
        outputUrlRef.current = nextUrl;

        setOutputUrl(nextUrl);
        setOutputBlob(blob);
        setOutputDims({ w: sw, h: sh });
      } finally {
        smallMaskCanvas.width = 0;
        smallMaskCanvas.height = 0;
        scaledMaskCanvas.width = 0;
        scaledMaskCanvas.height = 0;
        fgCanvas.width = 0;
        fgCanvas.height = 0;
        finalCanvas.width = 0;
        finalCanvas.height = 0;
      }
    }, 60);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    sourceImg,
    alphaMask,
    backdrop,
    bgColor,
    blurStrength,
    edgeContrast,
    edgeFeather,
    autoTrim,
    exportFormat,
  ]);

  const resetAll = () => {
    runSeqRef.current++;
    if (sourceUrlRef.current) {
      URL.revokeObjectURL(sourceUrlRef.current);
      sourceUrlRef.current = '';
    }
    if (outputUrlRef.current) {
      URL.revokeObjectURL(outputUrlRef.current);
      outputUrlRef.current = '';
    }
    setSourceImg(null);
    setSourceInfo(null);
    setSourcePreviewUrl('');
    setAlphaMask(null);
    setOutputUrl('');
    setOutputBlob(null);
    setOutputDims({ w: 0, h: 0 });
    setErrorMsg(null);
    setCompareMode(false);
  };

  const activeMime: ExportFormat =
    backdrop === 'transparent' && exportFormat === 'image/jpeg' ? 'image/png' : exportFormat;
  const ext = activeMime === 'image/jpeg' ? 'jpg' : activeMime === 'image/webp' ? 'webp' : 'png';
  const baseName = sourceInfo?.name.replace(/\.[^/.]+$/, '') || 'cutout';
  const downloadFileName = `${baseName}_nobg.${ext}`;

  const checkerboardStyle: React.CSSProperties = {
    backgroundImage:
      'linear-gradient(45deg, #e4e4e7 25%, transparent 25%), linear-gradient(-45deg, #e4e4e7 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e4e4e7 75%), linear-gradient(-45deg, transparent 75%, #e4e4e7 75%)',
    backgroundSize: '20px 20px',
    backgroundPosition: '0 0, 0 10px, 10px -10px, -10px 0px',
    backgroundColor: '#fafafa',
  };

  return (
    <div className="space-y-4 animate-fade-up">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.heic,.heif,.avif,.jfif"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            void handleLoadImage(f);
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
              Release to Remove Background Locally
            </p>
          </div>
        </div>
      )}

      <div className="studio-card rounded-3xl overflow-hidden">
        {!sourceImg ? (
          <div className="p-6 sm:p-10">
            <div
              role="button"
              tabIndex={0}
              aria-label="Select or drop an image to remove background"
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onClick={() => fileInputRef.current?.click()}
              className="group min-h-[320px] sm:min-h-[360px] flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-300 hover:border-blue-500/70 bg-zinc-50/60 hover:bg-blue-50/20 dark:hover:bg-blue-950/15 p-8 text-center cursor-pointer transition-all"
            >
              <div className="w-16 h-16 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 shadow-sm flex items-center justify-center mb-6 group-hover:-translate-y-1 transition-transform">
                <Sparkles className="w-7 h-7 text-zinc-900 dark:text-white group-hover:text-blue-600 transition-colors" aria-hidden="true" />
              </div>

              <span className="btn-studio-accent inline-flex items-center gap-2 px-7 py-3.5 rounded-2xl font-semibold text-sm sm:text-[15px]">
                Select Photo to Cut Out
              </span>

              <p className="text-xs sm:text-sm text-zinc-500 mt-4">
                Drop any portrait, product, or ID photo anywhere — or press{' '}
                <kbd className="px-1.5 py-0.5 text-[11px] font-semibold bg-white border border-zinc-200 rounded-md text-zinc-700">
                  Ctrl+V
                </kbd>
              </p>

              <p className="text-[11px] font-medium text-zinc-400 mt-3 uppercase tracking-wide">
                Full Original Resolution · Unlimited Free · No Login · 100% Local WebGPU / WASM AI
              </p>
            </div>
          </div>
        ) : (
          <div className="grid lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-zinc-200/80">
            {/* Left: Cutout Preview Stage & Before/After Slider */}
            <div className="lg:col-span-7 bg-zinc-950 p-4 sm:p-6 flex flex-col justify-between gap-4 select-none">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="truncate font-semibold max-w-[180px] text-zinc-200">
                    {sourceInfo?.name}
                  </span>
                  {activeBackend && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[10.5px] uppercase">
                      <Cpu className="w-3 h-3" aria-hidden="true" />
                      {activeBackend}
                      {inferenceMs > 0 ? ` · ${(inferenceMs / 1000).toFixed(1)}s` : ''}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {outputUrl && !isProcessing && (
                    <button
                      type="button"
                      onClick={() => setCompareMode((v) => !v)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer transition ${
                        compareMode
                          ? 'bg-blue-600 text-white'
                          : 'bg-white/10 hover:bg-white/20 text-zinc-200'
                      }`}
                    >
                      <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{compareMode ? 'Split On' : 'Compare'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => fileInputRef.current?.click()}
                    className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-zinc-200 text-[11px] font-semibold cursor-pointer"
                  >
                    New Photo
                  </button>
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={resetAll}
                    aria-label="Clear image"
                    className="p-1.5 rounded-lg bg-white/10 hover:bg-red-500/80 text-white cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="flex-1 flex flex-col items-center justify-center gap-3 min-h-[350px]">
                {isProcessing ? (
                  <div className="max-w-sm w-full text-center space-y-4 py-10">
                    <Loader2 className="w-9 h-9 animate-spin text-blue-400 mx-auto" aria-hidden="true" />
                    <div className="space-y-1.5">
                      <p className="text-sm font-semibold text-white">
                        {statusLabel || 'Running local AI model...'}
                      </p>
                      <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full bg-blue-500 transition-all duration-200"
                          style={{ width: `${Math.max(6, loadPct)}%` }}
                        />
                      </div>
                      <p className="text-[11px] text-zinc-400">
                        100% private — your photo never leaves this device
                      </p>
                    </div>
                  </div>
                ) : outputUrl ? (
                  <>
                    <div
                      style={backdrop === 'transparent' ? checkerboardStyle : undefined}
                      className="relative inline-block max-w-full rounded-xl overflow-hidden shadow-2xl ring-1 ring-white/10"
                    >
                      <img
                        src={outputUrl}
                        alt="Background removed cutout"
                        className="block max-h-[60vh] max-w-full w-auto h-auto"
                      />

                      {/* Interactive Before / After Overlay */}
                      {compareMode && sourcePreviewUrl && !autoTrim && (
                        <>
                          <div
                            style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                            className="pointer-events-none absolute inset-0"
                          >
                            <img
                              src={sourcePreviewUrl}
                              alt="Original before removal"
                              className="w-full h-full object-contain block"
                            />
                          </div>
                          <div
                            style={{ left: `${splitPct}%` }}
                            className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-blue-500 shadow"
                          />
                          <span className="pointer-events-none absolute top-2 left-2 px-2 py-0.5 rounded bg-zinc-950/75 text-white text-[10px] font-bold">
                            Before
                          </span>
                          <span className="pointer-events-none absolute top-2 right-2 px-2 py-0.5 rounded bg-blue-600/90 text-white text-[10px] font-bold">
                            After
                          </span>
                        </>
                      )}
                    </div>

                    {compareMode && !autoTrim && (
                      <div className="w-full max-w-xs flex items-center gap-2 text-[11px] text-zinc-400">
                        <span>Before</span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={splitPct}
                          onChange={(e) => setSplitPct(Number(e.target.value))}
                          className="flex-1"
                        />
                        <span>After</span>
                      </div>
                    )}
                  </>
                ) : null}
              </div>

              {outputBlob && outputDims.w > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400 tabular-nums">
                  <span>
                    Full Resolution: <strong className="text-zinc-200">{outputDims.w}×{outputDims.h} px</strong>
                  </span>
                  <span>
                    Output Size: <strong className="text-zinc-200">{formatFileSize(outputBlob.size)}</strong> · {ext.toUpperCase()}
                  </span>
                </div>
              )}
            </div>

            {/* Right: Backdrop Swapper, Edge Refiner & Download */}
            <div className="lg:col-span-5 p-5 sm:p-6 bg-white flex flex-col justify-between gap-5">
              <div className="space-y-5">
                {/* 1. Studio Backdrop Mode */}
                <div className="space-y-2.5">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                    <Palette className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                    Studio Backdrop
                  </span>

                  <div className="grid grid-cols-3 bg-zinc-200/70 dark:bg-zinc-800 p-0.5 rounded-xl gap-0.5 text-xs font-semibold">
                    {(
                      [
                        { id: 'transparent', label: 'Transparent' },
                        { id: 'color', label: 'Solid Color' },
                        { id: 'blur', label: 'Blur BG' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setBackdrop(m.id)}
                        className={`py-2 px-2 rounded-[10px] transition cursor-pointer ${
                          backdrop === m.id
                            ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-white shadow-xs'
                            : 'text-zinc-600'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  {backdrop === 'color' && (
                    <div className="flex flex-wrap items-center gap-2 pt-1 animate-scale-in">
                      {COLOR_SWATCHES.map((sw) => (
                        <button
                          key={sw.hex}
                          type="button"
                          title={sw.label}
                          aria-label={sw.label}
                          onClick={() => setBgColor(sw.hex)}
                          style={{ backgroundColor: sw.hex }}
                          className={`w-7 h-7 rounded-xl border-2 cursor-pointer transition ${
                            bgColor.toLowerCase() === sw.hex
                              ? 'border-blue-600 scale-110 shadow-sm'
                              : 'border-zinc-300'
                          }`}
                        />
                      ))}
                      <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border border-zinc-200 bg-zinc-50 text-[11px] font-semibold text-zinc-600 cursor-pointer">
                        <span>Custom</span>
                        <input
                          type="color"
                          value={bgColor}
                          onChange={(e) => setBgColor(e.target.value)}
                          className="w-5 h-5 border-0 bg-transparent cursor-pointer"
                        />
                      </label>
                    </div>
                  )}

                  {backdrop === 'blur' && (
                    <div className="space-y-1 pt-1 animate-scale-in">
                      <div className="flex justify-between text-xs text-zinc-600">
                        <span>Background Bokeh Blur</span>
                        <span className="font-mono font-semibold text-zinc-900">{blurStrength}px</span>
                      </div>
                      <input
                        type="range"
                        min={4}
                        max={30}
                        value={blurStrength}
                        onChange={(e) => setBlurStrength(Number(e.target.value))}
                        className="w-full"
                      />
                    </div>
                  )}
                </div>

                {/* 2. Real-Time Edge Refinement */}
                <div className="space-y-3 pt-3 border-t border-zinc-200/80">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                      <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                      Edge Refinement
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setEdgeContrast(15);
                        setEdgeFeather(0);
                        setAutoTrim(false);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-500 hover:text-zinc-900 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" aria-hidden="true" />
                      Reset
                    </button>
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-zinc-600">
                      <span>Edge Tightness (Clean Halo)</span>
                      <span className="font-mono font-semibold text-zinc-900">
                        {edgeContrast > 0 ? `+${edgeContrast}` : edgeContrast}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-20}
                      max={60}
                      value={edgeContrast}
                      onChange={(e) => setEdgeContrast(Number(e.target.value))}
                      className="w-full"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-zinc-600">
                      <span>Edge Feather (Softness)</span>
                      <span className="font-mono font-semibold text-zinc-900">{edgeFeather}px</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={5}
                      step={0.5}
                      value={edgeFeather}
                      onChange={(e) => setEdgeFeather(Number(e.target.value))}
                      className="w-full"
                    />
                  </div>

                  {backdrop === 'transparent' && (
                    <label className="flex items-center justify-between gap-2 text-xs font-semibold text-zinc-700 cursor-pointer pt-1">
                      <span className="inline-flex items-center gap-1.5">
                        <Scissors className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                        Auto-trim empty transparent margins
                      </span>
                      <input
                        type="checkbox"
                        checked={autoTrim}
                        onChange={(e) => setAutoTrim(e.target.checked)}
                        className="w-4 h-4 accent-blue-600 rounded"
                      />
                    </label>
                  )}
                </div>

                {/* 3. Output Format */}
                <div className="space-y-1.5 pt-3 border-t border-zinc-200/80">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                    <Layers className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                    Export Format
                  </span>
                  <div className="grid grid-cols-3 gap-1.5 text-xs font-semibold">
                    {(
                      [
                        { id: 'image/png', label: 'PNG (Lossless)' },
                        { id: 'image/webp', label: 'WEBP (Small)' },
                        { id: 'image/jpeg', label: 'JPG (Backdrop)' },
                      ] as const
                    ).map((f) => {
                      const disabled = f.id === 'image/jpeg' && backdrop === 'transparent';
                      const active = activeMime === f.id;
                      return (
                        <button
                          key={f.id}
                          type="button"
                          disabled={disabled}
                          onClick={() => setExportFormat(f.id)}
                          className={`py-2 px-2 rounded-xl border transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                            active
                              ? 'border-blue-600 bg-blue-600/10 text-blue-700'
                              : 'border-zinc-200 bg-zinc-50 text-zinc-700'
                          }`}
                        >
                          {f.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Download & Continue-To Pipeline */}
              <div className="space-y-2.5 pt-3 border-t border-zinc-200/80">
                <button
                  type="button"
                  disabled={!outputBlob || isProcessing}
                  onClick={() => outputBlob && triggerDownload(outputBlob, downloadFileName)}
                  className="btn-studio-accent w-full py-3 px-5 rounded-xl disabled:opacity-40 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  <span>
                    Download Full-Res {ext.toUpperCase()}
                    {outputBlob ? ` (${formatFileSize(outputBlob.size)})` : ''}
                  </span>
                </button>

                {outputBlob && !isProcessing && (
                  <div className="flex justify-center">
                    <ContinueToMenu
                      label="Send cutout to another tool"
                      onPrepareFile={() => ({ blob: outputBlob, fileName: downloadFileName })}
                    />
                  </div>
                )}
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
            <span>0 bytes of your photo uploaded · Neural AI runs 100% locally in your browser</span>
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
            <strong>How local browser AI works:</strong> On your very first visit, your browser
            downloads and caches the open-source Apache-2.0 MODNet neural weights (~25 MB) locally.
            Every photo you select is segmented directly on your own GPU (WebGPU) or CPU (WASM) —
            zero pixels are ever uploaded, and after the first download it even works offline.
          </div>
        )}
      </div>
    </div>
  );
}
