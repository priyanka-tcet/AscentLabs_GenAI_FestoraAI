import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  Clock,
  Info,
  MapPin,
  RefreshCw,
  ScrollText,
  Shirt,
  Sparkles,
  Ticket,
} from 'lucide-react';
import type {
  DocumentInsights,
  EventInfoGroups,
  EventInfoItem,
  InsightCaution,
} from '../types/festora';

interface DocumentInsightsCardProps {
  insights: DocumentInsights | null;
  loading: boolean;
  error: string | null;
  isAsking?: boolean;
  compact?: boolean;
  onRetry: () => void;
  onGenerate?: () => void;
  onRegenerate?: () => void;
  onAskQuestion: (question: string) => void;
  onInspectPage: (pageNumber: number, quote?: string) => void;
}

const EVENT_SECTIONS: Array<{
  key: keyof EventInfoGroups;
  title: string;
  icon: typeof Calendar;
  accent: string;
}> = [
  { key: 'dates', title: 'Event Dates', icon: Calendar, accent: 'text-[#C4B5FD]' },
  { key: 'deadlines', title: 'Deadlines', icon: Clock, accent: 'text-amber-300' },
  { key: 'venue', title: 'Venue & Location', icon: MapPin, accent: 'text-[#7DD3FC]' },
  { key: 'timings', title: 'Timings & Schedule', icon: Clock, accent: 'text-[#60A5FA]' },
  { key: 'dressCode', title: 'Dress Code & Attire', icon: Shirt, accent: 'text-[#6EE7B7]' },
  {
    key: 'eligibilityOrFees',
    title: 'Eligibility & Fees',
    icon: Ticket,
    accent: 'text-[#A78BFA]',
  },
  {
    key: 'importantInstructions',
    title: 'Important Instructions',
    icon: Info,
    accent: 'text-[#38BDF8]',
  },
];

function CautionDot({ caution }: { caution?: InsightCaution }) {
  if (!caution) return null;
  if (caution === 'conflict') {
    return (
      <span
        title="Conflicting values detected between PDF text and OCR on this page — verify original"
        className="inline-flex items-center gap-1 rounded border border-rose-400/30 bg-rose-500/12 px-1.5 py-0.5 text-[10px] font-medium text-rose-200"
      >
        <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
        <span>Conflict</span>
      </span>
    );
  }
  return (
    <span
      title="Extracted from lower-confidence OCR — verify against the original page"
      className="inline-flex items-center gap-1 rounded border border-amber-400/30 bg-amber-400/12 px-1.5 py-0.5 text-[10px] font-medium text-amber-200"
    >
      <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
      <span>Check scan</span>
    </span>
  );
}

function PageChip({
  pageNumber,
  supportingQuote,
  onInspectPage,
}: {
  pageNumber: number;
  supportingQuote?: string;
  onInspectPage: (pageNumber: number, quote?: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onInspectPage(pageNumber, supportingQuote)}
      title={`Open page ${pageNumber} in the PDF viewer`}
      className="inline-flex shrink-0 items-center rounded-md border border-[#38BDF8]/30 bg-[#38BDF8]/10 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[#7DD3FC] transition-colors hover:border-[#38BDF8]/65 hover:bg-[#38BDF8]/22 hover:text-[#E0F2FE] tabular-nums"
    >
      p.{pageNumber}
    </button>
  );
}

function EventItemRow({
  item,
  onInspectPage,
}: {
  item: EventInfoItem;
  onInspectPage: (pageNumber: number, quote?: string) => void;
}) {
  return (
    <li className="flex items-start justify-between gap-2.5 text-xs leading-relaxed">
      <div className="min-w-0 flex-1">
        <span className="font-medium text-[#CBD5E1]">{item.label}: </span>
        <span className="text-[#F8FAFC]">{item.value}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
        <CautionDot caution={item.caution} />
        <PageChip
          pageNumber={item.pageNumber}
          supportingQuote={item.supportingQuote}
          onInspectPage={onInspectPage}
        />
      </div>
    </li>
  );
}

export function DocumentInsightsCard({
  insights,
  loading,
  error,
  isAsking = false,
  compact = false,
  onRetry,
  onGenerate,
  onRegenerate,
  onAskQuestion,
  onInspectPage,
}: DocumentInsightsCardProps) {
  const [activeTab, setActiveTab] = useState<'summary' | 'details' | 'questions'>('summary');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    if (!loading || insights) {
      setElapsedSeconds(0);
      return;
    }
    const started = Date.now();
    const id = window.setInterval(() => {
      setElapsedSeconds(Math.round(((Date.now() - started) / 1000) * 10) / 10);
    }, 500);
    return () => window.clearInterval(id);
  }, [loading, insights]);

  if (loading && !insights) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="w-full rounded-2xl border border-[#8B5CF6]/25 bg-[#0B1126]/75 p-4 sm:p-5"
      >
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <Sparkles className="h-4 w-4 shrink-0 animate-pulse text-[#A78BFA]" aria-hidden="true" />
            <p className="truncate text-xs font-semibold text-[#E2E8F0]">
              Generating document summary, event details & suggested questions…
            </p>
          </div>
          {elapsedSeconds > 0 && (
            <span className="shrink-0 font-mono text-[11px] text-[#7DD3FC] tabular-nums">
              {elapsedSeconds.toFixed(1)}s
            </span>
          )}
        </div>
        <div className="mt-4 space-y-2.5">
          <div className="h-3 w-3/4 overflow-hidden rounded-full bg-white/[0.07]">
            <div className="animate-shimmer h-full w-1/2 rounded-full bg-gradient-to-r from-[#8B5CF6]/40 via-[#38BDF8]/40 to-transparent" />
          </div>
          <div className="h-3 w-full overflow-hidden rounded-full bg-white/[0.07]">
            <div className="animate-shimmer h-full w-2/3 rounded-full bg-gradient-to-r from-[#3B82F6]/35 via-[#22D3EE]/35 to-transparent" />
          </div>
          <div className="h-3 w-2/3 overflow-hidden rounded-full bg-white/[0.07]">
            <div className="animate-shimmer h-full w-1/2 rounded-full bg-gradient-to-r from-[#8B5CF6]/35 via-[#38BDF8]/35 to-transparent" />
          </div>
        </div>
      </div>
    );
  }

  if (error && !insights) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-400/25 bg-amber-400/[0.06] px-4 py-3 text-xs text-amber-100">
        <div className="flex min-w-0 items-start gap-2">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
          <span className="leading-relaxed">{error}</span>
        </div>
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-300/35 bg-amber-400/12 px-2.5 py-1.5 text-[11px] font-medium text-amber-100 transition-colors hover:bg-amber-400/22"
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          <span>Retry overview</span>
        </button>
      </div>
    );
  }

  if (!insights) {
    if (!onGenerate) return null;
    if (compact) {
      return (
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-white/[0.09] bg-[#070B1A]/70 px-3.5 py-2.5 text-left">
          <div className="flex min-w-0 items-center gap-2 text-xs text-[#CBD5E1]">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#A78BFA]" aria-hidden="true" />
            <span className="truncate">Overview not generated yet (uses 1 AI request, then cached).</span>
          </div>
          <button
            type="button"
            onClick={onGenerate}
            disabled={loading}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#8B5CF6]/40 bg-[#8B5CF6]/18 px-2.5 py-1.5 text-[11px] font-medium text-[#EDE9FE] transition-colors hover:bg-[#8B5CF6]/30 disabled:opacity-50"
          >
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            <span>Generate summary</span>
          </button>
        </div>
      );
    }
    return (
      <div className="flex w-full flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.1] bg-[#0B1126]/70 px-4 py-3.5 text-left sm:px-5">
        <div className="flex min-w-0 items-start gap-2.5">
          <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#8B5CF6]/35 bg-[#8B5CF6]/15 text-[#DDD6FE]">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#F8FAFC]">
              Smart Document Overview
            </p>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-[#94A3B8]">
              Generate summary, event dates & suggested questions on demand. Generated once and reused to save daily AI quota.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onGenerate}
          disabled={loading}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[#8B5CF6]/45 bg-[#8B5CF6]/20 px-3.5 py-2 text-xs font-medium text-[#EDE9FE] transition-colors hover:border-[#A78BFA]/70 hover:bg-[#8B5CF6]/32 disabled:opacity-50"
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Generate overview</span>
        </button>
      </div>
    );
  }

  const populatedEventSections = EVENT_SECTIONS.filter(
    (sec) => (insights.eventInfo[sec.key]?.length ?? 0) > 0
  );

  if (compact) {
    const previewDates = insights.eventInfo.dates.slice(0, 1);
    const previewDeadlines = insights.eventInfo.deadlines.slice(0, 1);
    const previewVenue = insights.eventInfo.venue.slice(0, 1);
    const quickItems = [...previewDates, ...previewDeadlines, ...previewVenue];

    return (
      <div className="animate-panel-in space-y-3 rounded-xl border border-white/[0.09] bg-[#070B1A]/70 p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold text-[#C4B5FD]">
              <Sparkles className="h-3 w-3 text-[#A78BFA]" aria-hidden="true" />
              <span>AI Summary</span>
            </p>
            <h4 className="mt-1 truncate text-xs font-semibold text-[#F8FAFC]">
              {insights.summary.title}
            </h4>
          </div>
          {onRegenerate && (
            <button
              type="button"
              onClick={onRegenerate}
              disabled={loading}
              title="Refresh summary"
              className="rounded-md p-1 text-[#64748B] transition-colors hover:bg-white/[0.06] hover:text-[#CBD5E1] disabled:opacity-40"
            >
              <RefreshCw
                className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
          )}
        </div>

        {insights.summary.overview && (
          <p className="text-xs leading-relaxed text-[#CBD5E1]">
            {insights.summary.overview}
          </p>
        )}

        {quickItems.length > 0 && (
          <ul className="space-y-1.5 border-t border-white/[0.07] pt-2.5">
            {quickItems.map((item, idx) => (
              <EventItemRow
                key={`${item.label}-${idx}`}
                item={item}
                onInspectPage={onInspectPage}
              />
            ))}
          </ul>
        )}
      </div>
    );
  }

  return (
    <section
      aria-label="Document summary and extracted details"
      className="animate-panel-in w-full overflow-hidden rounded-2xl border border-white/[0.1] bg-gradient-to-b from-[#101836]/88 to-[#090F24]/92 text-left"
    >
      {/* Top gradient bar */}
      <div
        className="h-[1.5px] w-full bg-gradient-to-r from-[#8B5CF6]/80 via-[#3B82F6]/70 to-[#22D3EE]/80"
        aria-hidden="true"
      />

      {/* Header + Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#8B5CF6]/35 bg-[#8B5CF6]/15 text-[#DDD6FE]">
            <ScrollText className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-[#F8FAFC]">
              {insights.summary.title}
            </h3>
            <p className="truncate text-[11px] text-[#94A3B8]">
              {insights.meta.truncated
                ? `Grounded overview from key sections of ${insights.meta.sourcePageCount} pages`
                : `Grounded overview from all ${insights.meta.sourcePageCount} ${insights.meta.sourcePageCount === 1 ? 'page' : 'pages'}`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Document overview sections"
            className="flex items-center gap-0.5 rounded-xl border border-white/10 bg-[#070B1A] p-0.5"
          >
            {(
              [
                { id: 'summary', label: 'Summary' },
                {
                  id: 'details',
                  label: `Event Info (${populatedEventSections.length})`,
                },
                {
                  id: 'questions',
                  label: `Questions (${insights.suggestedQuestions.length})`,
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                  activeTab === tab.id
                    ? 'bg-[#38BDF8]/18 text-[#E0F2FE]'
                    : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {onRegenerate && (
            <button
              type="button"
              onClick={onRegenerate}
              disabled={loading}
              title="Regenerate overview from document"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-[#070B1A] text-[#94A3B8] transition-colors hover:border-[#38BDF8]/40 hover:text-[#F8FAFC] disabled:opacity-40"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
          )}
        </div>
      </div>

      {/* OCR / Conflict Caution banner */}
      {(insights.meta.hasConflictCaution || insights.meta.hasLowOcrCaution) && (
        <div className="flex items-start gap-2 border-b border-amber-400/20 bg-amber-400/[0.07] px-4 py-2 text-[11.5px] leading-relaxed text-amber-100 sm:px-5">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
          <span>
            {insights.meta.hasConflictCaution
              ? 'This document has conflicting text-vs-OCR values on one or more pages. Click any page chip (p.N) to compare against the original scan.'
              : 'Some pages used lower-confidence OCR. Click any page chip (p.N) to double-check key dates, timings, or fees on the original scan.'}
          </span>
        </div>
      )}

      {/* Tab Body */}
      <div className="p-4 sm:p-5">
        {activeTab === 'summary' && (
          <div className="space-y-4">
            {insights.summary.purpose && (
              <p className="text-xs font-medium text-[#C4B5FD]">
                {insights.summary.purpose}
              </p>
            )}
            {insights.summary.overview && (
              <p className="text-[13px] leading-relaxed text-[#E2E8F0] sm:text-sm">
                {insights.summary.overview}
              </p>
            )}

            {insights.summary.keyPoints.length > 0 && (
              <div className="rounded-xl border border-white/[0.07] bg-[#070B1A]/60 p-3.5">
                <p className="text-[11px] font-semibold tracking-wide text-[#94A3B8]">
                  Key Highlights from Document
                </p>
                <ul className="mt-2.5 space-y-2">
                  {insights.summary.keyPoints.map((pt, idx) => (
                    <li
                      key={`${pt.pageNumber}-${idx}`}
                      className="flex items-start justify-between gap-2.5 text-xs leading-relaxed text-[#E2E8F0]"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <span
                          className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#38BDF8]"
                          aria-hidden="true"
                        />
                        <span>{pt.text}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                        <CautionDot caution={pt.caution} />
                        <PageChip
                          pageNumber={pt.pageNumber}
                          supportingQuote={pt.supportingQuote}
                          onInspectPage={onInspectPage}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {activeTab === 'details' && (
          <>
            {populatedEventSections.length === 0 ? (
              <p className="rounded-xl border border-dashed border-white/10 bg-[#070B1A]/50 px-4 py-6 text-center text-xs text-[#94A3B8]">
                No explicit event dates, deadlines, venues, timings, or dress code details were detected in this document.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {populatedEventSections.map((section) => {
                  const Icon = section.icon;
                  const items = insights.eventInfo[section.key];
                  return (
                    <div
                      key={section.key}
                      className="rounded-xl border border-white/[0.08] bg-[#070B1A]/60 p-3.5"
                    >
                      <p
                        className={`flex items-center gap-1.5 text-xs font-semibold ${section.accent}`}
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{section.title}</span>
                      </p>
                      <ul className="mt-2.5 space-y-2">
                        {items.map((item, idx) => (
                          <EventItemRow
                            key={`${section.key}-${idx}`}
                            item={item}
                            onInspectPage={onInspectPage}
                          />
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {activeTab === 'questions' && (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {insights.suggestedQuestions.map((item) => (
              <button
                key={item.question}
                type="button"
                onClick={() => onAskQuestion(item.question)}
                disabled={isAsking}
                className="group flex min-h-[48px] items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#070B1A]/70 px-3.5 py-2.5 text-left text-xs text-[#E2E8F0] transition-all duration-150 hover:border-[#38BDF8]/45 hover:bg-[#131F42] hover:text-white disabled:opacity-50"
              >
                <div className="min-w-0 flex-1">
                  <p className="leading-snug">{item.question}</p>
                  <p className="mt-1 text-[10.5px] text-[#64748B]">
                    {item.category}
                    {item.pageNumber ? ` · Ref p.${item.pageNumber}` : ''}
                  </p>
                </div>
                <ArrowRight
                  className="h-3.5 w-3.5 shrink-0 text-[#64748B] transition-all group-hover:translate-x-0.5 group-hover:text-[#38BDF8]"
                  aria-hidden="true"
                />
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
