import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '@nanostores/react';
import { BRAND } from '@config/brand';
import { toBanglaDigits } from '@lib/time';
import { $userStats, getRankInfo, hydrateClientApp } from '@stores/appStore';

type StudioMode = 'scorecard' | 'custom' | 'streak';
type AspectFormat = 'square' | 'story';

interface MemeTemplate {
  id: string;
  titleBn: string;
  bgStart: string;
  bgEnd: string;
  accent: string;
  badgeText: string;
  defaultTop: string;
  defaultBottom: string;
  motif: 'trophy' | 'matrix' | 'balance' | 'omr' | 'midnight' | 'crown';
}

const TEMPLATES: readonly MemeTemplate[] = [
  {
    id: 'board-stand',
    titleBn: 'বোর্ড স্ট্যান্ড ফ্লেক্স',
    bgStart: '#312e81',
    bgEnd: '#0f172a',
    accent: '#38bdf8',
    badgeText: 'GPA 5.00 LOADING',
    defaultTop: 'বন্ধু: তোর প্রস্তুতি কেমন?',
    defaultBottom: 'আমি ১০/১০ পেয়ে চুপচাপ বসে আছি 😎',
    motif: 'trophy',
  },
  {
    id: 'out-of-syllabus',
    titleBn: 'আউট অফ সিলেবাস',
    bgStart: '#7c2d12',
    bgEnd: '#1c1917',
    accent: '#fb923c',
    badgeText: 'কমন পড়েনি',
    defaultTop: 'পরীক্ষার হলে প্রশ্ন হাতে পেয়ে:',
    defaultBottom: 'স্যার, এটা তো বোর্ড বইয়ে ছিল না! 🤡',
    motif: 'omr',
  },
  {
    id: 'accounting-balance',
    titleBn: 'ব্যালেন্স শিট শক',
    bgStart: '#1e3a8a',
    bgEnd: '#090d16',
    accent: '#a78bfa',
    badgeText: 'DEBIT ≠ CREDIT',
    defaultTop: 'ডেবিট আর ক্রেডিট প্রথম চেষ্টাতেই মিলে গেলে:',
    defaultBottom: 'নিশ্চয়ই বড় কোনো ভুল করেছি! 🧾',
    motif: 'balance',
  },
  {
    id: 'matrix-shock',
    titleBn: 'হায়ার ম্যাথ ম্যাট্রিক্স',
    bgStart: '#78350f',
    bgEnd: '#111827',
    accent: '#fbbf24',
    badgeText: '[[1, 0], [0, 1]]',
    defaultTop: 'একটা মাইনাস চিহ্ন ভুলে গিয়ে:',
    defaultBottom: 'পুরো ৪ মার্কের ম্যাট্রিক্স শেষ 📐',
    motif: 'matrix',
  },
  {
    id: 'midnight-revision',
    titleBn: 'রাত ৩টার রিভিশন',
    bgStart: '#134e4a',
    bgEnd: '#090d16',
    accent: '#2dd4bf',
    badgeText: '৩:০০ AM গ্রাইন্ড',
    defaultTop: 'রাত ৩টায় পুরো বই শেষ করার প্ল্যান:',
    defaultBottom: 'অধ্যায় ১ পড়েই ঘুম চলে এলো 🌙',
    motif: 'midnight',
  },
  {
    id: 'battle-victory',
    titleBn: '1v1 ব্যাটল চ্যালেঞ্জ',
    bgStart: '#581c87',
    bgEnd: '#0f172a',
    accent: '#f472b6',
    badgeText: '1v1 চ্যাম্পিয়ন',
    defaultTop: 'ব্যাটল জিতে একদম শান্ত:',
    defaultBottom: 'পারলে রিম্যাচে এসে হারিয়ে দেখা ⚔️',
    motif: 'crown',
  },
];

const STICKERS = [
  'GPA 5.00',
  'কমন পড়েনি',
  'রিভিশন বাকি',
  'বোর্ড স্ট্যান্ড',
  '১০০% নির্ভুল',
] as const;

function getAutoScoreReaction(score: number, total: number): {
  top: string;
  bottom: string;
  templateId: string;
} {
  const ratio = total > 0 ? score / total : 0;
  if (ratio >= 0.9) {
    return {
      top: 'বোর্ড স্ট্যান্ড কনফার্ম 😎',
      bottom: `${toBanglaDigits(score)}/${toBanglaDigits(total)} — কেউ ঠেকাতে পারবে না!`,
      templateId: 'board-stand',
    };
  }
  if (ratio >= 0.65) {
    return {
      top: 'প্রস্তুতি বেশ ভালো চলছে 💪',
      bottom: `${toBanglaDigits(score)}/${toBanglaDigits(total)} — আরেকটু রিভিশনেই ফুল মার্কস!`,
      templateId: 'midnight-revision',
    };
  }
  if (ratio >= 0.4) {
    return {
      top: 'স্যার, প্রশ্ন একটু কঠিন ছিল 🤡',
      bottom: `${toBanglaDigits(score)}/${toBanglaDigits(total)} — ভুল ব্যাংক থেকে এখনই রিভিশন দিচ্ছি!`,
      templateId: 'out-of-syllabus',
    };
  }
  return {
    top: 'রাত ৩টায় রিভিশন দিলে যা হয় 💀',
    bottom: `${toBanglaDigits(score)}/${toBanglaDigits(total)} — আজ থেকেই সিরিয়াস পড়াশোনা শুরু!`,
    templateId: 'midnight-revision',
  };
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const paragraphs = text.replace(/\r\n?/g, '\n').split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }

    let current = words[0] ?? '';
    for (let i = 1; i < words.length; i += 1) {
      const nextWord = words[i] ?? '';
      const candidate = `${current} ${nextWord}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = nextWord;
      }
    }
    lines.push(current);
  }

  return lines.slice(0, 5);
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * 100% original geometric vector motifs (Copyright Act 2023 safe, offline-capable).
 */
function drawMotifGraphic(
  ctx: CanvasRenderingContext2D,
  motif: MemeTemplate['motif'],
  cx: number,
  cy: number,
  accent: string,
): void {
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.22;
  ctx.lineWidth = 6;

  if (motif === 'matrix') {
    // Stylized 2x2 bracket motif
    ctx.beginPath();
    ctx.moveTo(cx - 120, cy - 90);
    ctx.lineTo(cx - 150, cy - 90);
    ctx.lineTo(cx - 150, cy + 90);
    ctx.lineTo(cx - 120, cy + 90);
    ctx.moveTo(cx + 120, cy - 90);
    ctx.lineTo(cx + 150, cy - 90);
    ctx.lineTo(cx + 150, cy + 90);
    ctx.lineTo(cx + 120, cy + 90);
    ctx.stroke();

    ctx.font = '700 44px "Hind Siliguri", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('a₁₁   a₁₂', cx, cy - 22);
    ctx.fillText('a₂₁   a₂₂', cx, cy + 46);
  } else if (motif === 'omr') {
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 4; col += 1) {
        const bx = cx - 105 + col * 70;
        const by = cy - 60 + row * 60;
        ctx.beginPath();
        ctx.arc(bx, by, 20, 0, Math.PI * 2);
        if ((row + col) % 3 === 0) ctx.fill();
        else ctx.stroke();
      }
    }
  } else if (motif === 'balance') {
    // Tilted accounting scale
    ctx.beginPath();
    ctx.moveTo(cx, cy - 80);
    ctx.lineTo(cx, cy + 90);
    ctx.moveTo(cx - 140, cy - 20);
    ctx.lineTo(cx + 140, cy - 65);
    ctx.moveTo(cx - 70, cy + 90);
    ctx.lineTo(cx + 70, cy + 90);
    ctx.stroke();
  } else if (motif === 'midnight') {
    // Crescent moon & stars
    ctx.beginPath();
    ctx.arc(cx, cy, 85, 0.35 * Math.PI, 1.85 * Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 95, cy - 55, 8, 0, Math.PI * 2);
    ctx.arc(cx - 110, cy - 30, 6, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Radial champion rings
    ctx.beginPath();
    ctx.arc(cx, cy, 115, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 78, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

export function MemeStudioView() {
  const stats = useStore($userStats);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [mode, setMode] = useState<StudioMode>('scorecard');
  const [format, setFormat] = useState<AspectFormat>('square');
  const [templateId, setTemplateId] = useState<string>('board-stand');

  const [subjectLabel, setSubjectLabel] = useState<string>('HSC প্রস্তুতি');
  const [scoreVal, setScoreVal] = useState<number>(9);
  const [totalVal, setTotalVal] = useState<number>(10);

  const [topText, setTopText] = useState<string>(TEMPLATES[0]!.defaultTop);
  const [bottomText, setBottomText] = useState<string>(
    TEMPLATES[0]!.defaultBottom,
  );
  const [selectedSticker, setSelectedSticker] = useState<string>('GPA 5.00');
  const [shareStatus, setShareStatus] = useState<string | null>(null);

  // Hydrate Dexie stats & URL query params (?score=8&total=10&subject=...)
  useEffect(() => {
    void hydrateClientApp();
    if (typeof window === 'undefined') return;

    const params = new URLSearchParams(window.location.search);
    const rawScore = params.get('score');
    const rawTotal = params.get('total');
    const rawSubject = params.get('subject');

    if (rawScore !== null && rawTotal !== null) {
      const s = Math.max(0, Number(rawScore) || 0);
      const t = Math.max(1, Number(rawTotal) || 10);
      const reaction = getAutoScoreReaction(s, t);
      setMode('scorecard');
      setScoreVal(s);
      setTotalVal(t);
      if (rawSubject) setSubjectLabel(rawSubject.slice(0, 48));
      setTemplateId(reaction.templateId);
      setTopText(reaction.top);
      setBottomText(reaction.bottom);
    }
  }, []);

  const activeTemplate = useMemo(
    () => TEMPLATES.find((t) => t.id === templateId) ?? TEMPLATES[0]!,
    [templateId],
  );

  const rank = useMemo(() => getRankInfo(stats.xp), [stats.xp]);

  const handleSelectTemplate = (tpl: MemeTemplate) => {
    setTemplateId(tpl.id);
    if (mode === 'custom') {
      setTopText(tpl.defaultTop);
      setBottomText(tpl.defaultBottom);
    }
  };

  const renderCanvas = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Wait for self-hosted Hind Siliguri / Noto Sans Bengali so conjuncts never shatter
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      await document.fonts.ready;
    }

    const width = 1080;
    const height = format === 'story' ? 1920 : 1080;
    canvas.width = width;
    canvas.height = height;

    // 1. Rich Gradient Backdrop
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, activeTemplate.bgStart);
    grad.addColorStop(1, activeTemplate.bgEnd);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Subtle ambient glow circle
    const radial = ctx.createRadialGradient(
      width * 0.5,
      height * 0.42,
      40,
      width * 0.5,
      height * 0.42,
      width * 0.55,
    );
    radial.addColorStop(0, `${activeTemplate.accent}33`);
    radial.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, width, height);

    // 2. Original Vector Motif
    drawMotifGraphic(
      ctx,
      activeTemplate.motif,
      width / 2,
      height * 0.46,
      activeTemplate.accent,
    );

    // 3. Outer Soft Frame
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 4;
    drawRoundedRect(ctx, 42, 42, width - 84, height - 84, 42);
    ctx.stroke();

    // 4. Top Brand Pill + Sticker Tag
    const topY = format === 'story' ? 130 : 96;

    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    drawRoundedRect(ctx, 84, topY, 270, 62, 31);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 32px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${BRAND.nameBn} • ${BRAND.nameEn}`, 114, topY + 32);

    if (selectedSticker) {
      ctx.font = '700 28px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      const pillW = Math.min(340, ctx.measureText(selectedSticker).width + 54);
      ctx.fillStyle = activeTemplate.accent;
      drawRoundedRect(ctx, width - 84 - pillW, topY, pillW, 62, 31);
      ctx.fill();

      ctx.fillStyle = '#0f172a';
      ctx.textAlign = 'center';
      ctx.fillText(selectedSticker, width - 84 - pillW / 2, topY + 32);
    }

    // 5. Center Hero Card
    const cardTop = format === 'story' ? 380 : 210;
    const cardH = format === 'story' ? 1120 : 650;

    ctx.fillStyle = 'rgba(15, 23, 42, 0.56)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 3;
    drawRoundedRect(ctx, 84, cardTop, width - 168, cardH, 36);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'center';

    if (mode === 'scorecard') {
      const pct = totalVal > 0 ? Math.round((scoreVal / totalVal) * 100) : 0;

      ctx.fillStyle = activeTemplate.accent;
      ctx.font = '700 36px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      ctx.fillText(subjectLabel || 'MCQ কুইজ', width / 2, cardTop + 88);

      ctx.fillStyle = '#ffffff';
      ctx.font = '700 132px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      ctx.fillText(
        `${toBanglaDigits(scoreVal)} / ${toBanglaDigits(totalVal)}`,
        width / 2,
        cardTop + (format === 'story' ? 300 : 225),
      );

      ctx.fillStyle = 'rgba(255,255,255,0.84)';
      ctx.font = '600 34px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      ctx.fillText(
        `সঠিকতা: ${toBanglaDigits(pct)}%`,
        width / 2,
        cardTop + (format === 'story' ? 405 : 320),
      );

      // Reaction Caption Lines
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 44px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      const topLines = wrapCanvasText(ctx, topText, width - 260);
      let cursorY = cardTop + (format === 'story' ? 560 : 420);
      for (const line of topLines) {
        ctx.fillText(line, width / 2, cursorY);
        cursorY += 58;
      }

      ctx.fillStyle = activeTemplate.accent;
      ctx.font = '600 36px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      const bottomLines = wrapCanvasText(ctx, bottomText, width - 260);
      cursorY += 16;
      for (const line of bottomLines) {
        ctx.fillText(line, width / 2, cursorY);
        cursorY += 50;
      }
    } else if (mode === 'streak') {
      ctx.fillStyle = activeTemplate.accent;
      ctx.font = '700 36px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      ctx.fillText('ধারাবাহিক অধ্যবসায় ফ্লেক্স', width / 2, cardTop + 90);

      ctx.fillStyle = '#ffffff';
      ctx.font = '700 138px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      ctx.fillText(
        `${toBanglaDigits(stats.streakDays)} দিন`,
        width / 2,
        cardTop + (format === 'story' ? 320 : 240),
      );

      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.font = '700 44px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      ctx.fillText(
        `র‍্যাংক: ${rank.titleBn} • ${toBanglaDigits(stats.xp)} XP`,
        width / 2,
        cardTop + (format === 'story' ? 460 : 355),
      );

      ctx.fillStyle = activeTemplate.accent;
      ctx.font = '600 36px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      ctx.fillText(
        `মোট সমাধান: ${toBanglaDigits(stats.totalSolved)} প্রশ্ন`,
        width / 2,
        cardTop + (format === 'story' ? 545 : 430),
      );

      ctx.fillStyle = '#ffffff';
      ctx.font = '600 34px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      const customLines = wrapCanvasText(
        ctx,
        bottomText || 'প্রতিদিন একটু একটু করেই স্বপ্ন পূরণ হয়!',
        width - 260,
      );
      let cy = cardTop + (format === 'story' ? 680 : 520);
      for (const line of customLines) {
        ctx.fillText(line, width / 2, cy);
        cy += 48;
      }
    } else {
      // Custom Bangla Exam Meme Mode
      ctx.fillStyle = activeTemplate.accent;
      ctx.font = '700 32px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      ctx.fillText(activeTemplate.badgeText, width / 2, cardTop + 82);

      ctx.fillStyle = '#ffffff';
      ctx.font = '700 50px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      const topLines = wrapCanvasText(ctx, topText, width - 250);
      let cy = cardTop + (format === 'story' ? 280 : 195);
      for (const line of topLines) {
        ctx.fillText(line, width / 2, cy);
        cy += 68;
      }

      // Divider pill
      ctx.fillStyle = `${activeTemplate.accent}55`;
      drawRoundedRect(ctx, width / 2 - 90, cy + 16, 180, 8, 4);
      ctx.fill();

      ctx.fillStyle = '#fde68a';
      ctx.font = '700 48px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
      const bottomLines = wrapCanvasText(ctx, bottomText, width - 250);
      cy += 92;
      for (const line of bottomLines) {
        ctx.fillText(line, width / 2, cy);
        cy += 66;
      }
    }

    // 6. Clean Brand Footer (always rendered inside PNG so iOS Safari file-only shares keep brand link)
    const footerY = height - (format === 'story' ? 140 : 112);
    const cleanHost = BRAND.siteUrl.replace(/^https?:\/\//, '');

    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.font = '600 28px "Hind Siliguri", "Noto Sans Bengali", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(
      `ফ্রি HSC • SSC • Admission প্রস্তুতি — ${cleanHost}`,
      width / 2,
      footerY,
    );
  }, [
    activeTemplate,
    bottomText,
    format,
    mode,
    rank.titleBn,
    scoreVal,
    selectedSticker,
    stats.streakDays,
    stats.totalSolved,
    stats.xp,
    subjectLabel,
    topText,
    totalVal,
  ]);

  useEffect(() => {
    void renderCanvas();
  }, [renderCanvas]);

  const exportPngBlob = async (): Promise<Blob | null> => {
    await renderCanvas();
    const canvas = canvasRef.current;
    if (!canvas) return null;
    return new Promise((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/png', 1);
    });
  };

  const handleDownloadPng = async () => {
    const blob = await exportPngBlob();
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${BRAND.nameEn.toLowerCase()}-${mode}-${format}.png`;
    link.click();
    URL.revokeObjectURL(url);
    setShareStatus('✓ হাই-কোয়ালিটি PNG ডাউনলোড হয়েছে!');
  };

  const handleNativeShare = async () => {
    const blob = await exportPngBlob();
    if (!blob) return;

    const file = new File(
      [blob],
      `${BRAND.nameEn.toLowerCase()}-${mode}-${format}.png`,
      { type: 'image/png' },
    );

    const nav = navigator as Navigator & {
      canShare?: (data: ShareData) => boolean;
    };

    // iOS Safari fix: pass STRICTLY { files: [file] } without text/url so iOS never drops the PNG
    if (nav.share && (!nav.canShare || nav.canShare({ files: [file] }))) {
      try {
        await nav.share({ files: [file] });
        setShareStatus('✓ শেয়ার সম্পন্ন!');
        return;
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
      }
    }

    // Graceful fallback to instant PNG download on desktop browsers
    await handleDownloadPng();
  };

  return (
    <div className="cq-shell">
      <section className="hub-hero">
        <span className="hub-kicker">১০০% অফলাইন HTML5 Canvas স্টুডিও</span>
        <h1 className="hub-title">বাংলা স্টাডি মিম ও ফ্লেক্স কার্ড</h1>
        <p className="hub-desc">
          তোমার কুইজ স্কোর, স্ট্রিক অথবা নিজের বাংলা ক্যাপশন দিয়ে মেসেঞ্জার, ফেসবুক ও ইনস্টাগ্রাম স্টোরির জন্য ঝকঝকে PNG কার্ড বানাও।
        </p>

        <div className="hub-actions-row">
          <button
            type="button"
            className={`chip-btn${mode === 'scorecard' ? ' is-active' : ''}`}
            onClick={() => setMode('scorecard')}
          >
            স্কোরকার্ড মিম
          </button>
          <button
            type="button"
            className={`chip-btn${mode === 'custom' ? ' is-active' : ''}`}
            onClick={() => setMode('custom')}
          >
            কাস্টম বাংলা মিম
          </button>
          <button
            type="button"
            className={`chip-btn${mode === 'streak' ? ' is-active' : ''}`}
            onClick={() => setMode('streak')}
          >
            স্ট্রিক ফ্লেক্স
          </button>
        </div>
      </section>

      <div className="meme-workspace">
        {/* Live Canvas Preview */}
        <section className="ev-card cq-card" aria-label="মিম প্রিভিউ">
          <div className="cq-card-head">
            <strong style={{ fontSize: '0.9rem' }}>লাইভ প্রিভিউ</strong>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button
                type="button"
                className={`cq-chip${format === 'square' ? ' is-active' : ''}`}
                onClick={() => setFormat('square')}
              >
                ১:১ ফিড
              </button>
              <button
                type="button"
                className={`cq-chip${format === 'story' ? ' is-active' : ''}`}
                onClick={() => setFormat('story')}
              >
                ৯:১৬ স্টোরি
              </button>
            </div>
          </div>

          <div className="meme-canvas-frame">
            <canvas ref={canvasRef} className="meme-canvas-el" />
          </div>

          <div className="hub-actions-row" style={{ marginTop: '4px' }}>
            <button
              type="button"
              className="primary-btn"
              style={{ flex: 1 }}
              onClick={() => void handleNativeShare()}
            >
              সরাসরি শেয়ার করো
            </button>
            <button
              type="button"
              className="secondary-btn"
              style={{ flex: 1 }}
              onClick={() => void handleDownloadPng()}
            >
              PNG ডাউনলোড
            </button>
          </div>

          {shareStatus && (
            <p
              style={{
                margin: 0,
                fontSize: '0.84rem',
                color: 'var(--success)',
                fontWeight: 700,
              }}
            >
              {shareStatus}
            </p>
          )}
        </section>

        {/* Controls Panel */}
        <section className="ev-card cq-card" aria-label="মিম কাস্টমাইজেশন">
          <div>
            <strong style={{ display: 'block', marginBottom: '8px', fontSize: '0.88rem' }}>
              ১. টেমপ্লেট বেছে নাও
            </strong>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className={`cq-chip${templateId === tpl.id ? ' is-active' : ''}`}
                  onClick={() => handleSelectTemplate(tpl)}
                >
                  {tpl.titleBn}
                </button>
              ))}
            </div>
          </div>

          {mode === 'scorecard' && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                gap: '8px',
              }}
            >
              <div style={{ gridColumn: 'span 3' }}>
                <label
                  htmlFor="meme-subject"
                  style={{ display: 'block', marginBottom: '4px', fontSize: '0.82rem', fontWeight: 700 }}
                >
                  বিষয়ের নাম
                </label>
                <input
                  id="meme-subject"
                  type="text"
                  className="search-input"
                  style={{ paddingLeft: '12px' }}
                  value={subjectLabel}
                  onChange={(e) => setSubjectLabel(e.target.value)}
                  maxLength={48}
                />
              </div>
              <div>
                <label
                  htmlFor="meme-score"
                  style={{ display: 'block', marginBottom: '4px', fontSize: '0.82rem', fontWeight: 700 }}
                >
                  প্রাপ্ত নম্বর
                </label>
                <input
                  id="meme-score"
                  type="number"
                  min={0}
                  max={200}
                  className="search-input"
                  style={{ paddingLeft: '12px' }}
                  value={scoreVal}
                  onChange={(e) => {
                    const next = Math.max(0, Number(e.target.value) || 0);
                    setScoreVal(next);
                    const auto = getAutoScoreReaction(next, totalVal);
                    setTopText(auto.top);
                    setBottomText(auto.bottom);
                  }}
                />
              </div>
              <div>
                <label
                  htmlFor="meme-total"
                  style={{ display: 'block', marginBottom: '4px', fontSize: '0.82rem', fontWeight: 700 }}
                >
                  মোট নম্বর
                </label>
                <input
                  id="meme-total"
                  type="number"
                  min={1}
                  max={200}
                  className="search-input"
                  style={{ paddingLeft: '12px' }}
                  value={totalVal}
                  onChange={(e) => {
                    const next = Math.max(1, Number(e.target.value) || 1);
                    setTotalVal(next);
                    const auto = getAutoScoreReaction(scoreVal, next);
                    setTopText(auto.top);
                    setBottomText(auto.bottom);
                  }}
                />
              </div>
            </div>
          )}

          {mode !== 'streak' && (
            <div>
              <label
                htmlFor="meme-top"
                style={{ display: 'block', marginBottom: '4px', fontSize: '0.84rem', fontWeight: 700 }}
              >
                উপরের বাংলা ক্যাপশন
              </label>
              <input
                id="meme-top"
                type="text"
                className="search-input"
                style={{ paddingLeft: '12px' }}
                value={topText}
                onChange={(e) => setTopText(e.target.value)}
                maxLength={120}
              />
            </div>
          )}

          <div>
            <label
              htmlFor="meme-bottom"
              style={{ display: 'block', marginBottom: '4px', fontSize: '0.84rem', fontWeight: 700 }}
            >
              {mode === 'streak' ? 'ফ্লেক্স কোট' : 'নিচের পাঞ্চলাইন'}
            </label>
            <textarea
              id="meme-bottom"
              rows={2}
              className="search-input"
              style={{ height: 'auto', padding: '10px 12px' }}
              value={bottomText}
              onChange={(e) => setBottomText(e.target.value)}
              maxLength={140}
            />
          </div>

          <div>
            <strong style={{ display: 'block', marginBottom: '8px', fontSize: '0.88rem' }}>
              স্টিকার ব্যাজ
            </strong>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              <button
                type="button"
                className={`cq-chip${selectedSticker === '' ? ' is-active' : ''}`}
                onClick={() => setSelectedSticker('')}
              >
                কোনোটিই না
              </button>
              {STICKERS.map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`cq-chip${selectedSticker === st ? ' is-active' : ''}`}
                  onClick={() => setSelectedSticker(st)}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
