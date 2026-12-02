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
  RotateCcw,
  Eye,
  Scissors,
  Palette,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Hand,
  Eraser,
  Paintbrush,
  Undo2,
  Redo2,
  Pencil,
} from 'lucide-react';
import {
  formatFileSize,
  MAX_SAFE_CANVAS_PIXELS,
  normalizeImageBlob,
} from '../engine/imageEngine';
import { consumeHandoffFile } from '../engine/handoff';
import ContinueToMenu from './ContinueToMenu';

type BackdropMode = 'transparent' | 'color' | 'blur';
type ExportFormat = 'image/png' | 'image/jpeg' | 'image/webp';
type ToolMode = 'pan' | 'erase' | 'restore';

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

interface BrushPoint {
  x: number; // 0..1 normalized
  y: number; // 0..1 normalized
}

interface BrushStroke {
  mode: 'erase' | 'restore';
  diameterNorm: number; // fraction of min(w, h)
  soft: boolean;
  points: BrushPoint[];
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
const MAX_PREVIEW_DIM = 1100;

const COLOR_SWATCHES: { hex: string; label: string }[] = [
  { hex: '#ffffff', label: 'Pure White (Passport / Amazon)' },
  { hex: '#dceeff', label: 'ID Studio Blue' },
  { hex: '#e4e4e7', label: 'Studio Light Grey' },
  { hex: '#09090b', label: 'Studio Black' },
  { hex: '#fef3c7', label: 'Warm Cream' },
  { hex: '#dcfce7', label: 'Mint' },
];

let transformersCache: TransformersModuleLike | null = null;
let engineCache: LoadedEngine | null = null;
let enginePromise: Promise<LoadedEngine> | null = null;

function isSupportedImageFile(file: File): boolean {
  return file.type.startsWith('image/') || SUPPORTED_IMAGE_EXT.test(file.name);
}

function sanitizeBaseName(raw: string): string {
  const withoutExt = raw.trim().replace(/\.(png|jpe?g|webp|avif|bmp)$/i, '');
  const clean = withoutExt.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-').replace(/\s+/g, ' ').trim();
  return clean || 'cutout_nobg';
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
        onProgress(85, 'Preparing local WebAssembly engine...');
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

/** Builds a refined base alpha mask canvas from raw AI float probabilities */
function buildBaseAlphaCanvas(
  alphaMask: AlphaMaskData,
  targetW: number,
  targetH: number,
  edgeContrast: number,
  edgeFeather: number
): HTMLCanvasElement {
  const small = document.createElement('canvas');
  small.width = alphaMask.width;
  small.height = alphaMask.height;
  const smCtx = small.getContext('2d');

  const scaled = document.createElement('canvas');
  scaled.width = targetW;
  scaled.height = targetH;
  const scCtx = scaled.getContext('2d');

  if (!smCtx || !scCtx) {
    small.width = 0;
    small.height = 0;
    return scaled;
  }

  const maskImgData = smCtx.createImageData(alphaMask.width, alphaMask.height);
  const md = maskImgData.data;
  const gain = 1 + edgeContrast / 25;

  for (let i = 0; i < alphaMask.data.length; i++) {
    let a = (alphaMask.data[i] - 0.5) * gain + 0.5;
    if (a < 0.03) a = 0;
    else if (a > 0.97) a = 1;
    const p = i * 4;
    md[p] = 255;
    md[p + 1] = 255;
    md[p + 2] = 255;
    md[p + 3] = Math.round(a * 255);
  }
  smCtx.putImageData(maskImgData, 0, 0);

  scCtx.imageSmoothingEnabled = true;
  scCtx.imageSmoothingQuality = 'high';
  if (edgeFeather > 0) {
    const scaledFeather = edgeFeather * (Math.min(targetW, targetH) / 800);
    scCtx.filter = `blur(${Math.max(0.5, scaledFeather)}px)`;
  }
  scCtx.drawImage(small, 0, 0, targetW, targetH);
  scCtx.filter = 'none';

  small.width = 0;
  small.height = 0;
  return scaled;
}

/** Paints a single manual erase/restore stroke onto an alpha mask canvas */
function paintStrokeOnMask(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  stroke: BrushStroke
) {
  if (stroke.points.length === 0) return;
  const diameter = Math.max(2, stroke.diameterNorm * Math.min(w, h));
  const radius = diameter / 2;

  ctx.save();
  ctx.globalCompositeOperation = stroke.mode === 'erase' ? 'destination-out' : 'source-over';
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = diameter;

  if (stroke.soft) {
    ctx.shadowColor = '#ffffff';
    ctx.shadowBlur = Math.max(2, radius * 0.45);
  }

  if (stroke.points.length === 1) {
    const pt = stroke.points[0];
    ctx.beginPath();
    ctx.arc(pt.x * w, pt.y * h, radius, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(stroke.points[0].x * w, stroke.points[0].y * h);
    for (let i = 1; i < stroke.points.length; i++) {
      ctx.lineTo(stroke.points[i].x * w, stroke.points[i].y * h);
    }
    ctx.stroke();
  }
  ctx.restore();
}

export default function BackgroundRemoverTool() {
  const [sourceImg, setSourceImg] = useState<HTMLImageElement | null>(null);
  const [sourceInfo, setSourceInfo] = useState<SourceInfo | null>(null);
  const [customName, setCustomName] = useState<string>('');
  const [alphaMask, setAlphaMask] = useState<AlphaMaskData | null>(null);

  // Interactive Tool, Zoom, Pan & Manual Brush State
  const [toolMode, setToolMode] = useState<ToolMode>('pan');
  const [brushSize, setBrushSize] = useState<number>(28); // 6..120
  const [softBrush, setSoftBrush] = useState<boolean>(true);
  const [showGhostOriginal, setShowGhostOriginal] = useState<boolean>(true);
  const [strokes, setStrokes] = useState<BrushStroke[]>([]);
  const [redoStrokes, setRedoStrokes] = useState<BrushStroke[]>([]);

  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [spacePressed, setSpacePressed] = useState<boolean>(false);
  const [hoverCursor, setHoverCursor] = useState<{
    x: number;
    y: number;
    diameter: number;
    visible: boolean;
  }>({ x: 0, y: 0, diameter: 24, visible: false });

  // Studio Backdrop & Edge Controls
  const [backdrop, setBackdrop] = useState<BackdropMode>('transparent');
  const [bgColor, setBgColor] = useState<string>('#ffffff');
  const [blurStrength, setBlurStrength] = useState<number>(14);
  const [edgeContrast, setEdgeContrast] = useState<number>(15);
  const [edgeFeather, setEdgeFeather] = useState<number>(0);
  const [autoTrim, setAutoTrim] = useState<boolean>(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat>('image/png');

  // Compare & Export State
  const [compareMode, setCompareMode] = useState<boolean>(false);
  const [splitPct, setSplitPct] = useState<number>(50);
  const [outputBlob, setOutputBlob] = useState<Blob | null>(null);
  const [outputDims, setOutputDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [isEncodingExport, setIsEncodingExport] = useState<boolean>(false);

  // Loading & Error State
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [loadPct, setLoadPct] = useState<number>(0);
  const [statusLabel, setStatusLabel] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isGlobalDragging, setIsGlobalDragging] = useState<boolean>(false);
  const [showPrivacyVerify, setShowPrivacyVerify] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement>(null);
  const previewMaskRef = useRef<HTMLCanvasElement | null>(null);
  const fgTempRef = useRef<HTMLCanvasElement | null>(null);

  const sourceUrlRef = useRef<string>('');
  const dragDepthRef = useRef<number>(0);
  const runSeqRef = useRef<number>(0);
  const loadHandlerRef = useRef<(file: File) => void>(() => {});

  const activeStrokeRef = useRef<BrushStroke | null>(null);
  const panDragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  useEffect(() => {
    return () => {
      runSeqRef.current++;
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
      if (previewMaskRef.current) {
        previewMaskRef.current.width = 0;
        previewMaskRef.current.height = 0;
      }
      if (fgTempRef.current) {
        fgTempRef.current.width = 0;
        fgTempRef.current.height = 0;
      }
    };
  }, []);

  /** Draws the interactive live canvas (60fps during brush strokes + backdrop/compare/ghost) */
  const renderInteractiveCanvas = useCallback(() => {
    const canvas = displayCanvasRef.current;
    const maskCanvas = previewMaskRef.current;
    if (!canvas || !maskCanvas || !sourceImg) return;

    const w = maskCanvas.width;
    const h = maskCanvas.height;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    let fg = fgTempRef.current;
    if (!fg) {
      fg = document.createElement('canvas');
      fgTempRef.current = fg;
    }
    if (fg.width !== w || fg.height !== h) {
      fg.width = w;
      fg.height = h;
    }

    const fgCtx = fg.getContext('2d');
    const outCtx = canvas.getContext('2d');
    if (!fgCtx || !outCtx) return;

    fgCtx.clearRect(0, 0, w, h);
    fgCtx.imageSmoothingEnabled = true;
    fgCtx.imageSmoothingQuality = 'high';
    fgCtx.globalCompositeOperation = 'source-over';
    fgCtx.drawImage(sourceImg, 0, 0, w, h);
    fgCtx.globalCompositeOperation = 'destination-in';
    fgCtx.drawImage(maskCanvas, 0, 0, w, h);
    fgCtx.globalCompositeOperation = 'source-over';

    outCtx.clearRect(0, 0, w, h);
    outCtx.imageSmoothingEnabled = true;
    outCtx.imageSmoothingQuality = 'high';

    if (backdrop === 'color') {
      outCtx.fillStyle = bgColor;
      outCtx.fillRect(0, 0, w, h);
    } else if (backdrop === 'blur') {
      outCtx.save();
      const previewBlur = Math.max(1, blurStrength * (w / Math.max(1, sourceImg.naturalWidth)));
      outCtx.filter = `blur(${previewBlur}px)`;
      const bleed = Math.round(previewBlur * 1.6);
      outCtx.drawImage(sourceImg, -bleed, -bleed, w + bleed * 2, h + bleed * 2);
      outCtx.restore();
    } else if (toolMode === 'restore' && showGhostOriginal && !compareMode) {
      // Faint original guide behind transparent pixels so user can see what to restore
      outCtx.save();
      outCtx.globalAlpha = 0.24;
      outCtx.drawImage(sourceImg, 0, 0, w, h);
      outCtx.restore();
    }

    outCtx.drawImage(fg, 0, 0, w, h);

    if (compareMode) {
      const splitX = Math.round((splitPct / 100) * w);
      outCtx.save();
      outCtx.beginPath();
      outCtx.rect(0, 0, splitX, h);
      outCtx.clip();
      outCtx.drawImage(sourceImg, 0, 0, w, h);
      outCtx.restore();

      outCtx.save();
      outCtx.fillStyle = '#3b82f6';
      outCtx.fillRect(Math.max(0, splitX - 1), 0, Math.max(2, Math.round(w * 0.004)), h);
      outCtx.restore();
    }
  }, [sourceImg, backdrop, bgColor, blurStrength, toolMode, showGhostOriginal, compareMode, splitPct]);

  // Rebuild cached preview mask whenever AI mask, edge sliders, or committed strokes change
  useEffect(() => {
    if (!sourceImg || !alphaMask) return;

    const rawW = sourceImg.naturalWidth || sourceImg.width;
    const rawH = sourceImg.naturalHeight || sourceImg.height;
    const prevScale = Math.min(1, MAX_PREVIEW_DIM / Math.max(rawW, rawH, 1));
    const prevW = Math.max(1, Math.round(rawW * prevScale));
    const prevH = Math.max(1, Math.round(rawH * prevScale));

    const nextMask = buildBaseAlphaCanvas(alphaMask, prevW, prevH, edgeContrast, edgeFeather);
    const mCtx = nextMask.getContext('2d');
    if (mCtx) {
      for (const s of strokes) {
        paintStrokeOnMask(mCtx, prevW, prevH, s);
      }
    }

    if (previewMaskRef.current) {
      previewMaskRef.current.width = 0;
      previewMaskRef.current.height = 0;
    }
    previewMaskRef.current = nextMask;
    renderInteractiveCanvas();
  }, [sourceImg, alphaMask, edgeContrast, edgeFeather, strokes, renderInteractiveCanvas]);

  // Repaint interactive canvas instantly when backdrop/compare/ghost settings change
  useEffect(() => {
    renderInteractiveCanvas();
  }, [renderInteractiveCanvas]);

  /** Runs local MODNet neural inference on an uploaded image */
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
    setStrokes([]);
    setRedoStrokes([]);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setToolMode('pan');
    setCompareMode(false);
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

      const origName = file.name || 'photo.png';
      const defaultBase = `${origName.replace(/\.[^/.]+$/, '') || 'cutout'}_nobg`;
      setSourceImg(img);
      setCustomName(defaultBase);
      setSourceInfo({
        name: origName,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        sizeBytes: file.size,
      });

      // Downscale copy to <=1024px strictly for neural mask inference (full resolution preserved for export)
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
      setLoadPct(99);
      setStatusLabel('Removing background locally...');

      const rawImg = await engine.RawImage.fromURL(inferUrl);
      const { pixel_values } = await engine.processor(rawImg);

      let outputs: Record<string, unknown>;
      try {
        outputs = await engine.model({ input: pixel_values });
      } catch (inferErr) {
        if (engine.backend === 'webgpu') {
          engineCache = null;
          enginePromise = null;
          setStatusLabel('Finishing background cutout...');
          const transformers = await loadTransformersRuntime();
          const wasmModel = await transformers.AutoModel.from_pretrained(MODEL_ID, {
            device: 'wasm',
            dtype: 'fp32',
          });
          engine.model = wasmModel;
          engine.backend = 'wasm';
          engineCache = engine;
          outputs = await wasmModel({ input: pixel_values });
        } else {
          throw inferErr;
        }
      }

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

  // Auto-receive file sent from another ImageLabKit tool via ContinueToMenu
  useEffect(() => {
    void consumeHandoffFile().then((file) => {
      if (file) loadHandlerRef.current(file);
    });
  }, []);

  // Global drag-drop, Ctrl+V paste, Space-to-pan, and Ctrl+Z / Ctrl+Y undo/redo shortcuts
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
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const f = e.clipboardData?.files?.[0];
      if (f && isSupportedImageFile(f)) {
        e.preventDefault();
        loadHandlerRef.current(f);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setSpacePressed(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          setRedoStrokes((prevRedo) => {
            if (prevRedo.length === 0) return prevRedo;
            const next = prevRedo[prevRedo.length - 1];
            setStrokes((prevS) => [...prevS, next]);
            return prevRedo.slice(0, -1);
          });
        } else {
          setStrokes((prevS) => {
            if (prevS.length === 0) return prevS;
            const popped = prevS[prevS.length - 1];
            setRedoStrokes((prevR) => [...prevR, popped]);
            return prevS.slice(0, -1);
          });
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        setRedoStrokes((prevRedo) => {
          if (prevRedo.length === 0) return prevRedo;
          const next = prevRedo[prevRedo.length - 1];
          setStrokes((prevS) => [...prevS, next]);
          return prevRedo.slice(0, -1);
        });
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('paste', onPaste);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  // Full-Resolution Export Blob Compositor (replays AI mask + manual Erase/Restore strokes + backdrop + Auto-Trim)
  useEffect(() => {
    if (!sourceImg || !alphaMask) return;

    let cancelled = false;
    setIsEncodingExport(true);

    const timer = window.setTimeout(async () => {
      const rawW = sourceImg.naturalWidth || sourceImg.width;
      const rawH = sourceImg.naturalHeight || sourceImg.height;

      let scale = 1;
      if (rawW * rawH > MAX_SAFE_CANVAS_PIXELS) {
        scale = Math.sqrt(MAX_SAFE_CANVAS_PIXELS / Math.max(1, rawW * rawH));
      }
      const fullW = Math.max(1, Math.round(rawW * scale));
      const fullH = Math.max(1, Math.round(rawH * scale));

      const fullMask = buildBaseAlphaCanvas(alphaMask, fullW, fullH, edgeContrast, edgeFeather);
      const fgCanvas = document.createElement('canvas');
      const finalCanvas = document.createElement('canvas');

      try {
        const mCtx = fullMask.getContext('2d', { willReadFrequently: true });
        if (mCtx) {
          for (const s of strokes) {
            paintStrokeOnMask(mCtx, fullW, fullH, s);
          }
        }

        // Compute tight bounding box from the FINAL edited alpha mask when Auto-Trim is enabled
        let sx = 0;
        let sy = 0;
        let sw = fullW;
        let sh = fullH;

        if (autoTrim && backdrop === 'transparent' && mCtx) {
          const sampleScale = Math.min(1, 512 / Math.max(fullW, fullH, 1));
          const smW = Math.max(1, Math.round(fullW * sampleScale));
          const smH = Math.max(1, Math.round(fullH * sampleScale));
          const probe = document.createElement('canvas');
          probe.width = smW;
          probe.height = smH;
          const pCtx = probe.getContext('2d', { willReadFrequently: true });
          if (pCtx) {
            pCtx.drawImage(fullMask, 0, 0, smW, smH);
            const px = pCtx.getImageData(0, 0, smW, smH).data;
            let minX = smW;
            let minY = smH;
            let maxX = 0;
            let maxY = 0;
            let found = false;
            for (let y = 0; y < smH; y++) {
              for (let x = 0; x < smW; x++) {
                if (px[(y * smW + x) * 4 + 3] > 14) {
                  if (x < minX) minX = x;
                  if (y < minY) minY = y;
                  if (x > maxX) maxX = x;
                  if (y > maxY) maxY = y;
                  found = true;
                }
              }
            }
            if (found && maxX > minX && maxY > minY) {
              const pad = Math.max(6, Math.round(Math.min(fullW, fullH) * 0.015));
              const x1 = Math.max(0, Math.floor((minX / smW) * fullW) - pad);
              const y1 = Math.max(0, Math.floor((minY / smH) * fullH) - pad);
              const x2 = Math.min(fullW, Math.ceil(((maxX + 1) / smW) * fullW) + pad);
              const y2 = Math.min(fullH, Math.ceil(((maxY + 1) / smH) * fullH) + pad);
              if (x2 - x1 > 16 && y2 - y1 > 16) {
                sx = x1;
                sy = y1;
                sw = x2 - x1;
                sh = y2 - y1;
              }
            }
          }
          probe.width = 0;
          probe.height = 0;
        }

        fgCanvas.width = fullW;
        fgCanvas.height = fullH;
        const fgCtx = fgCanvas.getContext('2d');
        if (!fgCtx) return;
        fgCtx.imageSmoothingEnabled = true;
        fgCtx.imageSmoothingQuality = 'high';
        fgCtx.drawImage(sourceImg, 0, 0, fullW, fullH);
        fgCtx.globalCompositeOperation = 'destination-in';
        fgCtx.drawImage(fullMask, 0, 0, fullW, fullH);
        fgCtx.globalCompositeOperation = 'source-over';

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

        setOutputBlob(blob);
        setOutputDims({ w: sw, h: sh });
      } finally {
        fullMask.width = 0;
        fullMask.height = 0;
        fgCanvas.width = 0;
        fgCanvas.height = 0;
        finalCanvas.width = 0;
        finalCanvas.height = 0;
        if (!cancelled) setIsEncodingExport(false);
      }
    }, 90);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    sourceImg,
    alphaMask,
    strokes,
    backdrop,
    bgColor,
    blurStrength,
    edgeContrast,
    edgeFeather,
    autoTrim,
    exportFormat,
  ]);

  // Interactive Pointer Handlers (Pan, Erase, Restore + Live Brush Cursor)
  const effectiveTool: ToolMode = spacePressed || compareMode ? 'pan' : toolMode;

  const getNormalizedPoint = (clientX: number, clientY: number): BrushPoint | null => {
    const el = displayCanvasRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const updateBrushCursor = (clientX: number, clientY: number) => {
    const vp = viewportRef.current;
    const canvas = displayCanvasRef.current;
    if (!vp || !canvas || effectiveTool === 'pan') {
      setHoverCursor((c) => (c.visible ? { ...c, visible: false } : c));
      return;
    }
    const vpRect = vp.getBoundingClientRect();
    const cRect = canvas.getBoundingClientRect();
    const diameterCss = Math.max(6, (brushSize / 400) * Math.min(cRect.width, cRect.height));
    setHoverCursor({
      x: clientX - vpRect.left,
      y: clientY - vpRect.top,
      diameter: diameterCss,
      visible: true,
    });
  };

  const onViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isProcessing || !alphaMask) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);

    if (effectiveTool === 'pan' || e.button === 1) {
      panDragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origX: pan.x,
        origY: pan.y,
      };
      return;
    }

    const pt = getNormalizedPoint(e.clientX, e.clientY);
    const maskCanvas = previewMaskRef.current;
    if (!pt || !maskCanvas) return;

    const stroke: BrushStroke = {
      mode: effectiveTool,
      diameterNorm: brushSize / 400,
      soft: softBrush,
      points: [pt],
    };
    activeStrokeRef.current = stroke;

    const mCtx = maskCanvas.getContext('2d');
    if (mCtx) {
      paintStrokeOnMask(mCtx, maskCanvas.width, maskCanvas.height, stroke);
      renderInteractiveCanvas();
    }
  };

  const onViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    updateBrushCursor(e.clientX, e.clientY);

    if (panDragRef.current) {
      const dx = e.clientX - panDragRef.current.startX;
      const dy = e.clientY - panDragRef.current.startY;
      setPan({ x: panDragRef.current.origX + dx, y: panDragRef.current.origY + dy });
      return;
    }

    const active = activeStrokeRef.current;
    const maskCanvas = previewMaskRef.current;
    if (!active || !maskCanvas) return;

    const pt = getNormalizedPoint(e.clientX, e.clientY);
    if (!pt) return;

    const prevPt = active.points[active.points.length - 1];
    active.points.push(pt);

    // Incrementally paint just the newest segment for buttery 60fps performance
    const mCtx = maskCanvas.getContext('2d');
    if (mCtx) {
      paintStrokeOnMask(mCtx, maskCanvas.width, maskCanvas.height, {
        ...active,
        points: [prevPt, pt],
      });
      renderInteractiveCanvas();
    }
  };

  const onViewportPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (panDragRef.current) {
      panDragRef.current = null;
      return;
    }

    const committed = activeStrokeRef.current;
    activeStrokeRef.current = null;
    if (committed && committed.points.length > 0) {
      setStrokes((prev) => [...prev, committed]);
      setRedoStrokes([]);
    }
  };

  const onViewportWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!alphaMask || isProcessing) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    setZoom((z) => {
      const next = Math.max(0.5, Math.min(5, Number((z * factor).toFixed(2))));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const adjustZoom = (delta: number) => {
    setZoom((z) => {
      const next = Math.max(0.5, Math.min(5, Number((z + delta).toFixed(2))));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleUndo = () => {
    if (strokes.length === 0) return;
    const popped = strokes[strokes.length - 1];
    setStrokes((prev) => prev.slice(0, -1));
    setRedoStrokes((prev) => [...prev, popped]);
  };

  const handleRedo = () => {
    if (redoStrokes.length === 0) return;
    const next = redoStrokes[redoStrokes.length - 1];
    setRedoStrokes((prev) => prev.slice(0, -1));
    setStrokes((prev) => [...prev, next]);
  };

  const resetAll = () => {
    runSeqRef.current++;
    if (sourceUrlRef.current) {
      URL.revokeObjectURL(sourceUrlRef.current);
      sourceUrlRef.current = '';
    }
    setSourceImg(null);
    setSourceInfo(null);
    setCustomName('');
    setAlphaMask(null);
    setStrokes([]);
    setRedoStrokes([]);
    setOutputBlob(null);
    setOutputDims({ w: 0, h: 0 });
    setErrorMsg(null);
    setCompareMode(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setToolMode('pan');
  };

  const activeMime: ExportFormat =
    backdrop === 'transparent' && exportFormat === 'image/jpeg' ? 'image/png' : exportFormat;
  const ext = activeMime === 'image/jpeg' ? 'jpg' : activeMime === 'image/webp' ? 'webp' : 'png';
  const downloadFileName = `${sanitizeBaseName(customName)}.${ext}`;

  const checkerboardStyle: React.CSSProperties = {
    backgroundImage:
      'linear-gradient(45deg, #e4e4e7 25%, transparent 25%), linear-gradient(-45deg, #e4e4e7 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e4e4e7 75%), linear-gradient(-45deg, transparent 75%, #e4e4e7 75%)',
    backgroundSize: '18px 18px',
    backgroundPosition: '0 0, 0 9px, 9px -9px, -9px 0px',
    backgroundColor: '#fafafa',
  };

  // Compute crisp fitted display size so even small 150px photos look generous and easy to edit
  const aspectRatio =
    sourceInfo && sourceInfo.height > 0 ? sourceInfo.width / sourceInfo.height : 1;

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
                <Sparkles
                  className="w-7 h-7 text-zinc-900 dark:text-white group-hover:text-blue-600 transition-colors"
                  aria-hidden="true"
                />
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
                Full Resolution · Erase &amp; Restore Brush · Zoom · Unlimited Free · 0 Bytes Uploaded
              </p>
            </div>
          </div>
        ) : (
          <div className="grid lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-zinc-200/80">
            {/* Left: Interactive Zoom/Pan/Brush Preview Stage */}
            <div className="lg:col-span-7 bg-zinc-950 p-4 sm:p-5 flex flex-col justify-between gap-3 select-none">
              {/* Top Bar: Inline Editable Filename + Compare / New / Delete */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5 bg-white/8 hover:bg-white/12 focus-within:bg-white/15 focus-within:ring-1 focus-within:ring-blue-400 rounded-xl px-2.5 py-1.5 transition min-w-0 max-w-[260px] flex-1 sm:flex-initial">
                  <Pencil className="w-3.5 h-3.5 text-zinc-400 shrink-0" aria-hidden="true" />
                  <input
                    type="text"
                    aria-label="Edit output filename"
                    title="Click to rename file before downloading"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    placeholder="filename"
                    className="bg-transparent text-zinc-100 placeholder:text-zinc-500 font-semibold text-xs outline-none w-full min-w-[90px]"
                  />
                  <span className="text-[10.5px] font-mono text-zinc-400 shrink-0">.{ext}</span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {alphaMask && !isProcessing && (
                    <button
                      type="button"
                      onClick={() => setCompareMode((v) => !v)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer transition ${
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
                    className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-zinc-200 text-[11px] font-semibold cursor-pointer"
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

              {/* Interactive Tool & Zoom Bar */}
              {alphaMask && !isProcessing && (
                <div className="flex flex-wrap items-center justify-between gap-2 bg-zinc-900/90 border border-white/10 rounded-xl px-2.5 py-1.5">
                  {/* Pan / Erase / Restore */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setToolMode('pan');
                        setCompareMode(false);
                      }}
                      title="Pan & inspect (or hold Space)"
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                        toolMode === 'pan' && !compareMode
                          ? 'bg-blue-600 text-white'
                          : 'text-zinc-300 hover:bg-white/10'
                      }`}
                    >
                      <Hand className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Move</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setToolMode('erase');
                        setCompareMode(false);
                      }}
                      title="Manually erase extra background areas"
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                        toolMode === 'erase' && !compareMode
                          ? 'bg-rose-600 text-white'
                          : 'text-zinc-300 hover:bg-white/10'
                      }`}
                    >
                      <Eraser className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Erase</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setToolMode('restore');
                        setCompareMode(false);
                      }}
                      title="Restore accidentally removed parts"
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                        toolMode === 'restore' && !compareMode
                          ? 'bg-emerald-600 text-white'
                          : 'text-zinc-300 hover:bg-white/10'
                      }`}
                    >
                      <Paintbrush className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Restore</span>
                    </button>
                  </div>

                  {/* Undo / Redo + Zoom Controls */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={strokes.length === 0}
                      onClick={handleUndo}
                      title="Undo brush stroke (Ctrl+Z)"
                      aria-label="Undo"
                      className="p-1.5 rounded-lg text-zinc-300 hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                    >
                      <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={redoStrokes.length === 0}
                      onClick={handleRedo}
                      title="Redo brush stroke (Ctrl+Y)"
                      aria-label="Redo"
                      className="p-1.5 rounded-lg text-zinc-300 hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                    >
                      <Redo2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>

                    <span className="w-px h-4 bg-white/15 mx-0.5" aria-hidden="true" />

                    <button
                      type="button"
                      onClick={() => adjustZoom(-0.25)}
                      disabled={zoom <= 0.5}
                      aria-label="Zoom out"
                      className="p-1.5 rounded-lg text-zinc-300 hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                    >
                      <ZoomOut className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={resetView}
                      title="Reset zoom & pan to Fit"
                      className="px-1.5 py-1 rounded-lg text-[11px] font-mono font-semibold text-zinc-200 hover:bg-white/10 tabular-nums cursor-pointer min-w-[44px] text-center"
                    >
                      {Math.round(zoom * 100)}%
                    </button>
                    <button
                      type="button"
                      onClick={() => adjustZoom(0.25)}
                      disabled={zoom >= 5}
                      aria-label="Zoom in"
                      className="p-1.5 rounded-lg text-zinc-300 hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                    >
                      <ZoomIn className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    {(zoom !== 1 || pan.x !== 0 || pan.y !== 0) && (
                      <button
                        type="button"
                        onClick={resetView}
                        title="Fit to screen"
                        aria-label="Fit to screen"
                        className="p-1.5 rounded-lg text-blue-400 hover:bg-white/10 cursor-pointer"
                      >
                        <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Contextual Brush Sub-Bar when Erase or Restore is active */}
              {alphaMask && !isProcessing && (toolMode === 'erase' || toolMode === 'restore') && !compareMode && (
                <div className="flex flex-wrap items-center justify-between gap-3 bg-zinc-900/70 border border-white/10 rounded-xl px-3 py-2 text-[11px] text-zinc-300 animate-scale-in">
                  <div className="flex items-center gap-2 flex-1 min-w-[150px]">
                    <span className="font-semibold shrink-0">Brush</span>
                    <input
                      type="range"
                      min={6}
                      max={120}
                      value={brushSize}
                      onChange={(e) => setBrushSize(Number(e.target.value))}
                      className="flex-1"
                    />
                    <span className="font-mono text-zinc-400 w-7 text-right">{brushSize}</span>
                  </div>

                  <div className="flex items-center gap-3">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={softBrush}
                        onChange={(e) => setSoftBrush(e.target.checked)}
                        className="accent-blue-500 rounded"
                      />
                      <span>Soft edge</span>
                    </label>

                    {toolMode === 'restore' && backdrop === 'transparent' && (
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={showGhostOriginal}
                          onChange={(e) => setShowGhostOriginal(e.target.checked)}
                          className="accent-emerald-500 rounded"
                        />
                        <span>Ghost guide</span>
                      </label>
                    )}

                    {strokes.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setStrokes([]);
                          setRedoStrokes([]);
                        }}
                        className="text-rose-400 hover:underline font-semibold cursor-pointer"
                      >
                        Clear edits
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Interactive Viewport */}
              <div
                ref={viewportRef}
                onPointerDown={onViewportPointerDown}
                onPointerMove={onViewportPointerMove}
                onPointerUp={onViewportPointerUp}
                onPointerCancel={onViewportPointerUp}
                onPointerLeave={() =>
                  setHoverCursor((c) => (c.visible ? { ...c, visible: false } : c))
                }
                onWheel={onViewportWheel}
                className={`relative w-full h-[380px] sm:h-[440px] rounded-2xl bg-zinc-900/90 border border-white/10 overflow-hidden flex items-center justify-center touch-none ${
                  effectiveTool === 'pan'
                    ? 'cursor-grab active:cursor-grabbing'
                    : 'cursor-none'
                }`}
              >
                {isProcessing ? (
                  <div className="max-w-sm w-full text-center space-y-4 px-6">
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
                ) : alphaMask ? (
                  <>
                    <div
                      style={{
                        transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                        transformOrigin: 'center center',
                        ...(backdrop === 'transparent' ? checkerboardStyle : {}),
                      }}
                      className="relative rounded-lg overflow-hidden shadow-2xl ring-1 ring-white/15"
                    >
                      <canvas
                        ref={displayCanvasRef}
                        style={{
                          width: aspectRatio >= 1 ? 'min(82vw, 480px)' : 'auto',
                          height: aspectRatio >= 1 ? 'auto' : '380px',
                          maxWidth: '520px',
                          maxHeight: '400px',
                        }}
                        className="block object-contain pointer-events-none"
                      />
                    </div>

                    {/* Live Brush Ring Cursor */}
                    {hoverCursor.visible && effectiveTool !== 'pan' && (
                      <div
                        style={{
                          left: `${hoverCursor.x}px`,
                          top: `${hoverCursor.y}px`,
                          width: `${hoverCursor.diameter}px`,
                          height: `${hoverCursor.diameter}px`,
                          transform: 'translate(-50%, -50%)',
                        }}
                        className={`pointer-events-none absolute rounded-full border-2 shadow-sm ${
                          effectiveTool === 'erase'
                            ? 'border-rose-500 bg-rose-500/15'
                            : 'border-emerald-400 bg-emerald-500/15'
                        }`}
                      />
                    )}

                    {/* Compare Labels */}
                    {compareMode && (
                      <>
                        <span className="pointer-events-none absolute top-3 left-3 px-2 py-0.5 rounded bg-zinc-950/80 text-white text-[10px] font-bold">
                          Before
                        </span>
                        <span className="pointer-events-none absolute top-3 right-3 px-2 py-0.5 rounded bg-blue-600/90 text-white text-[10px] font-bold">
                          After
                        </span>
                      </>
                    )}
                  </>
                ) : null}
              </div>

              {/* Compare Slider */}
              {compareMode && alphaMask && !isProcessing && (
                <div className="flex items-center gap-2 text-[11px] text-zinc-400 px-1">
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

              {/* Bottom Resolution & Size Strip */}
              {outputDims.w > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400 tabular-nums">
                  <span>
                    Resolution:{' '}
                    <strong className="text-zinc-200">
                      {outputDims.w}×{outputDims.h} px
                    </strong>
                    {strokes.length > 0
                      ? ` · ${strokes.length} manual ${strokes.length === 1 ? 'edit' : 'edits'}`
                      : ''}
                  </span>
                  <span>
                    {outputBlob ? (
                      <>
                        Output:{' '}
                        <strong className="text-zinc-200">
                          {formatFileSize(outputBlob.size)}
                        </strong>{' '}
                        · {ext.toUpperCase()}
                      </>
                    ) : (
                      'Updating...'
                    )}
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
                        <span className="font-mono font-semibold text-zinc-900">
                          {blurStrength}px
                        </span>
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
                      <SlidersHorizontal
                        className="w-3.5 h-3.5 text-blue-600"
                        aria-hidden="true"
                      />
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
                        Auto-trim empty margins on download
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
                  disabled={!outputBlob || isProcessing || isEncodingExport}
                  onClick={() => outputBlob && triggerDownload(outputBlob, downloadFileName)}
                  className="btn-studio-accent w-full py-3 px-5 rounded-xl disabled:opacity-40 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isEncodingExport ? (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Download className="w-4 h-4" aria-hidden="true" />
                  )}
                  <span>
                    Download {ext.toUpperCase()}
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
            Every photo you select is segmented directly on your own device — zero pixels are ever
            uploaded, and after the first download it even works offline.
          </div>
        )}
      </div>
    </div>
  );
}
