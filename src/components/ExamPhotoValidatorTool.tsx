import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  Upload,
  Download,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ShieldCheck,
  Lock,
  RotateCw,
  RotateCcw,
  UserCheck,
  PenTool,
  Globe,
  Calendar,
  Eye,
  EyeOff,
  FileCheck2,
  Loader2,
} from 'lucide-react';
import { formatFileSize, normalizeImageBlob } from '../engine/imageEngine';

type PresetGroup = 'bd' | 'india' | 'visa';

interface CompliancePreset {
  id: string;
  group: PresetGroup;
  name: string;
  badge: string;
  kind: 'photo' | 'signature';
  widthPx: number;
  heightPx: number;
  minKB: number;
  maxKB: number;
  dpi: number;
  headBand?: { minPct: number; maxPct: number; label: string };
  supportsNameDate?: boolean;
  defaultNameDate?: boolean;
  bgHint: string;
  notes: string;
  lastVerified: string;
}

interface SourceMeta {
  width: number;
  height: number;
  sizeBytes: number;
  mime: string;
  name: string;
}

interface CheckResult {
  label: string;
  passed: boolean;
  detail: string;
}

const SUPPORTED_IMAGE_EXT = /\.(jpe?g|jfif|png|webp|avif|gif|bmp|heic|heif)$/i;

const COMPLIANCE_PRESETS: CompliancePreset[] = [
  // Bangladesh Portals
  {
    id: 'bd-teletalk-photo',
    group: 'bd',
    name: 'Teletalk / BCS Photo',
    badge: '300×300 · 4–100 KB',
    kind: 'photo',
    widthPx: 300,
    heightPx: 300,
    minKB: 4,
    maxKB: 100,
    dpi: 300,
    headBand: { minPct: 55, maxPct: 75, label: 'Face centered (55%–75%)' },
    supportsNameDate: false,
    bgHint: 'Color RGB photo · Plain light background',
    notes: 'Matches BPSC, BCS, Bank & all Bangladesh Teletalk job application portals (strict 300×300 JPG, 4–100 KB).',
    lastVerified: 'Nov 2026',
  },
  {
    id: 'bd-teletalk-sig',
    group: 'bd',
    name: 'Teletalk / BCS Signature',
    badge: '300×80 · 3–60 KB',
    kind: 'signature',
    widthPx: 300,
    heightPx: 80,
    minKB: 3,
    maxKB: 60,
    dpi: 300,
    supportsNameDate: false,
    bgHint: 'Dark ink on pure white paper',
    notes: 'Exact 300×80 px JPG within Teletalk’s strict 3 KB floor and 60 KB ceiling.',
    lastVerified: 'Nov 2026',
  },
  {
    id: 'bd-epassport',
    group: 'bd',
    name: 'BD e-Passport Photo',
    badge: '45×55 mm · 300 DPI',
    kind: 'photo',
    widthPx: 531,
    heightPx: 650,
    minKB: 15,
    maxKB: 200,
    dpi: 300,
    headBand: { minPct: 70, maxPct: 80, label: 'Head height 70%–80%' },
    supportsNameDate: false,
    bgHint: 'Plain white background · No shadows or glasses',
    notes: 'Official 45×55 mm (531×650 px @ 300 DPI) specification with 70%–80% biometric head zone.',
    lastVerified: 'Nov 2026',
  },
  {
    id: 'bd-nu-admission',
    group: 'bd',
    name: 'NU / Varsity Admission',
    badge: '120×150 · 5–50 KB',
    kind: 'photo',
    widthPx: 120,
    heightPx: 150,
    minKB: 5,
    maxKB: 50,
    dpi: 300,
    headBand: { minPct: 60, maxPct: 78, label: 'Head centered (60%–78%)' },
    supportsNameDate: false,
    bgHint: 'Recent studio passport photo',
    notes: 'Exact 120×150 px JPG (≤ 50 KB) required by National University (NU) & Bangladesh college admission portals.',
    lastVerified: 'Nov 2026',
  },

  // India Portals
  {
    id: 'in-upsc-photo',
    group: 'india',
    name: 'UPSC 2026 Photo',
    badge: '550×550 · 20–200 KB',
    kind: 'photo',
    widthPx: 550,
    heightPx: 550,
    minKB: 20,
    maxKB: 200,
    dpi: 300,
    headBand: { minPct: 68, maxPct: 78, label: 'Face ~75% of frame' },
    supportsNameDate: true,
    defaultNameDate: true,
    bgHint: 'Plain white background · Name & Date strip optional/recommended',
    notes: 'Safely inside UPSC’s 350×350 to 1000×1000 px window and strict 20 KB minimum to 200 KB maximum size.',
    lastVerified: 'Nov 2026',
  },
  {
    id: 'in-upsc-sig',
    group: 'india',
    name: 'UPSC 2026 Signature',
    badge: '550×350 · 20–200 KB',
    kind: 'signature',
    widthPx: 550,
    heightPx: 350,
    minKB: 20,
    maxKB: 200,
    dpi: 300,
    supportsNameDate: false,
    bgHint: 'Black pen on plain white paper',
    notes: 'Enforces UPSC’s tricky 20 KB minimum floor so clean white-paper signatures never fail portal validation.',
    lastVerified: 'Nov 2026',
  },
  {
    id: 'in-neet-passport',
    group: 'india',
    name: 'NEET Passport Photo',
    badge: '3.5×4.5 cm · 10–200 KB',
    kind: 'photo',
    widthPx: 413,
    heightPx: 531,
    minKB: 10,
    maxKB: 200,
    dpi: 300,
    headBand: { minPct: 72, maxPct: 82, label: '80% face coverage (ears visible)' },
    supportsNameDate: true,
    defaultNameDate: true,
    bgHint: 'White background · 80% face with Name & Date strip',
    notes: 'NTA NEET 3.5×4.5 cm (300 DPI) passport spec with built-in Name & Date of Photo strip.',
    lastVerified: 'Nov 2026',
  },
  {
    id: 'in-neet-postcard',
    group: 'india',
    name: 'NEET Postcard (4×6")',
    badge: '1200×1800 · 10–200 KB',
    kind: 'photo',
    widthPx: 1200,
    heightPx: 1800,
    minKB: 10,
    maxKB: 200,
    dpi: 300,
    headBand: { minPct: 72, maxPct: 82, label: '80% face coverage' },
    supportsNameDate: true,
    defaultNameDate: true,
    bgHint: 'White background · 4×6 inch postcard with Name & Date',
    notes: 'NTA NEET 4×6 inch (1200×1800 px @ 300 DPI) postcard photo tuned strictly between 10 KB and 200 KB.',
    lastVerified: 'Nov 2026',
  },
  {
    id: 'in-gate-photo',
    group: 'india',
    name: 'GATE 2026 Photo',
    badge: '480×640 · 5–200 KB',
    kind: 'photo',
    widthPx: 480,
    heightPx: 640,
    minKB: 5,
    maxKB: 200,
    dpi: 300,
    headBand: { minPct: 60, maxPct: 75, label: '60%–75% face coverage' },
    supportsNameDate: false,
    bgHint: 'Plain white background · 3:4 aspect ratio',
    notes: 'Exact 480×640 px (3:4) JPEG within GATE’s 5 KB to 200 KB range.',
    lastVerified: 'Nov 2026',
  },
  {
    id: 'in-gate-sig',
    group: 'india',
    name: 'GATE 2026 Signature',
    badge: '560×160 · 3–300 KB',
    kind: 'signature',
    widthPx: 560,
    heightPx: 160,
    minKB: 3,
    maxKB: 300,
    dpi: 300,
    supportsNameDate: false,
    bgHint: 'Black/dark blue ink · 1 : 3.5 ratio (within 1:2.75–3.75)',
    notes: 'Exact 560×160 px (1:3.5 aspect ratio) engineered to pass GATE’s strict signature aspect validator.',
    lastVerified: 'Nov 2026',
  },

  // Global Visas
  {
    id: 'visa-us-ds160',
    group: 'visa',
    name: 'US Visa (DS-160 / DV)',
    badge: '600×600 · ≤ 240 KB',
    kind: 'photo',
    widthPx: 600,
    heightPx: 600,
    minKB: 10,
    maxKB: 240,
    dpi: 300,
    headBand: { minPct: 50, maxPct: 69, label: 'Head 50%–69% · Eyes 56%–69% from bottom' },
    supportsNameDate: false,
    bgHint: 'Pure white / off-white background · 24-bit sRGB JPEG · No glasses',
    notes: 'U.S. Dept. of State DS-160 & DV Lottery compliant 600×600 px square JPEG under 240 KB with 50%–69% head band.',
    lastVerified: 'Nov 2026',
  },
  {
    id: 'visa-uk',
    group: 'visa',
    name: 'UK Visa / Passport',
    badge: '600×750 · 50 KB–10 MB',
    kind: 'photo',
    widthPx: 600,
    heightPx: 750,
    minKB: 50,
    maxKB: 10240,
    dpi: 300,
    headBand: { minPct: 64, maxPct: 76, label: 'Head height ~70%' },
    supportsNameDate: false,
    bgHint: 'Plain light grey or cream background · Neutral expression',
    notes: 'GOV.UK digital photo standard (minimum 600×750 px and ≥ 50 KB floor).',
    lastVerified: 'Nov 2026',
  },
  {
    id: 'visa-schengen',
    group: 'visa',
    name: 'Schengen / EU Visa',
    badge: '35×45 mm · 300 DPI',
    kind: 'photo',
    widthPx: 413,
    heightPx: 531,
    minKB: 15,
    maxKB: 200,
    dpi: 300,
    headBand: { minPct: 70, maxPct: 80, label: 'Head 70%–80% (32–36 mm)' },
    supportsNameDate: false,
    bgHint: 'Plain light grey/white background · 35×45 mm ICAO standard',
    notes: 'ICAO 35×45 mm (413×531 px @ 300 DPI) digital standard for Schengen, EU, UK & Australia visa uploads.',
    lastVerified: 'Nov 2026',
  },
];

function isSupportedImageFile(file: File): boolean {
  return file.type.startsWith('image/') || SUPPORTED_IMAGE_EXT.test(file.name);
}

/** Stamps exact DPI (e.g. 300 DPI) into the JPEG JFIF APP0 header */
function stampJpegDpi(bytes: Uint8Array, dpi: number): Uint8Array {
  if (
    bytes.length >= 18 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff &&
    bytes[3] === 0xe0 &&
    bytes[6] === 0x4a &&
    bytes[7] === 0x46 &&
    bytes[8] === 0x49 &&
    bytes[9] === 0x46 &&
    bytes[10] === 0x00
  ) {
    const out = new Uint8Array(bytes);
    out[13] = 1; // 1 = pixels per inch (DPI)
    out[14] = (dpi >> 8) & 0xff;
    out[15] = dpi & 0xff;
    out[16] = (dpi >> 8) & 0xff;
    out[17] = dpi & 0xff;
    return out;
  }
  return bytes;
}

/**
 * Safely pads a valid JPEG with ITU-T T.81 COM (0xFF 0xFE) segments right after the JFIF APP0
 * header when a clean/simple signature falls under a portal's strict min-KB floor (e.g. UPSC 20 KB).
 */
function ensureMinJpegBytes(bytes: Uint8Array, minBytes: number, maxBytes: number): {
  bytes: Uint8Array;
  padded: boolean;
} {
  if (bytes.length >= minBytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { bytes, padded: false };
  }

  const targetBytes = Math.min(maxBytes - 256, minBytes + 512);
  let needed = Math.max(0, targetBytes - bytes.length);
  if (needed < 4) return { bytes, padded: false };

  // Keep JFIF APP0 strictly first after SOI if present
  let insertOffset = 2;
  if (bytes.length >= 6 && bytes[2] === 0xff && bytes[3] === 0xe0) {
    const app0Len = (bytes[4] << 8) | bytes[5];
    if (4 + app0Len < bytes.length) {
      insertOffset = 4 + app0Len;
    }
  }

  const segments: Uint8Array[] = [];
  while (needed >= 4) {
    // Each COM segment adds (payloadLen + 4) bytes, where segLen = payloadLen + 2 <= 65535
    const chunkTotal = Math.min(needed, 65535);
    const segLen = chunkTotal - 2;
    const seg = new Uint8Array(chunkTotal);
    seg[0] = 0xff;
    seg[1] = 0xfe;
    seg[2] = (segLen >> 8) & 0xff;
    seg[3] = segLen & 0xff;
    seg.fill(0x20, 4); // ASCII spaces
    segments.push(seg);
    needed -= chunkTotal;
  }

  const extraLen = segments.reduce((sum, s) => sum + s.length, 0);
  const out = new Uint8Array(bytes.length + extraLen);
  out.set(bytes.subarray(0, insertOffset), 0);
  let pos = insertOffset;
  for (const seg of segments) {
    out.set(seg, pos);
    pos += seg.length;
  }
  out.set(bytes.subarray(insertOffset), pos);
  return { bytes: out, padded: true };
}

function canvasToJpegBytes(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode JPEG in browser canvas.'));
          return;
        }
        resolve(new Uint8Array(await blob.arrayBuffer()));
      },
      'image/jpeg',
      quality
    );
  });
}

async function encodeCompliantJpeg(
  canvas: HTMLCanvasElement,
  minKB: number,
  maxKB: number,
  dpi: number
): Promise<{ blob: Blob; qualityPct: number; floorTuned: boolean }> {
  const minBytes = Math.round(minKB * 1024);
  const maxBytes = Math.round(maxKB * 1024);

  let chosenQ = 0.92;
  let bestBytes = await canvasToJpegBytes(canvas, chosenQ);

  if (bestBytes.length > maxBytes) {
    let lo = 0.12;
    let hi = 0.92;
    let lowest = await canvasToJpegBytes(canvas, lo);
    bestBytes = lowest;
    chosenQ = lo;

    if (lowest.length <= maxBytes) {
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) / 2;
        const attempt = await canvasToJpegBytes(canvas, mid);
        if (attempt.length <= maxBytes) {
          bestBytes = attempt;
          chosenQ = mid;
          lo = mid;
        } else {
          hi = mid;
        }
      }
    }
  } else if (bestBytes.length < minBytes) {
    for (const q of [0.96, 0.99, 1.0]) {
      const attempt = await canvasToJpegBytes(canvas, q);
      if (attempt.length <= maxBytes) {
        bestBytes = attempt;
        chosenQ = q;
        if (attempt.length >= minBytes) break;
      }
    }
  }

  bestBytes = stampJpegDpi(bestBytes, dpi);
  const floorRes = ensureMinJpegBytes(bestBytes, minBytes, maxBytes);

  return {
    blob: new Blob([floorRes.bytes.slice().buffer], { type: 'image/jpeg' }),
    qualityPct: Math.round(chosenQ * 100),
    floorTuned: floorRes.padded,
  };
}

function evaluateCompliance(
  preset: CompliancePreset,
  width: number,
  height: number,
  sizeBytes: number,
  mime: string
): CheckResult[] {
  const sizeKB = sizeBytes / 1024;
  const isJpeg = mime === 'image/jpeg';
  const dimOk = width === preset.widthPx && height === preset.heightPx;
  const minOk = sizeKB >= preset.minKB;
  const maxOk = sizeKB <= preset.maxKB;

  return [
    {
      label: 'Exact Dimensions',
      passed: dimOk,
      detail: `${width}×${height} px (required: ${preset.widthPx}×${preset.heightPx} px)`,
    },
    {
      label: 'File Format',
      passed: isJpeg,
      detail: isJpeg ? '24-bit sRGB JPEG (.jpg)' : `${mime || 'Unknown'} (required: JPG/JPEG)`,
    },
    {
      label: 'Minimum File Size',
      passed: minOk,
      detail: `${sizeKB.toFixed(1)} KB (floor: ≥ ${preset.minKB} KB)`,
    },
    {
      label: 'Maximum File Size',
      passed: maxOk,
      detail: `${sizeKB.toFixed(1)} KB (cap: ≤ ${preset.maxKB >= 1024 ? `${(preset.maxKB / 1024).toFixed(0)} MB` : `${preset.maxKB} KB`})`,
    },
  ];
}

export default function ExamPhotoValidatorTool() {
  const [group, setGroup] = useState<PresetGroup>('bd');
  const [presetId, setPresetId] = useState<string>('bd-teletalk-photo');

  const [sourceImg, setSourceImg] = useState<HTMLImageElement | null>(null);
  const [sourceMeta, setSourceMeta] = useState<SourceMeta | null>(null);

  // Framing & Enhancement Controls
  const [zoom, setZoom] = useState<number>(1);
  const [panX, setPanX] = useState<number>(0);
  const [panY, setPanY] = useState<number>(0);
  const [rotation, setRotation] = useState<0 | 90 | 180 | 270>(0);
  const [fitMode, setFitMode] = useState<'cover' | 'contain'>('cover');
  const [whitenPaper, setWhitenPaper] = useState<boolean>(false);
  const [showBiometricGuide, setShowBiometricGuide] = useState<boolean>(true);

  // Name & Date Strip (UPSC / NEET / Exam Forms)
  const [showNameDate, setShowNameDate] = useState<boolean>(false);
  const [applicantName, setApplicantName] = useState<string>('');
  const [photoDate, setPhotoDate] = useState<string>(() => {
    const d = new Date();
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    return `${dd}/${mm}/${d.getFullYear()}`;
  });

  // Output State
  const [outputUrl, setOutputUrl] = useState<string>('');
  const [outputSize, setOutputSize] = useState<number>(0);
  const [outputQuality, setOutputQuality] = useState<number>(92);
  const [wasFloorTuned, setWasFloorTuned] = useState<boolean>(false);
  const [isRendering, setIsRendering] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const sourceUrlRef = useRef<string>('');
  const outputUrlRef = useRef<string>('');

  const preset =
    COMPLIANCE_PRESETS.find((p) => p.id === presetId) ?? COMPLIANCE_PRESETS[0];

  const groupPresets = useMemo(
    () => COMPLIANCE_PRESETS.filter((p) => p.group === group),
    [group]
  );

  const handleGroupSwitch = (nextGroup: PresetGroup) => {
    setGroup(nextGroup);
    const first = COMPLIANCE_PRESETS.find((p) => p.group === nextGroup);
    if (first) selectPreset(first);
  };

  const selectPreset = (p: CompliancePreset) => {
    setPresetId(p.id);
    setFitMode(p.kind === 'signature' ? 'contain' : 'cover');
    setWhitenPaper(p.kind === 'signature');
    setShowNameDate(Boolean(p.defaultNameDate));
    setZoom(1);
    setPanX(0);
    setPanY(0);
    setRotation(0);
  };

  const loadFile = useCallback(async (file: File) => {
    setErrorMsg('');
    if (!isSupportedImageFile(file)) {
      setErrorMsg('Please select a valid photo or signature image (JPG, PNG, WEBP, AVIF, HEIC).');
      return;
    }

    let nextUrl = '';
    try {
      const normalized = await normalizeImageBlob(file);
      nextUrl = URL.createObjectURL(normalized);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode image.'));
        el.src = nextUrl;
      });

      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
      sourceUrlRef.current = nextUrl;

      setSourceImg(img);
      setSourceMeta({
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        sizeBytes: file.size,
        mime: file.type || (/\.(jpe?g|jfif)$/i.test(file.name) ? 'image/jpeg' : 'image/unknown'),
        name: file.name || 'photo.jpg',
      });
      setZoom(1);
      setPanX(0);
      setPanY(0);
      setRotation(0);
    } catch {
      if (nextUrl) URL.revokeObjectURL(nextUrl);
      setErrorMsg('Could not read this image. Please try another photo.');
    }
  }, []);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = e.clipboardData?.files?.[0];
      if (f) void loadFile(f);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [loadFile]);

  useEffect(() => {
    return () => {
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
      if (outputUrlRef.current) URL.revokeObjectURL(outputUrlRef.current);
    };
  }, []);

  // Render & Auto-Tune Compliant Output Live
  useEffect(() => {
    if (!sourceImg) {
      if (outputUrlRef.current) {
        URL.revokeObjectURL(outputUrlRef.current);
        outputUrlRef.current = '';
      }
      setOutputUrl('');
      setOutputSize(0);
      return;
    }

    let cancelled = false;
    setIsRendering(true);

    const timer = window.setTimeout(async () => {
      const canvas = document.createElement('canvas');
      try {
        const W = preset.widthPx;
        const H = preset.heightPx;
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Canvas unavailable');

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, W, H);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        const stripEnabled =
          showNameDate &&
          preset.kind === 'photo' &&
          (applicantName.trim().length > 0 || photoDate.trim().length > 0);
        const stripH = stripEnabled ? Math.max(36, Math.round(H * 0.14)) : 0;
        const photoAreaH = H - stripH;

        const effW = rotation === 90 || rotation === 270 ? sourceImg.naturalHeight : sourceImg.naturalWidth;
        const effH = rotation === 90 || rotation === 270 ? sourceImg.naturalWidth : sourceImg.naturalHeight;

        const baseScale =
          fitMode === 'contain'
            ? Math.min(W / Math.max(1, effW), photoAreaH / Math.max(1, effH))
            : Math.max(W / Math.max(1, effW), photoAreaH / Math.max(1, effH));

        const scale = baseScale * zoom;
        const drawW = effW * scale;
        const drawH = effH * scale;

        const maxShiftX = Math.max(W * 0.25, Math.abs(drawW - W) / 2);
        const maxShiftY = Math.max(photoAreaH * 0.25, Math.abs(drawH - photoAreaH) / 2);
        const shiftX = (panX / 100) * maxShiftX;
        const shiftY = (panY / 100) * maxShiftY;

        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, W, photoAreaH);
        ctx.clip();

        ctx.translate(W / 2 + shiftX, photoAreaH / 2 + shiftY);
        ctx.rotate((rotation * Math.PI) / 180);
        if (rotation === 90 || rotation === 270) {
          ctx.drawImage(sourceImg, -drawH / 2, -drawW / 2, drawH, drawW);
        } else {
          ctx.drawImage(sourceImg, -drawW / 2, -drawH / 2, drawW, drawH);
        }
        ctx.restore();

        // Signature paper whitener (turns grey phone-camera paper into crisp #FFFFFF while darkening ink)
        if (whitenPaper) {
          const imgData = ctx.getImageData(0, 0, W, photoAreaH);
          const d = imgData.data;
          for (let i = 0; i < d.length; i += 4) {
            const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
            if (lum > 185) {
              d[i] = 255;
              d[i + 1] = 255;
              d[i + 2] = 255;
            } else {
              // Boost ink contrast gently
              d[i] = Math.max(0, Math.round(d[i] * 0.72));
              d[i + 1] = Math.max(0, Math.round(d[i + 1] * 0.72));
              d[i + 2] = Math.max(0, Math.round(d[i + 2] * 0.72));
            }
          }
          ctx.putImageData(imgData, 0, 0);
        }

        // Crisp Name & Date Strip (UPSC / NEET standard)
        if (stripEnabled && stripH > 0) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, photoAreaH, W, stripH);
          ctx.strokeStyle = '#d4d4d8';
          ctx.lineWidth = Math.max(1, Math.round(H * 0.002));
          ctx.beginPath();
          ctx.moveTo(0, photoAreaH);
          ctx.lineTo(W, photoAreaH);
          ctx.stroke();

          ctx.fillStyle = '#09090b';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';

          const cleanName = applicantName.trim().toUpperCase();
          const cleanDate = photoDate.trim();
          const hasBoth = Boolean(cleanName && cleanDate);

          const drawFittedLine = (txt: string, centerY: number, maxFontPx: number) => {
            let fontPx = maxFontPx;
            ctx.font = `700 ${fontPx}px Arial, Helvetica, sans-serif`;
            while (fontPx > 9 && ctx.measureText(txt).width > W - 16) {
              fontPx -= 1;
              ctx.font = `700 ${fontPx}px Arial, Helvetica, sans-serif`;
            }
            ctx.fillText(txt, W / 2, centerY);
          };

          if (hasBoth) {
            drawFittedLine(cleanName, photoAreaH + stripH * 0.34, Math.round(stripH * 0.34));
            drawFittedLine(cleanDate, photoAreaH + stripH * 0.72, Math.round(stripH * 0.28));
          } else {
            drawFittedLine(
              cleanName || cleanDate,
              photoAreaH + stripH * 0.52,
              Math.round(stripH * 0.38)
            );
          }
        }

        const encoded = await encodeCompliantJpeg(canvas, preset.minKB, preset.maxKB, preset.dpi);
        if (cancelled) return;

        const nextUrl = URL.createObjectURL(encoded.blob);
        if (outputUrlRef.current) URL.revokeObjectURL(outputUrlRef.current);
        outputUrlRef.current = nextUrl;

        setOutputUrl(nextUrl);
        setOutputSize(encoded.blob.size);
        setOutputQuality(encoded.qualityPct);
        setWasFloorTuned(encoded.floorTuned);
      } catch {
        if (!cancelled) {
          setErrorMsg('Failed to generate compliant photo. Try another image.');
        }
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        if (!cancelled) setIsRendering(false);
      }
    }, 90);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    sourceImg,
    preset,
    zoom,
    panX,
    panY,
    rotation,
    fitMode,
    whitenPaper,
    showNameDate,
    applicantName,
    photoDate,
  ]);

  const originalChecks = useMemo(() => {
    if (!sourceMeta) return [];
    return evaluateCompliance(
      preset,
      sourceMeta.width,
      sourceMeta.height,
      sourceMeta.sizeBytes,
      sourceMeta.mime
    );
  }, [preset, sourceMeta]);

  const outputChecks = useMemo(() => {
    if (!outputUrl || outputSize <= 0) return [];
    return evaluateCompliance(preset, preset.widthPx, preset.heightPx, outputSize, 'image/jpeg');
  }, [preset, outputUrl, outputSize]);

  const origAllPass = originalChecks.length > 0 && originalChecks.every((c) => c.passed);
  const outAllPass = outputChecks.length > 0 && outputChecks.every((c) => c.passed);

  const downloadFilename = `${preset.id}_${preset.widthPx}x${preset.heightPx}.jpg`;

  return (
    <div className="space-y-5 animate-fade-up">
      {/* Region / Portal Group Switcher */}
      <div className="flex justify-center">
        <div className="inline-flex flex-wrap justify-center bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 p-1 rounded-2xl gap-1">
          {(
            [
              { id: 'bd', label: 'Bangladesh (Teletalk / BD)', icon: <UserCheck className="w-3.5 h-3.5 text-blue-600" /> },
              { id: 'india', label: 'India (UPSC / NEET / GATE)', icon: <FileCheck2 className="w-3.5 h-3.5 text-blue-600" /> },
              { id: 'visa', label: 'Global Visas (US / UK / EU)', icon: <Globe className="w-3.5 h-3.5 text-blue-600" /> },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleGroupSwitch(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition cursor-pointer ${
                group === tab.id
                  ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-white shadow-xs'
                  : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Portal Preset Selector Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
        {groupPresets.map((p) => {
          const active = preset.id === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => selectPreset(p)}
              className={`px-3.5 py-3 rounded-2xl border text-left transition cursor-pointer ${
                active
                  ? 'border-blue-600 bg-blue-600/8 dark:bg-blue-500/15 ring-1 ring-blue-600/30'
                  : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 hover:border-zinc-300 dark:hover:border-zinc-700'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span
                  className={`text-xs font-bold truncate ${
                    active ? 'text-blue-600 dark:text-blue-400' : 'text-zinc-900 dark:text-zinc-100'
                  }`}
                >
                  {p.name}
                </span>
                {p.kind === 'signature' ? (
                  <PenTool className="w-3.5 h-3.5 text-zinc-400 shrink-0" aria-hidden="true" />
                ) : (
                  <UserCheck className="w-3.5 h-3.5 text-zinc-400 shrink-0" aria-hidden="true" />
                )}
              </div>
              <p className="text-[11px] font-mono text-zinc-500 mt-1">{p.badge}</p>
            </button>
          );
        })}
      </div>

      {/* Active Spec Strip */}
      <div className="studio-card rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="space-y-0.5">
          <p className="font-bold text-zinc-900 dark:text-zinc-100">
            {preset.name} — {preset.widthPx}×{preset.heightPx} px · {preset.minKB} KB to{' '}
            {preset.maxKB >= 1024 ? `${(preset.maxKB / 1024).toFixed(0)} MB` : `${preset.maxKB} KB`} ·{' '}
            {preset.dpi} DPI JPG
          </p>
          <p className="text-[11.5px] text-zinc-500">{preset.notes}</p>
        </div>
        <span className="px-2.5 py-1 rounded-lg bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 text-[11px] font-semibold shrink-0">
          Verified {preset.lastVerified}
        </span>
      </div>

      {/* Upload Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (f) void loadFile(f);
        }}
        onClick={() => fileInputRef.current?.click()}
        className={`studio-card rounded-3xl border-2 border-dashed transition-all cursor-pointer text-center ${
          sourceImg ? 'py-4 px-6' : 'py-12 px-6'
        } ${
          isDragging
            ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-950/20'
            : 'border-zinc-300 dark:border-zinc-700 hover:border-blue-500/60'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,.heic,.heif,.avif,.jfif"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) {
              void loadFile(f);
              e.target.value = '';
            }
          }}
        />
        <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-blue-600/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
            <Upload className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className={sourceImg ? 'text-center sm:text-left' : 'text-center'}>
            <p className="text-sm sm:text-base font-bold text-zinc-900 dark:text-zinc-100">
              {sourceMeta
                ? `Loaded: ${sourceMeta.name} (${sourceMeta.width}×${sourceMeta.height}px · ${formatFileSize(sourceMeta.sizeBytes)}) — Click to replace`
                : `Upload your ${preset.kind} to validate & auto-fix (or drop / Ctrl+V)`}
            </p>
            <p className="text-xs text-zinc-500">
              {preset.bgHint} · JPG, PNG, WEBP, AVIF, HEIC · 100% local in browser
            </p>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-2xl border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/30 px-4 py-3 text-xs font-medium text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      )}

      {/* Main Validator & Auto-Fix Workspace */}
      {sourceImg && sourceMeta && (
        <div className="grid lg:grid-cols-12 gap-6 items-start">
          {/* Left: Interactive Preview + Biometric Guide + Pass/Fail Audit */}
          <div className="lg:col-span-7 space-y-5">
            <div className="studio-card rounded-3xl p-4 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-zinc-950 dark:text-zinc-100">
                    Compliant Output Preview
                  </h2>
                  {outputSize > 0 && (
                    <p className="text-[11.5px] font-mono text-zinc-500">
                      {preset.widthPx}×{preset.heightPx} px · {formatFileSize(outputSize)} ·{' '}
                      {preset.dpi} DPI · Q{outputQuality}%
                      {wasFloorTuned ? ' · Min-KB Tuned' : ''}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {preset.headBand && (
                    <button
                      type="button"
                      onClick={() => setShowBiometricGuide((v) => !v)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-semibold text-zinc-700 dark:text-zinc-300 cursor-pointer"
                    >
                      {showBiometricGuide ? (
                        <EyeOff className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                      ) : (
                        <Eye className="w-3.5 h-3.5 text-zinc-400" aria-hidden="true" />
                      )}
                      <span>{showBiometricGuide ? 'Hide Guide' : 'Face Guide'}</span>
                    </button>
                  )}

                  {outputUrl && (
                    <a
                      href={outputUrl}
                      download={downloadFilename}
                      className="btn-studio-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold"
                    >
                      <Download className="w-4 h-4" aria-hidden="true" />
                      <span>Download JPG</span>
                    </a>
                  )}
                </div>
              </div>

              {/* Preview Stage with Optional Biometric SVG Overlay */}
              <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-zinc-950 p-5 min-h-[300px] flex flex-col items-center justify-center gap-3 overflow-hidden">
                {outputUrl ? (
                  <div className="relative inline-block max-w-full shadow-lg rounded overflow-hidden ring-1 ring-zinc-300 dark:ring-zinc-700">
                    <img
                      src={outputUrl}
                      alt={`${preset.name} compliant preview`}
                      className={`block max-h-[380px] w-auto max-w-full object-contain transition-opacity ${
                        isRendering ? 'opacity-60' : 'opacity-100'
                      }`}
                    />

                    {/* Biometric Head-Height & Center Guide Overlay (preview only — never burned into output) */}
                    {showBiometricGuide && preset.headBand && (
                      <svg
                        viewBox="0 0 100 100"
                        preserveAspectRatio="none"
                        className="pointer-events-none absolute inset-0 w-full h-full"
                        aria-hidden="true"
                      >
                        {/* Center vertical line */}
                        <line
                          x1="50"
                          y1="0"
                          x2="50"
                          y2="100"
                          stroke="#3b82f6"
                          strokeWidth="0.6"
                          strokeDasharray="2 2"
                          opacity="0.7"
                        />
                        {/* Crown & Chin Guide Oval */}
                        <ellipse
                          cx="50"
                          cy={showNameDate ? '40' : '44'}
                          rx="27"
                          ry={Math.round(((preset.headBand.minPct + preset.headBand.maxPct) / 4) * (showNameDate ? 0.86 : 1))}
                          fill="none"
                          stroke="#10b981"
                          strokeWidth="1.2"
                          strokeDasharray="3 2"
                          opacity="0.9"
                        />
                        {/* Eye level guide */}
                        <line
                          x1="15"
                          y1={showNameDate ? '37' : '41'}
                          x2="85"
                          y2={showNameDate ? '37' : '41'}
                          stroke="#10b981"
                          strokeWidth="0.7"
                          strokeDasharray="2 2"
                          opacity="0.8"
                        />
                      </svg>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-xs text-zinc-400">
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    <span>Generating compliant JPG...</span>
                  </div>
                )}

                {showBiometricGuide && preset.headBand && (
                  <p className="text-[11px] text-zinc-500 text-center">
                    Green guide (preview only): <strong>{preset.headBand.label}</strong> — use Zoom &amp; Pan to align head inside the oval.
                  </p>
                )}
              </div>

              {/* Side-by-Side Portal Eligibility Checklist (Original vs Auto-Fixed Output) */}
              <div className="grid sm:grid-cols-2 gap-3 pt-1">
                {/* Original Upload Audit */}
                <div className="rounded-2xl border border-zinc-200/90 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                      Original Photo Audit
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                        origAllPass
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                          : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {origAllPass ? 'Already Compliant' : 'Needs Fix'}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {originalChecks.map((c) => (
                      <div key={c.label} className="flex items-start gap-1.5 text-[11.5px]">
                        {c.passed ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-red-500 shrink-0 mt-0.5" aria-hidden="true" />
                        )}
                        <div className="min-w-0">
                          <span className="font-semibold text-zinc-800 dark:text-zinc-200">{c.label}:</span>{' '}
                          <span className="text-zinc-500">{c.detail}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Auto-Fixed Output Audit */}
                <div className="rounded-2xl border border-emerald-500/30 bg-emerald-50/40 dark:bg-emerald-950/15 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      Ready-to-Upload Output
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                        outAllPass
                          ? 'bg-emerald-600 text-white'
                          : 'bg-amber-500/20 text-amber-800 dark:text-amber-300'
                      }`}
                    >
                      {outAllPass ? '100% PASS' : 'Check Size'}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {outputChecks.map((c) => (
                      <div key={c.label} className="flex items-start gap-1.5 text-[11.5px]">
                        {c.passed ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" aria-hidden="true" />
                        )}
                        <div className="min-w-0">
                          <span className="font-semibold text-zinc-800 dark:text-zinc-200">{c.label}:</span>{' '}
                          <span className="text-zinc-500">{c.detail}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right: Framing, Signature Cleanup & Name/Date Strip Controls */}
          <div className="lg:col-span-5 space-y-4">
            <div className="studio-card rounded-3xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-500">
                  Framing &amp; Alignment
                </h2>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setRotation((r) => (((r + 90) % 360) as 0 | 90 | 180 | 270))
                    }
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                    Rotate 90°
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setZoom(1);
                      setPanX(0);
                      setPanY(0);
                      setRotation(0);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-zinc-500 hover:text-zinc-900 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    Reset
                  </button>
                </div>
              </div>

              {/* Fit Mode */}
              <div className="grid grid-cols-2 bg-zinc-200/70 dark:bg-zinc-800 p-0.5 rounded-xl gap-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setFitMode('cover')}
                  className={`py-1.5 px-2 rounded-[10px] transition cursor-pointer ${
                    fitMode === 'cover'
                      ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-white shadow-xs'
                      : 'text-zinc-600'
                  }`}
                >
                  Fill Frame (Crop)
                </button>
                <button
                  type="button"
                  onClick={() => setFitMode('contain')}
                  className={`py-1.5 px-2 rounded-[10px] transition cursor-pointer ${
                    fitMode === 'contain'
                      ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-white shadow-xs'
                      : 'text-zinc-600'
                  }`}
                >
                  Fit Inside (White Pad)
                </button>
              </div>

              {/* Zoom & Pan Sliders */}
              <div className="space-y-3">
                <div className="space-y-1">
                  <div className="flex justify-between text-xs font-medium text-zinc-600">
                    <span>Zoom</span>
                    <span className="font-mono text-zinc-900">{zoom.toFixed(2)}×</span>
                  </div>
                  <input
                    type="range"
                    min={0.6}
                    max={2.5}
                    step={0.05}
                    value={zoom}
                    onChange={(e) => setZoom(Number(e.target.value))}
                    className="w-full"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs font-medium text-zinc-600">
                      <span>Left / Right</span>
                      <span className="font-mono text-zinc-900">{panX}%</span>
                    </div>
                    <input
                      type="range"
                      min={-100}
                      max={100}
                      value={panX}
                      onChange={(e) => setPanX(Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs font-medium text-zinc-600">
                      <span>Up / Down</span>
                      <span className="font-mono text-zinc-900">{panY}%</span>
                    </div>
                    <input
                      type="range"
                      min={-100}
                      max={100}
                      value={panY}
                      onChange={(e) => setPanY(Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                </div>
              </div>

              {/* Signature Paper Whitener */}
              {preset.kind === 'signature' && (
                <label className="flex items-center justify-between gap-2 pt-3 border-t border-zinc-200/80 text-xs font-semibold text-zinc-700 cursor-pointer">
                  <span>Auto-whiten grey paper shadow (#FFFFFF)</span>
                  <input
                    type="checkbox"
                    checked={whitenPaper}
                    onChange={(e) => setWhitenPaper(e.target.checked)}
                    className="w-4 h-4 accent-blue-600 rounded"
                  />
                </label>
              )}

              {/* Name & Date Strip Generator (UPSC / NEET / Govt Forms) */}
              {preset.kind === 'photo' && (
                <div className="space-y-3 pt-3 border-t border-zinc-200/80">
                  <label className="flex items-center justify-between gap-2 text-xs font-semibold text-zinc-700 cursor-pointer">
                    <span className="inline-flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                      Add Name &amp; Date Strip (UPSC / NEET)
                    </span>
                    <input
                      type="checkbox"
                      checked={showNameDate}
                      onChange={(e) => setShowNameDate(e.target.checked)}
                      className="w-4 h-4 accent-blue-600 rounded"
                    />
                  </label>

                  {showNameDate && (
                    <div className="grid sm:grid-cols-2 gap-2.5 animate-scale-in">
                      <div className="space-y-1">
                        <label htmlFor="nd-name" className="block text-[11px] font-semibold text-zinc-500">
                          Candidate Name
                        </label>
                        <input
                          id="nd-name"
                          type="text"
                          value={applicantName}
                          onChange={(e) => setApplicantName(e.target.value)}
                          placeholder="MD ABDUL AHAD"
                          className="w-full bg-zinc-50 border border-zinc-300 rounded-xl px-3 py-2 text-xs font-semibold"
                        />
                      </div>
                      <div className="space-y-1">
                        <label htmlFor="nd-date" className="block text-[11px] font-semibold text-zinc-500">
                          Date of Photo
                        </label>
                        <input
                          id="nd-date"
                          type="text"
                          value={photoDate}
                          onChange={(e) => setPhotoDate(e.target.value)}
                          placeholder="01/12/2026"
                          className="w-full bg-zinc-50 border border-zinc-300 rounded-xl px-3 py-2 text-xs font-mono font-semibold"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Big Download Button */}
              {outputUrl && (
                <a
                  href={outputUrl}
                  download={downloadFilename}
                  className="btn-studio-accent w-full py-3 px-5 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2"
                >
                  <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                  <span>
                    Download Portal-Ready JPG ({formatFileSize(outputSize)})
                  </span>
                </a>
              )}
            </div>
          </div>
        </div>
      )}

      <p className="flex items-center justify-center gap-1.5 text-xs text-zinc-500">
        <Lock className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
        <span>0 bytes uploaded · Personal photos &amp; signatures stay 100% private in your browser</span>
      </p>
    </div>
  );
}
