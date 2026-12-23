import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { getDocumentProxy } from 'unpdf';
import {
  buildPageSummaries,
  MAX_PDF_SIZE_BYTES,
  parsePdfBuffer,
  retryFailedPdfPages,
  sanitizeFilename,
  type ParsedPdfDocument,
  type ParsedPdfPage,
  type ParseProgressEvent,
} from './server/pdfParser.ts';
import { hashBufferFast, renderPdfPagePreviewJpeg, type OcrResult } from './server/ocr.ts';
import {
  askRulebookAssistant,
  generateDocumentInsightsRaw,
  getConfiguredModel,
  parseGeminiQuotaInfo,
} from './server/gemini.ts';
import { validateAndBuildInsights } from './server/insights.ts';
import { verifyModelAnswer } from './server/verifyEvidence.ts';
import { resolveCallerIdentity, type CallerIdentity } from './server/auth.ts';
import {
  deletePrivatePdf,
  hasPrivatePdf,
  readPrivatePdf,
  savePrivatePdf,
} from './server/privateVault.ts';
import { createRateLimiter } from './server/rateLimit.ts';
import type {
  DocumentInsights,
  DocumentPageContent,
  DocumentRecord,
  UploadJobStatus,
} from './src/types/festora.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const GUEST_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours ephemeral guest cleanup
const USER_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours warm memory cache (PDFs stay in private vault)
const MAX_DOCS_PER_GUEST = 10;
const MAX_DOCS_PER_USER = 50;
const MAX_TOTAL_BUCKETS = 60;
const MAX_UPLOAD_JOBS = 100;
const MAX_OCR_CACHE_ENTRIES_PER_BUCKET = 40;
const MAX_GLOBAL_ACTIVE_PARSES = 2;
const MAX_ACTIVE_PARSES_PER_OWNER = 1;

const MAX_PREVIEW_BUFFER_BYTES = 20 * 1024 * 1024;
const MAX_BUCKET_MEMORY_BYTES = 40 * 1024 * 1024;
const MAX_GLOBAL_MEMORY_BYTES = 200 * 1024 * 1024;
const JOB_TTL_MS = 30 * 60 * 1000; // 30 minutes
const SAFE_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

type VerifiedCaller = Extract<CallerIdentity, { ok: true }>;

interface StoredDocument {
  record: DocumentRecord;
  parsed: ParsedPdfDocument;
  contentHash?: string;
  pdfBuffer?: Buffer; // Ephemeral in-memory cache only
  previewCache: Map<number, Buffer>;
  lastAccessedAt: number;
}

interface UploadJobRecord {
  ownerBucketKey: string;
  createdAt: number;
  updatedAt: number;
  status: UploadJobStatus;
}

interface CachedAssistantAnswer {
  answer: string;
  directFacts: string[];
  interpretation: string;
  foundInDocument: boolean;
  ambiguityNote: string;
  verification: ReturnType<typeof verifyModelAnswer>;
}

const MAX_ANSWER_CACHE_ENTRIES_PER_BUCKET = 60;

interface OwnerBucket {
  mode: 'guest' | 'user';
  docs: Map<string, StoredDocument>;
  ocrCache: Map<string, OcrResult>;
  insightsCache: Map<string, DocumentInsights>;
  answerCache: Map<string, { payload: CachedAssistantAnswer; cachedAt: number }>;
  lastAccessedAt: number;
}

// Ephemeral in-memory store keyed strictly by verified owner ('u:<uid>' or 'g:<guestSessionId>')
const ownerStore = new Map<string, OwnerBucket>();
const uploadJobs = new Map<string, UploadJobRecord>();
let globalActiveParses = 0;
const activeParsesByOwner = new Map<string, number>();

function acquireParseSlot(bucketKey: string): { ok: true; release: () => void } | { ok: false; message: string } {
  const ownerActive = activeParsesByOwner.get(bucketKey) ?? 0;
  if (ownerActive >= MAX_ACTIVE_PARSES_PER_OWNER) {
    return {
      ok: false,
      message: 'Another PDF is already being processed for your session. Please wait for it to finish.',
    };
  }
  if (globalActiveParses >= MAX_GLOBAL_ACTIVE_PARSES) {
    return {
      ok: false,
      message: 'The server is currently processing other PDFs. Please wait a few seconds and try again.',
    };
  }
  globalActiveParses++;
  activeParsesByOwner.set(bucketKey, ownerActive + 1);
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      globalActiveParses = Math.max(0, globalActiveParses - 1);
      const curr = (activeParsesByOwner.get(bucketKey) ?? 1) - 1;
      if (curr <= 0) {
        activeParsesByOwner.delete(bucketKey);
      } else {
        activeParsesByOwner.set(bucketKey, curr);
      }
    },
  };
}

function trimOcrCache(bucket: OwnerBucket): void {
  while (bucket.ocrCache.size > MAX_OCR_CACHE_ENTRIES_PER_BUCKET) {
    const oldestKey = bucket.ocrCache.keys().next().value;
    if (typeof oldestKey !== 'string') break;
    bucket.ocrCache.delete(oldestKey);
  }
}

function normalizeQuestionKey(question: string): string {
  return question
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?!.,;:]+$/g, '')
    .trim();
}

const FOLLOW_UP_PHRASES =
  /^(?:why|how|what else|tell me more|explain more|elaborate|continue|go on|more details|and|also|what about (?:it|that|this|those|them|the same))\b/i;
const CONTEXT_PRONOUN_REF =
  /\b(?:it|that|this|those|these|them|their|above|previous|earlier|same)\b/i;

function isFollowUpQuestion(question: string, historyLength: number): boolean {
  const normalized = normalizeQuestionKey(question);
  if (!normalized) return true;
  if (historyLength <= 0) return false;
  if (FOLLOW_UP_PHRASES.test(normalized)) return true;
  const wordCount = normalized.split(/\s+/).length;
  if (wordCount <= 8 && CONTEXT_PRONOUN_REF.test(normalized)) return true;
  return false;
}

function trimAnswerCache(bucket: OwnerBucket): void {
  while (bucket.answerCache.size > MAX_ANSWER_CACHE_ENTRIES_PER_BUCKET) {
    const oldestKey = bucket.answerCache.keys().next().value;
    if (typeof oldestKey !== 'string') break;
    bucket.answerCache.delete(oldestKey);
  }
}

function clearDocCaches(bucket: OwnerBucket, docId: string): void {
  bucket.insightsCache.delete(docId);
  const prefix = `${docId}::`;
  for (const key of bucket.answerCache.keys()) {
    if (key.startsWith(prefix)) {
      bucket.answerCache.delete(key);
    }
  }
}

function isValidCachedInsights(
  insights: DocumentInsights | undefined,
  docId: string
): insights is DocumentInsights {
  if (!insights || insights.documentId !== docId) return false;
  return Boolean(
    insights.summary?.overview?.trim() ||
      insights.summary?.keyPoints?.length ||
      insights.suggestedQuestions?.length
  );
}

/**
 * Reuses an already-extracted PDF strictly within the SAME caller's isolated bucket
 * (never across users or guests) so re-uploading an identical PDF skips PDF.js and OCR.
 */
function findReusableParsedByHash(
  bucket: OwnerBucket,
  contentHash: string,
  elapsedMs: number
): ParsedPdfDocument | null {
  for (const existing of bucket.docs.values()) {
    if (existing.contentHash === contentHash && existing.parsed.pages.length > 0) {
      return {
        ...existing.parsed,
        pages: existing.parsed.pages.map((p) => ({ ...p })),
        processingTimeMs: Math.max(1, elapsedMs),
      };
    }
  }
  return null;
}

function pruneUploadJobs(): void {
  if (uploadJobs.size <= MAX_UPLOAD_JOBS) return;
  const finishedFirst = Array.from(uploadJobs.entries()).sort((a, b) => {
    const aDone = a[1].status.stage === 'ready' || a[1].status.stage === 'error' ? 0 : 1;
    const bDone = b[1].status.stage === 'ready' || b[1].status.stage === 'error' ? 0 : 1;
    if (aDone !== bDone) return aDone - bDone;
    return a[1].updatedAt - b[1].updatedAt;
  });
  const toRemove = uploadJobs.size - MAX_UPLOAD_JOBS;
  for (let i = 0; i < toRemove; i++) {
    uploadJobs.delete(finishedFirst[i][0]);
  }
}

function cleanupExpiredBuckets(): void {
  const now = Date.now();
  for (const [key, bucket] of ownerStore.entries()) {
    const ttl = bucket.mode === 'guest' ? GUEST_SESSION_TTL_MS : USER_CACHE_TTL_MS;
    if (now - bucket.lastAccessedAt > ttl) {
      ownerStore.delete(key);
    }
  }
  for (const [jobId, job] of uploadJobs.entries()) {
    if (now - job.updatedAt > JOB_TTL_MS) {
      uploadJobs.delete(jobId);
    }
  }
  pruneUploadJobs();
  if (ownerStore.size > MAX_TOTAL_BUCKETS) {
    const sorted = Array.from(ownerStore.entries()).sort(
      (a, b) => a[1].lastAccessedAt - b[1].lastAccessedAt
    );
    const excess = sorted.length - MAX_TOTAL_BUCKETS;
    for (let i = 0; i < excess; i++) {
      ownerStore.delete(sorted[i][0]);
    }
  }
  enforceGlobalMemoryBudget();
}

setInterval(cleanupExpiredBuckets, 10 * 60 * 1000).unref();

function getOrCreateBucket(caller: VerifiedCaller): OwnerBucket {
  let bucket = ownerStore.get(caller.bucketKey);
  if (!bucket) {
    cleanupExpiredBuckets();
    bucket = {
      mode: caller.mode,
      docs: new Map(),
      ocrCache: new Map(),
      insightsCache: new Map(),
      answerCache: new Map(),
      lastAccessedAt: Date.now(),
    };
    ownerStore.set(caller.bucketKey, bucket);
  }
  bucket.lastAccessedAt = Date.now();
  return bucket;
}

function buildDocumentRecord(
  id: string,
  filename: string,
  sizeBytes: number,
  parsed: ParsedPdfDocument,
  options: { uploadedAt?: string; hasPrivatePdf?: boolean } = {}
): DocumentRecord {
  return {
    id,
    filename,
    sizeBytes,
    uploadedAt: options.uploadedAt ?? new Date().toISOString(),
    totalPages: parsed.totalPages,
    totalWords: parsed.totalWords,
    totalChars: parsed.totalChars,
    processingStatus: 'ready',
    pages: buildPageSummaries(parsed.pages),
    ...(parsed.imageOnlyPages.length > 0 ? { imageOnlyPages: parsed.imageOnlyPages } : {}),
    ...(parsed.mixedContentPages.length > 0 ? { mixedContentPages: parsed.mixedContentPages } : {}),
    ...(parsed.ocrPages.length > 0 ? { ocrPages: parsed.ocrPages } : {}),
    ...(parsed.mixedOcrPages.length > 0 ? { mixedOcrPages: parsed.mixedOcrPages } : {}),
    ...(parsed.lowConfidencePages.length > 0
      ? { lowConfidencePages: parsed.lowConfidencePages }
      : {}),
    ...(parsed.ocrSkippedPages.length > 0 ? { ocrSkippedPages: parsed.ocrSkippedPages } : {}),
    ...(parsed.skippedDecorativePages.length > 0
      ? { skippedDecorativePages: parsed.skippedDecorativePages }
      : {}),
    ...(parsed.cachedOcrPages.length > 0 ? { cachedOcrPages: parsed.cachedOcrPages } : {}),
    ...(parsed.failedPages.length > 0 ? { failedPages: parsed.failedPages } : {}),
    ...(parsed.conflictPages.length > 0 ? { conflictPages: parsed.conflictPages } : {}),
    ...(typeof parsed.ocrAverageConfidence === 'number'
      ? { ocrAverageConfidence: parsed.ocrAverageConfidence }
      : {}),
    ...(parsed.ocrNotice ? { ocrNotice: parsed.ocrNotice } : {}),
    ...(parsed.extractionWarnings.length > 0
      ? { extractionWarnings: parsed.extractionWarnings }
      : {}),
    processingTimeMs: parsed.processingTimeMs,
    ...(typeof options.hasPrivatePdf === 'boolean'
      ? { hasPrivatePdf: options.hasPrivatePdf }
      : {}),
  };
}

function countActiveJobsForOwner(bucketKey: string): number {
  let count = 0;
  for (const job of uploadJobs.values()) {
    if (
      job.ownerBucketKey === bucketKey &&
      job.status.stage !== 'ready' &&
      job.status.stage !== 'error'
    ) {
      count++;
    }
  }
  return count;
}

function calcDocBinaryBytes(doc: StoredDocument): number {
  let bytes = doc.pdfBuffer?.byteLength ?? 0;
  for (const preview of doc.previewCache.values()) {
    bytes += preview.byteLength;
  }
  return bytes;
}

function enforceGlobalMemoryBudget(): void {
  let totalBytes = 0;
  const entries: { doc: StoredDocument; bytes: number }[] = [];
  for (const bucket of ownerStore.values()) {
    for (const doc of bucket.docs.values()) {
      const bytes = calcDocBinaryBytes(doc);
      if (bytes > 0) {
        totalBytes += bytes;
        entries.push({ doc, bytes });
      }
    }
  }
  if (totalBytes <= MAX_GLOBAL_MEMORY_BYTES) return;

  entries.sort((a, b) => a.doc.lastAccessedAt - b.doc.lastAccessedAt);
  for (const entry of entries) {
    if (totalBytes <= MAX_GLOBAL_MEMORY_BYTES) break;
    entry.doc.pdfBuffer = undefined;
    entry.doc.previewCache.clear();
    totalBytes -= entry.bytes;
  }
}

function enforcePreviewMemoryBudget(bucket: OwnerBucket): void {
  let totalBytes = 0;
  for (const doc of bucket.docs.values()) {
    totalBytes += calcDocBinaryBytes(doc);
  }
  if (totalBytes > MAX_BUCKET_MEMORY_BYTES) {
    const oldestFirst = Array.from(bucket.docs.values()).sort(
      (a, b) => a.lastAccessedAt - b.lastAccessedAt
    );
    for (const doc of oldestFirst) {
      if (totalBytes <= MAX_BUCKET_MEMORY_BYTES) break;
      const docBytes = calcDocBinaryBytes(doc);
      if (docBytes > 0) {
        totalBytes -= docBytes;
        doc.pdfBuffer = undefined;
        doc.previewCache.clear();
      }
    }
  }
  enforceGlobalMemoryBudget();
}

async function resolveOwnerPdfBuffer(
  caller: VerifiedCaller,
  bucket: OwnerBucket | undefined,
  docId: string
): Promise<Buffer | null> {
  const stored = bucket?.docs.get(docId);
  if (stored?.pdfBuffer) {
    return stored.pdfBuffer;
  }
  // Only authenticated users have persistent private PDF files in the vault
  if (caller.mode === 'user' && SAFE_DOC_ID_REGEX.test(docId)) {
    const diskBuf = await readPrivatePdf(caller.uid, docId);
    if (diskBuf && stored) {
      stored.pdfBuffer = diskBuf;
      if (bucket) enforcePreviewMemoryBudget(bucket);
    }
    return diskBuf;
  }
  return null;
}

function safeDownloadHeaderFilename(rawName: string): string {
  const clean = sanitizeFilename(rawName)
    .replace(/["\\\r\n;]/g, '_')
    .replace(/[^\x20-\x7e]/g, '_');
  return clean.toLowerCase().endsWith('.pdf') ? clean : `${clean}.pdf`;
}

function mapPdfError(err: unknown): { status: number; message: string } {
  const code = err instanceof Error ? err.message : '';
  switch (code) {
    case 'INVALID_PDF_FORMAT':
      return {
        status: 400,
        message: 'This file is not a valid PDF document. Please upload a real .pdf file.',
      };
    case 'ENCRYPTED_PDF':
      return {
        status: 400,
        message:
          'This PDF is password-protected or encrypted. Please upload an unlocked copy of the rulebook.',
      };
    case 'CORRUPTED_PDF':
      return {
        status: 400,
        message:
          'This PDF could not be opened because it appears damaged or corrupted. Please try exporting it again.',
      };
    case 'EMPTY_PDF':
      return {
        status: 400,
        message: 'This PDF contains no pages. Please upload a valid event rulebook.',
      };
    case 'SCANNED_NEEDS_OCR':
      return {
        status: 422,
        message:
          'We ran local OCR on this scanned or image-based PDF, but no readable text could be extracted. Please upload a clearer scan or a text-based PDF.',
      };
    case 'SCANNED_OR_EMPTY_TEXT':
      return {
        status: 422,
        message:
          'No readable text could be extracted from this PDF even after running local OCR on image-based pages. Please check the scan quality and try again.',
      };
    case 'EXTRACTION_FAILED':
      return {
        status: 422,
        message:
          'We opened this PDF, but encountered an error while extracting its text. Please try re-exporting it as a standard text-based PDF and uploading again.',
      };
    default:
      return {
        status: 422,
        message:
          'We could not process this PDF file. Please verify it is a readable rulebook and try again.',
      };
  }
}

interface MappedGeminiError {
  status: number;
  message: string;
  code?: string;
  isDailyQuota?: boolean;
  retryAfterSeconds?: number;
}

function mapGeminiError(err: unknown): MappedGeminiError {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (raw === 'GEMINI_API_KEY_MISSING') {
    return {
      status: 503,
      code: 'KEY_MISSING',
      message:
        'The AI service key is not configured yet. Please check your GEMINI_API_KEY in Settings > Secrets and try again.',
    };
  }
  if (/API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(raw)) {
    return {
      status: 502,
      code: 'KEY_INVALID',
      message:
        'The configured AI API key was rejected or lacks permission. Please verify it in Settings > Secrets.',
    };
  }
  const quotaInfo = parseGeminiQuotaInfo(err);
  if (quotaInfo.isQuotaOrRateLimit) {
    return {
      status: 429,
      code: quotaInfo.isDailyQuota ? 'DAILY_QUOTA_EXHAUSTED' : 'RATE_LIMITED',
      isDailyQuota: quotaInfo.isDailyQuota,
      ...(quotaInfo.retryAfterSeconds
        ? { retryAfterSeconds: quotaInfo.retryAfterSeconds }
        : {}),
      message: quotaInfo.message,
    };
  }
  if (raw === 'GEMINI_REQUEST_TIMEOUT' || /Timeout|AbortError|ETIMEDOUT/i.test(raw)) {
    return {
      status: 504,
      code: 'AI_TIMEOUT',
      message:
        'The AI request timed out while reading this document. Please try asking a more specific question or retry in a moment.',
    };
  }
  if (/NOT_FOUND|404/i.test(raw)) {
    return {
      status: 502,
      code: 'MODEL_UNAVAILABLE',
      message:
        'The configured AI model is unavailable right now. Please verify GEMINI_MODEL on the server.',
    };
  }
  return {
    status: 502,
    code: 'AI_SERVICE_ERROR',
    message:
      'Unable to generate an answer right now due to an AI service error. Please try again in a moment.',
  };
}

function sendGeminiError(res: Response, err: unknown): void {
  const mapped = mapGeminiError(err);
  if (mapped.retryAfterSeconds) {
    res.setHeader('Retry-After', String(mapped.retryAfterSeconds));
  }
  res.status(mapped.status).json({
    error: mapped.message,
    ...(mapped.code ? { code: mapped.code } : {}),
    ...(mapped.isDailyQuota ? { isDailyQuota: true } : {}),
    ...(mapped.retryAfterSeconds ? { retryAfterSeconds: mapped.retryAfterSeconds } : {}),
  });
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PDF_SIZE_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const validMime =
      file.mimetype === 'application/pdf' || file.mimetype === 'application/x-pdf';
    if (ext !== '.pdf' && !validMime) {
      cb(new Error('ONLY_PDF_ALLOWED'));
      return;
    }
    cb(null, true);
  },
});

const retryPagesSchema = z.object({
  pageNumbers: z.array(z.number().int().min(1).max(2000)).max(50).optional(),
});

const fallbackPageSchema = z.object({
  pageNumber: z.number().int().min(1).max(2000),
  text: z.string().max(120000),
  detectedSections: z.array(z.string().max(120)).max(12).optional().default([]),
  extractionMethod: z.enum(['text', 'ocr', 'mixed', 'empty']).optional().default('text'),
  ocrUsed: z.boolean().optional().default(false),
  ocrConfidence: z.number().int().min(0).max(100).optional(),
  lowOcrConfidence: z.boolean().optional().default(false),
  hasConflicts: z.boolean().optional().default(false),
});

const askSchema = z.object({
  documentId: z.string().regex(SAFE_DOC_ID_REGEX, 'Invalid document ID'),
  question: z
    .string()
    .trim()
    .min(2, 'Please enter a slightly longer question.')
    .max(2000, 'Please keep your question under 2,000 characters.'),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(4000),
      })
    )
    .max(12)
    .optional()
    .default([]),
  // Used strictly when an authenticated Google user restores a saved doc after server restart
  fallbackFilename: z.string().min(1).max(160).optional(),
  fallbackPages: z.array(fallbackPageSchema).min(1).max(150).optional(),
});

const insightsSchema = z.object({
  forceRegenerate: z.boolean().optional().default(false),
  fallbackFilename: z.string().min(1).max(160).optional(),
  fallbackPages: z.array(fallbackPageSchema).min(1).max(150).optional(),
});

async function handlePdfUploadMiddleware(req: Request, res: Response, next: NextFunction) {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: `File exceeds the maximum allowed size of ${Math.round(MAX_PDF_SIZE_BYTES / (1024 * 1024))} MB.`,
        });
        return;
      }
      if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
        res.status(400).json({ error: 'Please upload a single PDF file in the "file" field.' });
        return;
      }
      console.error('[Festora Upload] Multer error:', err.code);
      res.status(400).json({ error: 'Upload failed while reading the PDF stream. Please try again.' });
      return;
    }
    const message = err instanceof Error ? err.message : '';
    if (message === 'ONLY_PDF_ALLOWED') {
      res.status(400).json({
        error: 'Only PDF files (.pdf) are supported. Please select an official rulebook PDF.',
      });
      return;
    }
    console.error('[Festora Upload] Rejected upload request.');
    res.status(400).json({ error: 'Invalid upload request. Please upload a valid .pdf file.' });
  });
}

async function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  // Basic security headers appropriate for AI Studio iframe environment
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Always mark API responses as non-cacheable JSON-only endpoints
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Dual per-IP and per-caller rate limiters (rotating guest UUIDs cannot bypass IP caps)
  const ipKeyFn = (req: Request) => `ip:${req.ip || 'unknown'}`;

  const generalLimiter = createRateLimiter({
    maxRequests: 240,
    windowMs: 60 * 1000,
    keyFn: ipKeyFn,
    message: 'Too many requests. Please slow down and try again in a moment.',
  });

  const callerKeyFn = (req: Request, res: Response) => {
    const caller = res.locals.caller as VerifiedCaller | undefined;
    if (caller) return caller.bucketKey;
    return ipKeyFn(req);
  };

  const uploadIpLimiter = createRateLimiter({
    maxRequests: 12,
    windowMs: 15 * 60 * 1000,
    keyFn: ipKeyFn,
    message: 'Too many PDF uploads from this network. Please wait a few minutes and try again.',
  });

  const uploadLimiter = createRateLimiter({
    maxRequests: 8,
    windowMs: 15 * 60 * 1000,
    keyFn: callerKeyFn,
    message: 'Upload limit reached. Please wait a few minutes before uploading more PDFs.',
  });

  const ocrRetryIpLimiter = createRateLimiter({
    maxRequests: 10,
    windowMs: 15 * 60 * 1000,
    keyFn: ipKeyFn,
    message: 'Too many OCR retry requests from this network. Please wait a few minutes and try again.',
  });

  const ocrRetryLimiter = createRateLimiter({
    maxRequests: 6,
    windowMs: 15 * 60 * 1000,
    keyFn: callerKeyFn,
    message: 'OCR retry limit reached. Please wait a few minutes before retrying again.',
  });

  const geminiDailyIpLimiter = createRateLimiter({
    maxRequests: 100,
    windowMs: 24 * 60 * 60 * 1000,
    keyFn: ipKeyFn,
    message: 'Daily AI testing limit reached for this network. Please try again tomorrow.',
  });

  const askIpLimiter = createRateLimiter({
    maxRequests: 30,
    windowMs: 5 * 60 * 1000,
    keyFn: ipKeyFn,
    message: 'Too many questions from this network right now. Please wait a moment and try again.',
  });

  const askLimiter = createRateLimiter({
    maxRequests: 20,
    windowMs: 5 * 60 * 1000,
    keyFn: callerKeyFn,
    message: 'Question rate limit reached. Please wait a moment and try again.',
  });

  const insightsIpLimiter = createRateLimiter({
    maxRequests: 15,
    windowMs: 10 * 60 * 1000,
    keyFn: ipKeyFn,
    message: 'Too many document summary requests from this network. Please wait a moment and try again.',
  });

  const insightsLimiter = createRateLimiter({
    maxRequests: 10,
    windowMs: 10 * 60 * 1000,
    keyFn: callerKeyFn,
    message: 'Summary generation limit reached. Please wait a few minutes before regenerating.',
  });

  const downloadIpLimiter = createRateLimiter({
    maxRequests: 90,
    windowMs: 5 * 60 * 1000,
    keyFn: ipKeyFn,
    message: 'Too many download requests from this network. Please wait a moment.',
  });

  const downloadLimiter = createRateLimiter({
    maxRequests: 60,
    windowMs: 5 * 60 * 1000,
    keyFn: callerKeyFn,
    message: 'Download rate limit reached. Please wait a moment before requesting more files.',
  });

  app.use('/api', generalLimiter);

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      model: getConfiguredModel(),
    });
  });

  // Enforce dual Guest / verified Google Auth caller identity (fail closed on bad Bearer tokens)
  const requireCaller = async (req: Request, res: Response, next: NextFunction) => {
    const identity = await resolveCallerIdentity(req);
    if (!identity.ok) {
      res.status(identity.status).json({ error: identity.error });
      return;
    }
    res.locals.caller = identity;
    next();
  };

  // Validate document ID parameter early against path-traversal / ID poisoning
  const validateDocIdParam = (req: Request, res: Response, next: NextFunction) => {
    const docId = String(req.params.id ?? '');
    if (!SAFE_DOC_ID_REGEX.test(docId)) {
      res.status(400).json({ error: 'Invalid document identifier.' });
      return;
    }
    next();
  };

  // Upload a new PDF rulebook (supports ?async=true for live background progress polling)
  app.post(
    '/api/documents/upload',
    requireCaller,
    uploadIpLimiter,
    uploadLimiter,
    handlePdfUploadMiddleware,
    async (req: Request, res: Response) => {
      const caller = res.locals.caller as VerifiedCaller;
      const file = req.file;
      const isAsync = String(req.query.async ?? '').toLowerCase() === 'true';

      if (!file || !file.buffer || file.buffer.length === 0) {
        res.status(400).json({ error: 'Please select a PDF file to upload.' });
        return;
      }

      const bucket = getOrCreateBucket(caller);
      const maxDocs = caller.mode === 'user' ? MAX_DOCS_PER_USER : MAX_DOCS_PER_GUEST;
      if (bucket.docs.size + countActiveJobsForOwner(caller.bucketKey) >= maxDocs) {
        res.status(400).json({
          error: `Your ${caller.mode === 'user' ? 'account' : 'guest session'} library can hold up to ${maxDocs} documents at once. Please remove one before uploading another.`,
        });
        return;
      }

      const filename = sanitizeFilename(file.originalname || 'rulebook.pdf');
      if (!filename.toLowerCase().endsWith('.pdf')) {
        res.status(400).json({
          error: 'Only PDF files (.pdf) are supported. Please upload a valid PDF rulebook.',
        });
        return;
      }

      const parseSlot = acquireParseSlot(caller.bucketKey);
      if (!parseSlot.ok) {
        res.setHeader('Retry-After', '5');
        res.status(503).json({ error: parseSlot.message });
        return;
      }

      if (isAsync) {
        const jobId = crypto.randomUUID();
        const docId = crypto.randomUUID();
        const startedAt = Date.now();
        const jobRecord: UploadJobRecord = {
          ownerBucketKey: caller.bucketKey,
          createdAt: startedAt,
          updatedAt: startedAt,
          status: {
            jobId,
            documentId: docId,
            filename,
            sizeBytes: file.size,
            stage: 'reading',
            totalPages: 0,
            completedPages: 0,
            remainingPages: 0,
            ocrTotalPages: 0,
            ocrCompletedPages: 0,
            cachedOcrPages: 0,
            skippedOcrPages: 0,
            failedPages: [],
            elapsedMs: 0,
          },
        };
        pruneUploadJobs();
        uploadJobs.set(jobId, jobRecord);

        res.status(202).json({ job: jobRecord.status });

        const uploadedBuffer = file.buffer;
        const contentHash = hashBufferFast(uploadedBuffer);
        const onProgress = (event: ParseProgressEvent) => {
          jobRecord.updatedAt = Date.now();
          jobRecord.status = {
            ...jobRecord.status,
            stage: event.stage,
            totalPages: event.totalPages,
            completedPages: event.completedPages,
            remainingPages: event.remainingPages,
            ocrTotalPages: event.ocrTotalPages,
            ocrCompletedPages: event.ocrCompletedPages,
            cachedOcrPages: event.cachedOcrPages,
            skippedOcrPages: event.skippedOcrPages,
            failedPages: event.failedPages,
            elapsedMs: event.elapsedMs,
          };
        };

        void (async () => {
          try {
            const reused = findReusableParsedByHash(
              bucket,
              contentHash,
              Date.now() - startedAt
            );
            const parsed =
              reused ??
              (await parsePdfBuffer(uploadedBuffer, {
                ocrCache: bucket.ocrCache,
                onProgress,
              }));
            if (!reused) {
              trimOcrCache(bucket);
            }

            let persistedInVault = false;
            if (caller.mode === 'user') {
              await savePrivatePdf(caller.uid, docId, uploadedBuffer);
              persistedInVault = true;
            }

            const record = buildDocumentRecord(docId, filename, file.size, parsed, {
              hasPrivatePdf: persistedInVault,
            });
            const previewBuffer =
              uploadedBuffer.byteLength <= MAX_PREVIEW_BUFFER_BYTES ? uploadedBuffer : undefined;

            bucket.docs.set(docId, {
              record,
              parsed,
              contentHash,
              pdfBuffer: previewBuffer,
              previewCache: new Map(),
              lastAccessedAt: Date.now(),
            });
            enforcePreviewMemoryBudget(bucket);

            jobRecord.updatedAt = Date.now();
            jobRecord.status = {
              ...jobRecord.status,
              stage: 'ready',
              totalPages: parsed.totalPages,
              completedPages: parsed.totalPages,
              remainingPages: 0,
              ocrCompletedPages: jobRecord.status.ocrTotalPages,
              cachedOcrPages: parsed.cachedOcrPages.length,
              skippedOcrPages: parsed.skippedDecorativePages.length,
              failedPages: parsed.failedPages,
              elapsedMs: parsed.processingTimeMs,
              document: record,
            };
          } catch (err) {
            // Never log document text, filenames, emails, or tokens
            console.error(
              '[Festora Async Upload] Processing failed:',
              err instanceof Error ? err.message : 'UNKNOWN_ERROR'
            );
            const mapped = mapPdfError(err);
            jobRecord.updatedAt = Date.now();
            jobRecord.status = {
              ...jobRecord.status,
              stage: 'error',
              elapsedMs: Date.now() - startedAt,
              error: mapped.message,
            };
          } finally {
            parseSlot.release();
          }
        })();
        return;
      }

      try {
        const startedAt = Date.now();
        const contentHash = hashBufferFast(file.buffer);
        const reused = findReusableParsedByHash(
          bucket,
          contentHash,
          Date.now() - startedAt
        );
        const parsed =
          reused ??
          (await parsePdfBuffer(file.buffer, {
            ocrCache: bucket.ocrCache,
          }));
        if (!reused) {
          trimOcrCache(bucket);
        }
        const id = crypto.randomUUID();
        let persistedInVault = false;
        if (caller.mode === 'user') {
          await savePrivatePdf(caller.uid, id, file.buffer);
          persistedInVault = true;
        }

        const record = buildDocumentRecord(id, filename, file.size, parsed, {
          hasPrivatePdf: persistedInVault,
        });

        const previewBuffer =
          file.buffer.byteLength <= MAX_PREVIEW_BUFFER_BYTES ? file.buffer : undefined;

        bucket.docs.set(id, {
          record,
          parsed,
          contentHash,
          pdfBuffer: previewBuffer,
          previewCache: new Map(),
          lastAccessedAt: Date.now(),
        });
        enforcePreviewMemoryBudget(bucket);

        res.status(201).json({ document: record });
      } catch (err) {
        console.error(
          '[Festora Upload] Processing failed:',
          err instanceof Error ? err.message : 'UNKNOWN_ERROR'
        );
        const mapped = mapPdfError(err);
        res.status(mapped.status).json({ error: mapped.message });
      } finally {
        parseSlot.release();
      }
    }
  );

  // Poll background upload & OCR processing job status (strictly owner-scoped)
  app.get('/api/documents/jobs/:jobId', requireCaller, (req: Request, res: Response) => {
    const caller = res.locals.caller as VerifiedCaller;
    const jobId = String(req.params.jobId ?? '');
    const job = uploadJobs.get(jobId);
    if (!job || job.ownerBucketKey !== caller.bucketKey) {
      res.status(404).json({ error: 'Upload job not found.' });
      return;
    }
    res.json({ job: job.status });
  });

  // Private, access-controlled PDF download (strictly owner-only, never publicly accessible)
  app.get(
    '/api/documents/:id/download',
    requireCaller,
    downloadIpLimiter,
    downloadLimiter,
    validateDocIdParam,
    async (req: Request, res: Response) => {
      const caller = res.locals.caller as VerifiedCaller;
      const docId = String(req.params.id ?? '');
      const bucket = ownerStore.get(caller.bucketKey);
      const stored = bucket?.docs.get(docId);

      const pdfBuffer = await resolveOwnerPdfBuffer(caller, bucket, docId);
      if (!pdfBuffer) {
        res.status(404).json({ error: 'PDF file not found or access denied.' });
        return;
      }

      if (stored) stored.lastAccessedAt = Date.now();
      if (bucket) bucket.lastAccessedAt = Date.now();

      const downloadName = safeDownloadHeaderFilename(stored?.record.filename || 'rulebook.pdf');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.send(pdfBuffer);
    }
  );

  // Check if a private PDF binary exists for an authenticated owner's document
  app.get(
    '/api/documents/:id/file-status',
    requireCaller,
    validateDocIdParam,
    async (req: Request, res: Response) => {
      const caller = res.locals.caller as VerifiedCaller;
      const docId = String(req.params.id ?? '');
      const bucket = ownerStore.get(caller.bucketKey);
      const inMemory = Boolean(bucket?.docs.get(docId)?.pdfBuffer);
      const inVault =
        caller.mode === 'user' ? await hasPrivatePdf(caller.uid, docId) : false;
      res.json({ available: inMemory || inVault });
    }
  );

  // Retry OCR only for failed pages of an existing document without re-uploading
  app.post(
    '/api/documents/:id/pages/retry',
    requireCaller,
    ocrRetryIpLimiter,
    ocrRetryLimiter,
    validateDocIdParam,
    async (req: Request, res: Response) => {
      const caller = res.locals.caller as VerifiedCaller;
      const docId = String(req.params.id ?? '');
      const validation = retryPagesSchema.safeParse(req.body ?? {});
      if (!validation.success) {
        res.status(400).json({ error: 'Invalid page retry request payload.' });
        return;
      }

      const bucket = ownerStore.get(caller.bucketKey);
      const stored = bucket?.docs.get(docId);
      if (!stored || !bucket) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      const pdfBuffer = await resolveOwnerPdfBuffer(caller, bucket, docId);
      if (!pdfBuffer) {
        res.status(409).json({
          error:
            'The original PDF bytes are no longer held in memory. Please replace or re-upload this document to retry OCR.',
        });
        return;
      }

      const parseSlot = acquireParseSlot(caller.bucketKey);
      if (!parseSlot.ok) {
        res.setHeader('Retry-After', '5');
        res.status(503).json({ error: parseSlot.message });
        return;
      }

      try {
        const result = await retryFailedPdfPages({
          pdfBuffer,
          existingParsed: stored.parsed,
          pageNumbers: validation.data.pageNumbers,
          ocrCache: bucket.ocrCache,
        });
        trimOcrCache(bucket);

        const updatedRecord = buildDocumentRecord(
          stored.record.id,
          stored.record.filename,
          stored.record.sizeBytes,
          result.parsed,
          {
            uploadedAt: stored.record.uploadedAt,
            hasPrivatePdf: stored.record.hasPrivatePdf,
          }
        );
        stored.parsed = result.parsed;
        stored.record = updatedRecord;
        stored.lastAccessedAt = Date.now();
        clearDocCaches(bucket, docId);
        bucket.lastAccessedAt = Date.now();

        res.json({
          document: updatedRecord,
          retriedPages: result.retriedPages,
          failedPages: result.failedPages,
        });
      } catch (err) {
        console.error(
          '[Festora Retry] Failed retrying pages:',
          err instanceof Error ? err.message : 'UNKNOWN_ERROR'
        );
        const mapped = mapPdfError(err);
        res.status(mapped.status).json({ error: mapped.message });
      } finally {
        parseSlot.release();
      }
    }
  );

  // Replace an existing document in-place (strictly owner-scoped)
  app.put(
    '/api/documents/:id/replace',
    requireCaller,
    uploadIpLimiter,
    uploadLimiter,
    validateDocIdParam,
    handlePdfUploadMiddleware,
    async (req: Request, res: Response) => {
      const caller = res.locals.caller as VerifiedCaller;
      const docId = String(req.params.id ?? '');
      const file = req.file;

      if (!file || !file.buffer || file.buffer.length === 0) {
        res.status(400).json({ error: 'Please select a replacement PDF file.' });
        return;
      }

      const bucket = getOrCreateBucket(caller);
      const existsInVault =
        caller.mode === 'user' ? await hasPrivatePdf(caller.uid, docId) : false;
      if (!bucket.docs.has(docId) && !existsInVault) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      const filename = sanitizeFilename(file.originalname || 'rulebook.pdf');
      if (!filename.toLowerCase().endsWith('.pdf')) {
        res.status(400).json({
          error: 'Only PDF files (.pdf) are supported.',
        });
        return;
      }

      const parseSlot = acquireParseSlot(caller.bucketKey);
      if (!parseSlot.ok) {
        res.setHeader('Retry-After', '5');
        res.status(503).json({ error: parseSlot.message });
        return;
      }

      try {
        const startedAt = Date.now();
        const contentHash = hashBufferFast(file.buffer);
        const reused = findReusableParsedByHash(
          bucket,
          contentHash,
          Date.now() - startedAt
        );
        const parsed =
          reused ??
          (await parsePdfBuffer(file.buffer, {
            ocrCache: bucket.ocrCache,
          }));
        if (!reused) {
          trimOcrCache(bucket);
        }
        let persistedInVault = false;
        if (caller.mode === 'user') {
          await savePrivatePdf(caller.uid, docId, file.buffer);
          persistedInVault = true;
        }

        const record = buildDocumentRecord(docId, filename, file.size, parsed, {
          hasPrivatePdf: persistedInVault,
        });

        const previewBuffer =
          file.buffer.byteLength <= MAX_PREVIEW_BUFFER_BYTES ? file.buffer : undefined;

        bucket.docs.set(docId, {
          record,
          parsed,
          contentHash,
          pdfBuffer: previewBuffer,
          previewCache: new Map(),
          lastAccessedAt: Date.now(),
        });
        clearDocCaches(bucket, docId);
        enforcePreviewMemoryBudget(bucket);

        res.json({ document: record });
      } catch (err) {
        console.error(
          '[Festora Replace] Processing failed:',
          err instanceof Error ? err.message : 'UNKNOWN_ERROR'
        );
        const mapped = mapPdfError(err);
        res.status(mapped.status).json({ error: mapped.message });
      } finally {
        parseSlot.release();
      }
    }
  );

  // List active in-memory documents for the caller (guest library or warm user cache)
  app.get('/api/documents', requireCaller, (req: Request, res: Response) => {
    const caller = res.locals.caller as VerifiedCaller;
    const bucket = ownerStore.get(caller.bucketKey);
    if (!bucket) {
      res.json({ documents: [] });
      return;
    }
    bucket.lastAccessedAt = Date.now();
    const documents = Array.from(bucket.docs.values())
      .map((entry) => entry.record)
      .sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());

    res.json({ documents });
  });

  // Get exact page text for citation inspection (re-hydrates from owner's private vault if needed)
  app.get(
    '/api/documents/:id/pages/:pageNumber',
    requireCaller,
    validateDocIdParam,
    async (req: Request, res: Response) => {
      const caller = res.locals.caller as VerifiedCaller;
      const docId = String(req.params.id ?? '');
      const pageNumber = Number.parseInt(String(req.params.pageNumber ?? ''), 10);

      let bucket = ownerStore.get(caller.bucketKey);
      let stored = bucket?.docs.get(docId);

      // Authenticated user cross-login / restart recovery strictly from owner's private vault
      if (!stored && caller.mode === 'user') {
        const diskBuf = await readPrivatePdf(caller.uid, docId);
        if (diskBuf) {
          try {
            bucket = getOrCreateBucket(caller);
            const parsed = await parsePdfBuffer(diskBuf, { ocrCache: bucket.ocrCache });
            const record = buildDocumentRecord(docId, 'saved-rulebook.pdf', diskBuf.byteLength, parsed, {
              hasPrivatePdf: true,
            });
            stored = {
              record,
              parsed,
              pdfBuffer: diskBuf,
              previewCache: new Map(),
              lastAccessedAt: Date.now(),
            };
            bucket.docs.set(docId, stored);
            enforcePreviewMemoryBudget(bucket);
          } catch {
            // Fall through to 404
          }
        }
      }

      if (!stored) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > stored.parsed.totalPages) {
        res.status(400).json({ error: 'Requested page number is out of range.' });
        return;
      }

      stored.lastAccessedAt = Date.now();
      const page = stored.parsed.pages[pageNumber - 1];
      const hasPreview =
        Boolean(stored.pdfBuffer) ||
        (caller.mode === 'user' ? await hasPrivatePdf(caller.uid, docId) : false);

      const payload: DocumentPageContent = {
        documentId: stored.record.id,
        filename: stored.record.filename,
        totalPages: stored.parsed.totalPages,
        pageNumber: page.pageNumber,
        text: page.text,
        detectedSections: page.detectedSections,
        hasImages: page.hasImages,
        needsOcr: page.needsOcr,
        extractionMethod: page.extractionMethod,
        ocrUsed: page.ocrUsed,
        ...(typeof page.ocrConfidence === 'number' ? { ocrConfidence: page.ocrConfidence } : {}),
        ...(page.lowOcrConfidence ? { lowOcrConfidence: true } : {}),
        ...(page.nativeText ? { nativeText: page.nativeText } : {}),
        ...(page.ocrText ? { ocrText: page.ocrText } : {}),
        ...(page.ocrPreprocessing.length > 0 ? { ocrPreprocessing: page.ocrPreprocessing } : {}),
        ...(page.detectedRotation ? { detectedRotation: page.detectedRotation } : {}),
        ...(page.deskewAngle ? { deskewAngle: page.deskewAngle } : {}),
        ...(page.tables.length > 0 ? { tables: page.tables } : {}),
        ...(page.conflicts.length > 0 ? { conflicts: page.conflicts, hasConflicts: true } : {}),
        ...(page.lowConfidenceWordCount > 0
          ? { lowConfidenceWordCount: page.lowConfidenceWordCount }
          : {}),
        ...(page.totalOcrWordCount > 0 ? { totalOcrWordCount: page.totalOcrWordCount } : {}),
        hasPreviewImage: hasPreview,
      };

      res.json(payload);
    }
  );

  // Render original PDF page image strictly for the verified owner (never public)
  app.get(
    '/api/documents/:id/pages/:pageNumber/image',
    requireCaller,
    downloadIpLimiter,
    downloadLimiter,
    validateDocIdParam,
    async (req: Request, res: Response) => {
      const caller = res.locals.caller as VerifiedCaller;
      const docId = String(req.params.id ?? '');
      const pageNumber = Number.parseInt(String(req.params.pageNumber ?? ''), 10);

      if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 2000) {
        res.status(400).json({ error: 'Requested page number is out of range.' });
        return;
      }

      const bucket = ownerStore.get(caller.bucketKey);
      const stored = bucket?.docs.get(docId);

      if (stored) {
        const cached = stored.previewCache.get(pageNumber);
        if (cached) {
          stored.lastAccessedAt = Date.now();
          res.setHeader('Content-Type', 'image/jpeg');
          res.setHeader('Cache-Control', 'no-store');
          res.send(cached);
          return;
        }
      }

      const pdfBuffer = await resolveOwnerPdfBuffer(caller, bucket, docId);
      if (!pdfBuffer) {
        res.status(404).json({
          error: 'Original page preview is not available.',
        });
        return;
      }

      let pdf;
      try {
        const copy = new Uint8Array(pdfBuffer.byteLength);
        copy.set(pdfBuffer);
        pdf = await getDocumentProxy(copy, { isEvalSupported: false, verbosity: 0 } as Record<
          string,
          unknown
        >);
        const totalPages = Number(pdf.numPages) || 0;
        if (pageNumber > totalPages) {
          res.status(400).json({ error: 'Requested page number is out of range.' });
          return;
        }
        const jpeg = await renderPdfPagePreviewJpeg(pdf, pageNumber, 1200);
        if (stored) {
          if (stored.previewCache.size >= 10) {
            const oldestKey = stored.previewCache.keys().next().value;
            if (typeof oldestKey === 'number') {
              stored.previewCache.delete(oldestKey);
            }
          }
          stored.previewCache.set(pageNumber, jpeg);
          stored.lastAccessedAt = Date.now();
          if (bucket) enforcePreviewMemoryBudget(bucket);
        }
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'no-store');
        res.send(jpeg);
      } catch {
        console.error('[Festora Preview] Failed rendering page preview.');
        res.status(500).json({ error: 'Could not render original PDF page preview.' });
      } finally {
        try {
          const destroyable = pdf as unknown as {
            loadingTask?: { destroy?: () => Promise<void> | void };
            destroy?: () => Promise<void> | void;
          };
          if (typeof destroyable?.loadingTask?.destroy === 'function') {
            await destroyable.loadingTask.destroy();
          } else if (typeof destroyable?.destroy === 'function') {
            await destroyable.destroy();
          }
        } catch {
          // Ignore cleanup errors
        }
      }
    }
  );

  // Delete document from caller's session memory AND (for authenticated users) private vault
  app.delete(
    '/api/documents/:id',
    requireCaller,
    validateDocIdParam,
    async (req: Request, res: Response) => {
      const caller = res.locals.caller as VerifiedCaller;
      const docId = String(req.params.id ?? '');
      const bucket = ownerStore.get(caller.bucketKey);

      let deletedSomething = false;
      if (bucket && bucket.docs.has(docId)) {
        bucket.docs.delete(docId);
        clearDocCaches(bucket, docId);
        bucket.lastAccessedAt = Date.now();
        deletedSomething = true;
      } else if (bucket) {
        clearDocCaches(bucket, docId);
      }

      if (caller.mode === 'user') {
        const hadFile = await hasPrivatePdf(caller.uid, docId);
        if (hadFile) {
          await deletePrivatePdf(caller.uid, docId);
          deletedSomething = true;
        }
      }

      if (!deletedSomething && caller.mode === 'guest') {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      res.json({ deleted: true, id: docId });
    }
  );

  // Hydrate an authenticated user's saved document into server memory for instant subsequent operations
  app.get(
    '/api/documents/:id/pages-export',
    requireCaller,
    validateDocIdParam,
    (req: Request, res: Response) => {
      const caller = res.locals.caller as VerifiedCaller;
      if (caller.mode !== 'user') {
        res.status(403).json({ error: 'Sign in with Google to save documents permanently.' });
        return;
      }
      const docId = String(req.params.id ?? '');
      const bucket = ownerStore.get(caller.bucketKey);
      const stored = bucket?.docs.get(docId);
      if (!stored) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      res.json({
        pages: stored.parsed.pages.map((p) => ({
          pageNumber: p.pageNumber,
          text: p.text.slice(0, 120000),
          nativeText: p.nativeText.slice(0, 120000),
          ocrText: p.ocrText.slice(0, 120000),
          preview: p.text
            ? p.text.slice(0, 180).replace(/\|/g, ' ').replace(/\s+/g, ' ').trim()
            : '',
          charCount: p.charCount,
          wordCount: p.wordCount,
          detectedSections: p.detectedSections.slice(0, 12),
          hasImages: p.hasImages,
          needsOcr: p.needsOcr,
          extractionMethod: p.extractionMethod,
          ocrUsed: p.ocrUsed,
          ...(typeof p.ocrConfidence === 'number' ? { ocrConfidence: p.ocrConfidence } : {}),
          lowOcrConfidence: p.lowOcrConfidence,
          hasConflicts: p.hasConflicts,
          tableCount: p.tables.length,
        })),
      });
    }
  );

  // Ask the AI Rulebook Assistant with deterministic evidence verification
  app.post(
    '/api/assistant/ask',
    requireCaller,
    geminiDailyIpLimiter,
    askIpLimiter,
    askLimiter,
    async (req: Request, res: Response) => {
      const caller = res.locals.caller as VerifiedCaller;
      const validation = askSchema.safeParse(req.body);
      if (!validation.success) {
        const firstIssue = validation.error.issues[0]?.message || 'Invalid question payload.';
        res.status(400).json({ error: firstIssue });
        return;
      }

      const { documentId, question, history, fallbackFilename, fallbackPages } = validation.data;
      const bucket = ownerStore.get(caller.bucketKey);
      const stored = bucket?.docs.get(documentId);

      let targetFilename: string;
      let targetPages: ParsedPdfPage[];
      let targetTotalPages: number;

      if (stored) {
        stored.lastAccessedAt = Date.now();
        if (bucket) bucket.lastAccessedAt = Date.now();
        targetFilename = stored.record.filename;
        targetPages = stored.parsed.pages;
        targetTotalPages = stored.parsed.totalPages;
      } else if (caller.mode === 'user' && fallbackPages && fallbackPages.length > 0) {
        // Verified Google user answering from their own Firestore-saved pages after a restart/re-login
        targetFilename = sanitizeFilename(fallbackFilename || 'rulebook.pdf');
        targetPages = fallbackPages.map((fp) => ({
          pageNumber: fp.pageNumber,
          text: fp.text,
          nativeText: fp.text,
          ocrText: '',
          charCount: fp.text.length,
          wordCount: fp.text.trim() ? fp.text.trim().split(/\s+/).length : 0,
          detectedSections: fp.detectedSections,
          hasImages: fp.ocrUsed,
          imageCount: fp.ocrUsed ? 1 : 0,
          imageCoverage: 0,
          needsOcr: false,
          extractionMethod: fp.extractionMethod,
          ocrUsed: fp.ocrUsed,
          ocrConfidence: fp.ocrConfidence,
          lowOcrConfidence: fp.lowOcrConfidence,
          ocrPreprocessing: [],
          detectedRotation: 0,
          deskewAngle: 0,
          tables: [],
          conflicts: [],
          hasConflicts: fp.hasConflicts,
          lowConfidenceWordCount: 0,
          totalOcrWordCount: 0,
        }));
        targetTotalPages = targetPages.length;
      } else {
        res.status(404).json({
          error:
            caller.mode === 'guest'
              ? 'This guest rulebook expired or is no longer in temporary session memory. Please upload the PDF again.'
              : 'This saved rulebook could not be loaded for Q&A. Please refresh or re-open it from My Documents.',
        });
        return;
      }

      const normalizedQuestion = normalizeQuestionKey(question);
      const canUseAnswerCache =
        normalizedQuestion.length >= 6 && !isFollowUpQuestion(question, history.length);
      const answerCacheKey = `${documentId}::${normalizedQuestion}`;

      if (canUseAnswerCache && bucket?.answerCache.has(answerCacheKey)) {
        const cachedEntry = bucket.answerCache.get(answerCacheKey)!;
        // Refresh LRU position inside this strictly owner-isolated bucket
        bucket.answerCache.delete(answerCacheKey);
        bucket.answerCache.set(answerCacheKey, cachedEntry);
        bucket.lastAccessedAt = Date.now();
        res.json({ ...cachedEntry.payload, cached: true });
        return;
      }

      try {
        const rawAnswer = await askRulebookAssistant({
          filename: targetFilename,
          totalPages: targetTotalPages,
          pages: targetPages,
          question,
          history,
        });

        const verification = verifyModelAnswer(
          rawAnswer,
          targetPages,
          documentId,
          targetFilename
        );

        const payload: CachedAssistantAnswer = {
          answer: rawAnswer.answer,
          directFacts: rawAnswer.directFacts,
          interpretation: rawAnswer.interpretation,
          foundInDocument: rawAnswer.foundInDocument,
          ambiguityNote: rawAnswer.ambiguityNote,
          verification,
        };

        if (canUseAnswerCache) {
          const targetBucket = getOrCreateBucket(caller);
          targetBucket.answerCache.set(answerCacheKey, {
            payload,
            cachedAt: Date.now(),
          });
          trimAnswerCache(targetBucket);
        }

        res.json({ ...payload, cached: false });
      } catch (err) {
        sendGeminiError(res, err);
      }
    }
  );

  // Generate grounded summary, smart event info, and 5-8 suggested questions for caller's PDF
  app.post(
    '/api/documents/:id/insights',
    requireCaller,
    geminiDailyIpLimiter,
    insightsIpLimiter,
    insightsLimiter,
    validateDocIdParam,
    async (req: Request, res: Response) => {
      const caller = res.locals.caller as VerifiedCaller;
      const docId = String(req.params.id ?? '');
      const validation = insightsSchema.safeParse(req.body ?? {});
      if (!validation.success) {
        res.status(400).json({ error: 'Invalid document insights request payload.' });
        return;
      }

      const { forceRegenerate, fallbackFilename, fallbackPages } = validation.data;
      const existingBucket = ownerStore.get(caller.bucketKey);

      const cachedInsights = existingBucket?.insightsCache.get(docId);
      if (!forceRegenerate && isValidCachedInsights(cachedInsights, docId)) {
        existingBucket!.lastAccessedAt = Date.now();
        res.json({ insights: cachedInsights, cached: true });
        return;
      }

      let targetFilename: string;
      let targetPages: ParsedPdfPage[];
      let targetTotalPages: number;
      const stored = existingBucket?.docs.get(docId);

      if (stored) {
        stored.lastAccessedAt = Date.now();
        if (existingBucket) existingBucket.lastAccessedAt = Date.now();
        targetFilename = stored.record.filename;
        targetPages = stored.parsed.pages;
        targetTotalPages = stored.parsed.totalPages;
      } else if (caller.mode === 'user' && fallbackPages && fallbackPages.length > 0) {
        targetFilename = sanitizeFilename(fallbackFilename || 'rulebook.pdf');
        targetPages = fallbackPages.map((fp) => ({
          pageNumber: fp.pageNumber,
          text: fp.text,
          nativeText: fp.text,
          ocrText: '',
          charCount: fp.text.length,
          wordCount: fp.text.trim() ? fp.text.trim().split(/\s+/).length : 0,
          detectedSections: fp.detectedSections,
          hasImages: fp.ocrUsed,
          imageCount: fp.ocrUsed ? 1 : 0,
          imageCoverage: 0,
          needsOcr: false,
          extractionMethod: fp.extractionMethod,
          ocrUsed: fp.ocrUsed,
          ocrConfidence: fp.ocrConfidence,
          lowOcrConfidence: fp.lowOcrConfidence,
          ocrPreprocessing: [],
          detectedRotation: 0,
          deskewAngle: 0,
          tables: [],
          conflicts: [],
          hasConflicts: fp.hasConflicts,
          lowConfidenceWordCount: 0,
          totalOcrWordCount: 0,
        }));
        targetTotalPages = targetPages.length;
      } else if (caller.mode === 'user') {
        const diskBuf = await readPrivatePdf(caller.uid, docId);
        if (!diskBuf) {
          res.status(404).json({ error: 'Document not found.' });
          return;
        }
        try {
          const bucket = getOrCreateBucket(caller);
          const parsed = await parsePdfBuffer(diskBuf, { ocrCache: bucket.ocrCache });
          targetFilename = sanitizeFilename(fallbackFilename || 'saved-rulebook.pdf');
          targetPages = parsed.pages;
          targetTotalPages = parsed.totalPages;
          const record = buildDocumentRecord(docId, targetFilename, diskBuf.byteLength, parsed, {
            hasPrivatePdf: true,
          });
          bucket.docs.set(docId, {
            record,
            parsed,
            pdfBuffer: diskBuf.byteLength <= MAX_PREVIEW_BUFFER_BYTES ? diskBuf : undefined,
            previewCache: new Map(),
            lastAccessedAt: Date.now(),
          });
          enforcePreviewMemoryBudget(bucket);
        } catch {
          res.status(422).json({ error: 'Could not read this saved PDF to generate an overview.' });
          return;
        }
      } else {
        res.status(404).json({
          error: 'This guest rulebook expired or is no longer in temporary session memory. Please upload the PDF again.',
        });
        return;
      }

      try {
        const raw = await generateDocumentInsightsRaw({
          filename: targetFilename,
          totalPages: targetTotalPages,
          pages: targetPages,
        });

        const insights = validateAndBuildInsights({
          raw,
          pages: targetPages,
          documentId: docId,
          filename: targetFilename,
          totalPages: targetTotalPages,
          model: getConfiguredModel(),
        });

        const bucket = getOrCreateBucket(caller);
        bucket.insightsCache.set(docId, insights);
        bucket.lastAccessedAt = Date.now();

        res.json({ insights, cached: false });
      } catch (err) {
        sendGeminiError(res, err);
      }
    }
  );

  // Fallback for unknown API routes (always returns JSON, never HTML)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global error handler for Express middleware errors
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    const e = err as { type?: string; status?: number; statusCode?: number };
    const status =
      e?.type === 'entity.too.large'
        ? 413
        : e?.type === 'entity.parse.failed'
          ? 400
          : typeof e?.status === 'number' && e.status >= 400 && e.status < 600
            ? e.status
            : typeof e?.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 600
              ? e.statusCode
              : 500;

    console.error(`[Festora Server Error] ${req.method} status=${status}`);

    if (req.originalUrl.startsWith('/api') || req.path.startsWith('/api')) {
      const errorMessage =
        e?.type === 'entity.parse.failed'
          ? 'Invalid JSON request payload.'
          : e?.type === 'entity.too.large'
            ? 'Request payload exceeds the allowed size limit.'
            : 'An unexpected server error occurred while processing your request.';
      res.status(status).json({ error: errorMessage });
      return;
    }

    next(err);
  });

  const isProduction = process.env.NODE_ENV === 'production';
  const distPath = path.resolve(__dirname, 'dist');

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Festora AI server listening on http://localhost:${PORT}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start Festora AI server:', err instanceof Error ? err.message : 'ERROR');
  process.exit(1);
});
