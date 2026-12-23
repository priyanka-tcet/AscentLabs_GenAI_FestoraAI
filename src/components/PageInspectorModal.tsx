import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FileImage,
  FileText,
  Info,
  Loader2,
  ScanText,
  Table2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { fetchDocumentPage, fetchDocumentPageImage } from '../lib/api';
import {
  buildDocumentPageFromCloudPayload,
  type ExportedPagePayload,
} from '../lib/cloudStore';
import type { DocumentPageContent } from '../types/festora';

interface PageInspectorModalProps {
  open: boolean;
  documentId: string | null;
  filename: string;
  initialPage: number;
  totalPages: number;
  highlightQuote?: string;
  fallbackExcerpt?: string;
  onLoadCloudPages?: (documentId: string) => Promise<ExportedPagePayload[]>;
  onClose: () => void;
}

type InspectorLayout = 'compare' | 'extracted' | 'original';
type TextSourceTab = 'combined' | 'native' | 'ocr' | 'tables';

function buildNormalizedMap(input: string): { norm: string; indexMap: number[] } {
  let norm = '';
  const indexMap: number[] = [];
  let prevSpace = true;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (/[a-zA-Z0-9]/.test(ch)) {
      norm += ch.toLowerCase();
      indexMap.push(i);
      prevSpace = false;
    } else if (!prevSpace) {
      norm += ' ';
      indexMap.push(i);
      prevSpace = true;
    }
  }

  while (norm.endsWith(' ')) {
    norm = norm.slice(0, -1);
    indexMap.pop();
  }

  return { norm, indexMap };
}

function findNormalizedRange(
  text: string,
  target: string
): { start: number; end: number; mode: 'exact' | 'normalized' | 'segment' } | null {
  const cleaned = target.trim().replace(/^["“']|["”']$/g, '').trim();
  if (!cleaned || cleaned.length < 4) return null;

  // 1. Direct case-insensitive substring match
  const lowerText = text.toLowerCase();
  const lowerTarget = cleaned.toLowerCase();
  const directIdx = lowerText.indexOf(lowerTarget);
  if (directIdx !== -1) {
    return { start: directIdx, end: directIdx + cleaned.length, mode: 'exact' };
  }

  // 2. Whitespace/punctuation/line-break normalized match mapped back to raw indices
  const { norm: normText, indexMap } = buildNormalizedMap(text);
  const { norm: normTarget } = buildNormalizedMap(cleaned);
  if (normTarget.length >= 6) {
    const idx = normText.indexOf(normTarget);
    if (idx !== -1 && idx + normTarget.length - 1 < indexMap.length) {
      const start = indexMap[idx];
      const end = Math.min(text.length, indexMap[idx + normTarget.length - 1] + 1);
      return { start, end, mode: 'normalized' };
    }
  }

  // 3. Ellipsis or multiline segments
  const segments = cleaned
    .split(/\.{3}|…|\n/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 10);

  for (const seg of segments) {
    const segDirect = lowerText.indexOf(seg.toLowerCase());
    if (segDirect !== -1) {
      return { start: segDirect, end: segDirect + seg.length, mode: 'segment' };
    }
    const { norm: normSeg } = buildNormalizedMap(seg);
    if (normSeg.length >= 8) {
      const sIdx = normText.indexOf(normSeg);
      if (sIdx !== -1 && sIdx + normSeg.length - 1 < indexMap.length) {
        return {
          start: indexMap[sIdx],
          end: Math.min(text.length, indexMap[sIdx + normSeg.length - 1] + 1),
          mode: 'segment',
        };
      }
    }
  }

  // 4. Sliding 5-word anchor fallback for slight OCR drift
  const words = normTarget.split(' ').filter((w) => w.length >= 2);
  if (words.length >= 5) {
    for (const size of [6, 5, 4]) {
      if (words.length < size) continue;
      for (let i = 0; i <= words.length - size; i++) {
        const phrase = words.slice(i, i + size).join(' ');
        if (phrase.length < 14) continue;
        const pIdx = normText.indexOf(phrase);
        if (pIdx !== -1 && pIdx + phrase.length - 1 < indexMap.length) {
          return {
            start: indexMap[pIdx],
            end: Math.min(text.length, indexMap[pIdx + phrase.length - 1] + 1),
            mode: 'segment',
          };
        }
      }
    }
  }

  return null;
}

function cellMatchesQuote(cell: string, quote?: string, fallbackExcerpt?: string): boolean {
  const cleanCell = buildNormalizedMap(cell).norm;
  if (cleanCell.length < 3) return false;
  const qNorm = quote ? buildNormalizedMap(quote).norm : '';
  const fNorm = fallbackExcerpt ? buildNormalizedMap(fallbackExcerpt).norm : '';
  return (qNorm && qNorm.includes(cleanCell)) || (fNorm && fNorm.includes(cleanCell)) ? true : false;
}

/**
 * Safely splits page text into plain and highlighted segments using React nodes
 * without ever injecting raw HTML, returning whether a match was found.
 */
function renderHighlightedText(
  text: string,
  quote: string | undefined,
  fallbackExcerpt: string | undefined,
  markRef: React.RefObject<HTMLElement | null>
): { node: React.ReactNode; matched: boolean } {
  const candidates = [quote, fallbackExcerpt].filter(
    (s): s is string => typeof s === 'string' && s.trim().length >= 4
  );

  for (const cand of candidates) {
    const range = findNormalizedRange(text, cand);
    if (range) {
      const highlightClass =
        range.mode === 'exact'
          ? 'rounded bg-[#34D399]/28 px-1 py-0.5 text-[#F8FAFC] ring-1 ring-[#34D399]/60 shadow-[0_0_18px_-6px_rgba(52,211,153,0.75)]'
          : 'rounded bg-[#38BDF8]/26 px-1 py-0.5 text-[#F8FAFC] ring-1 ring-[#38BDF8]/55 shadow-[0_0_18px_-6px_rgba(56,189,248,0.75)]';
      return {
        matched: true,
        node: (
          <>
            <span>{text.slice(0, range.start)}</span>
            <mark ref={markRef} className={highlightClass}>
              {text.slice(range.start, range.end)}
            </mark>
            <span>{text.slice(range.end)}</span>
          </>
        ),
      };
    }
  }

  return { matched: false, node: <span>{text}</span> };
}

export function PageInspectorModal({
  open,
  documentId,
  filename,
  initialPage,
  totalPages,
  highlightQuote,
  fallbackExcerpt,
  onLoadCloudPages,
  onClose,
}: PageInspectorModalProps) {
  const [pageNumber, setPageNumber] = useState(initialPage);
  const [pageData, setPageData] = useState<DocumentPageContent | null>(null);
  const [restoredFromCloud, setRestoredFromCloud] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [layoutMode, setLayoutMode] = useState<InspectorLayout>('compare');
  const [userChoseLayout, setUserChoseLayout] = useState(false);
  const [textView, setTextView] = useState<TextSourceTab>('combined');

  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<1 | 1.5 | 2>(1);
  const highlightMarkRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) {
      setPageNumber(Math.min(Math.max(initialPage, 1), Math.max(totalPages, 1)));
      setTextView('combined');
      setUserChoseLayout(false);
      setZoom(1);
    }
  }, [open, initialPage, totalPages]);

  // Fetch extracted text + metadata (with Firestore fallback strictly for signed-in users)
  useEffect(() => {
    if (!open || !documentId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setRestoredFromCloud(false);

    void (async () => {
      try {
        const data = await fetchDocumentPage(documentId, pageNumber);
        if (cancelled) return;
        setPageData(data);
        setRestoredFromCloud(false);
        setTextView('combined');
        if (!userChoseLayout) {
          const shouldCompare = Boolean(
            data.hasPreviewImage &&
              (data.ocrUsed || data.hasConflicts || data.lowOcrConfidence)
          );
          setLayoutMode(
            shouldCompare ? 'compare' : data.hasPreviewImage ? 'compare' : 'extracted'
          );
        }
      } catch (err) {
        if (cancelled) return;
        if (onLoadCloudPages) {
          try {
            const cloudPages = await onLoadCloudPages(documentId);
            if (cancelled) return;
            const match = cloudPages.find((p) => p.pageNumber === pageNumber);
            if (match) {
              const fallbackData = buildDocumentPageFromCloudPayload({
                documentId,
                filename,
                totalPages,
                page: match,
              });
              setPageData(fallbackData);
              setRestoredFromCloud(true);
              setTextView('combined');
              setImageUrl(null);
              setImageError(null);
              if (!userChoseLayout) {
                setLayoutMode('extracted');
              }
              return;
            }
          } catch {
            // Fall through to show clear error message below
          }
        }
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load this page.');
          setPageData(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, documentId, filename, totalPages, pageNumber, userChoseLayout, onLoadCloudPages]);

  // Fetch original rendered PDF page JPEG only when Compare or Original view is active
  useEffect(() => {
    if (!open || !documentId || layoutMode === 'extracted') return;
    if (pageData && pageData.hasPreviewImage === false) return;

    let cancelled = false;
    let objectUrl: string | null = null;
    setImageLoading(true);
    setImageError(null);

    fetchDocumentPageImage(documentId, pageNumber)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setImageUrl(objectUrl);
      })
      .catch((err) => {
        if (!cancelled) {
          setImageUrl(null);
          setImageError(
            err instanceof Error ? err.message : 'Original page preview unavailable.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setImageLoading(false);
      });

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [open, documentId, pageNumber, layoutMode, pageData?.hasPreviewImage]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft') setPageNumber((p) => Math.max(1, p - 1));
      if (e.key === 'ArrowRight') setPageNumber((p) => Math.min(totalPages, p + 1));
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, totalPages, onClose]);

  const hasMixedSources = Boolean(
    pageData?.extractionMethod === 'mixed' &&
      pageData.nativeText?.trim() &&
      pageData.ocrText?.trim()
  );
  const tables = pageData?.tables ?? [];
  const hasTables = tables.length > 0;
  const conflicts = pageData?.conflicts ?? [];

  const displayedText = useMemo(() => {
    if (!pageData) return '';
    if (hasMixedSources) {
      if (textView === 'native') return pageData.nativeText ?? '';
      if (textView === 'ocr') return pageData.ocrText ?? '';
    }
    return pageData.text ?? '';
  }, [pageData, hasMixedSources, textView]);

  const hasCitationTarget = Boolean(
    pageNumber === initialPage && (highlightQuote?.trim() || fallbackExcerpt?.trim())
  );

  const highlightResult = useMemo(() => {
    if (!displayedText) return { node: null, matched: false };
    if (!hasCitationTarget) return { node: <span>{displayedText}</span>, matched: false };
    return renderHighlightedText(displayedText, highlightQuote, fallbackExcerpt, highlightMarkRef);
  }, [displayedText, hasCitationTarget, highlightQuote, fallbackExcerpt]);

  // Smoothly scroll the highlighted passage into view once rendered
  useEffect(() => {
    if (!open || loading || !highlightResult.matched) return;
    const timer = window.setTimeout(() => {
      highlightMarkRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [open, loading, pageNumber, textView, layoutMode, highlightResult.matched]);

  if (!open) return null;

  const isWide = layoutMode === 'compare';
  const showSourceTabs = hasMixedSources || hasTables;

  const confidenceTone = pageData?.lowOcrConfidence
    ? (pageData.ocrConfidence ?? 0) < 40
      ? 'text-rose-300 bg-rose-500/20'
      : 'text-amber-300 bg-amber-400/20'
    : 'text-[#6EE7B7] bg-[#34D399]/20';

  const confidenceBarColor = pageData?.lowOcrConfidence
    ? (pageData.ocrConfidence ?? 0) < 40
      ? 'bg-rose-400'
      : 'bg-amber-400'
    : 'bg-[#34D399]';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="page-inspector-title"
    >
      <div
        className="animate-backdrop-in absolute inset-0 bg-[#030510]/82 backdrop-blur-md"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        className={`glass-surface-strong animate-scale-in relative z-10 flex max-h-[92vh] w-full flex-col overflow-hidden rounded-2xl shadow-2xl transition-[max-width] duration-200 ${
          isWide ? 'max-w-6xl' : 'max-w-3xl'
        }`}
      >
        {/* Top gradient hairline */}
        <div
          className="h-[1.5px] w-full bg-gradient-to-r from-[#8B5CF6] via-[#3B82F6] to-[#22D3EE]"
          aria-hidden="true"
        />

        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0F1730]/75 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#38BDF8]/30 bg-[#38BDF8]/12 text-[#7DD3FC]">
              <FileText className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="page-inspector-title"
                className="truncate text-sm font-semibold text-[#F8FAFC] sm:text-base"
              >
                {filename}
              </h2>
              <p className="text-xs text-[#94A3B8] tabular-nums">
                Source page {pageNumber} of {totalPages}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Compare / Extracted / Original PDF view switcher */}
            <div
              className="flex items-center gap-0.5 rounded-xl border border-white/12 bg-[#070B1A] p-0.5"
              role="tablist"
              aria-label="Page inspector layout"
            >
              {(
                [
                  { id: 'compare', label: 'Compare', icon: Columns2 },
                  { id: 'extracted', label: 'Extracted', icon: FileText },
                  { id: 'original', label: 'Original', icon: FileImage },
                ] as const
              ).map((mode) => {
                const Icon = mode.icon;
                const active = layoutMode === mode.id;
                const disabled = mode.id !== 'extracted' && pageData?.hasPreviewImage === false;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    role="tab"
                    disabled={disabled}
                    aria-selected={active}
                    onClick={() => {
                      setUserChoseLayout(true);
                      setLayoutMode(mode.id);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition-colors disabled:opacity-35 ${
                      active
                        ? 'bg-[#38BDF8]/20 text-[#E0F2FE]'
                        : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">{mode.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1 rounded-xl border border-white/12 bg-[#070B1A] p-0.5">
              <button
                type="button"
                onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
                disabled={pageNumber <= 1}
                aria-label="Previous page"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[#94A3B8] transition-colors hover:bg-white/[0.08] hover:text-[#F8FAFC] disabled:opacity-35 disabled:hover:bg-transparent"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="min-w-[3.2rem] text-center font-mono text-xs font-medium text-[#F8FAFC] tabular-nums">
                {pageNumber} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setPageNumber((p) => Math.min(totalPages, p + 1))}
                disabled={pageNumber >= totalPages}
                aria-label="Next page"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[#94A3B8] transition-colors hover:bg-white/[0.08] hover:text-[#F8FAFC] disabled:opacity-35 disabled:hover:bg-transparent"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close page inspector"
              className="flex h-9 w-9 items-center justify-center rounded-xl text-[#94A3B8] transition-colors hover:bg-white/[0.08] hover:text-[#F8FAFC]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Extraction metadata & confidence bar */}
        {pageData && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.07] bg-[#0B1126]/85 px-4 py-2 sm:px-5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
              {pageData.extractionMethod === 'ocr' ? (
                <span
                  className={`inline-flex items-center gap-1.5 font-medium ${
                    pageData.lowOcrConfidence ? 'text-amber-300' : 'text-[#7DD3FC]'
                  }`}
                >
                  <ScanText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>OCR Extracted</span>
                </span>
              ) : pageData.extractionMethod === 'mixed' ? (
                <span
                  className={`inline-flex items-center gap-1.5 font-medium ${
                    pageData.lowOcrConfidence ? 'text-amber-300' : 'text-[#6EE7B7]'
                  }`}
                >
                  <ScanText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Native text + OCR</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 font-medium text-[#94A3B8]">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-[#A78BFA]" aria-hidden="true" />
                  <span>Selectable PDF text</span>
                </span>
              )}

              {typeof pageData.ocrConfidence === 'number' && (
                <div className="inline-flex items-center gap-2">
                  <div className="h-1.5 w-16 overflow-hidden rounded-full bg-white/10">
                    <div
                      className={`h-full rounded-full ${confidenceBarColor}`}
                      style={{ width: `${Math.max(4, Math.min(100, pageData.ocrConfidence))}%` }}
                    />
                  </div>
                  <span
                    className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums ${confidenceTone}`}
                  >
                    {pageData.ocrConfidence}% reliability
                  </span>
                </div>
              )}

              {pageData.lowConfidenceWordCount && pageData.totalOcrWordCount ? (
                <span className="text-[11px] text-[#94A3B8] tabular-nums">
                  {pageData.lowConfidenceWordCount}/{pageData.totalOcrWordCount} uncertain words
                </span>
              ) : null}

              {pageData.ocrPreprocessing && pageData.ocrPreprocessing.length > 0 && (
                <span className="hidden text-[11px] text-[#64748B] lg:inline">
                  · {pageData.ocrPreprocessing.slice(0, 4).join(', ')}
                </span>
              )}
            </div>

            {showSourceTabs && layoutMode !== 'original' && (
              <div
                className="flex items-center gap-0.5 rounded-lg border border-white/10 bg-[#070B1A] p-0.5"
                role="tablist"
                aria-label="Page text source view"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={textView === 'combined'}
                  onClick={() => setTextView('combined')}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    textView === 'combined'
                      ? 'bg-[#38BDF8]/18 text-[#E0F2FE]'
                      : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                  }`}
                >
                  {hasMixedSources ? 'Combined' : 'Text'}
                </button>
                {hasMixedSources && (
                  <>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={textView === 'native'}
                      onClick={() => setTextView('native')}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        textView === 'native'
                          ? 'bg-[#38BDF8]/18 text-[#E0F2FE]'
                          : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                      }`}
                    >
                      PDF Text
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={textView === 'ocr'}
                      onClick={() => setTextView('ocr')}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        textView === 'ocr'
                          ? 'bg-[#38BDF8]/18 text-[#E0F2FE]'
                          : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                      }`}
                    >
                      OCR Text
                    </button>
                  </>
                )}
                {hasTables && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={textView === 'tables'}
                    onClick={() => setTextView('tables')}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      textView === 'tables'
                        ? 'bg-[#8B5CF6]/25 text-[#EDE9FE]'
                        : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                    }`}
                  >
                    <Table2 className="h-3 w-3" aria-hidden="true" />
                    <span>Tables ({tables.length})</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Cloud-restored page notice after server restart */}
        {restoredFromCloud && pageData && (
          <div
            role="status"
            className="flex items-start gap-2.5 border-b border-[#38BDF8]/20 bg-[#38BDF8]/[0.08] px-4 py-2 text-xs leading-relaxed text-[#BAE6FD] sm:px-5"
          >
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#38BDF8]" aria-hidden="true" />
            <span>
              Restored saved page text, OCR data, and extracted tables from your Google account.
              Original PDF page image preview is unavailable after a server restart.
            </span>
          </div>
        )}

        {/* Conflict alert banner (native PDF text vs OCR mismatch) */}
        {conflicts.length > 0 && (
          <div
            role="alert"
            className="border-b border-rose-400/25 bg-rose-500/[0.09] px-4 py-2.5 text-xs leading-relaxed text-rose-100 sm:px-5"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300" aria-hidden="true" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-semibold text-rose-200">
                  Conflicting values detected between PDF text and OCR ({conflicts.length}) — verify with the original page:
                </p>
                <ul className="space-y-0.5 text-[11.5px] text-rose-100/90">
                  {conflicts.slice(0, 5).map((c, idx) => (
                    <li key={`${c.subject}-${c.type}-${idx}`}>
                      <span className="font-medium text-white">{c.subject}</span> ({c.type}): PDF text says{' '}
                      <span className="font-mono text-[#6EE7B7]">“{c.nativeValue}”</span> vs OCR says{' '}
                      <span className="font-mono text-amber-200">“{c.ocrValue}”</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}

        {/* Conflict flag notice when page was restored from Firestore without conflict details */}
        {pageData?.hasConflicts && conflicts.length === 0 && (
          <div
            role="alert"
            className="flex items-start gap-2.5 border-b border-rose-400/25 bg-rose-500/[0.09] px-4 py-2 text-xs leading-relaxed text-rose-100 sm:px-5"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300" aria-hidden="true" />
            <span>
              This page was flagged for conflicting values between native PDF text and OCR during processing. Compare the PDF Text and OCR Text tabs carefully.
            </span>
          </div>
        )}

        {/* Low OCR confidence warning */}
        {pageData?.lowOcrConfidence && (
          <div
            role="status"
            className="flex items-start gap-2.5 border-b border-amber-400/25 bg-amber-400/[0.08] px-4 py-2.5 text-xs leading-relaxed text-amber-200 sm:px-5"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              Low OCR reliability ({pageData.ocrConfidence ?? 0}%) on this page. Small text, blur,
              or complex backgrounds may cause misread timings or numbers — check the original PDF page before relying on these details.
            </span>
          </div>
        )}

        {/* Highlight reference banner */}
        {hasCitationTarget && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#34D399]/22 bg-[#34D399]/[0.08] px-4 py-2 sm:px-5">
            <p className="min-w-0 flex-1 text-xs leading-relaxed text-[#CBD5E1]">
              <span className="font-semibold text-[#6EE7B7]">Cited excerpt:</span>{' '}
              <span className="font-mono text-[11.5px] text-[#F8FAFC]">
                “{highlightQuote || fallbackExcerpt}”
              </span>
            </p>
            {!loading && pageData && textView !== 'tables' && !highlightResult.matched && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-400/25 bg-amber-400/10 px-2 py-0.5 text-[11px] text-amber-200">
                <Info className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>Exact highlight unavailable — compare with original page</span>
              </span>
            )}
          </div>
        )}

        {/* Detected sections */}
        {pageData && pageData.detectedSections.length > 0 && (
          <div className="border-b border-white/[0.07] bg-[#0B1126]/65 px-4 py-1.5 sm:px-5">
            <p className="truncate text-[11.5px] text-[#94A3B8]">
              Sections on this page:{' '}
              <span className="text-[#C4B5FD]">
                {pageData.detectedSections.join(' · ')}
              </span>
            </p>
          </div>
        )}

        {/* Main content body */}
        <div
          className={`flex-1 overflow-hidden ${
            layoutMode === 'compare'
              ? 'grid grid-cols-1 divide-y divide-white/[0.08] lg:grid-cols-2 lg:divide-x lg:divide-y-0'
              : 'flex flex-col'
          }`}
        >
          {/* Original PDF Page preview pane */}
          {layoutMode !== 'extracted' && (
            <div className="flex min-h-[260px] flex-col overflow-hidden bg-[#050814]">
              <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#0A1024]/80 px-4 py-2 text-[11px] text-[#94A3B8]">
                <span className="inline-flex items-center gap-1.5 font-medium text-[#CBD5E1]">
                  <FileImage className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
                  <span>Original PDF Page {pageNumber}</span>
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={zoom <= 1}
                    onClick={() => setZoom((z) => (z === 2 ? 1.5 : 1))}
                    aria-label="Zoom out original page"
                    className="flex h-6 w-6 items-center justify-center rounded-md text-[#94A3B8] hover:bg-white/10 hover:text-white disabled:opacity-35"
                  >
                    <ZoomOut className="h-3.5 w-3.5" />
                  </button>
                  <span className="min-w-[2.4rem] text-center font-mono tabular-nums text-[#CBD5E1]">
                    {Math.round(zoom * 100)}%
                  </span>
                  <button
                    type="button"
                    disabled={zoom >= 2}
                    onClick={() => setZoom((z) => (z === 1 ? 1.5 : 2))}
                    aria-label="Zoom in original page"
                    className="flex h-6 w-6 items-center justify-center rounded-md text-[#94A3B8] hover:bg-white/10 hover:text-white disabled:opacity-35"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-auto p-3 sm:p-4">
                {imageLoading && (
                  <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2.5 text-[#94A3B8]">
                    <Loader2 className="h-5 w-5 animate-spin text-[#38BDF8]" />
                    <p className="text-xs">Rendering original PDF page…</p>
                  </div>
                )}

                {imageError && !imageLoading && (
                  <div className="rounded-xl border border-white/10 bg-[#0B1126] p-4 text-xs text-[#94A3B8]">
                    {imageError}
                  </div>
                )}

                {imageUrl && !imageLoading && !imageError && (
                  <div className="flex justify-center">
                    <img
                      src={imageUrl}
                      alt={`Original PDF page ${pageNumber} of ${filename}`}
                      className="rounded-lg border border-white/10 bg-white shadow-lg transition-[width] duration-150"
                      style={{ width: zoom === 1 ? '100%' : `${zoom * 100}%`, maxWidth: zoom === 1 ? '100%' : 'none' }}
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Extracted text / tables pane */}
          {layoutMode !== 'original' && (
            <div className="flex min-h-[260px] flex-col overflow-hidden bg-[#070B1A]">
              <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#0A1024]/80 px-4 py-2 text-[11px] text-[#94A3B8]">
                <span className="inline-flex items-center gap-1.5 font-medium text-[#CBD5E1]">
                  {textView === 'tables' ? (
                    <Table2 className="h-3.5 w-3.5 text-[#A78BFA]" aria-hidden="true" />
                  ) : (
                    <FileText className="h-3.5 w-3.5 text-[#A78BFA]" aria-hidden="true" />
                  )}
                  <span>
                    {textView === 'tables'
                      ? `Structured Tables (${tables.length})`
                      : textView === 'native'
                        ? 'Selectable PDF Text'
                        : textView === 'ocr'
                          ? 'OCR-Extracted Text'
                          : 'Extracted Text'}
                  </span>
                </span>
                {pageData?.detectedRotation ? (
                  <span className="text-[11px] text-[#7DD3FC]">
                    Auto-rotated {pageData.detectedRotation}°
                  </span>
                ) : null}
              </div>

              <div className="flex-1 overflow-y-auto p-4 sm:p-5">
                {loading && (
                  <div className="flex flex-col items-center justify-center gap-3 py-16 text-[#94A3B8]">
                    <Loader2 className="h-6 w-6 animate-spin text-[#38BDF8]" />
                    <p className="text-sm">Loading extracted page text…</p>
                  </div>
                )}

                {error && !loading && (
                  <div className="rounded-xl border border-rose-500/35 bg-rose-500/12 p-4 text-sm text-rose-200">
                    {error}
                  </div>
                )}

                {!loading && !error && pageData && textView === 'tables' && hasTables && (
                  <div className="space-y-4">
                    {tables.map((tbl, tIdx) => (
                      <div
                        key={`table-${tIdx}`}
                        className="overflow-hidden rounded-xl border border-white/10 bg-[#0B1126]/70"
                      >
                        <div className="flex items-center justify-between border-b border-white/[0.08] px-3.5 py-2 text-[11px] text-[#94A3B8]">
                          <span className="font-medium text-[#EDE9FE]">
                            Table {tIdx + 1} · {tbl.rows.length}{' '}
                            {tbl.rows.length === 1 ? 'row' : 'rows'}
                          </span>
                          <span className="uppercase tracking-wide text-[#7DD3FC]">
                            {tbl.source === 'ocr' ? 'OCR Table' : 'PDF Table'}
                          </span>
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full border-collapse text-left text-xs">
                            <thead>
                              <tr className="border-b border-white/10 bg-white/[0.04]">
                                {tbl.headers.map((header, hIdx) => (
                                  <th
                                    key={`h-${hIdx}`}
                                    className="whitespace-nowrap px-3 py-2 font-semibold text-[#E2E8F0]"
                                  >
                                    {header}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-white/[0.06]">
                              {tbl.rows.map((row, rIdx) => {
                                const rowHighlighted =
                                  hasCitationTarget &&
                                  row.some((cell) =>
                                    cellMatchesQuote(cell, highlightQuote, fallbackExcerpt)
                                  );
                                return (
                                  <tr
                                    key={`r-${rIdx}`}
                                    className={
                                      rowHighlighted
                                        ? 'bg-[#34D399]/16 ring-1 ring-inset ring-[#34D399]/40'
                                        : 'hover:bg-white/[0.03]'
                                    }
                                  >
                                    {tbl.headers.map((_, cIdx) => {
                                      const cellText = row[cIdx] || '—';
                                      const hit =
                                        hasCitationTarget &&
                                        cellMatchesQuote(cellText, highlightQuote, fallbackExcerpt);
                                      return (
                                        <td
                                          key={`c-${cIdx}`}
                                          className={`px-3 py-2 align-top ${
                                            hit
                                              ? 'font-medium text-[#F8FAFC]'
                                              : 'text-[#CBD5E1]'
                                          }`}
                                        >
                                          {cellText}
                                        </td>
                                      );
                                    })}
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {!loading && !error && pageData && textView !== 'tables' && (
                  <div className="rounded-xl border border-white/[0.08] bg-[#0B1126]/55 p-4">
                    {displayedText ? (
                      <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-7 text-[#E2E8F0]">
                        {highlightResult.node}
                      </pre>
                    ) : (
                      <p className="text-sm text-[#94A3B8]">
                        {pageData.ocrUsed
                          ? 'Enhanced local OCR ran on this image-based page, but no readable text could be detected. Check the original PDF page preview.'
                          : pageData.needsOcr || pageData.hasImages
                            ? 'This page contains image content with no extractable text. It may have exceeded the per-document OCR page limit or contain non-text graphics.'
                            : 'No extractable text was found on this page.'}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
