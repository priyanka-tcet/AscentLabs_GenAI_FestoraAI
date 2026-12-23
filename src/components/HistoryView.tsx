import { useState } from 'react';
import {
  ArrowRight,
  History,
  MessageSquareText,
  Search,
  Trash2,
} from 'lucide-react';
import { formatDateTime } from '../lib/api';
import type { AuthMode, HistoryEntry, VerificationStatus } from '../types/festora';
import { ConfirmDialog } from './ConfirmDialog';
import { Button, EmptyState, PageHeader, VerificationBadge } from './ui';

interface HistoryViewProps {
  entries: HistoryEntry[];
  authMode: AuthMode;
  onOpenConversation: (documentId: string) => void;
  onDeleteEntry: (entryId: string) => void;
  onClearHistory: () => void;
}

type StatusFilter = 'All' | VerificationStatus;

export function HistoryView({
  entries,
  authMode,
  onOpenConversation,
  onDeleteEntry,
  onClearHistory,
}: HistoryViewProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('All');
  const [confirmOpen, setConfirmOpen] = useState(false);

  const counts: Record<StatusFilter, number> = {
    All: entries.length,
    Verified: entries.filter((e) => e.verificationStatus === 'Verified').length,
    'Partially Verified': entries.filter(
      (e) => e.verificationStatus === 'Partially Verified'
    ).length,
    'Not Verified': entries.filter(
      (e) => e.verificationStatus === 'Not Verified'
    ).length,
  };

  const filtered = entries.filter((entry) => {
    if (statusFilter !== 'All' && entry.verificationStatus !== statusFilter) {
      return false;
    }
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      entry.question.toLowerCase().includes(q) ||
      entry.answer.toLowerCase().includes(q) ||
      entry.documentFilename.toLowerCase().includes(q)
    );
  });

  const filters: StatusFilter[] = [
    'All',
    'Verified',
    'Partially Verified',
    'Not Verified',
  ];

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 pb-10">
      <PageHeader
        eyebrow={authMode === 'user' ? 'Private Saved Log' : 'Temporary Guest Log'}
        title="Chat History"
        description={
          authMode === 'user'
            ? 'Your saved questions and verified answers across every rulebook. Only visible to your Google account.'
            : 'Review questions asked during your temporary guest session. Sign in with Google to keep history permanently.'
        }
        action={
          entries.length > 0 ? (
            <Button
              variant="danger"
              size="sm"
              onClick={() => setConfirmOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clear History</span>
            </Button>
          ) : undefined
        }
      />

      {entries.length === 0 ? (
        <section className="glass-surface rounded-2xl p-5 sm:p-6">
          <EmptyState
            icon={History}
            title="No questions asked yet"
            description="Every question you ask in the Rulebook Assistant will be logged here with its answer summary, verification badge, and matched PDF pages."
            action={
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#94A3B8]">
                <MessageSquareText className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
                <span>Open Rulebook Assistant to ask your first question</span>
              </span>
            }
          />
        </section>
      ) : (
        <section className="glass-surface rounded-2xl p-5 sm:p-6">
          {/* Segmented filter bar & search */}
          <div className="flex flex-col gap-3 border-b border-white/[0.07] pb-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-1 rounded-xl border border-white/[0.08] bg-[#070B1A]/90 p-1">
              {filters.map((f) => {
                const active = statusFilter === f;
                return (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setStatusFilter(f)}
                    className={`inline-flex min-h-[34px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-all duration-150 ${
                      active
                        ? 'bg-[#162145] text-[#F8FAFC] border border-[#8B5CF6]/40 shadow-sm'
                        : 'border border-transparent text-[#94A3B8] hover:text-[#F8FAFC]'
                    }`}
                  >
                    <span>{f}</span>
                    <span
                      className={`font-mono text-[11px] tabular-nums ${
                        active ? 'text-[#C4B5FD]' : 'text-[#64748B]'
                      }`}
                    >
                      {counts[f]}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="relative w-full lg:w-72">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search questions or PDFs…"
                aria-label="Search chat history"
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#070B1A]/90 pl-9 pr-3 text-sm text-[#F8FAFC] placeholder:text-[#64748B] transition-colors focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="py-12 text-center">
              <p className="text-sm text-[#94A3B8]">
                No session history entries match your current filter.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('All');
                }}
                className="mt-2 text-xs font-medium text-[#38BDF8] hover:text-[#7DD3FC]"
              >
                Reset filters
              </button>
            </div>
          ) : (
            <ul className="mt-4 space-y-3">
              {filtered.map((entry) => (
                <li
                  key={entry.id}
                  className="rounded-2xl border border-white/[0.08] bg-[#0B1126]/65 p-4 transition-[transform,border-color,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-[1px] hover:border-[#8B5CF6]/40 hover:bg-[#101835]/80 hover:shadow-[0_12px_28px_-18px_rgba(139,92,246,0.45)]"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <VerificationBadge status={entry.verificationStatus} size="sm" animate />
                        <span className="truncate text-xs font-medium text-[#94A3B8] max-w-[240px]">
                          {entry.documentFilename}
                        </span>
                        {entry.matchedPages.length > 0 && (
                          <>
                            <span className="text-[#475569]" aria-hidden="true">
                              ·
                            </span>
                            <span className="font-mono text-[11px] text-[#7DD3FC] tabular-nums">
                              {entry.matchedPages.length === 1
                                ? `Page ${entry.matchedPages[0]}`
                                : `Pages ${entry.matchedPages.join(', ')}`}
                            </span>
                          </>
                        )}
                        <span className="text-[#475569]" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-[11px] text-[#64748B] tabular-nums">
                          {formatDateTime(entry.timestamp)}
                        </span>
                      </div>

                      <h3 className="text-sm font-semibold text-[#F8FAFC] sm:text-[15px]">
                        {entry.question}
                      </h3>

                      <p className="line-clamp-2 text-xs leading-relaxed text-[#94A3B8] sm:text-[13.5px]">
                        {entry.answer}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-2 sm:mt-1">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onOpenConversation(entry.documentId)}
                      >
                        <span>Open chat</span>
                        <ArrowRight className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
                      </Button>
                      <button
                        type="button"
                        onClick={() => onDeleteEntry(entry.id)}
                        aria-label="Delete history entry"
                        title="Delete entry"
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-[#94A3B8] transition-colors hover:border-rose-400/35 hover:bg-rose-500/12 hover:text-rose-200"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title={authMode === 'user' ? 'Clear all saved chat history?' : 'Clear guest chat history?'}
        description={
          authMode === 'user'
            ? 'This permanently deletes all saved history summaries from your Google account. Your saved documents remain available.'
            : 'This removes all recorded questions and answers from your temporary guest session history. Your uploaded documents remain available.'
        }
        confirmLabel="Clear History"
        destructive
        onConfirm={() => {
          onClearHistory();
          setConfirmOpen(false);
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
