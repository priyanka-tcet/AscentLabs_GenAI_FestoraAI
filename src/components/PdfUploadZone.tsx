import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  FileUp,
  Loader2,
  Lock,
  RotateCcw,
  Upload,
} from 'lucide-react';
import {
  formatDuration,
  formatFileSize,
  pollUploadJob,
  retryFailedDocumentPages,
  uploadRulebookPdfWithProgress,
  validatePdfFile,
} from '../lib/api';
import type { DocumentRecord, ProcessingStage, UploadJobStatus } from '../types/festora';
import { Button } from './ui';

interface PdfUploadZoneProps {
  onUploaded: (doc: DocumentRecord) => void;
  compact?: boolean;
  label?: string;
}

const STAGE_ORDER: ReadonlyArray<{ key: ProcessingStage; label: string }> = [
  { key: 'uploading', label: 'Uploading' },
  { key: 'reading', label: 'Reading PDF' },
  { key: 'extracting', label: 'Extracting Text' },
  { key: 'ocr', label: 'OCR Processing' },
  { key: 'indexing', label: 'Indexing' },
  { key: 'ready', label: 'Ready' },
];

const STAGE_INDEX: Record<ProcessingStage, number> = {
  uploading: 0,
  reading: 1,
  extracting: 2,
  ocr: 3,
  indexing: 4,
  ready: 5,
  error: -1,
};

const POLL_INTERVAL_MS = 350;
const MAX_POLL_DURATION_MS = 4 * 60 * 1000;

function getStageHeading(stage: ProcessingStage | 'idle'): string {
  switch (stage) {
    case 'uploading':
      return 'Uploading PDF rulebook…';
    case 'reading':
      return 'Reading PDF structure…';
    case 'extracting':
      return 'Extracting selectable text…';
    case 'ocr':
      return 'Running parallel local OCR…';
    case 'indexing':
      return 'Indexing pages & checking conflicts…';
    case 'ready':
      return 'Rulebook indexed and ready';
    default:
      return '';
  }
}

export function PdfUploadZone({
  onUploaded,
  compact = false,
  label = 'Upload Rulebook PDF',
}: PdfUploadZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const pollTimerRef = useRef<number | null>(null);
  const resetTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const isBusyRef = useRef(false);

  const [dragging, setDragging] = useState(false);
  const [stage, setStage] = useState<ProcessingStage | 'idle'>('idle');
  const [uploadPercent, setUploadPercent] = useState(0);
  const [job, setJob] = useState<UploadJobStatus | null>(null);
  const [completedDoc, setCompletedDoc] = useState<DocumentRecord | null>(null);
  const [retryingFailed, setRetryingFailed] = useState(false);
  const [activeFileInfo, setActiveFileInfo] = useState<{
    name: string;
    size: number;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const clearTimers = () => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimers();
    };
  }, []);

  const scheduleAutoReset = (doc: DocumentRecord) => {
    if (doc.failedPages && doc.failedPages.length > 0) {
      // Keep the card visible so the user can retry failed pages immediately
      return;
    }
    resetTimerRef.current = window.setTimeout(() => {
      if (!mountedRef.current) return;
      setStage((curr) => (curr === 'ready' ? 'idle' : curr));
    }, doc.ocrNotice ? 8500 : 3800);
  };

  const pollJobUntilDone = (jobId: string, startedAt: number) => {
    const tick = async () => {
      if (!mountedRef.current) return;
      if (Date.now() - startedAt > MAX_POLL_DURATION_MS) {
        setStage('error');
        setErrorMsg(
          'Processing took longer than expected. Please try uploading a smaller PDF or retrying.'
        );
        return;
      }

      try {
        const latest = await pollUploadJob(jobId);
        if (!mountedRef.current) return;
        setJob(latest);

        if (latest.stage === 'ready' && latest.document) {
          isBusyRef.current = false;
          setStage('ready');
          setCompletedDoc(latest.document);
          onUploaded(latest.document);
          scheduleAutoReset(latest.document);
          return;
        }

        if (latest.stage === 'error') {
          isBusyRef.current = false;
          setStage('error');
          setErrorMsg(
            latest.error || 'Could not process this PDF file. Please try again.'
          );
          return;
        }

        setStage(latest.stage);
        const nextDelayMs = Date.now() - startedAt > 5000 ? 550 : POLL_INTERVAL_MS;
        pollTimerRef.current = window.setTimeout(() => {
          void tick();
        }, nextDelayMs);
      } catch (err) {
        if (!mountedRef.current) return;
        isBusyRef.current = false;
        setStage('error');
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Lost connection while checking PDF processing progress.'
        );
      }
    };

    pollTimerRef.current = window.setTimeout(() => {
      void tick();
    }, 120);
  };

  const processFile = async (file: File) => {
    if (isBusyRef.current) return;
    clearTimers();
    setErrorMsg(null);
    setJob(null);
    setCompletedDoc(null);
    setUploadPercent(0);

    const validationError = validatePdfFile(file);
    if (validationError) {
      setStage('error');
      setActiveFileInfo({ name: file.name, size: file.size });
      setErrorMsg(validationError);
      return;
    }

    isBusyRef.current = true;
    setActiveFileInfo({ name: file.name, size: file.size });
    setStage('uploading');

    try {
      const initialJob = await uploadRulebookPdfWithProgress(file, (pct) => {
        if (mountedRef.current) {
          setUploadPercent(pct);
        }
      });
      if (!mountedRef.current) return;
      setUploadPercent(100);
      setJob(initialJob);
      setStage(initialJob.stage);
      pollJobUntilDone(initialJob.jobId, Date.now());
    } catch (err) {
      isBusyRef.current = false;
      if (!mountedRef.current) return;
      setStage('error');
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Could not upload or extract text from this PDF.'
      );
    } finally {
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const handleRetryFailedPages = async () => {
    if (!completedDoc || !completedDoc.failedPages?.length || retryingFailed) return;
    setRetryingFailed(true);
    setErrorMsg(null);
    try {
      const res = await retryFailedDocumentPages(
        completedDoc.id,
        completedDoc.failedPages
      );
      if (!mountedRef.current) return;
      setCompletedDoc(res.document);
      onUploaded(res.document);
      scheduleAutoReset(res.document);
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMsg(
        err instanceof Error ? err.message : 'Could not retry failed pages.'
      );
    } finally {
      if (mountedRef.current) setRetryingFailed(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    if (isBusyRef.current) return;
    const file = e.dataTransfer.files?.[0];
    if (file) void processFile(file);
  };

  const isBusy =
    stage === 'uploading' ||
    stage === 'reading' ||
    stage === 'extracting' ||
    stage === 'ocr' ||
    stage === 'indexing';

  const currentStageIdx = stage === 'idle' ? -1 : STAGE_INDEX[stage];

  // Separate real processing progress percentage from byte upload percentage
  const processingPercent = (() => {
    if (stage === 'ready') return 100;
    if (stage === 'uploading') return 0;
    if (!job || job.totalPages === 0) return stage === 'reading' ? 8 : 12;
    if (stage === 'indexing') return 96;
    const baseRatio = job.completedPages / job.totalPages;
    return Math.min(94, Math.max(8, Math.round(baseRatio * 100)));
  })();

  const hasOcrWarning = Boolean(
    completedDoc &&
      ((completedDoc.lowConfidencePages && completedDoc.lowConfidencePages.length > 0) ||
        (completedDoc.ocrSkippedPages && completedDoc.ocrSkippedPages.length > 0) ||
        (completedDoc.conflictPages && completedDoc.conflictPages.length > 0) ||
        (completedDoc.failedPages && completedDoc.failedPages.length > 0))
  );

  return (
    <div className="w-full">
      <div
        onDragEnter={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!isBusy) setDragging(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!isBusy) setDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragging(false);
        }}
        onDrop={handleDrop}
        className={`group relative flex w-full flex-col items-center justify-center overflow-hidden rounded-2xl border border-dashed text-center transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          compact ? 'px-5 py-7' : 'px-6 py-10 sm:py-12'
        } ${
          dragging
            ? 'animate-drop-pulse scale-[1.008] border-[#22D3EE] bg-[#0F1B3D]/92'
            : stage === 'error'
              ? 'border-rose-400/50 bg-rose-500/[0.06]'
              : stage === 'ready'
                ? 'border-[#34D399]/50 bg-[#34D399]/[0.06]'
                : 'border-white/15 bg-gradient-to-b from-[#0F1730]/75 to-[#090F22]/85 hover:border-[#8B5CF6]/55 hover:from-[#131D3D]/85 hover:to-[#0B1228]/90'
        }`}
      >
        <div
          className={`pointer-events-none absolute -top-20 left-1/2 h-44 w-72 -translate-x-1/2 rounded-full blur-3xl transition-opacity duration-300 ${
            dragging
              ? 'bg-[#22D3EE]/24 opacity-100'
              : stage === 'ready'
                ? 'bg-[#34D399]/20 opacity-100'
                : stage === 'error'
                  ? 'bg-rose-500/15 opacity-100'
                  : 'bg-gradient-to-r from-[#8B5CF6]/15 via-[#3B82F6]/12 to-[#22D3EE]/12 opacity-60 group-hover:opacity-100'
          }`}
          aria-hidden="true"
        />

        <input
          ref={inputRef}
          type="file"
          accept=".pdf,application/pdf"
          className="sr-only"
          aria-label="Choose a PDF rulebook file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void processFile(file);
          }}
          disabled={isBusy}
        />

        <div className="relative z-10 flex w-full flex-col items-center">
          {/* Icon halo */}
          <div
            className={`flex h-14 w-14 items-center justify-center rounded-2xl border transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
              dragging ? 'scale-110 -translate-y-1' : 'group-hover:scale-[1.04]'
            } ${
              stage === 'error'
                ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                : stage === 'ready'
                  ? 'animate-check-pop border-[#34D399]/40 bg-[#34D399]/15 text-[#6EE7B7]'
                  : 'border-[#8B5CF6]/35 bg-gradient-to-br from-[#8B5CF6]/22 via-[#3B82F6]/16 to-[#22D3EE]/16 text-[#DDD6FE] shadow-[0_0_28px_-8px_rgba(139,92,246,0.55)]'
            }`}
          >
            {isBusy ? (
              <Loader2 className="h-6 w-6 animate-spin text-[#38BDF8]" />
            ) : stage === 'ready' ? (
              <CheckCircle2 className="h-6 w-6" />
            ) : stage === 'error' ? (
              <AlertCircle className="h-6 w-6" />
            ) : (
              <FileUp className="h-6 w-6" />
            )}
          </div>

          <h3 className="mt-4 text-base font-semibold tracking-tight text-[#F8FAFC] sm:text-lg">
            {stage !== 'idle' && stage !== 'error'
              ? getStageHeading(stage)
              : dragging
                ? 'Release to upload your PDF'
                : label}
          </h3>

          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#94A3B8] sm:text-sm">
            {isBusy && activeFileInfo ? (
              <>
                {activeFileInfo.name} ·{' '}
                <span className="tabular-nums">{formatFileSize(activeFileInfo.size)}</span>
              </>
            ) : stage === 'ready' && completedDoc ? (
              <>
                {completedDoc.filename} ·{' '}
                <span className="tabular-nums">{formatFileSize(completedDoc.sizeBytes)}</span> ·{' '}
                <span className="tabular-nums">{completedDoc.totalPages}</span>{' '}
                {completedDoc.totalPages === 1 ? 'page' : 'pages'} indexed
                {typeof completedDoc.processingTimeMs === 'number' && (
                  <>
                    {' '}
                    in{' '}
                    <span className="font-medium text-[#6EE7B7] tabular-nums">
                      {formatDuration(completedDoc.processingTimeMs)}
                    </span>
                  </>
                )}
              </>
            ) : (
              'Drag and drop an official event or festival PDF here, or browse from your device.'
            )}
          </p>

          {/* Dual progress bars (Upload bytes + Page/OCR Processing) + 6-stage pipeline */}
          {(isBusy || stage === 'ready') && (
            <div className="mt-5 w-full max-w-lg space-y-3 rounded-xl border border-white/[0.08] bg-[#070B1A]/55 p-3.5 text-left">
              {/* Bar 1: Upload progress */}
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px] font-medium">
                  <span className="text-[#CBD5E1]">Upload</span>
                  <span className="tabular-nums text-[#C4B5FD]">{uploadPercent}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className={`relative h-full rounded-full transition-all duration-200 ${
                      uploadPercent >= 100 ? 'bg-[#34D399]' : 'bg-[#8B5CF6]'
                    }`}
                    style={{ width: `${uploadPercent}%` }}
                  >
                    {stage === 'uploading' && (
                      <div
                        className="animate-shimmer absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/40 to-transparent"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                </div>
              </div>

              {/* Bar 2: Processing progress */}
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px] font-medium">
                  <span className="text-[#CBD5E1]">
                    Processing
                    {job && job.totalPages > 0 && (
                      <span className="ml-1.5 text-[#94A3B8] tabular-nums">
                        ({job.completedPages}/{job.totalPages} done · {job.remainingPages} left)
                      </span>
                    )}
                  </span>
                  <span className="tabular-nums text-[#7DD3FC]">{processingPercent}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className={`relative h-full rounded-full transition-all duration-300 ${
                      stage === 'ready' ? 'bg-[#34D399]' : 'brand-gradient-bg'
                    }`}
                    style={{ width: `${processingPercent}%` }}
                  >
                    {isBusy && stage !== 'uploading' && (
                      <div
                        className="animate-shimmer absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/40 to-transparent"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                </div>
              </div>

              {/* 6-stage pipeline indicator */}
              <div className="grid grid-cols-3 gap-x-2 gap-y-1 pt-0.5 text-[10px] font-medium sm:grid-cols-6">
                {STAGE_ORDER.map((item, idx) => {
                  const isDone = stage === 'ready' || currentStageIdx > idx;
                  const isCurrent = stage !== 'ready' && currentStageIdx === idx;
                  return (
                    <span
                      key={item.key}
                      className={`truncate transition-colors ${
                        isDone
                          ? 'text-[#6EE7B7]'
                          : isCurrent
                            ? 'text-[#38BDF8]'
                            : 'text-[#64748B]'
                      }`}
                    >
                      {isDone ? '✓ ' : isCurrent ? '• ' : ''}
                      {item.label}
                    </span>
                  );
                })}
              </div>

              {/* Live OCR / cache / decorative stats */}
              {job && (job.ocrTotalPages > 0 || job.cachedOcrPages > 0 || job.skippedOcrPages > 0) && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/[0.06] pt-2 text-[11px] text-[#94A3B8] tabular-nums">
                  {job.ocrTotalPages > 0 && (
                    <span>
                      OCR: <strong className="text-[#E2E8F0]">{job.ocrCompletedPages}/{job.ocrTotalPages}</strong> pages
                    </span>
                  )}
                  {job.cachedOcrPages > 0 && (
                    <span className="text-[#7DD3FC]">
                      {job.cachedOcrPages} cached
                    </span>
                  )}
                  {job.skippedOcrPages > 0 && (
                    <span className="text-[#A78BFA]">
                      {job.skippedOcrPages} blank/decorative skipped
                    </span>
                  )}
                  {job.elapsedMs > 0 && (
                    <span className="ml-auto text-[#64748B]">
                      {formatDuration(job.elapsedMs)}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {stage === 'ready' && completedDoc?.ocrNotice && (
            <p
              role="status"
              className={`mt-4 max-w-lg rounded-xl border px-4 py-2.5 text-xs leading-relaxed ${
                hasOcrWarning
                  ? 'border-amber-400/30 bg-amber-400/[0.08] text-amber-200'
                  : 'border-[#38BDF8]/30 bg-[#38BDF8]/[0.08] text-[#BAE6FD]'
              }`}
            >
              {completedDoc.ocrNotice}
            </p>
          )}

          {stage === 'ready' && completedDoc?.failedPages && completedDoc.failedPages.length > 0 && (
            <div className="mt-3 flex items-center justify-center">
              <Button
                variant="secondary"
                size="sm"
                onClick={handleRetryFailedPages}
                disabled={retryingFailed}
              >
                {retryingFailed ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#38BDF8]" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5 text-amber-300" />
                )}
                <span>
                  {retryingFailed
                    ? 'Retrying failed pages…'
                    : `Retry failed pages (${completedDoc.failedPages.length})`}
                </span>
              </Button>
            </div>
          )}

          {errorMsg && (
            <p
              role="alert"
              className="mt-4 max-w-lg rounded-xl border border-rose-500/35 bg-rose-500/12 px-4 py-2.5 text-xs leading-relaxed text-rose-200"
            >
              {errorMsg}
            </p>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <Button
              variant="primary"
              size="md"
              disabled={isBusy}
              onClick={() => inputRef.current?.click()}
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>{isBusy ? 'Processing PDF…' : 'Browse PDF Files'}</span>
            </Button>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[11px] text-[#64748B]">
            <span className="inline-flex items-center gap-1.5">
              <FileText className="h-3 w-3 text-[#A78BFA]" aria-hidden="true" />
              <span>PDF format only · Max 20 MB</span>
            </span>
            <span aria-hidden="true" className="hidden sm:inline">
              ·
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Lock className="h-3 w-3 text-[#38BDF8]" aria-hidden="true" />
              <span>Private session memory</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
