import { getDocumentProxy, inspectPages } from 'unpdf';
import type {
  DocumentPageSummary,
  ExtractedTable,
  ExtractionConflict,
  ExtractionMethod,
  ProcessingStage,
} from '../src/types/festora.ts';
import {
  getOcrPoolSize,
  MAX_OCR_PAGES,
  mergeNativeAndOcrText,
  OCR_LOW_CONFIDENCE_THRESHOLD,
  prewarmOcrPool,
  recognizeImageBuffer,
  renderPdfPageForOcr,
  type OcrResult,
} from './ocr.ts';
import { reconstructPageLayout, type PositionedToken } from './tableExtractor.ts';
import { detectExtractionConflicts } from './conflictDetector.ts';

export interface ParsedPdfPage {
  pageNumber: number;
  text: string;
  nativeText: string;
  ocrText: string;
  charCount: number;
  wordCount: number;
  detectedSections: string[];
  hasImages: boolean;
  imageCount: number;
  imageCoverage: number;
  needsOcr: boolean;
  extractionMethod: ExtractionMethod;
  ocrUsed: boolean;
  ocrConfidence?: number;
  lowOcrConfidence: boolean;
  ocrPreprocessing: string[];
  detectedRotation: number;
  deskewAngle: number;
  tables: ExtractedTable[];
  conflicts: ExtractionConflict[];
  hasConflicts: boolean;
  lowConfidenceWordCount: number;
  totalOcrWordCount: number;
}

export interface ParsedPdfDocument {
  totalPages: number;
  totalWords: number;
  totalChars: number;
  pages: ParsedPdfPage[];
  imageOnlyPages: number[];
  mixedContentPages: number[];
  ocrPages: number[];
  mixedOcrPages: number[];
  lowConfidencePages: number[];
  ocrSkippedPages: number[];
  skippedDecorativePages: number[];
  cachedOcrPages: number[];
  failedPages: number[];
  conflictPages: number[];
  ocrAverageConfidence?: number;
  ocrNotice?: string;
  extractionWarnings: string[];
  processingTimeMs: number;
}

export interface ParseProgressEvent {
  stage: ProcessingStage;
  totalPages: number;
  completedPages: number;
  remainingPages: number;
  ocrTotalPages: number;
  ocrCompletedPages: number;
  cachedOcrPages: number;
  skippedOcrPages: number;
  failedPages: number[];
  elapsedMs: number;
}

export interface ParsePdfOptions {
  onProgress?: (event: ParseProgressEvent) => void;
  ocrCache?: Map<string, OcrResult>;
  concurrency?: number;
}

const PDF_MAGIC_HEADER = '%PDF-';

export const MAX_PDF_SIZE_BYTES = 20 * 1024 * 1024; // 20 MB

// Trigger OCR on mixed pages only when selectable text is sparse (< 220 chars)
// with a meaningful image (>= 12% coverage), OR when a large image dominates (>= 35% coverage).
const MIXED_PAGE_IMAGE_COVERAGE_THRESHOLD = 0.12;
const MIXED_PAGE_DOMINANT_IMAGE_THRESHOLD = 0.35;
const RELIABLE_NATIVE_TEXT_CHARS = 220;
const MAX_SESSION_OCR_CACHE_ENTRIES = 120;

export function shouldRunOcrOnPage(
  hasImages: boolean,
  nativeCharCount: number,
  imageCoverage: number
): { isImageOnly: boolean; isMixedWithLargeImage: boolean; wantsOcr: boolean } {
  const isImageOnly = hasImages && nativeCharCount < 25;
  const isMixedWithLargeImage =
    hasImages &&
    nativeCharCount >= 25 &&
    ((nativeCharCount < RELIABLE_NATIVE_TEXT_CHARS &&
      imageCoverage >= MIXED_PAGE_IMAGE_COVERAGE_THRESHOLD) ||
      imageCoverage >= MIXED_PAGE_DOMINANT_IMAGE_THRESHOLD);
  return {
    isImageOnly,
    isMixedWithLargeImage,
    wantsOcr: isImageOnly || isMixedWithLargeImage,
  };
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function storeInOcrCache(
  cache: Map<string, OcrResult> | undefined,
  key: string,
  value: OcrResult
): void {
  if (!cache) return;
  if (cache.size >= MAX_SESSION_OCR_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (typeof oldestKey === 'string') {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, { ...value, cacheHit: undefined });
}

export function isPdfMagicValid(buffer: Buffer): boolean {
  if (buffer.length < 5) return false;
  const headerSlice = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('latin1');
  return headerSlice.includes(PDF_MAGIC_HEADER);
}

export function sanitizeFilename(rawName: string): string {
  const base = rawName.replace(/[/\\]/g, '_').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!base) return 'rulebook.pdf';
  return base.slice(0, 140);
}

function cleanPageText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function detectSectionHeadings(text: string): string[] {
  const lines = text.split('\n');
  const sections: string[] = [];
  const seen = new Set<string>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length < 3 || line.length > 78) continue;
    if (line.startsWith('|')) continue;
    if (/[.!?,;]$/.test(line) && !/^\d+(\.\d+)*\./.test(line)) continue;

    const looksLikeNumberedHeading = /^(?:section\s+\d+|chapter\s+\d+|article\s+\d+|\d+(?:\.\d+){0,2}[.)]\s+[A-Z])/i.test(
      line
    );
    const alphaChars = line.replace(/[^A-Za-z]/g, '');
    const upperChars = line.replace(/[^A-Z]/g, '');
    const looksLikeAllCapsHeading =
      alphaChars.length >= 4 &&
      upperChars.length / alphaChars.length >= 0.85 &&
      line.split(/\s+/).length <= 9;
    const looksLikeKnownRuleHeading =
      /^(overview|introduction|eligibility|registration|rules|regulations|guidelines|schedule|deadlines?|prizes?|awards?|scoring|judging|disqualification|code of conduct|team size|fees?|submission|format|tracks?|contact|general rules|hackathon rules|equipment|attendance|late arrival|penalties|faq)/i.test(
        line
      ) && line.split(/\s+/).length <= 7;

    if (looksLikeNumberedHeading || looksLikeAllCapsHeading || looksLikeKnownRuleHeading) {
      const normalizedKey = line.toLowerCase();
      if (!seen.has(normalizedKey)) {
        seen.add(normalizedKey);
        sections.push(line);
      }
      if (sections.length >= 6) break;
    }
  }

  return sections;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter((w) => w !== '|' && w !== '---').length;
}

function formatPageList(pageNumbers: number[]): string {
  if (pageNumbers.length === 0) return '';
  if (pageNumbers.length === 1) return `page ${pageNumbers[0]}`;
  if (pageNumbers.length <= 6) {
    return `pages ${pageNumbers.slice(0, -1).join(', ')} and ${pageNumbers[pageNumbers.length - 1]}`;
  }
  return `pages ${pageNumbers.slice(0, 5).join(', ')} and ${pageNumbers.length - 5} more`;
}

interface PdfTextItem {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
  width?: number;
  height?: number;
}

function extractNativeTokens(items: PdfTextItem[], pageHeight: number): PositionedToken[] {
  const tokens: PositionedToken[] = [];
  for (const item of items) {
    if (!item || typeof item.str !== 'string') continue;
    const rawStr = item.str;
    if (!rawStr.trim()) continue;
    const tr = Array.isArray(item.transform) ? item.transform : null;
    if (!tr || tr.length < 6) continue;

    const x = Number(tr[4]) || 0;
    const yPdf = Number(tr[5]) || 0;
    const h = Math.max(4, Math.abs(Number(item.height) || Number(tr[3]) || Number(tr[0]) || 10));
    const totalW = Math.max(2, Math.abs(Number(item.width) || rawStr.length * h * 0.48));
    // Convert PDF bottom-up Y coordinate to standard top-down Y coordinate
    const yTop = pageHeight - yPdf - h;
    const yBot = yTop + h;

    // Split wide single PDF items that contain large runs of spaces into separate column tokens
    if (/\s{2,}/.test(rawStr)) {
      const charW = totalW / Math.max(1, rawStr.length);
      const regex = /\S+(?:\s\S+)*/g;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(rawStr)) !== null) {
        const piece = match[0].trim();
        if (!piece) continue;
        const startX = x + match.index * charW;
        const endX = startX + piece.length * charW;
        tokens.push({
          text: piece,
          x0: startX,
          y0: yTop,
          x1: endX,
          y1: yBot,
          height: h,
        });
      }
    } else {
      tokens.push({
        text: rawStr.trim(),
        x0: x,
        y0: yTop,
        x1: x + totalW,
        y1: yBot,
        height: h,
      });
    }
  }
  return tokens;
}

interface NativePageDraft {
  pageNumber: number;
  nativeText: string;
  nativeTables: ExtractedTable[];
  hasImages: boolean;
  imageCount: number;
  imageCoverage: number;
  isImageOnly: boolean;
  isMixedWithLargeImage: boolean;
  shouldAttemptOcr: boolean;
}

function applyOcrOutcomeToDraft(
  draft: NativePageDraft,
  ocrResult: OcrResult
): {
  page: ParsedPdfPage;
  kind: 'ocr' | 'mixed_ocr' | 'decorative_skipped' | 'native_only';
  conflictCount: number;
} {
  const { pageNumber, nativeText, nativeTables, hasImages, imageCount, imageCoverage, isImageOnly } =
    draft;
  const cleanedOcr = cleanPageText(ocrResult.text);
  const ocrPreprocessing = ocrResult.preprocessingSteps;
  const detectedRotation = ocrResult.detectedRotation;
  const deskewAngle = ocrResult.deskewAngle;
  const lowConfidenceWordCount = ocrResult.lowConfidenceWordCount;
  const totalOcrWordCount = ocrResult.totalOcrWordCount;

  if (ocrResult.skippedDecorative) {
    const combinedText = nativeText;
    return {
      kind: 'decorative_skipped',
      conflictCount: 0,
      page: {
        pageNumber,
        text: combinedText,
        nativeText,
        ocrText: '',
        charCount: combinedText.length,
        wordCount: countWords(combinedText),
        detectedSections: detectSectionHeadings(combinedText),
        hasImages,
        imageCount,
        imageCoverage,
        needsOcr: false,
        extractionMethod: nativeText.length > 0 ? 'text' : 'empty',
        ocrUsed: false,
        lowOcrConfidence: false,
        ocrPreprocessing,
        detectedRotation: 0,
        deskewAngle: 0,
        tables: [...nativeTables],
        conflicts: [],
        hasConflicts: false,
        lowConfidenceWordCount: 0,
        totalOcrWordCount: 0,
      },
    };
  }

  if (isImageOnly) {
    const lowOcrConfidence = ocrResult.confidence < OCR_LOW_CONFIDENCE_THRESHOLD;
    return {
      kind: 'ocr',
      conflictCount: 0,
      page: {
        pageNumber,
        text: cleanedOcr,
        nativeText,
        ocrText: cleanedOcr,
        charCount: cleanedOcr.length,
        wordCount: countWords(cleanedOcr),
        detectedSections: detectSectionHeadings(cleanedOcr),
        hasImages,
        imageCount,
        imageCoverage,
        needsOcr: true,
        extractionMethod: cleanedOcr.length > 0 ? 'ocr' : 'empty',
        ocrUsed: true,
        ocrConfidence: ocrResult.confidence,
        lowOcrConfidence,
        ocrPreprocessing,
        detectedRotation,
        deskewAngle,
        tables: ocrResult.tables,
        conflicts: [],
        hasConflicts: false,
        lowConfidenceWordCount,
        totalOcrWordCount,
      },
    };
  }

  // Mixed page: FIRST detect any conflicts (event times, dates, amounts)
  // between native selectable text and full OCR before deduplicating!
  const conflicts = detectExtractionConflicts(nativeText, cleanedOcr);
  const { combinedText: merged, novelOcrText } = mergeNativeAndOcrText(nativeText, cleanedOcr);

  if (novelOcrText.length >= 8 || conflicts.length > 0) {
    const ocrText = novelOcrText.length >= 8 ? novelOcrText : cleanedOcr;
    const combinedText = novelOcrText.length >= 8 ? merged : nativeText;
    const lowOcrConfidence = ocrResult.confidence < OCR_LOW_CONFIDENCE_THRESHOLD;
    const pageTables =
      ocrResult.tables.length > 0 && nativeTables.length === 0
        ? [...nativeTables, ...ocrResult.tables]
        : [...nativeTables];

    return {
      kind: 'mixed_ocr',
      conflictCount: conflicts.length,
      page: {
        pageNumber,
        text: combinedText,
        nativeText,
        ocrText,
        charCount: combinedText.length,
        wordCount: countWords(combinedText),
        detectedSections: detectSectionHeadings(combinedText),
        hasImages,
        imageCount,
        imageCoverage,
        needsOcr: false,
        extractionMethod: 'mixed',
        ocrUsed: true,
        ocrConfidence: ocrResult.confidence,
        lowOcrConfidence,
        ocrPreprocessing,
        detectedRotation,
        deskewAngle,
        tables: pageTables,
        conflicts,
        hasConflicts: conflicts.length > 0,
        lowConfidenceWordCount,
        totalOcrWordCount,
      },
    };
  }

  return {
    kind: 'native_only',
    conflictCount: 0,
    page: {
      pageNumber,
      text: nativeText,
      nativeText,
      ocrText: '',
      charCount: nativeText.length,
      wordCount: countWords(nativeText),
      detectedSections: detectSectionHeadings(nativeText),
      hasImages,
      imageCount,
      imageCoverage,
      needsOcr: false,
      extractionMethod: nativeText.length > 0 ? 'text' : 'empty',
      ocrUsed: false,
      lowOcrConfidence: false,
      ocrPreprocessing,
      detectedRotation,
      deskewAngle,
      tables: [...nativeTables],
      conflicts: [],
      hasConflicts: false,
      lowConfidenceWordCount,
      totalOcrWordCount,
    },
  };
}

function buildNativeOnlyPage(draft: NativePageDraft): ParsedPdfPage {
  const { pageNumber, nativeText, nativeTables, hasImages, imageCount, imageCoverage, isImageOnly } =
    draft;
  return {
    pageNumber,
    text: nativeText,
    nativeText,
    ocrText: '',
    charCount: nativeText.length,
    wordCount: countWords(nativeText),
    detectedSections: detectSectionHeadings(nativeText),
    hasImages,
    imageCount,
    imageCoverage,
    needsOcr: isImageOnly,
    extractionMethod: nativeText.length > 0 ? 'text' : 'empty',
    ocrUsed: false,
    lowOcrConfidence: false,
    ocrPreprocessing: [],
    detectedRotation: 0,
    deskewAngle: 0,
    tables: [...nativeTables],
    conflicts: [],
    hasConflicts: false,
    lowConfidenceWordCount: 0,
    totalOcrWordCount: 0,
  };
}

function finalizeParsedDocument(
  pages: ParsedPdfPage[],
  meta: {
    imageOnlyPages: number[];
    mixedContentPages: number[];
    ocrPages: number[];
    mixedOcrPages: number[];
    lowConfidencePages: number[];
    ocrSkippedPages: number[];
    skippedDecorativePages: number[];
    cachedOcrPages: number[];
    failedPages: number[];
    conflictPages: number[];
    extractionWarnings: string[];
    processingTimeMs: number;
  }
): ParsedPdfDocument {
  let totalWords = 0;
  let totalChars = 0;
  const ocrConfidenceSamples: number[] = [];

  for (const page of pages) {
    totalWords += page.wordCount;
    totalChars += page.charCount;
    if (page.ocrUsed && typeof page.ocrConfidence === 'number') {
      ocrConfidenceSamples.push(page.ocrConfidence);
    }
  }

  const ocrAverageConfidence =
    ocrConfidenceSamples.length > 0
      ? Math.round(
          ocrConfidenceSamples.reduce((sum, n) => sum + n, 0) / ocrConfidenceSamples.length
        )
      : undefined;

  const sortNum = (arr: number[]) => Array.from(new Set(arr)).sort((a, b) => a - b);
  const ocrPages = sortNum(meta.ocrPages);
  const mixedOcrPages = sortNum(meta.mixedOcrPages);
  const lowConfidencePages = sortNum(meta.lowConfidencePages);
  const ocrSkippedPages = sortNum(meta.ocrSkippedPages);
  const skippedDecorativePages = sortNum(meta.skippedDecorativePages);
  const cachedOcrPages = sortNum(meta.cachedOcrPages);
  const failedPages = sortNum(meta.failedPages);
  const conflictPages = sortNum(meta.conflictPages);

  const notices: string[] = [];
  const totalOcrCount = ocrPages.length + mixedOcrPages.length;
  if (totalOcrCount > 0) {
    const avgPart =
      typeof ocrAverageConfidence === 'number'
        ? ` (${ocrAverageConfidence}% avg confidence)`
        : '';
    if (ocrPages.length > 0 && mixedOcrPages.length > 0) {
      notices.push(
        `Enhanced local OCR read ${formatPageList(ocrPages)} and supplemented embedded images on ${formatPageList(mixedOcrPages)}${avgPart}.`
      );
    } else if (ocrPages.length > 0) {
      notices.push(
        `Enhanced local OCR extracted text from image-based ${formatPageList(ocrPages)}${avgPart}.`
      );
    } else {
      notices.push(
        `Enhanced local OCR read additional image text on mixed ${formatPageList(mixedOcrPages)}${avgPart}.`
      );
    }
  }

  if (cachedOcrPages.length > 0) {
    notices.push(
      `Reused cached OCR results for ${formatPageList(cachedOcrPages)} from your session.`
    );
  }

  if (skippedDecorativePages.length > 0) {
    notices.push(
      `Skipped OCR on blank or decorative ${formatPageList(skippedDecorativePages)}.`
    );
  }

  if (conflictPages.length > 0) {
    notices.push(
      `Conflicting timings/values detected between PDF text and OCR on ${formatPageList(conflictPages)} — compare with the original page before relying on them.`
    );
  }

  if (lowConfidencePages.length > 0) {
    notices.push(
      `Low OCR confidence on ${formatPageList(lowConfidencePages)} — verify wording directly against the original scan.`
    );
  }

  if (ocrSkippedPages.length > 0) {
    notices.push(
      `OCR limit reached (${MAX_OCR_PAGES} pages max); ${formatPageList(ocrSkippedPages)} were not scanned.`
    );
  }

  if (failedPages.length > 0) {
    notices.push(
      `OCR failed on ${formatPageList(failedPages)}. You can retry only those pages from My Documents without re-uploading.`
    );
  }

  return {
    totalPages: pages.length,
    totalWords,
    totalChars,
    pages,
    imageOnlyPages: sortNum(meta.imageOnlyPages),
    mixedContentPages: sortNum(meta.mixedContentPages),
    ocrPages,
    mixedOcrPages,
    lowConfidencePages,
    ocrSkippedPages,
    skippedDecorativePages,
    cachedOcrPages,
    failedPages,
    conflictPages,
    ocrAverageConfidence,
    ocrNotice: notices.length > 0 ? notices.join(' ') : undefined,
    extractionWarnings: meta.extractionWarnings,
    processingTimeMs: meta.processingTimeMs,
  };
}

async function destroyPdfProxy(pdf: unknown): Promise<void> {
  try {
    const destroyable = pdf as {
      loadingTask?: { destroy?: () => Promise<void> | void };
      destroy?: () => Promise<void> | void;
    };
    if (typeof destroyable?.loadingTask?.destroy === 'function') {
      await destroyable.loadingTask.destroy();
    } else if (typeof destroyable?.destroy === 'function') {
      await destroyable.destroy();
    }
  } catch {
    // Ignore PDF cleanup errors
  }
}

export async function parsePdfBuffer(
  buffer: Buffer,
  options: ParsePdfOptions = {}
): Promise<ParsedPdfDocument> {
  const startedAt = Date.now();
  const { onProgress, ocrCache } = options;
  const maxConcurrency = Math.min(4, Math.max(1, options.concurrency ?? getOcrPoolSize()));

  if (!isPdfMagicValid(buffer)) {
    throw new Error('INVALID_PDF_FORMAT');
  }

  onProgress?.({
    stage: 'reading',
    totalPages: 0,
    completedPages: 0,
    remainingPages: 0,
    ocrTotalPages: 0,
    ocrCompletedPages: 0,
    cachedOcrPages: 0,
    skippedOcrPages: 0,
    failedPages: [],
    elapsedMs: Date.now() - startedAt,
  });

  // Clone into a standalone ArrayBuffer so PDF.js cannot detach or corrupt a pooled Node Buffer
  const ownedCopy = new Uint8Array(buffer.byteLength);
  ownedCopy.set(buffer);

  let pdf;
  try {
    pdf = await getDocumentProxy(ownedCopy, {
      isEvalSupported: false,
      verbosity: 0,
    } as Record<string, unknown>);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[Festora PDF] Failed to open PDF document:', message);
    if (/password/i.test(message)) {
      throw new Error('ENCRYPTED_PDF');
    }
    throw new Error('CORRUPTED_PDF');
  }

  const extractionWarnings: string[] = [];
  const imageOnlyPages: number[] = [];
  const mixedContentPages: number[] = [];
  const ocrPages: number[] = [];
  const mixedOcrPages: number[] = [];
  const lowConfidencePages: number[] = [];
  const ocrSkippedPages: number[] = [];
  const skippedDecorativePages: number[] = [];
  const cachedOcrPages: number[] = [];
  const failedPages: number[] = [];
  const conflictPages: number[] = [];
  const pagesByNumber = new Map<number, ParsedPdfPage>();
  let totalPages = 0;

  try {
    totalPages = Number(pdf.numPages) || 0;
    if (totalPages === 0) {
      throw new Error('EMPTY_PDF');
    }

    // Best-effort inspection for embedded images / scanned pages
    let pageInspections: Array<{
      textLength: number;
      invisibleTextLength: number;
      imageCount: number;
      imageCoverage: number;
    }> = [];
    try {
      const inspected = await inspectPages(pdf);
      if (Array.isArray(inspected.pages)) {
        pageInspections = inspected.pages;
      }
    } catch (inspectErr) {
      console.warn(
        '[Festora PDF] Non-fatal page image inspection warning:',
        inspectErr instanceof Error ? inspectErr.message : String(inspectErr)
      );
    }

    // Phase 1: Fast native text extraction & smart page classification for all pages
    const drafts: NativePageDraft[] = [];
    const ocrTargets: NativePageDraft[] = [];
    let ocrQueuedCount = 0;

    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
      let rawNativeText = '';
      let nativeTables: ExtractedTable[] = [];

      try {
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 1 });
        const textContent = await page.getTextContent();
        const items = (textContent.items as PdfTextItem[]) ?? [];

        const nativeTokens = extractNativeTokens(items, viewport.height || 792);
        if (nativeTokens.length > 0) {
          const layout = reconstructPageLayout(nativeTokens, 'text');
          rawNativeText = layout.text;
          nativeTables = layout.tables;
        }

        // Fallback to plain stream join if coordinate reconstruction yielded nothing
        if (!rawNativeText.trim()) {
          rawNativeText = items
            .filter((item) => item && typeof item.str === 'string')
            .map((item) => `${item.str}${item.hasEOL ? '\n' : ''}`)
            .join('');
        }

        if (typeof (page as { cleanup?: () => void }).cleanup === 'function') {
          page.cleanup();
        }
      } catch (pageErr) {
        const msg = pageErr instanceof Error ? pageErr.message : String(pageErr);
        console.warn(`[Festora PDF] Native text extraction failed on page ${pageNumber}:`, msg);
        if (/password/i.test(msg)) {
          throw new Error('ENCRYPTED_PDF');
        }
        extractionWarnings.push(
          `Native text on page ${pageNumber} could not be extracted cleanly.`
        );
      }

      const nativeText = cleanPageText(rawNativeText);
      const nativeCharCount = nativeText.length;
      const inspection = pageInspections[pageNumber - 1];
      const imageCount = inspection?.imageCount ?? 0;
      const imageCoverage = inspection?.imageCoverage ?? 0;
      const hasImages = imageCount > 0;

      const { isImageOnly, isMixedWithLargeImage, wantsOcr } = shouldRunOcrOnPage(
        hasImages,
        nativeCharCount,
        imageCoverage
      );

      if (isImageOnly) {
        imageOnlyPages.push(pageNumber);
      } else if (hasImages && nativeCharCount >= 25) {
        mixedContentPages.push(pageNumber);
      }

      let shouldAttemptOcr = false;

      if (wantsOcr) {
        if (ocrQueuedCount >= MAX_OCR_PAGES) {
          ocrSkippedPages.push(pageNumber);
          extractionWarnings.push(
            `OCR skipped on page ${pageNumber} (exceeds the ${MAX_OCR_PAGES}-page per-document OCR limit).`
          );
        } else {
          ocrQueuedCount++;
          shouldAttemptOcr = true;
        }
      }

      const draft: NativePageDraft = {
        pageNumber,
        nativeText,
        nativeTables,
        hasImages,
        imageCount,
        imageCoverage,
        isImageOnly,
        isMixedWithLargeImage,
        shouldAttemptOcr,
      };
      drafts.push(draft);

      if (shouldAttemptOcr) {
        ocrTargets.push(draft);
      } else {
        pagesByNumber.set(pageNumber, buildNativeOnlyPage(draft));
      }

      onProgress?.({
        stage: 'extracting',
        totalPages,
        completedPages: pagesByNumber.size,
        remainingPages: Math.max(0, totalPages - pagesByNumber.size),
        ocrTotalPages: ocrTargets.length,
        ocrCompletedPages: 0,
        cachedOcrPages: 0,
        skippedOcrPages: 0,
        failedPages: [],
        elapsedMs: Date.now() - startedAt,
      });

      if (pageNumber % 4 === 0 && pageNumber < totalPages) {
        await yieldToEventLoop();
      }
    }

    // Phase 2: Pipelined & controlled-parallel OCR ONLY for pages that genuinely require it
    if (ocrTargets.length > 0) {
      let ocrCompletedPages = 0;

      const emitOcrProgress = () => {
        onProgress?.({
          stage: 'ocr',
          totalPages,
          completedPages: pagesByNumber.size,
          remainingPages: Math.max(0, totalPages - pagesByNumber.size),
          ocrTotalPages: ocrTargets.length,
          ocrCompletedPages,
          cachedOcrPages: cachedOcrPages.length,
          skippedOcrPages: skippedDecorativePages.length,
          failedPages: [...failedPages],
          elapsedMs: Date.now() - startedAt,
        });
      };

      emitOcrProgress();

      // Pre-warm Tesseract pool concurrently only when multiple pages need OCR
      if (ocrTargets.length >= 2 && maxConcurrency >= 2) {
        prewarmOcrPool(Math.min(maxConcurrency, ocrTargets.length));
      }

      const inFlight = new Set<Promise<void>>();

      const applyOutcome = (draft: NativePageDraft, ocrResult: OcrResult, fromCache: boolean) => {
        if (fromCache) {
          cachedOcrPages.push(draft.pageNumber);
        }
        const outcome = applyOcrOutcomeToDraft(draft, ocrResult);
        pagesByNumber.set(draft.pageNumber, outcome.page);

        if (outcome.kind === 'decorative_skipped') {
          skippedDecorativePages.push(draft.pageNumber);
        } else if (outcome.kind === 'ocr') {
          ocrPages.push(draft.pageNumber);
          if (outcome.page.lowOcrConfidence) {
            lowConfidencePages.push(draft.pageNumber);
          }
        } else if (outcome.kind === 'mixed_ocr') {
          mixedOcrPages.push(draft.pageNumber);
          if (outcome.page.lowOcrConfidence) {
            lowConfidencePages.push(draft.pageNumber);
          }
          if (outcome.conflictCount > 0) {
            conflictPages.push(draft.pageNumber);
            extractionWarnings.push(
              `Page ${draft.pageNumber} has ${outcome.conflictCount} conflicting value${
                outcome.conflictCount === 1 ? '' : 's'
              } between selectable PDF text and OCR. Compare with the original page.`
            );
          }
        }
      };

      for (const draft of ocrTargets) {
        // Respect controlled concurrency so server CPU/RAM stay healthy
        while (inFlight.size >= maxConcurrency) {
          await Promise.race(inFlight);
        }

        // Render strictly sequentially on pdfProxy (PDF.js is not safe for concurrent renders)
        let rendered: { pngBuffer: Buffer; contentHash: string };
        try {
          rendered = await renderPdfPageForOcr(pdf, draft.pageNumber);
        } catch (renderErr) {
          const msg = renderErr instanceof Error ? renderErr.message : String(renderErr);
          console.warn(`[Festora OCR] Render failed on page ${draft.pageNumber}:`, msg);
          failedPages.push(draft.pageNumber);
          pagesByNumber.set(draft.pageNumber, buildNativeOnlyPage(draft));
          extractionWarnings.push(`Could not render page ${draft.pageNumber} for OCR.`);
          ocrCompletedPages++;
          emitOcrProgress();
          continue;
        }

        // Instant session OCR cache hit (zero image decode or Tesseract work!)
        const cachedResult = ocrCache?.get(rendered.contentHash);
        if (cachedResult) {
          applyOutcome(draft, { ...cachedResult, cacheHit: true }, true);
          ocrCompletedPages++;
          emitOcrProgress();
          await yieldToEventLoop();
          continue;
        }

        // Dispatch OCR task into the parallel worker pool while next page renders!
        const taskPromise = (async () => {
          try {
            const ocrResult = await recognizeImageBuffer(rendered.pngBuffer);
            storeInOcrCache(ocrCache, rendered.contentHash, ocrResult);
            applyOutcome(draft, ocrResult, false);
          } catch (ocrErr) {
            const msg = ocrErr instanceof Error ? ocrErr.message : String(ocrErr);
            console.warn(`[Festora OCR] Failed on page ${draft.pageNumber}:`, msg);
            failedPages.push(draft.pageNumber);
            pagesByNumber.set(draft.pageNumber, buildNativeOnlyPage(draft));
            extractionWarnings.push(
              msg === 'OCR_PAGE_TIMEOUT'
                ? `OCR timed out on page ${draft.pageNumber}. You can retry this page.`
                : `OCR could not complete on page ${draft.pageNumber}.`
            );
          } finally {
            ocrCompletedPages++;
            emitOcrProgress();
          }
        })();

        inFlight.add(taskPromise);
        void taskPromise.finally(() => {
          inFlight.delete(taskPromise);
        });
      }

      if (inFlight.size > 0) {
        await Promise.all(inFlight);
      }
    }

    // Phase 3: Assemble pages in strict 1..totalPages order & finalize metadata
    onProgress?.({
      stage: 'indexing',
      totalPages,
      completedPages: totalPages,
      remainingPages: 0,
      ocrTotalPages: ocrTargets.length,
      ocrCompletedPages: ocrTargets.length,
      cachedOcrPages: cachedOcrPages.length,
      skippedOcrPages: skippedDecorativePages.length,
      failedPages: [...failedPages],
      elapsedMs: Date.now() - startedAt,
    });

    const orderedPages: ParsedPdfPage[] = [];
    for (const draft of drafts) {
      orderedPages.push(pagesByNumber.get(draft.pageNumber) ?? buildNativeOnlyPage(draft));
    }

    const result = finalizeParsedDocument(orderedPages, {
      imageOnlyPages,
      mixedContentPages,
      ocrPages,
      mixedOcrPages,
      lowConfidencePages,
      ocrSkippedPages,
      skippedDecorativePages,
      cachedOcrPages,
      failedPages,
      conflictPages,
      extractionWarnings,
      processingTimeMs: Date.now() - startedAt,
    });

    if (result.totalChars < 10) {
      throw new Error(imageOnlyPages.length > 0 ? 'SCANNED_NEEDS_OCR' : 'SCANNED_OR_EMPTY_TEXT');
    }

    return result;
  } catch (err) {
    const code = err instanceof Error ? err.message : '';
    if (
      code === 'EMPTY_PDF' ||
      code === 'ENCRYPTED_PDF' ||
      code === 'SCANNED_NEEDS_OCR' ||
      code === 'SCANNED_OR_EMPTY_TEXT'
    ) {
      throw err;
    }
    console.error(
      '[Festora PDF] Extraction failed:',
      err instanceof Error ? err.message : String(err)
    );
    throw new Error('EXTRACTION_FAILED');
  } finally {
    await destroyPdfProxy(pdf);
  }
}

/**
 * Retries OCR strictly on the specified failed pages of an already-parsed document
 * without restarting extraction on the rest of the PDF.
 */
export async function retryFailedPdfPages(params: {
  pdfBuffer: Buffer;
  existingParsed: ParsedPdfDocument;
  pageNumbers?: number[];
  ocrCache?: Map<string, OcrResult>;
}): Promise<{
  parsed: ParsedPdfDocument;
  retriedPages: number[];
  failedPages: number[];
}> {
  const startedAt = Date.now();
  const { pdfBuffer, existingParsed, ocrCache } = params;
  const targets = Array.from(
    new Set(
      (params.pageNumbers && params.pageNumbers.length > 0
        ? params.pageNumbers
        : existingParsed.failedPages
      ).filter((p) => Number.isInteger(p) && p >= 1 && p <= existingParsed.totalPages)
    )
  ).sort((a, b) => a - b);

  if (targets.length === 0) {
    return {
      parsed: existingParsed,
      retriedPages: [],
      failedPages: existingParsed.failedPages,
    };
  }

  const ownedCopy = new Uint8Array(pdfBuffer.byteLength);
  ownedCopy.set(pdfBuffer);
  const pdf = await getDocumentProxy(ownedCopy, {
    isEvalSupported: false,
    verbosity: 0,
  } as Record<string, unknown>);

  const updatedPages = existingParsed.pages.map((p) => ({ ...p }));
  const nextFailed = new Set(existingParsed.failedPages);
  const nextOcrPages = new Set(existingParsed.ocrPages);
  const nextMixedOcrPages = new Set(existingParsed.mixedOcrPages);
  const nextLowConf = new Set(existingParsed.lowConfidencePages);
  const nextSkippedDeco = new Set(existingParsed.skippedDecorativePages);
  const nextCached = new Set(existingParsed.cachedOcrPages);
  const nextConflicts = new Set(existingParsed.conflictPages);
  const nextWarnings = existingParsed.extractionWarnings.filter(
    (w) => !targets.some((p) => w.includes(`page ${p}`))
  );

  try {
    if (targets.length >= 2) {
      prewarmOcrPool(Math.min(getOcrPoolSize(), targets.length));
    }

    for (const pageNumber of targets) {
      const existingPage = updatedPages[pageNumber - 1];
      const draft: NativePageDraft = {
        pageNumber,
        nativeText: existingPage.nativeText,
        nativeTables: existingPage.tables.filter((t) => t.source === 'text'),
        hasImages: existingPage.hasImages,
        imageCount: existingPage.imageCount,
        imageCoverage: existingPage.imageCoverage,
        isImageOnly: existingPage.hasImages && existingPage.nativeText.length < 25,
        isMixedWithLargeImage:
          existingPage.hasImages &&
          existingPage.nativeText.length >= 25 &&
          existingPage.imageCoverage >= MIXED_PAGE_IMAGE_COVERAGE_THRESHOLD,
        shouldAttemptOcr: true,
      };

      try {
        const rendered = await renderPdfPageForOcr(pdf, pageNumber);
        const cached = ocrCache?.get(rendered.contentHash);
        const ocrResult = cached
          ? { ...cached, cacheHit: true }
          : await recognizeImageBuffer(rendered.pngBuffer);
        if (!cached) {
          storeInOcrCache(ocrCache, rendered.contentHash, ocrResult);
        } else {
          nextCached.add(pageNumber);
        }

        const outcome = applyOcrOutcomeToDraft(draft, ocrResult);
        updatedPages[pageNumber - 1] = outcome.page;
        nextFailed.delete(pageNumber);
        nextLowConf.delete(pageNumber);
        nextConflicts.delete(pageNumber);
        nextSkippedDeco.delete(pageNumber);

        if (outcome.kind === 'decorative_skipped') {
          nextSkippedDeco.add(pageNumber);
        } else if (outcome.kind === 'ocr') {
          nextOcrPages.add(pageNumber);
          if (outcome.page.lowOcrConfidence) nextLowConf.add(pageNumber);
        } else if (outcome.kind === 'mixed_ocr') {
          nextMixedOcrPages.add(pageNumber);
          if (outcome.page.lowOcrConfidence) nextLowConf.add(pageNumber);
          if (outcome.conflictCount > 0) {
            nextConflicts.add(pageNumber);
            nextWarnings.push(
              `Page ${pageNumber} has ${outcome.conflictCount} conflicting value${
                outcome.conflictCount === 1 ? '' : 's'
              } between selectable PDF text and OCR. Compare with the original page.`
            );
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[Festora OCR Retry] Failed on page ${pageNumber}:`, msg);
        nextFailed.add(pageNumber);
        nextWarnings.push(
          msg === 'OCR_PAGE_TIMEOUT'
            ? `OCR timed out on page ${pageNumber}.`
            : `OCR could not complete on page ${pageNumber}.`
        );
      }
    }
  } finally {
    await destroyPdfProxy(pdf);
  }

  const parsed = finalizeParsedDocument(updatedPages, {
    imageOnlyPages: existingParsed.imageOnlyPages,
    mixedContentPages: existingParsed.mixedContentPages,
    ocrPages: Array.from(nextOcrPages),
    mixedOcrPages: Array.from(nextMixedOcrPages),
    lowConfidencePages: Array.from(nextLowConf),
    ocrSkippedPages: existingParsed.ocrSkippedPages,
    skippedDecorativePages: Array.from(nextSkippedDeco),
    cachedOcrPages: Array.from(nextCached),
    failedPages: Array.from(nextFailed),
    conflictPages: Array.from(nextConflicts),
    extractionWarnings: nextWarnings,
    processingTimeMs: existingParsed.processingTimeMs + (Date.now() - startedAt),
  });

  return {
    parsed,
    retriedPages: targets,
    failedPages: parsed.failedPages,
  };
}

export function buildPageSummaries(pages: ParsedPdfPage[]): DocumentPageSummary[] {
  return pages.map((page) => ({
    pageNumber: page.pageNumber,
    charCount: page.charCount,
    wordCount: page.wordCount,
    detectedSections: page.detectedSections,
    preview: page.text
      ? page.text.slice(0, 180).replace(/\|/g, ' ').replace(/\s+/g, ' ').trim()
      : page.needsOcr
        ? 'No readable text detected inside this scanned image page.'
        : '',
    hasImages: page.hasImages,
    needsOcr: page.needsOcr,
    extractionMethod: page.extractionMethod,
    ocrUsed: page.ocrUsed,
    ocrConfidence: page.ocrConfidence,
    lowOcrConfidence: page.lowOcrConfidence,
    ...(page.tables.length > 0 ? { tableCount: page.tables.length } : {}),
    ...(page.hasConflicts ? { hasConflicts: true } : {}),
  }));
}
