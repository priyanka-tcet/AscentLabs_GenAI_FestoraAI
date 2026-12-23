import type {
  DocumentInsights,
  EventInfoItem,
  InsightCaution,
  InsightCitationItem,
  SuggestedQuestion,
  SuggestedQuestionCategory,
} from '../src/types/festora.ts';
import type {
  RawDocumentInsights,
  RawEventInfoItem,
  RawInsightPoint,
} from './gemini.ts';
import type { ParsedPdfPage } from './pdfParser.ts';

const PLACEHOLDER_REGEX =
  /^(?:n\/a|none|not specified|not mentioned|not provided|not available|unknown|tbd|to be decided|no information|no dress code mentioned|no venue mentioned|-+|—+)$/i;

const VALID_CATEGORIES = new Set<SuggestedQuestionCategory>([
  'Schedule',
  'Rules',
  'Deadlines',
  'Registration',
  'Eligibility',
  'Venue',
  'General',
]);

function normalizeCompact(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPlaceholderValue(value: string): boolean {
  const clean = value.trim();
  if (!clean) return true;
  if (PLACEHOLDER_REGEX.test(clean)) return true;
  if (/\b(?:not mentioned|not specified|not stated|not provided)\s+in\s+(?:the\s+)?(?:document|pdf|rulebook)\b/i.test(clean)) {
    return true;
  }
  return false;
}

function clampPage(rawPage: number | undefined, totalPages: number): number {
  if (typeof rawPage !== 'number' || !Number.isFinite(rawPage)) return 1;
  return Math.max(1, Math.min(totalPages, Math.round(rawPage)));
}

/**
 * Resolves the best matching page for a verbatim supporting quote so clicks
 * always open the right page even if the model was off by one.
 */
function resolveQuotePage(
  claimedPage: number,
  quote: string,
  pages: ParsedPdfPage[],
  pageMap: Map<number, ParsedPdfPage>
): { pageNumber: number; quoteMatched: boolean } {
  const cleanQuote = normalizeCompact(quote);
  if (cleanQuote.length < 8) {
    return { pageNumber: claimedPage, quoteMatched: false };
  }

  const claimed = pageMap.get(claimedPage);
  if (claimed && normalizeCompact(claimed.text).includes(cleanQuote)) {
    return { pageNumber: claimedPage, quoteMatched: true };
  }

  for (const page of pages) {
    if (page.pageNumber === claimedPage) continue;
    if (normalizeCompact(page.text).includes(cleanQuote)) {
      return { pageNumber: page.pageNumber, quoteMatched: true };
    }
  }

  return { pageNumber: claimedPage, quoteMatched: false };
}

function detectPageCaution(page: ParsedPdfPage | undefined): InsightCaution | undefined {
  if (!page) return undefined;
  if (page.hasConflicts) return 'conflict';
  if (page.lowOcrConfidence) return 'low_ocr';
  return undefined;
}

function sanitizeEventItems(
  rawItems: RawEventInfoItem[],
  pages: ParsedPdfPage[],
  pageMap: Map<number, ParsedPdfPage>,
  totalPages: number,
  maxItems = 8
): EventInfoItem[] {
  const seen = new Set<string>();
  const out: EventInfoItem[] = [];

  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 80) : '';
    const value = typeof item.value === 'string' ? item.value.trim().slice(0, 320) : '';
    const supportingQuote =
      typeof item.supportingQuote === 'string' ? item.supportingQuote.trim().slice(0, 360) : '';

    if (isPlaceholderValue(value)) continue;
    const dedupeKey = `${normalizeCompact(label)}::${normalizeCompact(value)}`;
    if (!dedupeKey || seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const claimedPage = clampPage(item.pageNumber, totalPages);
    const resolved = supportingQuote
      ? resolveQuotePage(claimedPage, supportingQuote, pages, pageMap)
      : { pageNumber: claimedPage, quoteMatched: false };

    const caution = detectPageCaution(pageMap.get(resolved.pageNumber));
    out.push({
      label: label || 'Detail',
      value,
      pageNumber: resolved.pageNumber,
      ...(supportingQuote && (resolved.quoteMatched || supportingQuote.length >= 12)
        ? { supportingQuote }
        : {}),
      ...(caution ? { caution } : {}),
    });

    if (out.length >= maxItems) break;
  }

  return out;
}

function sanitizeKeyPoints(
  rawPoints: RawInsightPoint[],
  pages: ParsedPdfPage[],
  pageMap: Map<number, ParsedPdfPage>,
  totalPages: number
): InsightCitationItem[] {
  const seen = new Set<string>();
  const out: InsightCitationItem[] = [];

  for (const item of rawPoints) {
    if (!item || typeof item !== 'object') continue;
    const text = typeof item.text === 'string' ? item.text.trim().slice(0, 320) : '';
    const supportingQuote =
      typeof item.supportingQuote === 'string' ? item.supportingQuote.trim().slice(0, 360) : '';

    if (isPlaceholderValue(text)) continue;
    const key = normalizeCompact(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const claimedPage = clampPage(item.pageNumber, totalPages);
    const resolved = supportingQuote
      ? resolveQuotePage(claimedPage, supportingQuote, pages, pageMap)
      : { pageNumber: claimedPage, quoteMatched: false };

    const caution = detectPageCaution(pageMap.get(resolved.pageNumber));
    out.push({
      text,
      pageNumber: resolved.pageNumber,
      ...(supportingQuote ? { supportingQuote } : {}),
      ...(caution ? { caution } : {}),
    });

    if (out.length >= 6) break;
  }

  return out;
}

function sanitizeQuestions(
  rawQuestions: RawDocumentInsights['suggestedQuestions'],
  totalPages: number
): SuggestedQuestion[] {
  const seen = new Set<string>();
  const out: SuggestedQuestion[] = [];

  for (const item of rawQuestions) {
    if (!item || typeof item !== 'object') continue;
    let question = typeof item.question === 'string' ? item.question.trim().slice(0, 180) : '';
    if (!question || question.length < 8) continue;
    if (!question.endsWith('?')) {
      question = `${question}?`;
    }

    const key = normalizeCompact(question);
    if (seen.has(key)) continue;
    seen.add(key);

    const rawCat = typeof item.category === 'string' ? item.category.trim() : 'General';
    const category = VALID_CATEGORIES.has(rawCat as SuggestedQuestionCategory)
      ? (rawCat as SuggestedQuestionCategory)
      : 'General';

    const pageNumber =
      typeof item.pageNumber === 'number' && Number.isFinite(item.pageNumber)
        ? clampPage(item.pageNumber, totalPages)
        : undefined;

    out.push({
      question,
      category,
      ...(pageNumber ? { pageNumber } : {}),
    });

    if (out.length >= 8) break;
  }

  return out;
}

export function validateAndBuildInsights(params: {
  raw: RawDocumentInsights;
  pages: ParsedPdfPage[];
  documentId: string;
  filename: string;
  totalPages: number;
  model: string;
}): DocumentInsights {
  const pageMap = new Map<number, ParsedPdfPage>();
  let hasLowOcrCaution = false;
  let hasConflictCaution = false;

  for (const p of params.pages) {
    pageMap.set(p.pageNumber, p);
    if (p.lowOcrConfidence) hasLowOcrCaution = true;
    if (p.hasConflicts) hasConflictCaution = true;
  }

  const fallbackTitle = params.filename.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim();
  const title = !isPlaceholderValue(params.raw.title)
    ? params.raw.title.slice(0, 140)
    : fallbackTitle || params.filename;
  const purpose = !isPlaceholderValue(params.raw.purpose)
    ? params.raw.purpose.slice(0, 320)
    : '';
  const overview = !isPlaceholderValue(params.raw.overview)
    ? params.raw.overview.slice(0, 900)
    : '';

  const keyPoints = sanitizeKeyPoints(
    params.raw.keyPoints,
    params.pages,
    pageMap,
    params.totalPages
  );

  const eventInfo = {
    dates: sanitizeEventItems(params.raw.eventInfo.dates, params.pages, pageMap, params.totalPages),
    deadlines: sanitizeEventItems(
      params.raw.eventInfo.deadlines,
      params.pages,
      pageMap,
      params.totalPages
    ),
    venue: sanitizeEventItems(params.raw.eventInfo.venue, params.pages, pageMap, params.totalPages),
    timings: sanitizeEventItems(
      params.raw.eventInfo.timings,
      params.pages,
      pageMap,
      params.totalPages
    ),
    dressCode: sanitizeEventItems(
      params.raw.eventInfo.dressCode,
      params.pages,
      pageMap,
      params.totalPages
    ),
    eligibilityOrFees: sanitizeEventItems(
      params.raw.eventInfo.eligibilityOrFees,
      params.pages,
      pageMap,
      params.totalPages
    ),
    importantInstructions: sanitizeEventItems(
      params.raw.eventInfo.importantInstructions,
      params.pages,
      pageMap,
      params.totalPages
    ),
  };

  const suggestedQuestions = sanitizeQuestions(params.raw.suggestedQuestions, params.totalPages);

  return {
    documentId: params.documentId,
    filename: params.filename,
    summary: {
      title,
      purpose,
      overview,
      keyPoints,
    },
    eventInfo,
    suggestedQuestions,
    meta: {
      generatedAt: new Date().toISOString(),
      sourcePageCount: params.totalPages,
      truncated: params.raw.truncated,
      hasLowOcrCaution,
      hasConflictCaution,
      model: params.model,
    },
  };
}
