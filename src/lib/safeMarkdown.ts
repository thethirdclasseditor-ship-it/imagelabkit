export type InlineProseToken =
  | { kind: 'text'; value: string }
  | { kind: 'strong'; value: string }
  | { kind: 'em'; value: string }
  | { kind: 'code'; value: string };

export type ProseBlock =
  | { kind: 'paragraph'; tokens: InlineProseToken[] }
  | { kind: 'list'; items: InlineProseToken[][] };

/**
 * Strips invisible control chars and limits extreme newline spam while preserving
 * raw `<` / `>` safely as text (never interpreted as HTML).
 */
export function sanitizePlainProse(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

/**
 * Tokenizes a single line into safe inline formatting (`**bold**`, `*italic*`, `` `code` ``)
 * without emitting or parsing raw HTML tags or executable URLs.
 */
export function tokenizeInlineMarkdown(line: string): InlineProseToken[] {
  const tokens: InlineProseToken[] = [];
  const inlineRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;

  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = inlineRe.exec(line)) !== null) {
    const start = match.index;
    const raw = match[0];

    if (start > lastIdx) {
      tokens.push({ kind: 'text', value: line.slice(lastIdx, start) });
    }

    if (raw.startsWith('`') && raw.endsWith('`') && raw.length >= 2) {
      tokens.push({ kind: 'code', value: raw.slice(1, -1) });
    } else if (raw.startsWith('**') && raw.endsWith('**') && raw.length >= 4) {
      tokens.push({ kind: 'strong', value: raw.slice(2, -2) });
    } else if (raw.startsWith('*') && raw.endsWith('*') && raw.length >= 2) {
      tokens.push({ kind: 'em', value: raw.slice(1, -1) });
    } else {
      tokens.push({ kind: 'text', value: raw });
    }

    lastIdx = start + raw.length;
  }

  if (lastIdx < line.length) {
    tokens.push({ kind: 'text', value: line.slice(lastIdx) });
  }

  return tokens;
}

/**
 * Parses safe Markdown blocks (paragraphs & bullet lists) purely into React-renderable AST nodes.
 */
export function parseSafeProseBlocks(raw: string): ProseBlock[] {
  const cleaned = sanitizePlainProse(raw);
  if (!cleaned) return [];

  const lines = cleaned.split('\n');
  const blocks: ProseBlock[] = [];
  let pendingList: InlineProseToken[][] = [];
  let pendingParagraphLines: string[] = [];

  const flushParagraph = () => {
    if (pendingParagraphLines.length === 0) return;
    const joined = pendingParagraphLines.join('\n');
    blocks.push({
      kind: 'paragraph',
      tokens: tokenizeInlineMarkdown(joined),
    });
    pendingParagraphLines = [];
  };

  const flushList = () => {
    if (pendingList.length === 0) return;
    blocks.push({ kind: 'list', items: pendingList });
    pendingList = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch?.[1]) {
      flushParagraph();
      pendingList.push(tokenizeInlineMarkdown(bulletMatch[1]));
    } else {
      flushList();
      pendingParagraphLines.push(trimmed);
    }
  }

  flushParagraph();
  flushList();

  return blocks;
}

export interface QaSchemaAnswerInput {
  id: string;
  body: string;
  authorName: string;
  upvoteCount: number;
  isVerified: boolean;
  createdAt: string;
}

export interface QaSchemaDoubtInput {
  id: string;
  url: string;
  title: string;
  body: string;
  authorName: string;
  upvoteCount: number;
  createdAt: string;
  answers: readonly QaSchemaAnswerInput[];
}

/**
 * Builds Google 2026 compliant `QAPage` JSON-LD strictly for single-question doubt threads.
 */
export function buildQaPageSchema(
  doubt: QaSchemaDoubtInput,
): Record<string, unknown> {
  const mapAnswer = (ans: QaSchemaAnswerInput) => ({
    '@type': 'Answer',
    text: sanitizePlainProse(ans.body).slice(0, 2000),
    dateCreated: ans.createdAt,
    upvoteCount: Math.max(0, ans.upvoteCount),
    url: `${doubt.url}#answer-${ans.id}`,
    author: {
      '@type': 'Person',
      name: ans.authorName || 'শিক্ষার্থী',
    },
  });

  const verified = doubt.answers.find((a) => a.isVerified);
  const suggested = doubt.answers
    .filter((a) => !verified || a.id !== verified.id)
    .slice(0, 10)
    .map(mapAnswer);

  const mainEntity: Record<string, unknown> = {
    '@type': 'Question',
    name: sanitizePlainProse(doubt.title),
    text: sanitizePlainProse(doubt.body).slice(0, 2000),
    answerCount: doubt.answers.length,
    upvoteCount: Math.max(0, doubt.upvoteCount),
    dateCreated: doubt.createdAt,
    author: {
      '@type': 'Person',
      name: doubt.authorName || 'শিক্ষার্থী',
    },
  };

  if (verified) {
    mainEntity.acceptedAnswer = mapAnswer(verified);
  }
  if (suggested.length > 0) {
    mainEntity.suggestedAnswer = suggested;
  }

  return {
    '@context': 'https://schema.org',
    '@type': 'QAPage',
    inLanguage: 'bn-BD',
    mainEntity,
  };
}
