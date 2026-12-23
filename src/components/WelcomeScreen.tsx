import {
  ArrowRight,
  Clock,
  Cloud,
  Loader2,
  Lock,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { FestoraWordmark } from './FestoraLogo';
import { Button } from './ui';

interface WelcomeScreenProps {
  onContinueGuest: () => void;
  onSignInGoogle: () => Promise<void>;
  signingIn: boolean;
  errorMessage: string | null;
}

export function WelcomeScreen({
  onContinueGuest,
  onSignInGoogle,
  signingIn,
  errorMessage,
}: WelcomeScreenProps) {
  return (
    <div className="relative flex min-h-screen w-full items-center justify-center overflow-x-clip bg-[#070B1A] px-4 py-10 text-[#F8FAFC] sm:px-6">
      {/* Ambient aurora backdrop matching the workspace */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        <div className="bg-mesh-grid absolute inset-0 opacity-75" />
        <div className="animate-aurora-a absolute -top-40 left-1/4 h-[520px] w-[520px] rounded-full bg-[#8B5CF6]/15 blur-[140px]" />
        <div className="animate-aurora-b absolute bottom-0 right-1/4 h-[460px] w-[460px] rounded-full bg-[#3B82F6]/14 blur-[140px]" />
        <div className="animate-aurora-c absolute top-1/3 -left-24 h-[380px] w-[380px] rounded-full bg-[#22D3EE]/12 blur-[140px]" />
      </div>

      <main className="relative z-10 w-full max-w-4xl">
        <div className="flex flex-col items-center text-center">
          <FestoraWordmark />
          <h1 className="mt-6 max-w-2xl text-3xl font-semibold tracking-tight text-[#F8FAFC] sm:text-4xl">
            Verified answers from every college fest rulebook
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-[#94A3B8] sm:text-base">
            Upload official PDF rulebooks, extract scanned schedules with local OCR, and verify every AI citation page by page.
          </p>
        </div>

        {/* Dual access cards */}
        <div className="mt-9 grid grid-cols-1 gap-5 md:grid-cols-2">
          {/* Option 1: Continue as Guest */}
          <section className="glass-surface flex flex-col justify-between rounded-2xl border border-white/[0.1] p-6 transition-all duration-200 hover:border-[#38BDF8]/40 hover:shadow-[0_18px_40px_-20px_rgba(56,189,248,0.4)]">
            <div>
              <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#38BDF8]/30 bg-[#38BDF8]/12 text-[#7DD3FC]">
                <UserRound className="h-6 w-6" aria-hidden="true" />
              </div>

              <h2 className="mt-5 text-xl font-semibold text-[#F8FAFC]">
                Continue as Guest
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-[#94A3B8]">
                Start immediately with no account required. Upload PDFs, run OCR, ask AI questions, and inspect citations right away.
              </p>

              <ul className="mt-5 space-y-2.5 text-xs text-[#CBD5E1]">
                <li className="flex items-start gap-2.5">
                  <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
                  <span>
                    <strong className="font-medium text-amber-200">Temporary session data:</strong>{' '}
                    Guest documents and chat history are never permanently stored and automatically expire after inactivity.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#38BDF8]" aria-hidden="true" />
                  <span>
                    Isolated to your current browser session only.
                  </span>
                </li>
              </ul>
            </div>

            <div className="mt-7">
              <Button
                variant="secondary"
                size="lg"
                onClick={onContinueGuest}
                disabled={signingIn}
                className="w-full justify-center"
              >
                <span>Continue as Guest</span>
                <ArrowRight className="h-4 w-4 text-[#38BDF8]" aria-hidden="true" />
              </Button>
            </div>
          </section>

          {/* Option 2: Sign in with Google */}
          <section className="glass-surface relative flex flex-col justify-between overflow-hidden rounded-2xl border border-[#8B5CF6]/40 bg-gradient-to-br from-[#141D3F]/90 via-[#0E1530]/90 to-[#0B1228]/90 p-6 shadow-[0_18px_48px_-20px_rgba(139,92,246,0.5)] transition-all duration-200 hover:border-[#A78BFA]/65">
            <div
              className="pointer-events-none absolute -right-14 -top-14 h-40 w-40 rounded-full bg-[#8B5CF6]/20 blur-3xl"
              aria-hidden="true"
            />
            <div className="relative z-10">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#8B5CF6]/40 bg-gradient-to-br from-[#8B5CF6]/28 to-[#3B82F6]/20 text-[#DDD6FE]">
                <Cloud className="h-6 w-6" aria-hidden="true" />
              </div>

              <h2 className="mt-5 text-xl font-semibold text-[#F8FAFC]">
                Sign in with Google
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-[#CBD5E1]">
                Save your uploaded PDFs, extracted pages, OCR tables, and chat history privately so you can pick up right where you left off anytime.
              </p>

              <ul className="mt-5 space-y-2.5 text-xs text-[#CBD5E1]">
                <li className="flex items-start gap-2.5">
                  <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#34D399]" aria-hidden="true" />
                  <span>
                    <strong className="font-medium text-[#6EE7B7]">Strictly private library:</strong>{' '}
                    Every saved PDF and conversation is locked to your unique Google account ID with zero public links.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#A78BFA]" aria-hidden="true" />
                  <span>
                    Delete saved documents or chat history permanently anytime.
                  </span>
                </li>
              </ul>
            </div>

            <div className="relative z-10 mt-7">
              <Button
                variant="primary"
                size="lg"
                onClick={() => void onSignInGoogle()}
                disabled={signingIn}
                className="w-full justify-center"
              >
                {signingIn ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Signing in with Google…</span>
                  </>
                ) : (
                  <>
                    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="#FFFFFF"
                        d="M21.35 11.1h-9.18v2.92h5.27c-.23 1.24-.92 2.29-1.96 3v2.49h3.17c1.86-1.71 2.93-4.23 2.93-7.21 0-.41-.04-.81-.1-1.2h-.13z"
                      />
                      <path
                        fill="#FFFFFF"
                        d="M12.17 22c2.65 0 4.88-.88 6.51-2.38l-3.17-2.49c-.88.59-2.01.94-3.34.94-2.56 0-4.73-1.73-5.51-4.05H3.38v2.56A9.82 9.82 0 0 0 12.17 22z"
                      />
                      <path
                        fill="#FFFFFF"
                        d="M6.66 14.02A5.9 5.9 0 0 1 6.35 12c0-.7.12-1.38.31-2.02V7.42H3.38A9.82 9.82 0 0 0 2.35 12c0 1.58.38 3.07 1.03 4.42l3.28-2.4z"
                      />
                      <path
                        fill="#FFFFFF"
                        d="M12.17 5.93c1.44 0 2.74.5 3.76 1.47l2.82-2.82C17.04 2.99 14.82 2 12.17 2A9.82 9.82 0 0 0 3.38 7.42l3.28 2.56c.78-2.32 2.95-4.05 5.51-4.05z"
                      />
                    </svg>
                    <span>Sign in with Google</span>
                  </>
                )}
              </Button>
            </div>
          </section>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="mx-auto mt-5 max-w-xl rounded-xl border border-rose-500/35 bg-rose-500/12 px-4 py-3 text-center text-xs leading-relaxed text-rose-200 sm:text-sm"
          >
            {errorMessage}
          </div>
        )}

        <p className="mt-7 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[11.5px] text-[#64748B]">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
            <span>Access-controlled private PDF storage</span>
          </span>
          <span aria-hidden="true">·</span>
          <span>Server-side AI verification</span>
          <span aria-hidden="true">·</span>
          <span>PDF limit 20 MB</span>
        </p>
      </main>
    </div>
  );
}
