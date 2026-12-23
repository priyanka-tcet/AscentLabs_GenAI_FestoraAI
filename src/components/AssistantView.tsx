import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Loader2,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { formatFileSize, formatTimestamp, QUICK_QUESTIONS } from '../lib/api';
import type { ChatMessage, DocumentInsights, DocumentRecord } from '../types/festora';
import { CitationText } from './CitationText';
import { ConfirmDialog } from './ConfirmDialog';
import { DocumentInsightsCard } from './DocumentInsightsCard';
import { FestoraIcon } from './FestoraLogo';
import { PdfUploadZone } from './PdfUploadZone';
import { Button, DocThumbnail, PageHeader, VerificationBadge } from './ui';
import { VerificationPanel } from './VerificationPanel';

interface AssistantViewProps {
  documents: DocumentRecord[];
  activeDocumentId: string | null;
  messages: ChatMessage[];
  isAsking: boolean;
  insights: DocumentInsights | null;
  insightsLoading: boolean;
  insightsError: string | null;
  onRequestInsights: (
    doc: DocumentRecord,
    forceRegenerate?: boolean,
    options?: { cacheOnly?: boolean }
  ) => void;
  onSelectDocument: (documentId: string) => void;
  onSendQuestion: (question: string) => Promise<void>;
  onResetChat: () => void;
  onDocumentUploaded: (doc: DocumentRecord) => void;
  onInspectPage: (
    doc: DocumentRecord,
    pageNumber: number,
    quote?: string,
    fallbackExcerpt?: string
  ) => void;
}

export function AssistantView({
  documents,
  activeDocumentId,
  messages,
  isAsking,
  insights,
  insightsLoading,
  insightsError,
  onRequestInsights,
  onSelectDocument,
  onSendQuestion,
  onResetChat,
  onDocumentUploaded,
  onInspectPage,
}: AssistantViewProps) {
  const [input, setInput] = useState('');
  const [verificationMode, setVerificationMode] = useState(true);
  const [showOverviewDrawer, setShowOverviewDrawer] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [thinkingSeconds, setThinkingSeconds] = useState(0);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const activeDoc =
    documents.find((d) => d.id === activeDocumentId) ?? documents[0] ?? null;

  useEffect(() => {
    setShowOverviewDrawer(false);
  }, [activeDoc?.id]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, isAsking]);

  useEffect(() => {
    if (!isAsking) {
      setThinkingSeconds(0);
      return;
    }
    const started = Date.now();
    const id = window.setInterval(() => {
      setThinkingSeconds(Math.round(((Date.now() - started) / 1000) * 10) / 10);
    }, 500);
    return () => window.clearInterval(id);
  }, [isAsking]);

  const handleResizeTextarea = (el: HTMLTextAreaElement) => {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isAsking || !activeDoc) return;
    setInput('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    await onSendQuestion(trimmed);
  };

  const handleCopyAnswer = async (msg: ChatMessage) => {
    const data = msg.assistantData;
    const parts: string[] = [msg.content];
    if (data && data.directFacts.length > 0) {
      parts.push('\nDirect Document Facts:');
      for (const f of data.directFacts) parts.push(`- ${f}`);
    }
    if (data && data.interpretation) {
      parts.push(`\nExplanation: ${data.interpretation}`);
    }
    if (data) {
      const pageList =
        data.verification.matchedPages.length > 0
          ? ` (Pages ${data.verification.matchedPages.join(', ')})`
          : '';
      parts.push(
        `\nVerification: ${data.verification.status} — ${data.verification.documentFilename}${pageList}`
      );
    }

    try {
      await navigator.clipboard.writeText(parts.join('\n'));
      setCopiedId(msg.id);
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === msg.id ? null : curr));
      }, 2000);
    } catch {
      // Clipboard API unavailable in restricted contexts
    }
  };

  if (!activeDoc) {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-6 pb-10">
        <PageHeader
          eyebrow="Rulebook Assistant"
          title="Ask questions grounded in official PDFs"
          description="Upload an event or festival rulebook first. Once indexed, Festora AI answers in plain English with page-level quotes you can verify immediately."
        />

        <PdfUploadZone
          onUploaded={onDocumentUploaded}
          label="Upload a PDF rulebook to start chatting"
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[
            {
              title: 'Plain-English answers',
              body: 'Clear summaries of deadlines, team sizes, fees, and eligibility rules.',
            },
            {
              title: 'Verbatim source quotes',
              body: 'Every citation is cross-checked against the actual extracted PDF text.',
            },
            {
              title: 'One-click page viewer',
              body: 'Open any referenced page in the inspector with matching lines highlighted.',
            },
          ].map((item) => (
            <div
              key={item.title}
              className="glass-surface rounded-2xl p-4"
            >
              <h3 className="text-sm font-semibold text-[#F8FAFC]">{item.title}</h3>
              <p className="mt-1 text-xs leading-relaxed text-[#94A3B8]">{item.body}</p>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex h-[calc(100vh-5.5rem)] w-full max-w-5xl flex-col md:h-[calc(100vh-6.75rem)]">
      {/* Top assistant control bar */}
      <div className="glass-surface flex flex-col gap-3 rounded-2xl p-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
        {/* Document switcher */}
        <div className="flex min-w-0 flex-1 items-center gap-3.5">
          <DocThumbnail doc={activeDoc} active size="sm" />
          <div className="min-w-0 flex-1">
            <label htmlFor="doc-switcher" className="sr-only">
              Active rulebook document
            </label>
            <div className="relative w-full max-w-sm">
              <select
                id="doc-switcher"
                value={activeDoc.id}
                onChange={(e) => onSelectDocument(e.target.value)}
                className="w-full appearance-none truncate rounded-xl border border-white/12 bg-[#070B1A]/90 py-2 pl-3 pr-9 text-sm font-medium text-[#F8FAFC] transition-colors hover:border-[#38BDF8]/50 focus:border-[#38BDF8] focus:outline-none"
              >
                {documents.map((doc) => (
                  <option
                    key={doc.id}
                    value={doc.id}
                    className="bg-[#070B1A] text-[#F8FAFC]"
                  >
                    {doc.filename} ({doc.totalPages} {doc.totalPages === 1 ? 'pg' : 'pgs'})
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]"
                aria-hidden="true"
              />
            </div>
            <p className="mt-1 truncate text-xs text-[#94A3B8] tabular-nums">
              {formatFileSize(activeDoc.sizeBytes)} · {activeDoc.totalPages}{' '}
              {activeDoc.totalPages === 1 ? 'page' : 'pages'} ·{' '}
              {activeDoc.totalWords.toLocaleString()} words
            </p>
          </div>
        </div>

        {/* Controls */}
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const next = !showOverviewDrawer;
                setShowOverviewDrawer(next);
                if (next && !insights && !insightsLoading) {
                  onRequestInsights(activeDoc, false, { cacheOnly: true });
                }
              }}
              aria-pressed={showOverviewDrawer}
              title="Toggle automatic summary, extracted event details, and suggested questions"
              className={`inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-1.5 text-xs font-medium transition-all duration-150 ${
                showOverviewDrawer
                  ? 'border-[#8B5CF6]/50 bg-[#8B5CF6]/18 text-[#EDE9FE]'
                  : 'border-white/12 bg-[#070B1A]/75 text-[#94A3B8] hover:border-white/25 hover:text-[#F8FAFC]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#A78BFA]" aria-hidden="true" />
              <span>Overview</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setVerificationMode((prev) => !prev)}
            aria-pressed={verificationMode}
            title="Show exact source citations and verification validation under each answer"
            className={`inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-1.5 text-xs font-medium transition-all duration-150 ${
              verificationMode
                ? 'border-[#34D399]/40 bg-[#34D399]/12 text-[#6EE7B7] shadow-[0_0_18px_-8px_rgba(52,211,153,0.6)]'
                : 'border-white/12 bg-[#070B1A]/75 text-[#94A3B8] hover:border-white/25 hover:text-[#F8FAFC]'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Verification: {verificationMode ? 'On' : 'Off'}</span>
          </button>

          <Button
            variant="secondary"
            size="sm"
            onClick={() => setConfirmResetOpen(true)}
            disabled={messages.length === 0 || isAsking}
            className="min-h-[38px] rounded-xl"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0 text-[#94A3B8]" aria-hidden="true" />
            <span>Reset Chat</span>
          </Button>
        </div>
      </div>

      {/* Collapsible document overview during active conversation */}
      {showOverviewDrawer && messages.length > 0 && (
        <div className="mt-3 max-h-[42vh] overflow-y-auto rounded-2xl">
          <DocumentInsightsCard
            insights={insights}
            loading={insightsLoading}
            error={insightsError}
            isAsking={isAsking}
            onRetry={() => onRequestInsights(activeDoc, false)}
            onGenerate={() => onRequestInsights(activeDoc, false)}
            onRegenerate={() => onRequestInsights(activeDoc, true)}
            onAskQuestion={(q) => {
              setShowOverviewDrawer(false);
              void onSendQuestion(q);
            }}
            onInspectPage={(pageNum, quote) => onInspectPage(activeDoc, pageNum, quote)}
          />
        </div>
      )}

      {/* Chat message area */}
      <div className="glass-surface mt-3.5 flex-1 overflow-y-auto rounded-2xl px-4 py-5 sm:px-6 sm:py-6">
        {messages.length === 0 ? (
          <div className="mx-auto flex w-full max-w-3xl flex-col items-center py-2 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#8B5CF6]/35 bg-gradient-to-br from-[#8B5CF6]/22 via-[#3B82F6]/16 to-[#22D3EE]/16 text-[#DDD6FE] shadow-[0_0_32px_-8px_rgba(139,92,246,0.6)]">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-xl font-semibold tracking-tight text-[#F8FAFC] sm:text-2xl">
              Ask about <span className="brand-gradient-text">{activeDoc.filename}</span>
            </h2>
            <p className="mt-1.5 max-w-lg text-xs leading-relaxed text-[#94A3B8] sm:text-sm">
              Every response and summary is grounded strictly in your uploaded rulebook with clickable page references.
            </p>

            {/* Automatic Summary, Event Info & Questions Card */}
            <div className="mt-5 w-full">
              <DocumentInsightsCard
                insights={insights}
                loading={insightsLoading}
                error={insightsError}
                isAsking={isAsking}
                onRetry={() => onRequestInsights(activeDoc, false)}
                onGenerate={() => onRequestInsights(activeDoc, false)}
                onRegenerate={() => onRequestInsights(activeDoc, true)}
                onAskQuestion={(q) => void onSendQuestion(q)}
                onInspectPage={(pageNum, quote) => onInspectPage(activeDoc, pageNum, quote)}
              />
            </div>

            {/* Quick clickable question strip */}
            <div className="mt-5 w-full text-left">
              <p className="mb-2.5 text-[11px] font-semibold tracking-wide text-[#94A3B8]">
                {insights?.suggestedQuestions.length
                  ? 'Suggested Questions from This Document'
                  : 'Starter Questions'}
              </p>
              <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
                {(insights?.suggestedQuestions.length
                  ? insights.suggestedQuestions.map((s) => s.question)
                  : QUICK_QUESTIONS
                ).map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => void onSendQuestion(q)}
                    disabled={isAsking}
                    className="group flex min-h-[44px] items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0B1126]/75 px-3.5 py-2.5 text-left text-[12.5px] text-[#E2E8F0] transition-all duration-150 hover:border-[#38BDF8]/45 hover:bg-[#131F42] hover:text-white disabled:opacity-50"
                  >
                    <span className="leading-snug">{q}</span>
                    <ArrowRight
                      className="h-3.5 w-3.5 shrink-0 text-[#64748B] transition-all group-hover:translate-x-0.5 group-hover:text-[#38BDF8]"
                      aria-hidden="true"
                    />
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {messages.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="animate-chat-in flex justify-end">
                    <div className="max-w-[90%] sm:max-w-[76%]">
                      <div className="rounded-2xl rounded-tr-sm border border-[#8B5CF6]/40 bg-gradient-to-br from-[#8B5CF6]/30 via-[#3B82F6]/24 to-[#06B6D4]/20 px-4 py-3 text-sm leading-relaxed text-[#F8FAFC] shadow-[0_12px_30px_-14px_rgba(139,92,246,0.55)]">
                        <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                      </div>
                      <p className="mt-1.5 text-right text-[11px] text-[#64748B] tabular-nums">
                        You · {formatTimestamp(msg.timestamp)}
                      </p>
                    </div>
                  </div>
                );
              }

              const data = msg.assistantData;
              const isCopied = copiedId === msg.id;

              return (
                <div key={msg.id} className="animate-chat-in flex items-start gap-3">
                  <FestoraIcon size={34} className="mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <article className="overflow-hidden rounded-2xl rounded-tl-sm border border-white/12 bg-gradient-to-b from-[#111A38]/92 to-[#0B1228]/94 shadow-[0_16px_40px_-20px_rgba(2,5,16,0.9)] transition-colors duration-200 hover:border-white/18">
                      {/* AI Card Header */}
                      {!msg.error && (
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] bg-white/[0.02] px-4 py-2.5 sm:px-5">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-[#F8FAFC]">
                              Festora AI
                            </span>
                            <span className="text-[#475569]" aria-hidden="true">
                              ·
                            </span>
                            <span className="text-[11px] text-[#94A3B8] tabular-nums">
                              {formatTimestamp(msg.timestamp)}
                            </span>
                          </div>
                          {data && (
                            <VerificationBadge
                              status={data.verification.status}
                              size="sm"
                              animate
                            />
                          )}
                        </div>
                      )}

                      <div className="p-4 sm:p-5">
                        {msg.error ? (
                          <div className="flex items-start gap-3 rounded-xl border border-rose-400/30 bg-rose-500/10 p-3.5 text-sm text-rose-200">
                            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                            <p className="leading-relaxed">{msg.error}</p>
                          </div>
                        ) : (
                          <>
                            {/* Primary answer */}
                            <p className="whitespace-pre-wrap break-words text-[14px] leading-relaxed text-[#F8FAFC] sm:text-[15px] sm:leading-[1.68]">
                              <CitationText
                                text={msg.content}
                                totalPages={activeDoc.totalPages}
                                onJumpToPage={(pageNum) => onInspectPage(activeDoc, pageNum)}
                              />
                            </p>

                            {/* Direct Document Facts */}
                            {data && data.directFacts.length > 0 && (
                              <div className="mt-4 rounded-xl border border-white/[0.07] bg-[#070B1A]/55 p-3.5 sm:p-4">
                                <p className="flex items-center gap-1.5 text-xs font-semibold text-[#C4B5FD]">
                                  <BookOpen className="h-3.5 w-3.5 text-[#A78BFA]" aria-hidden="true" />
                                  <span>Direct Facts from Rulebook</span>
                                </p>
                                <ul className="mt-2.5 space-y-2 text-xs leading-relaxed text-[#E2E8F0] sm:text-[13.5px]">
                                  {data.directFacts.map((fact, idx) => (
                                    <li key={idx} className="flex items-start gap-2.5">
                                      <span
                                        className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#38BDF8]"
                                        aria-hidden="true"
                                      />
                                      <span>
                                        <CitationText
                                          text={fact}
                                          totalPages={activeDoc.totalPages}
                                          onJumpToPage={(pageNum) => onInspectPage(activeDoc, pageNum)}
                                        />
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}

                            {/* Plain-English Interpretation */}
                            {data && data.interpretation && (
                              <div className="mt-3.5 rounded-xl border border-[#3B82F6]/25 bg-[#3B82F6]/[0.07] px-4 py-3">
                                <p className="text-[11px] font-semibold tracking-wide text-[#93C5FD]">
                                  Plain-English Clarification
                                </p>
                                <p className="mt-1 text-xs leading-relaxed text-[#CBD5E1] sm:text-[13.5px]">
                                  <CitationText
                                    text={data.interpretation}
                                    totalPages={activeDoc.totalPages}
                                    onJumpToPage={(pageNum) => onInspectPage(activeDoc, pageNum)}
                                  />
                                </p>
                              </div>
                            )}

                            {/* Ambiguity note */}
                            {data && data.ambiguityNote && (
                              <div className="mt-3 rounded-xl border border-amber-400/30 bg-amber-400/[0.08] px-4 py-3 text-xs leading-relaxed text-amber-200">
                                <span className="font-semibold text-amber-100">
                                  Note on clarity:
                                </span>{' '}
                                <CitationText
                                  text={data.ambiguityNote}
                                  totalPages={activeDoc.totalPages}
                                  onJumpToPage={(pageNum) => onInspectPage(activeDoc, pageNum)}
                                />
                              </div>
                            )}

                            {/* Rule Verification Mode panel */}
                            {verificationMode && data && (
                              <VerificationPanel
                                report={data.verification}
                                onInspectPage={(pageNum, quote, fallbackExcerpt) =>
                                  onInspectPage(activeDoc, pageNum, quote, fallbackExcerpt)
                                }
                              />
                            )}
                          </>
                        )}

                        {/* Card footer */}
                        {!msg.error && (
                          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3 text-[11px] text-[#64748B]">
                            <span className="truncate">
                              {data?.verification.matchedPages.length
                                ? `Cited from ${data.verification.matchedPages.length === 1 ? 'page' : 'pages'} ${data.verification.matchedPages.join(', ')}`
                                : 'Checked against uploaded rulebook'}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCopyAnswer(msg)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-transparent px-2.5 py-1 text-xs font-medium text-[#94A3B8] transition-all duration-150 hover:border-white/10 hover:bg-white/[0.05] hover:text-[#F8FAFC] active:scale-95"
                            >
                              {isCopied ? (
                                <>
                                  <Check className="h-3.5 w-3.5 text-[#34D399]" />
                                  <span className="text-[#6EE7B7]">Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3.5 w-3.5" />
                                  <span>Copy answer</span>
                                </>
                              )}
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  </div>
                </div>
              );
            })}

            {isAsking && (
              <div
                className="animate-chat-in flex items-start gap-3"
                role="status"
                aria-live="polite"
                aria-label="Festora AI is reading the rulebook and verifying citations"
              >
                <FestoraIcon size={34} className="mt-0.5 shrink-0" />
                <div className="w-full max-w-sm overflow-hidden rounded-2xl rounded-tl-sm border border-[#8B5CF6]/30 bg-gradient-to-b from-[#131E40]/90 to-[#0C142B]/92 p-4 shadow-[0_14px_34px_-18px_rgba(139,92,246,0.55)]">
                  <div className="flex items-center gap-3">
                    {/* Three-dot animated typing indicator */}
                    <div
                      className="flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#070B1A]/80 px-2.5 py-2"
                      aria-hidden="true"
                    >
                      <span className="typing-dot h-2 w-2 rounded-full bg-[#A78BFA]" />
                      <span className="typing-dot typing-dot-2 h-2 w-2 rounded-full bg-[#60A5FA]" />
                      <span className="typing-dot typing-dot-3 h-2 w-2 rounded-full bg-[#22D3EE]" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-[#F8FAFC]">
                          Festora AI is thinking…
                        </p>
                        {thinkingSeconds > 0 && (
                          <span className="font-mono text-[10.5px] text-[#7DD3FC] tabular-nums">
                            {thinkingSeconds.toFixed(1)}s
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-[#94A3B8]">
                        {thinkingSeconds < 2
                          ? 'Finding relevant pages in rulebook'
                          : thinkingSeconds < 12
                            ? 'Drafting answer & verifying citations'
                            : 'Still working on complex pages…'}
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 h-[2px] w-full overflow-hidden rounded-full bg-white/[0.07]">
                    <div className="animate-shimmer h-full w-1/2 rounded-full bg-gradient-to-r from-[#8B5CF6] via-[#3B82F6] to-[#22D3EE]" />
                  </div>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>
        )}
      </div>

      {/* Chat input composer */}
      <form
        onSubmit={handleSubmit}
        className="glass-surface-strong mt-3 rounded-2xl p-2.5 transition-all duration-150 focus-within:border-[#8B5CF6]/60 focus-within:shadow-[0_0_28px_-12px_rgba(139,92,246,0.55)]"
      >
        <div className="flex items-end gap-2">
          <label htmlFor="assistant-question-input" className="sr-only">
            Ask a question about {activeDoc.filename}
          </label>
          <textarea
            ref={textareaRef}
            id="assistant-question-input"
            rows={1}
            maxLength={2000}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              handleResizeTextarea(e.target);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder={`Ask a question about ${activeDoc.filename}…`}
            disabled={isAsking}
            className="max-h-40 min-h-[44px] flex-1 resize-none bg-transparent px-3 py-2.5 text-sm leading-relaxed text-[#F8FAFC] placeholder:text-[#64748B] focus:outline-none disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={!input.trim() || isAsking}
            aria-label="Send question"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl brand-gradient-bg border border-white/15 text-white shadow-[0_6px_20px_-8px_rgba(56,189,248,0.6)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            {isAsking ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
          </button>
        </div>

        <div className="mt-1 flex items-center justify-between px-3 text-[11px] text-[#64748B]">
          <span>Enter to send · Shift+Enter for new line</span>
          {input.length > 1400 && (
            <span className="tabular-nums text-[#94A3B8]">{input.length}/2000</span>
          )}
        </div>
      </form>

      <ConfirmDialog
        open={confirmResetOpen}
        title="Reset this conversation?"
        description={`This will clear all messages in your current chat for "${activeDoc.filename}". Your uploaded rulebook will remain in My Documents.`}
        confirmLabel="Clear Chat"
        destructive
        onConfirm={() => {
          onResetChat();
          setConfirmResetOpen(false);
        }}
        onCancel={() => setConfirmResetOpen(false)}
      />
    </div>
  );
}
