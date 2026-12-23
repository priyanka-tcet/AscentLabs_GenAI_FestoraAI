import { useState } from 'react';
import {
  BookOpen,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { FestoraWordmark } from './FestoraLogo';
import { PageHeader, VerificationBadge } from './ui';

const ABOUT_VISUAL_URL =
  '/src/assets/images/festora_about_visual_1797689987916.jpg';

export function AboutView() {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 pb-10">
      <PageHeader
        eyebrow="Platform Overview"
        title="About Festora AI"
        description="Built to help college students, organizers, and hackathon teams interpret dense official rulebooks with verifiable source citations."
      />

      {/* Intro split showcase */}
      <section className="neon-frame overflow-hidden rounded-3xl bg-[#0B122A]">
        <div className="grid grid-cols-1 items-stretch md:grid-cols-12">
          <div className="relative flex flex-col justify-center p-6 sm:p-10 md:col-span-7">
            <div
              className="pointer-events-none absolute -left-16 -top-16 h-56 w-56 rounded-full bg-[#8B5CF6]/18 blur-[90px]"
              aria-hidden="true"
            />
            <div className="relative z-10">
              <FestoraWordmark />
              <h2
                className="mt-6 text-2xl font-semibold tracking-[-0.025em] text-[#F8FAFC] sm:text-3xl"
                style={{ textWrap: 'balance' }}
              >
                Your Events. Your Rules.{' '}
                <span className="brand-gradient-text">Simplified.</span>
              </h2>
              <p className="mt-3.5 max-w-xl text-sm leading-relaxed text-[#CBD5E1]/90 sm:text-[15px]">
                College festivals, hackathons, and symposiums publish lengthy PDF
                rulebooks packed with deadlines, eligibility requirements, submission
                formats, and penalties. Festora AI helps participants find clear
                plain-English answers in seconds — grounded strictly in the original
                document.
              </p>
            </div>
          </div>

          <div className="relative min-h-[260px] overflow-hidden bg-[#070B1A] md:col-span-5">
            {!imgFailed ? (
              <img
                src={ABOUT_VISUAL_URL}
                alt="Minimalist geometric open rulebook with a subtle violet-blue orbital ring"
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#162044] via-[#0B1126] to-[#1A2852] p-8">
                <BookOpen className="h-16 w-16 text-[#8B5CF6]/70" aria-hidden="true" />
              </div>
            )}
            <div
              className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0B122A]/60 via-transparent to-transparent md:bg-gradient-to-r md:from-[#0B122A]/75 md:via-transparent md:to-transparent"
              aria-hidden="true"
            />
          </div>
        </div>
      </section>

      {/* Core pillars */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {[
          {
            icon: BookOpen,
            title: 'Page-Preserving Extraction',
            body: 'Every uploaded PDF is parsed page by page so section headings and exact page numbers remain anchored to the original text.',
            iconColor: 'text-[#C4B5FD]',
            iconBg: 'bg-[#8B5CF6]/15 border-[#8B5CF6]/30',
          },
          {
            icon: ShieldCheck,
            title: 'Rule Verification Mode',
            body: 'Festora AI never marks an answer verified blindly. Every cited quote is matched against extracted source text before assigning a status.',
            iconColor: 'text-[#6EE7B7]',
            iconBg: 'bg-[#34D399]/14 border-[#34D399]/30',
          },
          {
            icon: Lock,
            title: 'Private Session Handling',
            body: 'Rulebooks and local OCR scans run entirely in ephemeral server memory — no external OCR services, no extra API keys, and never stored permanently on disk.',
            iconColor: 'text-[#7DD3FC]',
            iconBg: 'bg-[#38BDF8]/14 border-[#38BDF8]/30',
          },
        ].map((pillar) => {
          const Icon = pillar.icon;
          return (
            <div
              key={pillar.title}
              className="glass-surface glass-card-interactive rounded-2xl p-6"
            >
              <div
                className={`flex h-11 w-11 items-center justify-center rounded-xl border ${pillar.iconBg} ${pillar.iconColor}`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="mt-4 text-base font-semibold tracking-tight text-[#F8FAFC]">
                {pillar.title}
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-[#94A3B8] sm:text-[13.5px]">
                {pillar.body}
              </p>
            </div>
          );
        })}
      </section>

      {/* Verification Status Guide */}
      <section className="glass-surface rounded-2xl p-6 sm:p-7">
        <div className="border-b border-white/[0.07] pb-4">
          <h2 className="text-base font-semibold tracking-tight text-[#F8FAFC] sm:text-lg">
            Understanding Verification Statuses
          </h2>
          <p className="mt-1 text-xs text-[#94A3B8] sm:text-sm">
            Every AI response receives a transparent status based on actual evidence
            matched inside your uploaded PDF.
          </p>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="glass-card-interactive rounded-2xl border border-[#34D399]/25 bg-[#34D399]/[0.05] p-5">
            <VerificationBadge status="Verified" size="md" animate />
            <p className="mt-3 text-xs leading-relaxed text-[#CBD5E1]/90 sm:text-[13.5px]">
              Supporting verbatim quotes were matched directly in the extracted PDF
              text, and the rulebook clearly answers the question.
            </p>
          </div>

          <div className="glass-card-interactive rounded-2xl border border-amber-400/25 bg-amber-400/[0.05] p-5">
            <VerificationBadge status="Partially Verified" size="md" animate />
            <p className="mt-3 text-xs leading-relaxed text-[#CBD5E1]/90 sm:text-[13.5px]">
              Only part of the answer has matching source evidence, or the rulebook
              wording is incomplete or ambiguous.
            </p>
          </div>

          <div className="glass-card-interactive rounded-2xl border border-rose-400/25 bg-rose-500/[0.05] p-5">
            <VerificationBadge status="Not Verified" size="md" animate />
            <p className="mt-3 text-xs leading-relaxed text-[#CBD5E1]/90 sm:text-[13.5px]">
              The rule is not mentioned in the uploaded document or sufficient
              supporting evidence could not be confirmed.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
