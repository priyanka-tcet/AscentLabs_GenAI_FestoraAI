import { Fragment } from 'react';

interface CitationTextProps {
  text: string;
  totalPages: number;
  onJumpToPage: (pageNumber: number) => void;
}

// Matches explicit page citations such as "Page 3", "page 12", "p. 4", "p.4", "(Page 2)"
const PAGE_REF_REGEX = /\b(pages?|pp?\.)\s*(\d{1,4})(?!\d)/gi;

/**
 * Safely converts inline PDF page references into clickable jump buttons
 * using React elements only (never injects raw HTML).
 */
export function CitationText({ text, totalPages, onJumpToPage }: CitationTextProps) {
  if (!text) return null;

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  PAGE_REF_REGEX.lastIndex = 0;

  while ((match = PAGE_REF_REGEX.exec(text)) !== null) {
    const start = match.index;
    const rawMatch = match[0];
    const pageNum = Number.parseInt(match[2], 10);

    if (start > lastIndex) {
      nodes.push(<Fragment key={`t-${lastIndex}`}>{text.slice(lastIndex, start)}</Fragment>);
    }

    if (Number.isInteger(pageNum) && pageNum >= 1 && pageNum <= Math.max(1, totalPages)) {
      nodes.push(
        <button
          key={`p-${start}-${pageNum}`}
          type="button"
          onClick={() => onJumpToPage(pageNum)}
          title={`Open page ${pageNum} in the PDF viewer`}
          className="mx-0.5 inline-flex items-baseline rounded-md border border-[#38BDF8]/35 bg-[#38BDF8]/12 px-1.5 py-0.5 font-mono text-[0.86em] font-medium text-[#7DD3FC] underline decoration-[#38BDF8]/40 underline-offset-2 transition-colors hover:border-[#38BDF8]/65 hover:bg-[#38BDF8]/22 hover:text-[#E0F2FE] tabular-nums"
        >
          {rawMatch}
        </button>
      );
    } else {
      nodes.push(<Fragment key={`u-${start}`}>{rawMatch}</Fragment>);
    }

    lastIndex = start + rawMatch.length;
  }

  if (lastIndex < text.length) {
    nodes.push(<Fragment key={`end-${lastIndex}`}>{text.slice(lastIndex)}</Fragment>);
  }

  return <>{nodes}</>;
}
