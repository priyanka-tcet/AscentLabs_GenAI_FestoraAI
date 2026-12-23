import {
  BookOpenCheck,
  Check,
  ExternalLink,
  AlertTriangle,
  ScanText,
  XCircle,
} from 'lucide-react';
import type { MatchType, VerificationReport } from '../types/festora';
import { VerificationBadge } from './ui';

interface VerificationPanelProps {
  report: VerificationReport;
  onInspectPage: (pageNumber: number, quote?: string, fallbackExcerpt?: string) => void;
}

const MATCH_META: Record<MatchType, { label: string; color: string; icon: typeof Check }> = {
  exact: { label: 'Exact verbatim match', color: 'text-[#6EE7B7]', icon: Check },
  normalized: { label: 'Matched PDF text', color: 'text-[#6EE7B7]', icon: Check },
  partial: { label: 'Partial passage match', color: 'text-amber-300', icon: AlertTriangle },
  unmatched: { label: 'Quote not matched', color: 'text-rose-300', icon: XCircle },
};

export function VerificationPanel({ report, onInspectPage }: VerificationPanelProps) {
  const isVerified = report.status === 'Verified';
  const isPartial = report.status === 'Partially Verified';

  const topEdgeClass = isVerified
    ? 'from-[#34D399]/75 via-[#22D3EE]/50 to-transparent'
    : isPartial
      ? 'from-amber-400/75 via-amber-300/40 to-transparent'
      : 'from-rose-400/75 via-rose-500/40 to-transparent';

  const panelBorderClass = isVerified
    ? 'border-[#34D399]/22'
    : isPartial
      ? 'border-amber-400/22'
      : 'border-rose-400/22';

  return (
    <div
      className={`animate-panel-in relative mt-4 overflow-hidden rounded-2xl border ${panelBorderClass} bg-[#070B1A]/75`}
    >
      {/* Subtle top hairline status indicator */}
      <div
        className={`h-[1.5px] w-full bg-gradient-to-r ${topEdgeClass}`}
        aria-hidden="true"
      />

      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.07] px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <VerificationBadge status={report.status} size="md" animate />
          <span className="text-xs font-medium text-[#94A3B8]">
            Source Verification
          </span>
        </div>

        <span className="font-mono text-[11px] font-medium text-[#CBD5E1]/90 tabular-nums">
          {report.matchedCitationsCount}/{report.totalCitationsCount}{' '}
          {report.totalCitationsCount === 1 ? 'citation' : 'citations'} confirmed
        </span>
      </div>

      {/* Summary & quick page jump buttons */}
      <div className="space-y-3.5 px-4 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2 text-xs text-[#94A3B8]">
            <BookOpenCheck className="h-4 w-4 shrink-0 text-[#38BDF8]" aria-hidden="true" />
            <span className="truncate font-medium text-[#F8FAFC]">
              {report.documentFilename}
            </span>
          </div>

          {report.matchedPages.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-0.5 text-[11px] text-[#64748B]">Jump to:</span>
              {report.matchedPages.map((pg) => (
                <button
                  key={pg}
                  type="button"
                  onClick={() => onInspectPage(pg)}
                  className="inline-flex min-h-[26px] items-center gap-1 rounded-md border border-[#38BDF8]/30 bg-[#38BDF8]/10 px-2 py-0.5 font-mono text-[11px] font-medium text-[#7DD3FC] transition-colors hover:border-[#38BDF8]/60 hover:bg-[#38BDF8]/20 tabular-nums"
                >
                  <span>p.{pg}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <p className="text-xs leading-relaxed text-[#94A3B8]">{report.reason}</p>

        {report.hasConflicts && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-500/[0.09] px-3.5 py-2.5 text-xs leading-relaxed text-rose-100"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300" aria-hidden="true" />
            <span>
              Conflicting values (such as timings, dates, or amounts) were detected between
              selectable PDF text and OCR on a cited page. Open <strong className="font-semibold text-white">Inspect page</strong> to compare side-by-side with the original document before relying on these details.
            </span>
          </div>
        )}

        {/* Source citations list */}
        {report.citations.length > 0 ? (
          <div className="space-y-2.5">
            {report.citations.map((citation, idx) => {
              const quoteDisplay = citation.sourceExcerpt || citation.quote;
              const matchMeta = MATCH_META[citation.matchType];
              const MatchIcon = matchMeta.icon;

              return (
                <div
                  key={`${citation.pageNumber}-${idx}`}
                  className="rounded-xl border border-white/[0.08] bg-[#0F1730]/75 p-3.5 transition-colors hover:border-white/[0.14]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[#94A3B8]">
                      <button
                        type="button"
                        onClick={() =>
                          onInspectPage(
                            citation.pageNumber,
                            citation.quote,
                            citation.sourceExcerpt
                          )
                        }
                        title={`Open page ${citation.pageNumber} and highlight supporting quote`}
                        className="rounded-md font-semibold text-[#C4B5FD] underline decoration-[#A78BFA]/40 underline-offset-2 transition-colors hover:text-[#38BDF8] hover:decoration-[#38BDF8]/60 tabular-nums"
                      >
                        Page {citation.pageNumber}
                      </button>
                      {citation.pageCorrected && (
                        <span className="text-[11px] text-[#38BDF8]">
                          (auto-corrected from p.{citation.claimedPageNumber})
                        </span>
                      )}
                      {citation.section && (
                        <>
                          <span className="text-[#475569]" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-[#E2E8F0]">{citation.section}</span>
                        </>
                      )}
                      <span className="text-[#475569]" aria-hidden="true">
                        ·
                      </span>
                      <span className={`inline-flex items-center gap-1 font-medium ${matchMeta.color}`}>
                        <MatchIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>{matchMeta.label}</span>
                      </span>
                      {citation.ocrUsed && (
                        <>
                          <span className="text-[#475569]" aria-hidden="true">
                            ·
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 font-medium tabular-nums ${
                              citation.lowOcrConfidence ? 'text-amber-300' : 'text-[#7DD3FC]'
                            }`}
                          >
                            <ScanText className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span>
                              {citation.extractionMethod === 'mixed' ? 'Text + OCR' : 'OCR'}
                              {typeof citation.ocrConfidence === 'number'
                                ? ` · ${citation.ocrConfidence}% conf.`
                                : ''}
                            </span>
                          </span>
                        </>
                      )}
                      {citation.hasConflicts && (
                        <>
                          <span className="text-[#475569]" aria-hidden="true">
                            ·
                          </span>
                          <span className="inline-flex items-center gap-1 font-medium text-rose-300">
                            <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span>Conflict — compare original</span>
                          </span>
                        </>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        onInspectPage(
                          citation.pageNumber,
                          citation.quote,
                          citation.sourceExcerpt
                        )
                      }
                      className="inline-flex min-h-[28px] shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-[#7DD3FC] transition-colors hover:border-[#38BDF8]/40 hover:bg-[#38BDF8]/12 whitespace-nowrap"
                    >
                      <span>Inspect page {citation.pageNumber}</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>

                  {quoteDisplay && (
                    <blockquote className="mt-2.5 whitespace-pre-wrap break-words rounded-lg border border-white/[0.06] bg-[#060A18]/85 px-3.5 py-2.5 font-mono text-[12px] leading-relaxed text-[#CBD5E1]">
                      “{quoteDisplay}”
                    </blockquote>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-white/10 bg-[#0F1730]/45 px-4 py-3 text-xs text-[#94A3B8]">
            No supporting text excerpt could be verified from the uploaded rulebook.
          </div>
        )}
      </div>
    </div>
  );
}
