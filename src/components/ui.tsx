import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ShieldAlert,
  type LucideIcon,
} from 'lucide-react';
import type { DocumentRecord, VerificationStatus } from '../types/festora';

/* -------------------------------------------------------------------------- */
/* Animated Number (lightweight rAF count-up, respects reduced motion)        */
/* -------------------------------------------------------------------------- */

interface AnimatedNumberProps {
  value: number;
  durationMs?: number;
}

export function AnimatedNumber({ value, durationMs = 460 }: AnimatedNumberProps) {
  const [display, setDisplay] = useState<number>(value);
  const prevRef = useRef<number>(0);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const from = prevRef.current;
    const to = value;
    prevRef.current = value;

    if (prefersReduced || from === to || !Number.isFinite(to)) {
      setDisplay(to);
      return;
    }

    let rafId = 0;
    const start = performance.now();

    const tick = (now: number) => {
      const elapsed = now - start;
      const progress = Math.min(elapsed / durationMs, 1);
      // Cubic ease-out for calm settling
      const eased = 1 - Math.pow(1 - progress, 3);
      const current = Math.round(from + (to - from) * eased);
      setDisplay(current);
      if (progress < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [value, durationMs]);

  return <>{display.toLocaleString()}</>;
}

/* -------------------------------------------------------------------------- */
/* Page Header                                                                */
/* -------------------------------------------------------------------------- */

interface PageHeaderProps {
  title: string;
  description: string;
  action?: ReactNode;
  eyebrow?: string;
}

export function PageHeader({ title, description, action, eyebrow }: PageHeaderProps) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow && (
          <p className="mb-1.5 text-xs font-medium tracking-wide text-[#A78BFA]">
            {eyebrow}
          </p>
        )}
        <h1
          className="text-2xl font-semibold tracking-[-0.025em] text-[#F8FAFC] sm:text-[30px] sm:leading-tight"
          style={{ textWrap: 'balance' }}
        >
          {title}
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-[#94A3B8]">
          {description}
        </p>
      </div>
      {action && (
        <div className="flex shrink-0 flex-wrap items-center gap-2.5">{action}</div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Buttons (subtle glow, gentle lift, crisp press feedback)                   */
/* -------------------------------------------------------------------------- */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'accent';
type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  children: ReactNode;
}

const BUTTON_VARIANT_STYLES: Record<ButtonVariant, string> = {
  primary:
    'brand-gradient-bg text-[#F8FAFC] font-semibold border border-white/15 shadow-[0_6px_22px_-8px_rgba(139,92,246,0.62)] hover:border-white/30 hover:shadow-[0_12px_28px_-8px_rgba(56,189,248,0.52)]',
  accent:
    'bg-[#8B5CF6]/18 text-[#DDD6FE] font-medium border border-[#8B5CF6]/40 hover:bg-[#8B5CF6]/28 hover:border-[#A78BFA]/65 hover:text-white hover:shadow-[0_8px_22px_-10px_rgba(139,92,246,0.65)]',
  secondary:
    'bg-[#131C3A]/85 text-[#F8FAFC] font-medium border border-white/12 hover:bg-[#1B2952] hover:border-[#38BDF8]/45 hover:shadow-[0_8px_20px_-12px_rgba(56,189,248,0.45)]',
  ghost:
    'bg-transparent text-[#94A3B8] font-medium border border-transparent hover:bg-white/[0.06] hover:text-[#F8FAFC]',
  danger:
    'bg-rose-500/12 text-rose-200 font-medium border border-rose-500/30 hover:bg-rose-500/22 hover:border-rose-400/55 hover:text-rose-100 hover:shadow-[0_8px_20px_-10px_rgba(251,113,133,0.45)]',
};

const BUTTON_SIZE_STYLES: Record<ButtonSize, string> = {
  sm: 'min-h-[36px] px-3 py-1.5 text-xs rounded-lg gap-1.5',
  md: 'min-h-[42px] px-4 py-2 text-sm rounded-xl gap-2',
  lg: 'min-h-[46px] px-5 py-2.5 text-sm rounded-xl gap-2',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  className = '',
  type = 'button',
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center whitespace-nowrap shrink-0 transition-[transform,background-color,border-color,color,box-shadow,opacity] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:not-disabled:-translate-y-[1px] active:not-disabled:translate-y-0 active:not-disabled:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 ${BUTTON_VARIANT_STYLES[variant]} ${BUTTON_SIZE_STYLES[size]} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* Statistic Card                                                             */
/* -------------------------------------------------------------------------- */

interface StatCardProps {
  label: string;
  value: number | string;
  detail: string;
  icon: LucideIcon;
  tone: 'violet' | 'blue' | 'cyan' | 'emerald';
  footnote?: string;
  staggerIndex?: number;
}

const STAT_TONE_MAP: Record<
  StatCardProps['tone'],
  { iconBg: string; iconColor: string; glow: string; bar: string }
> = {
  violet: {
    iconBg: 'bg-[#8B5CF6]/15 border-[#8B5CF6]/30',
    iconColor: 'text-[#C4B5FD]',
    glow: 'from-[#8B5CF6]/14 via-transparent to-transparent',
    bar: 'from-[#8B5CF6] to-[#3B82F6]',
  },
  blue: {
    iconBg: 'bg-[#3B82F6]/15 border-[#3B82F6]/30',
    iconColor: 'text-[#93C5FD]',
    glow: 'from-[#3B82F6]/14 via-transparent to-transparent',
    bar: 'from-[#3B82F6] to-[#38BDF8]',
  },
  cyan: {
    iconBg: 'bg-[#22D3EE]/14 border-[#22D3EE]/30',
    iconColor: 'text-[#67E8F9]',
    glow: 'from-[#22D3EE]/14 via-transparent to-transparent',
    bar: 'from-[#38BDF8] to-[#22D3EE]',
  },
  emerald: {
    iconBg: 'bg-[#34D399]/14 border-[#34D399]/30',
    iconColor: 'text-[#6EE7B7]',
    glow: 'from-[#34D399]/14 via-transparent to-transparent',
    bar: 'from-[#34D399] to-[#22D3EE]',
  },
};

export function StatCard({
  label,
  value,
  detail,
  icon: Icon,
  tone,
  footnote,
  staggerIndex = 0,
}: StatCardProps) {
  const styles = STAT_TONE_MAP[tone];
  const staggerStyle = { '--stagger': staggerIndex } as CSSProperties;

  return (
    <div
      style={staggerStyle}
      className="stagger-item glass-surface glass-card-interactive relative overflow-hidden rounded-2xl p-5"
    >
      {/* Subtle corner radiance */}
      <div
        className={`pointer-events-none absolute inset-0 bg-gradient-to-br ${styles.glow} opacity-80 transition-opacity duration-200`}
        aria-hidden="true"
      />
      {/* Delicate top hairline accent */}
      <div
        className={`pointer-events-none absolute inset-x-0 top-0 h-[1.5px] bg-gradient-to-r ${styles.bar} opacity-50`}
        aria-hidden="true"
      />

      <div className="relative z-10">
        <div className="flex items-start justify-between gap-3">
          <p className="text-[13px] font-medium text-[#94A3B8]">{label}</p>
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition-transform duration-200 group-hover:scale-105 ${styles.iconBg} ${styles.iconColor}`}
          >
            <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
          </div>
        </div>

        <div className="mt-3 flex items-baseline gap-2.5">
          <p className="text-3xl font-semibold tracking-[-0.03em] text-[#F8FAFC] tabular-nums sm:text-[34px]">
            {typeof value === 'number' ? <AnimatedNumber value={value} /> : value}
          </p>
          {footnote && (
            <span className="text-xs font-medium text-[#64748B] tabular-nums">
              {footnote}
            </span>
          )}
        </div>

        <p className="mt-1.5 text-xs leading-snug text-[#94A3B8]">{detail}</p>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Verification Badge (distinct subtle entrance animations per status)        */
/* -------------------------------------------------------------------------- */

interface VerificationBadgeProps {
  status: VerificationStatus;
  size?: 'sm' | 'md';
  animate?: boolean;
}

export function VerificationBadge({
  status,
  size = 'sm',
  animate = false,
}: VerificationBadgeProps) {
  const isVerified = status === 'Verified';
  const isPartial = status === 'Partially Verified';

  const Icon = isVerified
    ? CheckCircle2
    : isPartial
      ? AlertCircle
      : ShieldAlert;

  const classes = isVerified
    ? 'border-[#34D399]/40 bg-[#34D399]/12 text-[#6EE7B7] shadow-[0_0_16px_-6px_rgba(52,211,153,0.6)]'
    : isPartial
      ? 'border-amber-400/40 bg-amber-400/12 text-amber-200 shadow-[0_0_16px_-6px_rgba(251,191,36,0.55)]'
      : 'border-rose-400/40 bg-rose-500/12 text-rose-200 shadow-[0_0_16px_-6px_rgba(251,113,133,0.55)]';

  const animClass = animate
    ? isVerified
      ? 'animate-badge-verified'
      : isPartial
        ? 'animate-badge-partial'
        : 'animate-badge-unverified'
    : '';

  const sizeClass =
    size === 'md'
      ? 'px-3 py-1.5 text-xs gap-1.5 rounded-lg'
      : 'px-2.5 py-1 text-[11px] gap-1.5 rounded-md';

  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap border font-semibold tracking-tight transition-colors duration-200 ${classes} ${sizeClass} ${animClass}`}
    >
      <Icon
        className={size === 'md' ? 'h-3.5 w-3.5 shrink-0' : 'h-3 w-3 shrink-0'}
        aria-hidden="true"
      />
      <span>{status}</span>
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Document Miniature Preview Visual                                          */
/* -------------------------------------------------------------------------- */

interface DocThumbnailProps {
  doc: DocumentRecord;
  active?: boolean;
  size?: 'sm' | 'md';
}

export function DocThumbnail({ doc, active = false, size = 'md' }: DocThumbnailProps) {
  const dims =
    size === 'sm'
      ? 'h-12 w-10 rounded-lg p-1.5'
      : 'h-16 w-[52px] rounded-xl p-2';

  return (
    <div
      aria-hidden="true"
      className={`relative flex shrink-0 flex-col justify-between overflow-hidden border transition-all duration-200 ${dims} ${
        active
          ? 'border-[#38BDF8]/55 bg-gradient-to-b from-[#1E2B57] to-[#0E1633] shadow-[0_0_20px_-6px_rgba(56,189,248,0.5)]'
          : 'border-white/12 bg-gradient-to-b from-[#172146] to-[#0C132A]'
      }`}
    >
      <div
        className={`h-0.5 w-full rounded-full ${
          active
            ? 'bg-gradient-to-r from-[#8B5CF6] via-[#3B82F6] to-[#22D3EE]'
            : 'bg-gradient-to-r from-[#8B5CF6]/70 to-[#38BDF8]/50'
        }`}
      />
      <div className="space-y-1">
        <div className="h-[2px] w-4/5 rounded-full bg-white/35" />
        <div className="h-[2px] w-full rounded-full bg-white/18" />
        <div className="h-[2px] w-3/5 rounded-full bg-white/18" />
        {size === 'md' && <div className="h-[2px] w-4/5 rounded-full bg-white/12" />}
      </div>
      <div className="flex items-center justify-between">
        <span className="font-mono text-[8px] font-medium tracking-tight text-[#A78BFA]">
          PDF
        </span>
        <span className="font-mono text-[8px] text-[#94A3B8] tabular-nums">
          {doc.totalPages}p
        </span>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Empty State                                                                */
/* -------------------------------------------------------------------------- */

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: ReactNode;
  compact?: boolean;
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  compact = false,
}: EmptyStateProps) {
  return (
    <div
      className={`animate-fade-up flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/12 bg-[#070B1A]/45 text-center ${
        compact ? 'px-5 py-9' : 'px-6 py-14 sm:py-16'
      }`}
    >
      <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl border border-[#8B5CF6]/25 bg-gradient-to-br from-[#8B5CF6]/16 via-[#3B82F6]/10 to-[#22D3EE]/12 text-[#C4B5FD] shadow-[0_0_30px_-10px_rgba(139,92,246,0.5)]">
        <Icon className="h-6 w-6" aria-hidden="true" />
      </div>
      <h3 className="mt-4 text-base font-semibold text-[#F8FAFC]">{title}</h3>
      <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[#94A3B8] sm:text-sm">
        {description}
      </p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
