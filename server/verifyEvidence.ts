import type {
  MatchType,
  VerificationReport,
  VerificationStatus,
  VerifiedCitation,
} from '../src/types/festora.ts';
import type { ParsedPdfPage } from './pdfParser.ts';
import { OCR_CRITICAL_CONFIDENCE_THRESHOLD } from './ocr.ts';

export interface RawModelCitation {
  pageNumber: number;
  section: string;
  quote: string;
}

export interface RawModelAnswer {
  answer: string;
  directFacts: string[];
  interpretation: string;
  foundInDocument: boolean;
  ambiguityNote: string;
  citations: RawModelCitation[];
  suggestedVerification: VerificationStatus;
  verificationReason: string;
}

const NOT_MENTIONED_PHRASE = 'This information is not mentioned in the uploaded document.';

/**
 * Normalize text for reliable comparison across PDF spacing artifacts,
 * curly quotes, dashes, and line breaks.
 */
function normalizeForMatch(input: string): string {
  return input
    .toLowerCase()
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/-\s*\n\s*/g, '')
    .replace(/[^a-z0-9\s'".,:;!?$€£₹%/-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCompact(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(input: string): string[] {
  const compact = normalizeCompact(input);
  if (!compact) return [];
  return compact.split(' ').filter((w) => w.length >= 2 || /^\d+$/.test(w));
}

/**
 * Finds the best verbatim substring inside `pageText` corresponding to `quote`,
 * returning match metadata and an authentic excerpt pulled strictly from `pageText`.
 */
function matchQuoteOnPage(
  quote: string,
  pageText: string
): { matchType: MatchType; matchScore: number; excerpt: string } {
  const trimmedQuote = quote.trim().replace(/^["']|["']$/g, '').trim();
  if (!trimmedQuote || !pageText.trim()) {
    return { matchType: 'unmatched', matchScore: 0, excerpt: '' };
  }

  // 1. Direct case-insensitive exact substring check
  const lowerPage = pageText.toLowerCase();
  const lowerQuote = trimmedQuote.toLowerCase();
  const directIdx = lowerPage.indexOf(lowerQuote);
  if (directIdx !== -1) {
    const start = Math.max(0, directIdx - 40);
    const end = Math.min(pageText.length, directIdx + trimmedQuote.length + 60);
    return {
      matchType: 'exact',
      matchScore: 1,
      excerpt: pageText.slice(start, end).trim(),
    };
  }

  // 2. Whitespace/punctuation normalized substring check
  const compactPage = normalizeCompact(pageText);
  const compactQuote = normalizeCompact(trimmedQuote);
  if (compactQuote.length >= 8 && compactPage.includes(compactQuote)) {
    const excerpt = extractClosestWindow(pageText, trimmedQuote);
    return {
      matchType: 'normalized',
      matchScore: 0.96,
      excerpt,
    };
  }

  // 3. Ellipsis segment matching (when model abbreviates a long sentence with "...")
  if (/(\.\.\.|…)/.test(trimmedQuote)) {
    const segments = trimmedQuote
      .split(/\.{3}|…/)
      .map((s) => s.trim())
      .filter((s) => normalizeCompact(s).length >= 10);

    if (segments.length >= 2) {
      let matchedSegments = 0;
      let firstMatchedSegment = '';
      for (const seg of segments) {
        if (compactPage.includes(normalizeCompact(seg))) {
          matchedSegments++;
          if (!firstMatchedSegment) firstMatchedSegment = seg;
        }
      }
      const ratio = matchedSegments / segments.length;
      if (ratio >= 0.99) {
        return {
          matchType: 'normalized',
          matchScore: 0.92,
          excerpt: extractClosestWindow(pageText, firstMatchedSegment || trimmedQuote),
        };
      }
      if (ratio >= 0.5) {
        return {
          matchType: 'partial',
          matchScore: Math.round(ratio * 80) / 100,
          excerpt: extractClosestWindow(pageText, firstMatchedSegment || trimmedQuote),
        };
      }
    }
  }

  // 4. Token sequence & sliding window overlap score
  const quoteTokens = tokenize(trimmedQuote);
  if (quoteTokens.length < 3) {
    // Very short snippet must appear literally in compactPage
    const ok = compactQuote.length >= 2 && compactPage.includes(compactQuote);
    return {
      matchType: ok ? 'normalized' : 'unmatched',
      matchScore: ok ? 0.9 : 0,
      excerpt: ok ? extractClosestWindow(pageText, trimmedQuote) : '',
    };
  }

  const pageTokenSet = new Set(tokenize(pageText));
  let hitCount = 0;
  for (const tok of quoteTokens) {
    if (pageTokenSet.has(tok)) hitCount++;
  }
  const globalOverlap = hitCount / quoteTokens.length;

  // Check consecutive 3-gram anchor ratio to distinguish real quote vs random word soup
  let trigramTotal = 0;
  let trigramHits = 0;
  for (let i = 0; i <= quoteTokens.length - 3; i++) {
    trigramTotal++;
    const trigram = `${quoteTokens[i]} ${quoteTokens[i + 1]} ${quoteTokens[i + 2]}`;
    if (compactPage.includes(trigram)) trigramHits++;
  }
  const trigramScore = trigramTotal > 0 ? trigramHits / trigramTotal : 0;

  const combinedScore = Math.round((globalOverlap * 0.45 + trigramScore * 0.55) * 100) / 100;

  if (combinedScore >= 0.86 || (globalOverlap >= 0.92 && trigramScore >= 0.65)) {
    return {
      matchType: 'normalized',
      matchScore: Math.max(combinedScore, 0.86),
      excerpt: extractClosestWindow(pageText, trimmedQuote),
    };
  }

  if (combinedScore >= 0.48 || (globalOverlap >= 0.72 && trigramScore >= 0.25)) {
    return {
      matchType: 'partial',
      matchScore: Math.max(combinedScore, 0.48),
      excerpt: extractClosestWindow(pageText, trimmedQuote),
    };
  }

  return {
    matchType: 'unmatched',
    matchScore: combinedScore,
    excerpt: '',
  };
}

/**
 * Extracts a clean passage window from `pageText` centered on the highest
 * token-density region matching `target`.
 */
function extractClosestWindow(pageText: string, target: string): string {
  const normTarget = normalizeForMatch(target);
  const normTokens = Array.from(new Set(tokenize(normTarget)));
  if (normTokens.length === 0) return pageText.slice(0, 260).trim();

  // Split into sentence-like segments or lines for cleaner boundaries
  const chunks = pageText
    .split(/\n+/)
    .map((c) => c.trim())
    .filter(Boolean);

  if (chunks.length === 0) return pageText.slice(0, 260).trim();

  let bestScore = -1;
  let bestIdx = 0;

  for (let i = 0; i < chunks.length; i++) {
    const windowText = [chunks[i], chunks[i + 1] ?? ''].join(' ');
    const windowSet = new Set(tokenize(windowText));
    let score = 0;
    for (const tok of normTokens) {
      if (windowSet.has(tok)) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  const startIdx = Math.max(0, bestIdx);
  const endIdx = Math.min(chunks.length, bestIdx + 3);
  let excerpt = chunks.slice(startIdx, endIdx).join('\n').trim();
  if (excerpt.length > 420) {
    excerpt = excerpt.slice(0, 420).trimEnd() + '…';
  }
  return excerpt;
}

export function verifyModelAnswer(
  raw: RawModelAnswer,
  pages: ParsedPdfPage[],
  documentId: string,
  documentFilename: string
): VerificationReport {
  const pageMap = new Map<number, ParsedPdfPage>();
  for (const page of pages) {
    pageMap.set(page.pageNumber, page);
  }

  const verifiedCitations: VerifiedCitation[] = [];
  const rawCitations = Array.isArray(raw.citations) ? raw.citations : [];

  for (const item of rawCitations) {
    const claimedPageNumber =
      Number.isInteger(item.pageNumber) && item.pageNumber >= 1 && item.pageNumber <= pages.length
        ? item.pageNumber
        : 1;
    const section = (item.section ?? '').trim();
    const quote = (item.quote ?? '').trim();

    if (!quote) continue;

    // Try claimed page first
    const claimedPage = pageMap.get(claimedPageNumber);
    let bestResult = claimedPage
      ? matchQuoteOnPage(quote, claimedPage.text)
      : { matchType: 'unmatched' as MatchType, matchScore: 0, excerpt: '' };
    let resolvedPageNumber = claimedPageNumber;

    // If not solidly matched on claimed page, search all pages to catch off-by-one page citations
    if (bestResult.matchType === 'unmatched' || bestResult.matchScore < 0.85) {
      for (const page of pages) {
        if (page.pageNumber === claimedPageNumber) continue;
        const candidate = matchQuoteOnPage(quote, page.text);
        if (candidate.matchScore > bestResult.matchScore + 0.08) {
          bestResult = candidate;
          resolvedPageNumber = page.pageNumber;
        }
      }
    }

    const finalPage = pageMap.get(resolvedPageNumber);
    const resolvedSection =
      section ||
      (finalPage && finalPage.detectedSections.length > 0 ? finalPage.detectedSections[0] : '');

    verifiedCitations.push({
      pageNumber: resolvedPageNumber,
      claimedPageNumber,
      pageCorrected: resolvedPageNumber !== claimedPageNumber && bestResult.matchType !== 'unmatched',
      section: resolvedSection,
      quote,
      sourceExcerpt: bestResult.excerpt,
      matchType: bestResult.matchType,
      matchScore: bestResult.matchScore,
      ...(finalPage?.extractionMethod ? { extractionMethod: finalPage.extractionMethod } : {}),
      ...(finalPage?.ocrUsed ? { ocrUsed: true } : {}),
      ...(typeof finalPage?.ocrConfidence === 'number'
        ? { ocrConfidence: finalPage.ocrConfidence }
        : {}),
      ...(finalPage?.lowOcrConfidence ? { lowOcrConfidence: true } : {}),
      ...(finalPage?.hasConflicts ? { hasConflicts: true } : {}),
    });
  }

  const solidMatches = verifiedCitations.filter(
    (c) => c.matchType === 'exact' || c.matchType === 'normalized'
  );
  const partialMatches = verifiedCitations.filter((c) => c.matchType === 'partial');
  const matchedPages = Array.from(
    new Set(
      [...solidMatches, ...partialMatches]
        .map((c) => c.pageNumber)
        .sort((a, b) => a - b)
    )
  );

  const saysNotMentioned = raw.answer
    .toLowerCase()
    .includes(NOT_MENTIONED_PHRASE.toLowerCase().slice(0, 32));

  let status: VerificationStatus = 'Not Verified';
  let reason = '';

  if (!raw.foundInDocument || saysNotMentioned) {
    status = 'Not Verified';
    reason =
      'No supporting rule was found in the uploaded document for this question.';
  } else if (verifiedCitations.length === 0) {
    status = 'Not Verified';
    reason =
      'The response did not include supporting verbatim passages from the PDF to verify against.';
  } else if (
    solidMatches.length === verifiedCitations.length &&
    raw.suggestedVerification === 'Verified' &&
    !raw.ambiguityNote.trim()
  ) {
    status = 'Verified';
    reason =
      solidMatches.length === 1
        ? `Supporting quote matched verbatim on page ${solidMatches[0].pageNumber}.`
        : `All ${solidMatches.length} supporting quotes matched against the extracted PDF text.`;
  } else if (solidMatches.length > 0 || partialMatches.length > 0) {
    if (solidMatches.length >= 1 && !raw.ambiguityNote.trim() && raw.suggestedVerification !== 'Not Verified') {
      status =
        raw.suggestedVerification === 'Verified' && partialMatches.length === 0
          ? 'Verified'
          : 'Partially Verified';
    } else {
      status = 'Partially Verified';
    }

    if (status === 'Verified') {
      reason = `Confirmed by ${solidMatches.length} verified excerpt${solidMatches.length === 1 ? '' : 's'} from the rulebook.`;
    } else if (raw.ambiguityNote.trim()) {
      reason =
        'Evidence was located in the PDF, though the document wording leaves room for ambiguity or needs review.';
    } else {
      reason = `${solidMatches.length} exact/normalized and ${partialMatches.length} partial passage match${
        solidMatches.length + partialMatches.length === 1 ? '' : 'es'
      } found out of ${verifiedCitations.length} cited excerpt${verifiedCitations.length === 1 ? '' : 's'}.`;
    }
  } else {
    status = 'Not Verified';
    reason =
      'Cited excerpts could not be confirmed in the extracted PDF text. Review the original document directly.';
  }

  // Safety cap for OCR-backed citations with low or critically low confidence
  const matchedCitations = [...solidMatches, ...partialMatches];
  const lowConfMatches = matchedCitations.filter((c) => c.lowOcrConfidence);
  if (lowConfMatches.length > 0 && status !== 'Not Verified') {
    const allCriticallyLow = matchedCitations.every(
      (c) => c.ocrUsed && (c.ocrConfidence ?? 0) < OCR_CRITICAL_CONFIDENCE_THRESHOLD
    );
    const affectedPages = Array.from(new Set(lowConfMatches.map((c) => c.pageNumber))).sort(
      (a, b) => a - b
    );
    if (allCriticallyLow) {
      status = 'Not Verified';
      reason = `Supporting text came from very low-confidence OCR (page${
        affectedPages.length === 1 ? '' : 's'
      } ${affectedPages.join(', ')}). Check the original scanned PDF directly using Inspect Page.`;
    } else {
      if (status === 'Verified') {
        status = 'Partially Verified';
      }
      reason += ` Low OCR confidence detected on page${
        affectedPages.length === 1 ? '' : 's'
      } ${affectedPages.join(', ')}; please compare with the original scanned page.`;
    }
  }

  // Safety cap for native-vs-OCR conflicting values on cited pages
  const conflictMatches = matchedCitations.filter((c) => c.hasConflicts);
  const hasConflicts = conflictMatches.length > 0;
  if (hasConflicts && status !== 'Not Verified') {
    if (status === 'Verified') {
      status = 'Partially Verified';
    }
    const conflictPageNums = Array.from(
      new Set(conflictMatches.map((c) => c.pageNumber))
    ).sort((a, b) => a - b);
    reason += ` Conflicting values were detected between PDF text and OCR on page${
      conflictPageNums.length === 1 ? '' : 's'
    } ${conflictPageNums.join(', ')} — compare with the original document.`;
  }

  // Append page-correction transparency note if applicable
  const corrected = verifiedCitations.filter((c) => c.pageCorrected);
  if (corrected.length > 0 && status !== 'Not Verified') {
    reason += ` Page reference automatically corrected to match the extracted PDF source.`;
  }

  return {
    status,
    reason,
    documentId,
    documentFilename,
    matchedCitationsCount: solidMatches.length + partialMatches.length,
    totalCitationsCount: verifiedCitations.length,
    matchedPages,
    citations: verifiedCitations,
    validatedAt: new Date().toISOString(),
    ...(hasConflicts ? { hasConflicts: true } : {}),
  };
}
