import type {
  AssistantStructuredPayload,
  DocumentInsights,
  DocumentPageContent,
  DocumentRecord,
  ExtractionMethod,
  UploadJobStatus,
} from '../types/festora';

const SESSION_STORAGE_KEY = 'festora_session_id_v1';

type TokenProvider = () => Promise<string | null>;
let authTokenProvider: TokenProvider | null = null;

export function setApiAuthTokenProvider(provider: TokenProvider | null): void {
  authTokenProvider = provider;
}

function generateSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function getSessionId(): string {
  try {
    const existing = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (existing && /^[a-f0-9-]{16,64}$/i.test(existing)) {
      return existing;
    }
    const created = generateSessionId();
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, created);
    return created;
  } catch {
    return generateSessionId();
  }
}

export function clearGuestSessionId(): void {
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

async function buildAuthHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...extra };
  const idToken = authTokenProvider ? await authTokenProvider() : null;
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  } else {
    headers['x-festora-session'] = getSessionId();
  }
  return headers;
}

function looksLikeHtml(bodyText: string, contentType: string): boolean {
  if (/text\/html/i.test(contentType)) return true;
  const trimmed = bodyText.trimStart().toLowerCase();
  return trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html');
}

export class ApiError extends Error {
  status: number;
  code?: string;
  isDailyQuota?: boolean;
  retryAfterSeconds?: number;

  constructor(
    message: string,
    status: number,
    options?: {
      code?: string;
      isDailyQuota?: boolean;
      retryAfterSeconds?: number;
    }
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = options?.code;
    this.isDailyQuota = options?.isDailyQuota;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

export function normalizeQuestionKey(question: string): string {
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

export function isFollowUpQuestion(question: string, historyLength: number): boolean {
  const normalized = normalizeQuestionKey(question);
  if (!normalized) return true;
  if (historyLength <= 0) return false;
  if (FOLLOW_UP_PHRASES.test(normalized)) return true;
  const wordCount = normalized.split(/\s+/).length;
  if (wordCount <= 8 && CONTEXT_PRONOUN_REF.test(normalized)) return true;
  return false;
}

/**
 * Safely reads a Fetch Response as JSON without throwing cryptic SyntaxErrors
 * when an intermediate proxy or static fallback returns HTML instead of JSON.
 */
async function readJsonResponse<T>(res: Response, fallbackError: string): Promise<T> {
  const contentType = res.headers.get('content-type') || '';
  const rawText = await res.text();

  if (looksLikeHtml(rawText, contentType)) {
    throw new Error(
      'The API returned a web page (HTML) instead of JSON. Please make sure the Festora backend server is running and reload the app.'
    );
  }

  let parsed: unknown = null;
  if (rawText.trim()) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      if (!res.ok) {
        throw new ApiError(`${fallbackError} (HTTP ${res.status})`, res.status);
      }
      throw new Error(
        'Received an unexpected non-JSON response from the server. Please try again or reload the page.'
      );
    }
  }

  if (!res.ok) {
    const errBody = parsed as {
      error?: unknown;
      code?: unknown;
      isDailyQuota?: unknown;
      retryAfterSeconds?: unknown;
    } | null;
    const headerRetryRaw = res.headers.get('retry-after');
    const headerRetrySec =
      headerRetryRaw && /^\d+$/.test(headerRetryRaw.trim())
        ? Number(headerRetryRaw.trim())
        : undefined;
    const retryAfterSeconds =
      typeof errBody?.retryAfterSeconds === 'number' && errBody.retryAfterSeconds > 0
        ? errBody.retryAfterSeconds
        : headerRetrySec;
    const code = typeof errBody?.code === 'string' ? errBody.code : undefined;
    const isDailyQuota = Boolean(errBody?.isDailyQuota);
    const message =
      errBody && typeof errBody.error === 'string' && errBody.error.trim()
        ? errBody.error
        : `${fallbackError} (HTTP ${res.status})`;
    throw new ApiError(message, res.status, {
      code,
      isDailyQuota,
      retryAfterSeconds,
    });
  }

  if (parsed === null || typeof parsed !== 'object') {
    throw new Error('The server returned an empty response. Please try again.');
  }

  return parsed as T;
}

export async function fetchDocuments(): Promise<DocumentRecord[]> {
  const res = await fetch('/api/documents', {
    headers: await buildAuthHeaders({ Accept: 'application/json' }),
  });
  const data = await readJsonResponse<{ documents?: DocumentRecord[] }>(
    res,
    'Could not load your documents.'
  );
  return data.documents ?? [];
}

export async function uploadRulebookPdf(file: File): Promise<DocumentRecord> {
  const formData = new FormData();
  formData.append('file', file);

  const res = await fetch('/api/documents/upload', {
    method: 'POST',
    headers: await buildAuthHeaders({ Accept: 'application/json' }),
    body: formData,
  });

  const data = await readJsonResponse<{ document?: DocumentRecord }>(
    res,
    'Failed to process PDF upload.'
  );
  if (!data.document) {
    throw new Error('Upload completed, but the server did not return document details.');
  }
  return data.document;
}

/**
 * Uploads a PDF using XMLHttpRequest to track real byte-level upload progress (0–100%),
 * then returns the background processing job so the UI can poll live page/OCR progress.
 */
export async function uploadRulebookPdfWithProgress(
  file: File,
  onUploadProgress: (percent: number) => void
): Promise<UploadJobStatus> {
  const headers = await buildAuthHeaders({ Accept: 'application/json' });
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    formData.append('file', file);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/documents/upload?async=true', true);
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }
    xhr.timeout = 120_000;

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        const pct = Math.min(100, Math.max(0, Math.round((evt.loaded / evt.total) * 100)));
        onUploadProgress(pct);
      }
    };

    xhr.onerror = () => {
      reject(
        new Error('Network error while uploading the PDF. Please check your connection and try again.')
      );
    };

    xhr.ontimeout = () => {
      reject(new Error('Uploading the PDF timed out. Please try again with a stable connection.'));
    };

    xhr.onload = () => {
      const contentType = xhr.getResponseHeader('content-type') || '';
      const rawText = xhr.responseText || '';

      if (looksLikeHtml(rawText, contentType)) {
        reject(
          new Error(
            'The PDF upload API returned a web page (HTML) instead of JSON. Please make sure the Festora backend server is running and reload the app.'
          )
        );
        return;
      }

      let parsed: { job?: UploadJobStatus; error?: string } | null = null;
      if (rawText.trim()) {
        try {
          parsed = JSON.parse(rawText) as { job?: UploadJobStatus; error?: string };
        } catch {
          reject(new Error(`Failed to start PDF upload (HTTP ${xhr.status}).`));
          return;
        }
      }

      if (xhr.status < 200 || xhr.status >= 300) {
        reject(
          new Error(
            parsed?.error?.trim() || `Failed to upload PDF rulebook (HTTP ${xhr.status}).`
          )
        );
        return;
      }

      if (!parsed?.job) {
        reject(new Error('Upload started, but the server did not return job progress details.'));
        return;
      }

      onUploadProgress(100);
      resolve(parsed.job);
    };

    xhr.send(formData);
  });
}

export async function pollUploadJob(jobId: string): Promise<UploadJobStatus> {
  const res = await fetch(`/api/documents/jobs/${encodeURIComponent(jobId)}`, {
    headers: await buildAuthHeaders({ Accept: 'application/json' }),
  });
  const data = await readJsonResponse<{ job?: UploadJobStatus }>(
    res,
    'Could not check PDF processing progress.'
  );
  if (!data.job) {
    throw new Error('The server did not return upload job status.');
  }
  return data.job;
}

export async function retryFailedDocumentPages(
  documentId: string,
  pageNumbers?: number[]
): Promise<{ document: DocumentRecord; retriedPages: number[]; failedPages: number[] }> {
  const res = await fetch(
    `/api/documents/${encodeURIComponent(documentId)}/pages/retry`,
    {
      method: 'POST',
      headers: await buildAuthHeaders({
        Accept: 'application/json',
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify(pageNumbers && pageNumbers.length > 0 ? { pageNumbers } : {}),
    }
  );
  return readJsonResponse<{
    document: DocumentRecord;
    retriedPages: number[];
    failedPages: number[];
  }>(res, 'Could not retry failed OCR pages.');
}

export async function exportDocumentPagesForCloud(documentId: string): Promise<
  Array<{
    pageNumber: number;
    text: string;
    nativeText?: string;
    ocrText?: string;
    preview: string;
    charCount: number;
    wordCount: number;
    detectedSections: string[];
    hasImages: boolean;
    needsOcr: boolean;
    extractionMethod: ExtractionMethod;
    ocrUsed: boolean;
    ocrConfidence?: number;
    lowOcrConfidence: boolean;
    hasConflicts: boolean;
    tableCount: number;
  }>
> {
  const res = await fetch(
    `/api/documents/${encodeURIComponent(documentId)}/pages-export`,
    {
      headers: await buildAuthHeaders({ Accept: 'application/json' }),
    }
  );
  const data = await readJsonResponse<{ pages?: Array<Record<string, unknown>> }>(
    res,
    'Could not export document pages for saving.'
  );
  return (data.pages ?? []) as ReturnType<typeof exportDocumentPagesForCloud> extends Promise<infer T> ? T : never;
}

export async function downloadPrivateDocumentPdf(
  documentId: string,
  filename: string
): Promise<void> {
  const res = await fetch(
    `/api/documents/${encodeURIComponent(documentId)}/download`,
    {
      headers: await buildAuthHeaders(),
    }
  );
  if (!res.ok) {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(errBody?.error || 'Could not download this private PDF.');
    }
    throw new Error(`Could not download PDF (HTTP ${res.status}).`);
  }

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename.toLowerCase().endsWith('.pdf') ? filename : `${filename}.pdf`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

export async function replaceRulebookPdf(
  documentId: string,
  file: File
): Promise<DocumentRecord> {
  const formData = new FormData();
  formData.append('file', file);

  const res = await fetch(`/api/documents/${encodeURIComponent(documentId)}/replace`, {
    method: 'PUT',
    headers: await buildAuthHeaders({ Accept: 'application/json' }),
    body: formData,
  });

  const data = await readJsonResponse<{ document?: DocumentRecord }>(
    res,
    'Failed to replace PDF rulebook.'
  );
  if (!data.document) {
    throw new Error('Replacement completed, but the server did not return document details.');
  }
  return data.document;
}

export async function deleteDocument(documentId: string): Promise<void> {
  const res = await fetch(`/api/documents/${encodeURIComponent(documentId)}`, {
    method: 'DELETE',
    headers: await buildAuthHeaders({ Accept: 'application/json' }),
  });
  if (res.status === 404) return;
  await readJsonResponse<{ deleted?: boolean }>(res, 'Could not remove document.');
}

export async function fetchDocumentPage(
  documentId: string,
  pageNumber: number
): Promise<DocumentPageContent> {
  const res = await fetch(
    `/api/documents/${encodeURIComponent(documentId)}/pages/${encodeURIComponent(String(pageNumber))}`,
    {
      headers: await buildAuthHeaders({ Accept: 'application/json' }),
    }
  );
  return readJsonResponse<DocumentPageContent>(res, 'Could not load document page.');
}

export async function fetchDocumentPageImage(
  documentId: string,
  pageNumber: number
): Promise<Blob> {
  const res = await fetch(
    `/api/documents/${encodeURIComponent(documentId)}/pages/${encodeURIComponent(String(pageNumber))}/image`,
    {
      headers: await buildAuthHeaders(),
    }
  );
  if (!res.ok) {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(errBody?.error || 'Could not load original PDF page preview.');
    }
    throw new Error(`Could not load original PDF page preview (HTTP ${res.status}).`);
  }
  return res.blob();
}

async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs: number,
  timeoutMessage: string
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError(timeoutMessage, 504, { code: 'CLIENT_TIMEOUT' });
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function askAssistant(params: {
  documentId: string;
  question: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  fallbackFilename?: string;
  fallbackPages?: Array<{
    pageNumber: number;
    text: string;
    detectedSections?: string[];
    extractionMethod?: ExtractionMethod;
    ocrUsed?: boolean;
    ocrConfidence?: number;
    lowOcrConfidence?: boolean;
    hasConflicts?: boolean;
  }>;
}): Promise<AssistantStructuredPayload> {
  const res = await fetchWithTimeout(
    '/api/assistant/ask',
    {
      method: 'POST',
      headers: await buildAuthHeaders({
        Accept: 'application/json',
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify(params),
    },
    55_000,
    'Answering took too long and timed out. Please try a more specific question or retry in a moment.'
  );
  return readJsonResponse<AssistantStructuredPayload>(
    res,
    'Failed to get an answer from Festora AI.'
  );
}

export async function fetchDocumentInsights(params: {
  documentId: string;
  forceRegenerate?: boolean;
  fallbackFilename?: string;
  fallbackPages?: Array<{
    pageNumber: number;
    text: string;
    detectedSections?: string[];
    extractionMethod?: ExtractionMethod;
    ocrUsed?: boolean;
    ocrConfidence?: number;
    lowOcrConfidence?: boolean;
    hasConflicts?: boolean;
  }>;
}): Promise<DocumentInsights> {
  const { documentId, ...body } = params;
  const res = await fetchWithTimeout(
    `/api/documents/${encodeURIComponent(documentId)}/insights`,
    {
      method: 'POST',
      headers: await buildAuthHeaders({
        Accept: 'application/json',
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify(body),
    },
    65_000,
    'Generating the document overview took too long and timed out. Please try again in a moment.'
  );
  const data = await readJsonResponse<{ insights?: DocumentInsights }>(
    res,
    'Could not generate the document overview.'
  );
  if (!data.insights) {
    throw new Error('The server did not return document insights.');
  }
  return data.insights;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 10 ? 1 : 2)} MB`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function validatePdfFile(file: File): string | null {
  const MAX_BYTES = 20 * 1024 * 1024;
  const isPdfExtension = file.name.toLowerCase().endsWith('.pdf');
  const isPdfMime = file.type === 'application/pdf' || file.type === 'application/x-pdf';

  if (!isPdfExtension && !isPdfMime) {
    return `"${file.name}" is not a PDF file. Please choose a valid .pdf rulebook document.`;
  }
  if (file.size === 0) {
    return `"${file.name}" appears to be empty. Please upload a valid PDF rulebook.`;
  }
  if (file.size > MAX_BYTES) {
    return `"${file.name}" is ${formatFileSize(file.size)}, which exceeds the 20 MB upload limit.`;
  }
  return null;
}

export const QUICK_QUESTIONS: string[] = [
  'What is the registration deadline?',
  'What is the team size for the hackathon?',
  'What is the registration fee?',
  'What are the eligibility requirements?',
  'What happens if a participant arrives late?',
];
