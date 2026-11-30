import Papa from 'papaparse';
import {
  cleanBanglaDisplayText,
  computeMcqContentHash,
  diceCoefficient3Gram,
  FUZZY_DUPLICATE_THRESHOLD,
  lintMcqRecord,
  type DataLintIssue,
} from '@lib/banglaNormalizer';

export interface ParsedBulkMcqRow {
  rowNumber: number;
  chapterNo: number;
  chapterName: string;
  boardTags: string[];
  stem?: string;
  question: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  explanation?: string;
  contentHash: string;
  lintIssues: DataLintIssue[];
}

export interface RejectedImportRow {
  rowNumber: number;
  questionPreview: string;
  reasons: string[];
}

export interface FuzzyMatchWarning {
  rowA: number;
  rowB: number;
  similarity: number;
  questionA: string;
  questionB: string;
}

export interface DryRunImportReport {
  totalRawRows: number;
  cleanReady: ParsedBulkMcqRow[];
  exactDuplicatesInFile: number;
  fuzzyWarnings: FuzzyMatchWarning[];
  rejected: RejectedImportRow[];
  warningCount: number;
}

function normalizeHeaderKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function parseAnswerLetter(raw: string): 0 | 1 | 2 | 3 | null {
  const val = raw.trim().toUpperCase();
  if (val === 'A' || val === 'ক' || val === '0' || val === '1' && false) return 0;
  if (val === 'B' || val === 'খ' || val === '1') return 1;
  if (val === 'C' || val === 'গ' || val === '2') return 2;
  if (val === 'D' || val === 'ঘ' || val === '3') return 3;
  return null;
}

function pickField(
  row: Record<string, string>,
  candidates: readonly string[],
): string {
  for (const key of candidates) {
    const val = row[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val;
    }
  }
  return '';
}

function parseBoardTags(raw: string): string[] {
  if (!raw.trim()) return [];
  return Array.from(
    new Set(
      raw
        .split(/[;,|]/)
        .map((part) => cleanBanglaDisplayText(part))
        .filter(Boolean),
    ),
  );
}

/**
 * Pure 4-stage Dry-Run validator over normalized key-value spreadsheet rows.
 * Safe to run in both browser Admin Studio and Node Vitest unit tests.
 */
export async function analyzeRawMcqRows(
  rawRows: readonly Record<string, string>[],
): Promise<DryRunImportReport> {
  const readyByHash = new Map<string, ParsedBulkMcqRow>();
  const rejected: RejectedImportRow[] = [];
  const fuzzyWarnings: FuzzyMatchWarning[] = [];

  let exactDuplicatesInFile = 0;
  let warningCount = 0;

  for (let i = 0; i < rawRows.length; i += 1) {
    const raw = rawRows[i];
    const rowNumber = i + 2; // Row 1 is the header row
    if (!raw) continue;

    // Normalize keys so variations like "Chapter No" / "chapter_no" work seamlessly
    const rec: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      rec[normalizeHeaderKey(k)] = typeof v === 'string' ? v : String(v ?? '');
    }

    const questionRaw = pickField(rec, ['question', 'q', 'mcq_question']);
    const optA = cleanBanglaDisplayText(pickField(rec, ['opt_a', 'option_a', 'a']));
    const optB = cleanBanglaDisplayText(pickField(rec, ['opt_b', 'option_b', 'b']));
    const optC = cleanBanglaDisplayText(pickField(rec, ['opt_c', 'option_c', 'c']));
    const optD = cleanBanglaDisplayText(pickField(rec, ['opt_d', 'option_d', 'd']));
    const ansRaw = pickField(rec, ['correct_ans', 'correct_option', 'answer', 'ans']);

    // Skip completely empty trailing rows quietly
    if (!questionRaw.trim() && !optA && !optB && !optC && !optD) {
      continue;
    }

    const errors: string[] = [];
    const question = cleanBanglaDisplayText(questionRaw);
    const stemRaw = pickField(rec, ['stem', 'uddipok', 'stimulus']);
    const stem = stemRaw ? cleanBanglaDisplayText(stemRaw) : undefined;
    const explanationRaw = pickField(rec, ['explanation', 'exp', 'solution']);
    const explanation = explanationRaw
      ? cleanBanglaDisplayText(explanationRaw)
      : undefined;

    if (question.length < 3) {
      errors.push('প্রশ্ন ফাঁকা বা অসম্পূর্ণ');
    }
    if (!optA || !optB || !optC || !optD) {
      errors.push('৪টি অপশন (opt_a থেকে opt_d) সম্পূর্ণ নয়');
    }

    const correctIndex = parseAnswerLetter(ansRaw);
    if (correctIndex === null) {
      errors.push(`সঠিক উত্তর (A/B/C/D বা ক/খ/গ/ঘ) পাওয়া যায়নি ("${ansRaw}")`);
    }

    const options: [string, string, string, string] = [optA, optB, optC, optD];
    const lintIssues =
      errors.length === 0
        ? lintMcqRecord({ stem, question, options, explanation })
        : [];

    const hardLint = lintIssues.filter((iss) => iss.severity === 'error');
    for (const h of hardLint) {
      errors.push(h.message);
    }

    if (errors.length > 0 || correctIndex === null) {
      rejected.push({
        rowNumber,
        questionPreview: (question || '(ফাঁকা প্রশ্ন)').slice(0, 90),
        reasons: errors,
      });
      continue;
    }

    warningCount += lintIssues.filter((iss) => iss.severity === 'warning').length;

    const chNoNum = Number(
      pickField(rec, ['chapter_no', 'chapter', 'ch_no']).replace(/[^\d]/g, ''),
    );
    const chapterNo = Number.isFinite(chNoNum) && chNoNum > 0 ? Math.floor(chNoNum) : 1;
    const chapterName =
      cleanBanglaDisplayText(
        pickField(rec, ['chapter_name', 'chapter_title']),
      ) || `অধ্যায় ${chapterNo}`;

    const boardTags = parseBoardTags(
      pickField(rec, ['board_tag', 'board_tags', 'board', 'source']),
    );

    const contentHash = await computeMcqContentHash({
      stem,
      question,
      options,
    });

    const existing = readyByHash.get(contentHash);
    if (existing) {
      exactDuplicatesInFile += 1;
      existing.boardTags = Array.from(
        new Set([...existing.boardTags, ...boardTags]),
      );
      if (
        explanation &&
        explanation.length > (existing.explanation?.length ?? 0)
      ) {
        existing.explanation = explanation;
      }
      continue;
    }

    readyByHash.set(contentHash, {
      rowNumber,
      chapterNo,
      chapterName,
      boardTags,
      stem,
      question,
      options,
      correctIndex,
      explanation,
      contentHash,
      lintIssues,
    });
  }

  const cleanReady = Array.from(readyByHash.values());

  // Stage 3 Fuzzy Near-Duplicate Scan (capped cleanly for fast UI responsiveness)
  const scanLimit = Math.min(cleanReady.length, 300);
  for (let i = 0; i < scanLimit; i += 1) {
    const a = cleanReady[i];
    if (!a) continue;
    const textA = `${a.stem ?? ''} ${a.question}`;
    for (let j = i + 1; j < scanLimit; j += 1) {
      const b = cleanReady[j];
      if (!b || a.chapterNo !== b.chapterNo) continue;
      const textB = `${b.stem ?? ''} ${b.question}`;
      const sim = diceCoefficient3Gram(textA, textB);
      if (sim >= FUZZY_DUPLICATE_THRESHOLD) {
        fuzzyWarnings.push({
          rowA: a.rowNumber,
          rowB: b.rowNumber,
          similarity: Number(sim.toFixed(3)),
          questionA: a.question.slice(0, 90),
          questionB: b.question.slice(0, 90),
        });
      }
    }
  }

  return {
    totalRawRows: rawRows.length,
    cleanReady,
    exactDuplicatesInFile,
    fuzzyWarnings,
    rejected,
    warningCount,
  };
}

function matrixToRecordRows(
  matrix: ReadonlyArray<ReadonlyArray<unknown>>,
): Record<string, string>[] {
  if (matrix.length < 2) return [];
  const headerRow = matrix[0] ?? [];
  const headers = headerRow.map((cell, idx) =>
    cell !== null && cell !== undefined && String(cell).trim()
      ? String(cell).trim()
      : `col_${idx}`,
  );

  const records: Record<string, string>[] = [];
  for (let r = 1; r < matrix.length; r += 1) {
    const row = matrix[r];
    if (!row) continue;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      const key = headers[c] ?? `col_${c}`;
      const cell = row[c];
      obj[key] = cell === null || cell === undefined ? '' : String(cell);
    }
    records.push(obj);
  }
  return records;
}

/**
 * Parses CSV/TSV text safely via PapaParse and runs the 4-stage dry-run report.
 */
export async function parseCsvTextForDryRun(
  csvText: string,
): Promise<DryRunImportReport> {
  const parsed = Papa.parse<Record<string, string>>(csvText, {
    header: true,
    skipEmptyLines: 'greedy',
  });
  return analyzeRawMcqRows(parsed.data);
}

/**
 * Browser-only safe Excel (.xlsx) & CSV/TSV file reader using `read-excel-file/browser` (v9, 0 CVEs)
 * and `papaparse` — completely replacing legacy vulnerable `xlsx`.
 */
export async function parseUploadFileForDryRun(
  file: File,
): Promise<{ report: DryRunImportReport; sheetUsed: string }> {
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
    const text = await file.text();
    const report = await parseCsvTextForDryRun(text);
    return { report, sheetUsed: file.name };
  }

  if (lower.endsWith('.xlsx')) {
    const mod = await import('read-excel-file/browser');
    const readAllSheets = mod.default;
    const sheets = await readAllSheets(file);

    if (!sheets || sheets.length === 0) {
      throw new Error('Excel ফাইলে কোনো শিট পাওয়া যায়নি।');
    }

    const mcqSheet =
      sheets.find((s) => s.sheet.trim().toLowerCase() === 'mcq') ?? sheets[0]!;

    const records = matrixToRecordRows(mcqSheet.data);
    const report = await analyzeRawMcqRows(records);
    return { report, sheetUsed: mcqSheet.sheet };
  }

  throw new Error('শুধুমাত্র .xlsx, .csv অথবা .tsv ফাইল সাপোর্ট করে।');
}
