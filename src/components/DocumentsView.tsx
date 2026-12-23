import { useRef, useState } from 'react';
import {
  Download,
  Eye,
  FileText,
  FolderOpen,
  Loader2,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  downloadPrivateDocumentPdf,
  formatDateTime,
  formatDuration,
  formatFileSize,
  replaceRulebookPdf,
  retryFailedDocumentPages,
  validatePdfFile,
} from '../lib/api';
import type { AuthMode, DocumentInsights, DocumentRecord } from '../types/festora';
import { ConfirmDialog } from './ConfirmDialog';
import { DocumentInsightsCard } from './DocumentInsightsCard';
import { PdfUploadZone } from './PdfUploadZone';
import { Button, DocThumbnail, EmptyState, PageHeader } from './ui';

interface DocumentsViewProps {
  documents: DocumentRecord[];
  activeDocumentId: string | null;
  authMode: AuthMode;
  insightsByDocId: Record<string, DocumentInsights>;
  insightsLoadingByDocId: Record<string, boolean>;
  insightsErrorByDocId: Record<string, string | null>;
  onRequestInsights: (
    doc: DocumentRecord,
    forceRegenerate?: boolean,
    options?: { cacheOnly?: boolean }
  ) => void;
  onUploaded: (doc: DocumentRecord) => void;
  onReplaced: (doc: DocumentRecord) => void;
  onUpdated?: (doc: DocumentRecord) => void;
  onDelete: (documentId: string) => Promise<void>;
  onSelectForChat: (documentId: string) => void;
  onInspectDocument: (doc: DocumentRecord, pageNumber?: number, quote?: string) => void;
}

export function DocumentsView({
  documents,
  activeDocumentId,
  authMode,
  insightsByDocId,
  insightsLoadingByDocId,
  insightsErrorByDocId,
  onRequestInsights,
  onUploaded,
  onReplaced,
  onUpdated,
  onDelete,
  onSelectForChat,
  onInspectDocument,
}: DocumentsViewProps) {
  const [search, setSearch] = useState('');
  const [pendingDelete, setPendingDelete] = useState<DocumentRecord | null>(null);
  const [replacingId, setReplacingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [expandedSummaryId, setExpandedSummaryId] = useState<string | null>(null);
  const [replaceError, setReplaceError] = useState<string | null>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const targetReplaceDocIdRef = useRef<string | null>(null);

  const filtered = documents.filter((doc) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    if (doc.filename.toLowerCase().includes(q)) return true;
    return doc.pages.some((p) =>
      p.detectedSections.some((s) => s.toLowerCase().includes(q))
    );
  });

  const totalPages = documents.reduce((acc, d) => acc + d.totalPages, 0);

  const triggerReplace = (docId: string) => {
    setReplaceError(null);
    targetReplaceDocIdRef.current = docId;
    replaceInputRef.current?.click();
  };

  const handleReplaceFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    const docId = targetReplaceDocIdRef.current;
    e.target.value = '';
    if (!file || !docId) return;

    const validationError = validatePdfFile(file);
    if (validationError) {
      setReplaceError(validationError);
      return;
    }

    setReplacingId(docId);
    setReplaceError(null);
    try {
      const updated = await replaceRulebookPdf(docId, file);
      onReplaced(updated);
    } catch (err) {
      setReplaceError(
        err instanceof Error ? err.message : 'Could not replace the PDF rulebook.'
      );
    } finally {
      setReplacingId(null);
      targetReplaceDocIdRef.current = null;
    }
  };

  const handleRetryFailed = async (doc: DocumentRecord) => {
    if (!doc.failedPages?.length || retryingId) return;
    setRetryingId(doc.id);
    setReplaceError(null);
    try {
      const res = await retryFailedDocumentPages(doc.id, doc.failedPages);
      if (onUpdated) {
        onUpdated(res.document);
      } else {
        onReplaced(res.document);
      }
    } catch (err) {
      setReplaceError(
        err instanceof Error ? err.message : 'Could not retry failed OCR pages.'
      );
    } finally {
      setRetryingId(null);
    }
  };

  const handleDownload = async (doc: DocumentRecord) => {
    if (downloadingId) return;
    setDownloadingId(doc.id);
    setReplaceError(null);
    try {
      await downloadPrivateDocumentPdf(doc.id, doc.filename);
    } catch (err) {
      setReplaceError(
        err instanceof Error ? err.message : 'Could not download this PDF file.'
      );
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 pb-10">
      <PageHeader
        eyebrow="Rulebook Library"
        title="My Documents"
        description="Manage your uploaded event rulebooks, inspect extracted pages, replace outdated editions, or launch the assistant on any PDF."
        action={
          <div className="rounded-xl border border-white/[0.08] bg-[#0F1730]/75 px-3.5 py-2 text-xs text-[#94A3B8] tabular-nums whitespace-nowrap">
            <span className="font-semibold text-[#F8FAFC]">{documents.length}</span>{' '}
            {documents.length === 1 ? 'document' : 'documents'}
            {totalPages > 0 && (
              <>
                <span className="mx-2 text-[#475569]">·</span>
                <span className="font-semibold text-[#F8FAFC]">{totalPages}</span>{' '}
                {totalPages === 1 ? 'page' : 'pages'} indexed
              </>
            )}
          </div>
        }
      />

      {/* Hidden input used for replacing any document row */}
      <input
        ref={replaceInputRef}
        type="file"
        accept=".pdf,application/pdf"
        className="sr-only"
        onChange={handleReplaceFileChange}
        aria-label="Choose replacement PDF"
      />

      <PdfUploadZone
        compact
        onUploaded={onUploaded}
        label="Upload a new PDF rulebook"
      />

      {replaceError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/35 bg-rose-500/12 px-4 py-3 text-sm text-rose-200"
        >
          {replaceError}
        </div>
      )}

      {/* Library section */}
      <section className="glass-surface rounded-2xl p-5 sm:p-6">
        <div className="flex flex-col gap-3 border-b border-white/[0.07] pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-[#F8FAFC]">
              {authMode === 'user' ? 'Private Saved Rulebooks' : 'Temporary Guest Rulebooks'}
            </h2>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              {authMode === 'user'
                ? 'Saved strictly to your Google account with private, access-controlled downloads and zero public links.'
                : 'Temporary in-memory guest files. Sign in with Google to save documents across sessions.'}
            </p>
          </div>

          {documents.length > 0 && (
            <div className="relative w-full sm:w-72">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search filenames or sections…"
                aria-label="Search uploaded rulebooks"
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#070B1A]/90 pl-9 pr-3 text-sm text-[#F8FAFC] placeholder:text-[#64748B] transition-colors focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
          )}
        </div>

        {documents.length === 0 ? (
          <div className="mt-5">
            <EmptyState
              icon={FolderOpen}
              title="Your rulebook library is empty"
              description="Upload one or more college event PDFs above to index their sections and pages for fast, verified Q&A."
            />
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-12 text-center">
            <FileText className="mx-auto h-7 w-7 text-[#64748B]" aria-hidden="true" />
            <p className="mt-2.5 text-sm text-[#94A3B8]">
              No uploaded rulebooks match “{search}”.
            </p>
            <button
              type="button"
              onClick={() => setSearch('')}
              className="mt-2 text-xs font-medium text-[#38BDF8] hover:text-[#7DD3FC]"
            >
              Clear search
            </button>
          </div>
        ) : (
          <div className="mt-5 grid grid-cols-1 gap-4 xl:grid-cols-2">
            {filtered.map((doc) => {
              const isActive = doc.id === activeDocumentId;
              const isReplacing = replacingId === doc.id;
              const isRetrying = retryingId === doc.id;
              const isDownloading = downloadingId === doc.id;
              const failedCount = doc.failedPages?.length ?? 0;
              const topSections = Array.from(
                new Set(doc.pages.flatMap((p) => p.detectedSections))
              ).slice(0, 3);
              const firstPreview = doc.pages.find((p) => p.preview?.trim())?.preview;

              return (
                <article
                  key={doc.id}
                  className={`flex flex-col justify-between gap-4 rounded-2xl border p-4 sm:p-5 transition-[transform,border-color,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-[1.5px] ${
                    isActive
                      ? 'border-[#38BDF8]/40 bg-[#111C3B]/85 shadow-[0_0_30px_-16px_rgba(56,189,248,0.55)] hover:border-[#38BDF8]/60'
                      : 'border-white/[0.08] bg-[#0B1126]/65 hover:border-[#8B5CF6]/42 hover:bg-[#101835]/80 hover:shadow-[0_14px_32px_-16px_rgba(139,92,246,0.45)]'
                  }`}
                >
                  <div className="flex items-start gap-4">
                    <div className="relative">
                      <DocThumbnail doc={doc} active={isActive} size="md" />
                      {isReplacing && (
                        <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-[#070B1A]/75 backdrop-blur-xs">
                          <Loader2 className="h-4 w-4 animate-spin text-[#38BDF8]" />
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <h3 className="truncate text-sm font-semibold text-[#F8FAFC] sm:text-base">
                          {doc.filename}
                        </h3>
                        {isActive && (
                          <span className="text-xs font-medium text-[#38BDF8]">
                            · Active
                          </span>
                        )}
                      </div>

                      <p className="mt-1 text-xs text-[#94A3B8] tabular-nums">
                        {formatFileSize(doc.sizeBytes)} · {doc.totalPages}{' '}
                        {doc.totalPages === 1 ? 'page' : 'pages'} ·{' '}
                        {doc.totalWords.toLocaleString()} words
                      </p>

                      <p className="mt-0.5 text-[11px] text-[#64748B] tabular-nums">
                        Uploaded {formatDateTime(doc.uploadedAt)}
                        {typeof doc.processingTimeMs === 'number' && (
                          <> · Processed in {formatDuration(doc.processingTimeMs)}</>
                        )}
                        {doc.cachedOcrPages && doc.cachedOcrPages.length > 0 && (
                          <> · {doc.cachedOcrPages.length} cached</>
                        )}
                      </p>

                      {topSections.length > 0 && (
                        <p className="mt-2 truncate text-xs text-[#A78BFA]/90">
                          {topSections.join(' · ')}
                        </p>
                      )}

                      {firstPreview && (
                        <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-[#94A3B8]/85">
                          {firstPreview}
                        </p>
                      )}

                      {doc.ocrNotice && (
                        <p
                          className={`mt-2 rounded-lg border px-2.5 py-1.5 text-[11px] leading-relaxed ${
                            (doc.lowConfidencePages && doc.lowConfidencePages.length > 0) ||
                            (doc.ocrSkippedPages && doc.ocrSkippedPages.length > 0) ||
                            (doc.conflictPages && doc.conflictPages.length > 0) ||
                            failedCount > 0
                              ? 'border-amber-400/25 bg-amber-400/[0.07] text-amber-200'
                              : 'border-[#38BDF8]/25 bg-[#38BDF8]/[0.07] text-[#BAE6FD]'
                          }`}
                        >
                          {doc.ocrNotice}
                        </p>
                      )}
                    </div>
                  </div>

                  {expandedSummaryId === doc.id && (
                    <DocumentInsightsCard
                      compact
                      insights={insightsByDocId[doc.id] ?? null}
                      loading={Boolean(insightsLoadingByDocId[doc.id])}
                      error={insightsErrorByDocId[doc.id] ?? null}
                      onRetry={() => onRequestInsights(doc, false)}
                      onGenerate={() => onRequestInsights(doc, false)}
                      onRegenerate={() => onRequestInsights(doc, true)}
                      onAskQuestion={() => onSelectForChat(doc.id)}
                      onInspectPage={(pageNum, quote) =>
                        onInspectDocument(doc, pageNum, quote)
                      }
                    />
                  )}

                  <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-3.5">
                    <Button
                      variant="accent"
                      size="sm"
                      onClick={() => onSelectForChat(doc.id)}
                    >
                      <MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Ask AI</span>
                    </Button>

                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        const next = expandedSummaryId === doc.id ? null : doc.id;
                        setExpandedSummaryId(next);
                        if (next && !insightsByDocId[doc.id] && !insightsLoadingByDocId[doc.id]) {
                          onRequestInsights(doc, false, { cacheOnly: true });
                        }
                      }}
                    >
                      <Sparkles className="h-3.5 w-3.5 text-[#A78BFA]" aria-hidden="true" />
                      <span>{expandedSummaryId === doc.id ? 'Hide Summary' : 'Summary'}</span>
                    </Button>

                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onInspectDocument(doc, 1)}
                    >
                      <Eye className="h-3.5 w-3.5 text-[#94A3B8]" aria-hidden="true" />
                      <span>Inspect Pages</span>
                    </Button>

                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void handleDownload(doc)}
                      disabled={isDownloading}
                      title="Download private PDF"
                    >
                      {isDownloading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#38BDF8]" aria-hidden="true" />
                      ) : (
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>{isDownloading ? 'Saving…' : 'PDF'}</span>
                    </Button>

                    {failedCount > 0 && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void handleRetryFailed(doc)}
                        disabled={isRetrying || isReplacing}
                      >
                        {isRetrying ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#38BDF8]" aria-hidden="true" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                        )}
                        <span>
                          {isRetrying ? 'Retrying…' : `Retry Failed Pages (${failedCount})`}
                        </span>
                      </Button>
                    )}

                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => triggerReplace(doc.id)}
                      disabled={isReplacing || isRetrying}
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{isReplacing ? 'Replacing…' : 'Replace'}</span>
                    </Button>

                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => setPendingDelete(doc)}
                      aria-label={`Remove ${doc.filename}`}
                      className="sm:ml-auto"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Remove</span>
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Remove this rulebook?"
        description={
          pendingDelete
            ? authMode === 'user'
              ? `Permanently delete "${pendingDelete.filename}", its private PDF file, saved pages, and linked chat history from your Google account?`
              : `Remove "${pendingDelete.filename}" from your temporary guest session memory? Any active chat linked to it will also be removed.`
            : ''
        }
        confirmLabel="Remove PDF"
        destructive
        onConfirm={async () => {
          if (pendingDelete) {
            await onDelete(pendingDelete.id);
          }
          setPendingDelete(null);
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
