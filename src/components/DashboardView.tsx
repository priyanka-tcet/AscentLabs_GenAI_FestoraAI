import { useState, type CSSProperties } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  Eye,
  FileText,
  Layers,
  MessageSquareText,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { formatDateTime, formatFileSize, QUICK_QUESTIONS } from '../lib/api';
import type { DocumentInsights, DocumentRecord, NavSection } from '../types/festora';
import { PdfUploadZone } from './PdfUploadZone';
import { Button, DocThumbnail, EmptyState, StatCard } from './ui';

const HERO_BACKDROP_URL =
  '/src/assets/images/festora_hero_backdrop_1797689987873.jpg';

interface DashboardViewProps {
  documents: DocumentRecord[];
  activeDocumentId: string | null;
  activeInsights: DocumentInsights | null;
  totalQuestions: number;
  verifiedAnswers: number;
  onNavigate: (section: NavSection) => void;
  onDocumentUploaded: (doc: DocumentRecord) => void;
  onSelectDocumentForChat: (docId: string) => void;
  onAskQuickQuestion: (question: string) => void;
  onInspectDocument: (doc: DocumentRecord) => void;
}

export function DashboardView({
  documents,
  activeDocumentId,
  activeInsights,
  totalQuestions,
  verifiedAnswers,
  onNavigate,
  onDocumentUploaded,
  onSelectDocumentForChat,
  onAskQuickQuestion,
  onInspectDocument,
}: DashboardViewProps) {
  const [heroImageFailed, setHeroImageFailed] = useState(false);
  const [showUploadPanel, setShowUploadPanel] = useState(false);

  const recentDocs = documents.slice(0, 4);
  const activeDoc =
    documents.find((d) => d.id === activeDocumentId) ?? documents[0] ?? null;

  const totalPages = documents.reduce((acc, d) => acc + d.totalPages, 0);
  const totalWords = documents.reduce((acc, d) => acc + d.totalWords, 0);
  const verifiedRate =
    totalQuestions > 0 ? Math.round((verifiedAnswers / totalQuestions) * 100) : null;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 pb-10">
      {/* Premium Hero Banner */}
      <section className="neon-frame relative overflow-hidden rounded-3xl bg-[#0B122A]">
        {!heroImageFailed && (
          <img
            src={HERO_BACKDROP_URL}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setHeroImageFailed(true)}
            className="pointer-events-none absolute inset-0 h-full w-full object-cover object-right opacity-75"
          />
        )}
        {/* Multi-layer contrast scrim for effortless readability */}
        <div
          className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#060A18]/98 via-[#070C1F]/88 to-[#0B1433]/40"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -bottom-24 -left-16 h-64 w-64 rounded-full bg-[#8B5CF6]/20 blur-[90px]"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -top-24 right-12 h-56 w-56 rounded-full bg-[#22D3EE]/16 blur-[90px]"
          aria-hidden="true"
        />

        <div className="relative z-10 flex flex-col gap-6 px-6 py-8 sm:px-10 sm:py-11 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold tracking-wide text-[#A78BFA]">
              Your Events. Your Rules. Simplified.
            </p>
            <h1
              className="mt-2.5 text-3xl font-semibold tracking-[-0.03em] text-[#F8FAFC] sm:text-[40px] sm:leading-[1.12]"
              style={{ textWrap: 'balance' }}
            >
              Every college rulebook,{' '}
              <span className="brand-gradient-text">verified in seconds.</span>
            </h1>
            <p className="mt-3.5 max-w-xl text-sm leading-relaxed text-[#CBD5E1]/90 sm:text-[15px]">
              Upload official festival, hackathon, or symposium PDFs. Ask questions in
              plain English and inspect exact source quotes tied to every page number.
            </p>

            <div className="mt-7 flex flex-wrap items-center gap-3">
              <Button
                variant="primary"
                size="lg"
                onClick={() => setShowUploadPanel((prev) => !prev)}
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>{showUploadPanel ? 'Hide Uploader' : 'Upload Rulebook'}</span>
              </Button>
              <Button
                variant="secondary"
                size="lg"
                onClick={() => onNavigate('assistant')}
              >
                <MessageSquareText className="h-4 w-4 text-[#38BDF8]" aria-hidden="true" />
                <span>Ask AI Assistant</span>
                <ArrowUpRight className="h-3.5 w-3.5 text-[#94A3B8]" aria-hidden="true" />
              </Button>
            </div>
          </div>

          {/* Active rulebook spotlight card (only shown when a document exists) */}
          {activeDoc && (
            <div className="animate-scale-in w-full shrink-0 rounded-2xl border border-white/12 bg-[#070B1A]/75 p-4 backdrop-blur-xl transition-all duration-200 hover:border-[#38BDF8]/40 lg:w-72">
              <p className="text-[11px] font-medium text-[#38BDF8]">
                Active in Assistant
              </p>
              <div className="mt-3 flex items-center gap-3">
                <DocThumbnail doc={activeDoc} active size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-[#F8FAFC]">
                    {activeDoc.filename}
                  </p>
                  <p className="mt-0.5 text-xs text-[#94A3B8] tabular-nums">
                    {activeDoc.totalPages} {activeDoc.totalPages === 1 ? 'page' : 'pages'} ·{' '}
                    {activeDoc.totalWords.toLocaleString()} words
                  </p>
                </div>
              </div>
              {activeInsights?.summary.overview && (
                <p className="mt-3 line-clamp-3 border-t border-white/[0.08] pt-2.5 text-[11.5px] leading-relaxed text-[#CBD5E1]">
                  {activeInsights.summary.overview}
                </p>
              )}
              <button
                type="button"
                onClick={() => onSelectDocumentForChat(activeDoc.id)}
                className="group mt-3.5 flex w-full items-center justify-between rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-xs font-medium text-[#F8FAFC] transition-all duration-200 hover:border-[#38BDF8]/45 hover:bg-[#38BDF8]/12"
              >
                <span>Continue questioning</span>
                <ArrowRight
                  className="h-3.5 w-3.5 text-[#38BDF8] transition-transform duration-200 group-hover:translate-x-0.5"
                  aria-hidden="true"
                />
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Expandable upload dropzone */}
      {(showUploadPanel || documents.length === 0) && (
        <section aria-label="Upload PDF Rulebook" className="animate-panel-in">
          <PdfUploadZone
            onUploaded={(doc) => {
              onDocumentUploaded(doc);
              setShowUploadPanel(false);
            }}
            label={
              documents.length === 0
                ? 'Upload your first event rulebook PDF'
                : 'Add another rulebook PDF to your session'
            }
          />
        </section>
      )}

      {/* Modern SaaS Statistic Cards with animated count-up & stagger */}
      <section
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
        aria-label="Workspace statistics"
      >
        <StatCard
          label="Uploaded Rulebooks"
          value={documents.length}
          detail={
            documents.length === 0
              ? 'No PDFs in session yet'
              : 'Ready for instant Q&A'
          }
          icon={FileText}
          tone="violet"
          staggerIndex={0}
        />

        <StatCard
          label="Pages Indexed"
          value={totalPages}
          footnote={totalWords > 0 ? `${totalWords.toLocaleString()} words` : undefined}
          detail={
            totalPages === 0
              ? 'Page-level mapping on upload'
              : 'Exact source text preserved'
          }
          icon={Layers}
          tone="blue"
          staggerIndex={1}
        />

        <StatCard
          label="Questions Asked"
          value={totalQuestions}
          detail={
            totalQuestions === 0
              ? 'Ask any rule or deadline'
              : 'Across your current session'
          }
          icon={MessageSquareText}
          tone="cyan"
          staggerIndex={2}
        />

        <StatCard
          label="Verified Answers"
          value={verifiedAnswers}
          footnote={verifiedRate !== null ? `${verifiedRate}%` : undefined}
          detail={
            verifiedAnswers === 0
              ? 'Cross-checked against quotes'
              : 'Confirmed verbatim in source'
          }
          icon={CheckCircle2}
          tone="emerald"
          staggerIndex={3}
        />
      </section>

      {/* Main two-column workspace grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Recent Uploaded Documents */}
        <section
          style={{ '--stagger': 4 } as CSSProperties}
          className="stagger-item glass-surface flex flex-col rounded-2xl p-5 sm:p-6 lg:col-span-7"
        >
          <div className="flex items-center justify-between gap-3 pb-4 border-b border-white/[0.07]">
            <div>
              <h2 className="text-base font-semibold tracking-tight text-[#F8FAFC]">
                Recent Rulebooks
              </h2>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                Preview indexed PDFs or launch the assistant on any document.
              </p>
            </div>
            {documents.length > 0 && (
              <button
                type="button"
                onClick={() => onNavigate('documents')}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#38BDF8] transition-colors hover:bg-[#38BDF8]/10 hover:text-[#67E8F9]"
              >
                <span>View all</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {recentDocs.length === 0 ? (
            <div className="mt-5 flex-1">
              <EmptyState
                compact
                icon={BookOpen}
                title="No rulebooks uploaded yet"
                description="Upload a hackathon, symposium, or cultural fest PDF above to index every page and start asking verified questions."
                action={
                  <Button
                    variant="accent"
                    size="sm"
                    onClick={() => setShowUploadPanel(true)}
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Upload PDF</span>
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="mt-4 grid grid-cols-1 gap-3">
              {recentDocs.map((doc) => {
                const isActive = activeDoc?.id === doc.id;
                const firstSections = Array.from(
                  new Set(doc.pages.flatMap((p) => p.detectedSections))
                ).slice(0, 2);

                return (
                  <article
                    key={doc.id}
                    className={`group flex flex-col gap-3.5 rounded-2xl border p-3.5 transition-[transform,border-color,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-[1px] sm:flex-row sm:items-center sm:justify-between ${
                      isActive
                        ? 'border-[#38BDF8]/35 bg-[#121D3D]/80 shadow-[0_0_24px_-14px_rgba(56,189,248,0.55)] hover:border-[#38BDF8]/55'
                        : 'border-white/[0.08] bg-[#0B1126]/65 hover:border-[#8B5CF6]/40 hover:bg-[#101936]/80 hover:shadow-[0_12px_28px_-16px_rgba(139,92,246,0.45)]'
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3.5">
                      <DocThumbnail doc={doc} active={isActive} size="sm" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <h3 className="truncate text-sm font-semibold text-[#F8FAFC]">
                            {doc.filename}
                          </h3>
                          {isActive && (
                            <span className="shrink-0 whitespace-nowrap text-[11px] font-medium text-[#38BDF8]">
                              · Active
                            </span>
                          )}
                        </div>
                        <p className="mt-1 truncate text-xs text-[#94A3B8] tabular-nums">
                          {formatFileSize(doc.sizeBytes)} · {doc.totalPages}{' '}
                          {doc.totalPages === 1 ? 'page' : 'pages'} ·{' '}
                          {formatDateTime(doc.uploadedAt)}
                        </p>
                        {firstSections.length > 0 && (
                          <p className="mt-1 truncate text-[11px] text-[#A78BFA]/85">
                            {firstSections.join(' · ')}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onInspectDocument(doc)}
                      >
                        <Eye className="h-3.5 w-3.5 text-[#94A3B8]" aria-hidden="true" />
                        <span>Inspect</span>
                      </Button>
                      <Button
                        variant="accent"
                        size="sm"
                        onClick={() => onSelectDocumentForChat(doc.id)}
                      >
                        <MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Ask AI</span>
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Quick Question Suggestions & Workflow */}
        <section
          style={{ '--stagger': 5 } as CSSProperties}
          className="stagger-item glass-surface flex flex-col justify-between rounded-2xl p-5 sm:p-6 lg:col-span-5"
        >
          <div>
            <div className="border-b border-white/[0.07] pb-4">
              <h2 className="text-base font-semibold tracking-tight text-[#F8FAFC]">
                {activeInsights?.suggestedQuestions.length
                  ? 'Suggested Questions'
                  : 'Quick Prompts'}
              </h2>
              <p className="mt-0.5 truncate text-xs text-[#94A3B8]">
                {activeDoc
                  ? activeInsights?.suggestedQuestions.length
                    ? `Tailored to ${activeDoc.filename}`
                    : `Ask directly about ${activeDoc.filename}`
                  : 'Upload a rulebook PDF, then tap any prompt to start.'}
              </p>
            </div>

            <div className="mt-4 space-y-2">
              {(activeInsights?.suggestedQuestions.length
                ? activeInsights.suggestedQuestions.slice(0, 6).map((s) => s.question)
                : QUICK_QUESTIONS
              ).map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => onAskQuickQuestion(q)}
                  className="group flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0B1126]/65 px-3.5 py-2.5 text-left text-[13px] text-[#E2E8F0] transition-all duration-150 hover:border-[#38BDF8]/40 hover:bg-[#131F42]/85 hover:text-white"
                >
                  <span className="leading-snug">{q}</span>
                  <ArrowRight
                    className="h-3.5 w-3.5 shrink-0 text-[#64748B] transition-all duration-150 group-hover:translate-x-0.5 group-hover:text-[#38BDF8]"
                    aria-hidden="true"
                  />
                </button>
              ))}
            </div>
          </div>

          {/* Clean 3-step verification flow */}
          <div className="mt-6 rounded-xl border border-white/[0.07] bg-[#070B1A]/60 p-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#C4B5FD]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#34D399]" aria-hidden="true" />
              <span>How verification works</span>
            </div>
            <ol className="mt-3 space-y-2 text-xs leading-relaxed text-[#94A3B8]">
              <li className="flex gap-2.5">
                <span className="font-mono text-[11px] font-medium text-[#A78BFA] tabular-nums">
                  01
                </span>
                <span>Upload an official PDF rulebook — every page is indexed.</span>
              </li>
              <li className="flex gap-2.5">
                <span className="font-mono text-[11px] font-medium text-[#60A5FA] tabular-nums">
                  02
                </span>
                <span>Ask any rule, deadline, fee, or eligibility question naturally.</span>
              </li>
              <li className="flex gap-2.5">
                <span className="font-mono text-[11px] font-medium text-[#6EE7B7] tabular-nums">
                  03
                </span>
                <span>Review matched verbatim quotes and open exact cited pages.</span>
              </li>
            </ol>
          </div>
        </section>
      </div>
    </div>
  );
}
