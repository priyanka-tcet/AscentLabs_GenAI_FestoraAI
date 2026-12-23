import { useId } from 'react';

interface FestoraIconProps {
  size?: number;
  className?: string;
}

/**
 * Original minimalist geometric logo combining an open book,
 * an AI sparkle, and a subtle orbit element in a violet-to-blue gradient.
 */
export function FestoraIcon({ size = 36, className = '' }: FestoraIconProps) {
  const uid = useId().replace(/:/g, '');
  const gradMain = `festora-grad-${uid}`;
  const gradOrbit = `festora-orbit-${uid}`;
  const gradBg = `festora-bg-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradBg} x1="4" y1="4" x2="44" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1B2347" />
          <stop offset="100%" stopColor="#0E142D" />
        </linearGradient>
        <linearGradient id={gradMain} x1="10" y1="12" x2="38" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#C4B5FD" />
          <stop offset="48%" stopColor="#8B5CF6" />
          <stop offset="100%" stopColor="#38BDF8" />
        </linearGradient>
        <linearGradient id={gradOrbit} x1="6" y1="30" x2="42" y2="16" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#8B5CF6" stopOpacity="0.25" />
          <stop offset="50%" stopColor="#38BDF8" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#C4B5FD" stopOpacity="0.2" />
        </linearGradient>
      </defs>

      {/* Rounded geometric icon plate */}
      <rect
        x="2"
        y="2"
        width="44"
        height="44"
        rx="12"
        fill={`url(#${gradBg})`}
        stroke={`url(#${gradMain})`}
        strokeOpacity="0.38"
        strokeWidth="1.25"
      />

      {/* Subtle tilted orbital arc */}
      <ellipse
        cx="24"
        cy="25"
        rx="18.5"
        ry="7.5"
        transform="rotate(-24 24 25)"
        stroke={`url(#${gradOrbit})`}
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeDasharray="62 18"
      />

      {/* Minimalist open book */}
      <path
        d="M12.5 22.2C16.2 20.6 20.4 21 24 23.4V35.2C20.4 33 16.3 32.6 12.5 34V22.2Z"
        stroke={`url(#${gradMain})`}
        strokeWidth="1.9"
        strokeLinejoin="round"
        fill="#8B5CF6"
        fillOpacity="0.16"
      />
      <path
        d="M35.5 22.2C31.8 20.6 27.6 21 24 23.4V35.2C27.6 33 31.7 32.6 35.5 34V22.2Z"
        stroke={`url(#${gradMain})`}
        strokeWidth="1.9"
        strokeLinejoin="round"
        fill="#38BDF8"
        fillOpacity="0.14"
      />

      {/* AI four-point geometric sparkle rising from the spine */}
      <path
        d="M24 9.5L25.65 14.35L30.5 16L25.65 17.65L24 22.5L22.35 17.65L17.5 16L22.35 14.35L24 9.5Z"
        fill={`url(#${gradMain})`}
      />

      {/* Tiny orbit node */}
      <circle cx="38.2" cy="17.8" r="1.5" fill="#38BDF8" />
    </svg>
  );
}

interface FestoraWordmarkProps {
  compact?: boolean;
}

export function FestoraWordmark({ compact = false }: FestoraWordmarkProps) {
  return (
    <div className="flex items-center gap-3 select-none">
      <FestoraIcon size={compact ? 32 : 36} className="shrink-0" />
      <div className="min-w-0 leading-none">
        <div className="flex items-baseline gap-1 whitespace-nowrap">
          <span className="text-[18px] font-semibold tracking-[-0.02em] text-[#F8FAFC]">
            Festora
          </span>
          <span className="text-[18px] font-semibold tracking-[-0.02em] brand-gradient-text">
            AI
          </span>
        </div>
      </div>
    </div>
  );
}
