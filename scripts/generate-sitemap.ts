import fs from 'node:fs/promises';
import path from 'node:path';
import { STARTER_SUBJECTS } from '../src/data/catalogMeta';
import {
  CatalogManifestSchema,
  type SubjectManifestEntry,
} from '../src/types/content';

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');
const MANIFEST_PATH = path.join(PUBLIC_DIR, 'data', 'catalog-manifest.json');
const SITE_URL = (
  process.env.PUBLIC_SITE_URL || 'https://nirbhul-app.workers.dev'
).replace(/\/+$/, '');

interface SitemapEntry {
  loc: string;
  lastmod: string;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function buildUrlSetXml(entries: readonly SitemapEntry[]): string {
  const rows = entries
    .map(
      (e) =>
        `  <url>\n    <loc>${escapeXml(e.loc)}</loc>\n    <lastmod>${e.lastmod}</lastmod>\n  </url>`,
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows}\n</urlset>\n`;
}

function buildIndexXml(childFiles: readonly string[], lastmod: string): string {
  const rows = childFiles
    .map(
      (file) =>
        `  <sitemap>\n    <loc>${escapeXml(`${SITE_URL}/${file}`)}</loc>\n    <lastmod>${lastmod}</lastmod>\n  </sitemap>`,
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows}\n</sitemapindex>\n`;
}

async function generateSitemaps(): Promise<void> {
  const todayIso = new Date().toISOString().slice(0, 10);
  const merged = new Map<string, SubjectManifestEntry>();

  for (const s of STARTER_SUBJECTS) {
    merged.set(`${s.level}:${s.slug}`, {
      slug: s.slug,
      level: s.level,
      group: s.group ?? 'common',
      titleBn: s.titleBn,
      paperLabelBn: s.paperLabelBn,
      accentHex: s.accentHex,
      mode: s.mode,
      mcqCount: 0,
      cqCount: 0,
      formulaCount: 0,
      chapters: [],
    });
  }

  try {
    const raw = await fs.readFile(MANIFEST_PATH, 'utf8');
    const manifest = CatalogManifestSchema.parse(JSON.parse(raw));
    for (const s of manifest.subjects) {
      merged.set(`${s.level}:${s.slug}`, s);
    }
  } catch {
    // Starter hubs still emit cleanly before content migration
  }

  const subjects = Array.from(merged.values());

  const subjectUrls: SitemapEntry[] = [
    { loc: `${SITE_URL}/`, lastmod: todayIso },
    { loc: `${SITE_URL}/hsc`, lastmod: todayIso },
    { loc: `${SITE_URL}/ssc`, lastmod: todayIso },
    { loc: `${SITE_URL}/admission`, lastmod: todayIso },
    { loc: `${SITE_URL}/bcs`, lastmod: todayIso },
    { loc: `${SITE_URL}/mock-test`, lastmod: todayIso },
    { loc: `${SITE_URL}/daily`, lastmod: todayIso },
    { loc: `${SITE_URL}/battle`, lastmod: todayIso },
    { loc: `${SITE_URL}/doubts`, lastmod: todayIso },
    { loc: `${SITE_URL}/meme-studio`, lastmod: todayIso },
    { loc: `${SITE_URL}/leaderboard`, lastmod: todayIso },
    { loc: `${SITE_URL}/planner`, lastmod: todayIso },
    { loc: `${SITE_URL}/about`, lastmod: todayIso },
    { loc: `${SITE_URL}/privacy`, lastmod: todayIso },
    { loc: `${SITE_URL}/terms`, lastmod: todayIso },
    { loc: `${SITE_URL}/dmca`, lastmod: todayIso },
    { loc: `${SITE_URL}/data-deletion`, lastmod: todayIso },
    ...subjects.map((s) => ({
      loc: `${SITE_URL}/${s.level}/${s.slug}`,
      lastmod: todayIso,
    })),
  ];

  const chapterUrls: SitemapEntry[] = [];
  const formulaUrls: SitemapEntry[] = [];

  for (const s of subjects) {
    if (s.formulaCount > 0) {
      formulaUrls.push({
        loc: `${SITE_URL}/${s.level}/${s.slug}/formulas`,
        lastmod: todayIso,
      });
    }
    for (const ch of s.chapters) {
      if (ch.mcqCount > 0) {
        chapterUrls.push({
          loc: `${SITE_URL}/${s.level}/${s.slug}/${ch.slug}/mcq`,
          lastmod: todayIso,
        });
      }
      if (ch.cqCount > 0 && s.mode !== 'mcq_only') {
        chapterUrls.push({
          loc: `${SITE_URL}/${s.level}/${s.slug}/${ch.slug}/cq`,
          lastmod: todayIso,
        });
      }
    }
  }

  const indexChildren: string[] = [];

  await fs.writeFile(
    path.join(PUBLIC_DIR, 'sitemap-subjects.xml'),
    buildUrlSetXml(subjectUrls),
    'utf8',
  );
  indexChildren.push('sitemap-subjects.xml');

  if (chapterUrls.length > 0) {
    await fs.writeFile(
      path.join(PUBLIC_DIR, 'sitemap-chapters.xml'),
      buildUrlSetXml(chapterUrls),
      'utf8',
    );
    indexChildren.push('sitemap-chapters.xml');
  }

  if (formulaUrls.length > 0) {
    await fs.writeFile(
      path.join(PUBLIC_DIR, 'sitemap-formulas.xml'),
      buildUrlSetXml(formulaUrls),
      'utf8',
    );
    indexChildren.push('sitemap-formulas.xml');
  }

  await fs.writeFile(
    path.join(PUBLIC_DIR, 'sitemap-index.xml'),
    buildIndexXml(indexChildren, todayIso),
    'utf8',
  );

  console.log(
    `[generate-sitemap] Generated flat sitemap-index.xml with ${subjectUrls.length} hub/subject URLs, ${chapterUrls.length} chapter URLs, and ${formulaUrls.length} formula URLs.`,
  );
}

void generateSitemaps();
