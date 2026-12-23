import type { ExtractionConflict } from '../src/types/festora.ts';

interface ExtractedEntity {
  type: 'time' | 'date' | 'amount';
  normalizedKey: string;
  displayValue: string;
  subject: string;
  subjectTokens: Set<string>;
  line: string;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were',
  'will', 'shall', 'must', 'per', 'all', 'day', 'time', 'slot', 'date', 'event',
  'venue', 'hall', 'room', 'stage', 'hrs', 'hr', 'ist', 'fee', 'fees', 'inr', 'rs',
]);

// Matches 12-hour times (10:00 AM, 9.30 pm, and OCR colon-dropped "11 30 AM") and 24-hour times (14:00, 09:30)
const TIME_REGEX =
  /\b(?:(?:0?[1-9]|1[0-2])\s*[:.\s]\s*[0-5]\d\s*(?:a\.?\s*m\.?|p\.?\s*m\.?)|(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*(?:hrs?|ist))?)\b/gi;

// Matches numeric dates (15/03/2026, 15-03) and named month dates (15 March, March 15, 2026)
const DATE_REGEX =
  /\b(?:\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*(?:\s+\d{4})?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?)\b/gi;

// Matches fees / prize amounts (INR 500, Rs. 1,500, ₹300, $50)
const AMOUNT_REGEX = /(?:(?:inr|rs\.?|usd|eur)\s*[\d,]+(?:\.\d{1,2})?|[₹$€£]\s*[\d,]+(?:\.\d{1,2})?)/gi;

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', sept: '09', oct: '10', nov: '11', dec: '12',
};

function normalizeTimeValue(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/\./g, (m, offset, str) => {
    const before = str[offset - 1];
    const after = str[offset + 1];
    return /\d/.test(before || '') && /\d/.test(after || '') ? ':' : '';
  }).replace(/\s+/g, ' ').trim();

  const match12 = cleaned.match(/^(\d{1,2})\s*[:\s]\s*(\d{2})\s*([ap]m)$/);
  if (match12) {
    let h = Number(match12[1]);
    const min = match12[2];
    const meridiem = match12[3];
    if (meridiem === 'pm' && h < 12) h += 12;
    if (meridiem === 'am' && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${min}`;
  }

  const match24 = cleaned.match(/^(\d{1,2}):(\d{2})/);
  if (match24) {
    return `${String(Number(match24[1])).padStart(2, '0')}:${match24[2]}`;
  }
  return cleaned;
}

function normalizeDateValue(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  const numMatch = cleaned.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/);
  if (numMatch) {
    const d = numMatch[1].padStart(2, '0');
    const m = numMatch[2].padStart(2, '0');
    return `${d}-${m}${numMatch[3] ? `-${numMatch[3].slice(-2)}` : ''}`;
  }

  const dmMatch = cleaned.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?$/);
  if (dmMatch && MONTHS[dmMatch[2].slice(0, 3)]) {
    return `${dmMatch[1].padStart(2, '0')}-${MONTHS[dmMatch[2].slice(0, 3)]}${
      dmMatch[3] ? `-${dmMatch[3].slice(-2)}` : ''
    }`;
  }

  const mdMatch = cleaned.match(/^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?$/);
  if (mdMatch && MONTHS[mdMatch[1].slice(0, 3)]) {
    return `${mdMatch[2].padStart(2, '0')}-${MONTHS[mdMatch[1].slice(0, 3)]}${
      mdMatch[3] ? `-${mdMatch[3].slice(-2)}` : ''
    }`;
  }

  return cleaned;
}

function normalizeAmountValue(raw: string): string {
  const digits = raw.replace(/[^\d.]/g, '');
  const num = Number.parseFloat(digits);
  return Number.isFinite(num) ? String(num) : raw.toLowerCase().replace(/\s+/g, '');
}

function extractSubject(line: string): { subject: string; tokens: Set<string> } {
  // Strip markdown pipes, times, dates, and currency amounts to isolate event/row name
  const stripped = line
    .replace(/\|/g, ' ')
    .replace(TIME_REGEX, ' ')
    .replace(DATE_REGEX, ' ')
    .replace(AMOUNT_REGEX, ' ')
    .replace(/[-–—:/]+/g, ' ')
    .replace(/\b(?:am|pm|hrs?|ist|to|at|on|inr|rs\.?)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const words = stripped
    .split(' ')
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ''))
    .filter((w) => w.length >= 2);

  const meaningful = words.filter((w) => !STOP_WORDS.has(w.toLowerCase()));
  const subject = (meaningful.slice(0, 5).join(' ') || words.slice(0, 4).join(' ') || 'Schedule item').trim();
  const tokens = new Set(meaningful.map((w) => w.toLowerCase()));
  return { subject, tokens };
}

function extractEntities(text: string): ExtractedEntity[] {
  const entities: ExtractedEntity[] = [];
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^\|\s*---/.test(l));

  for (const line of lines) {
    const { subject, tokens } = extractSubject(line);
    // Require at least one meaningful word anchor so we can compare matching rows/events reliably
    if (tokens.size === 0) continue;

    for (const m of line.matchAll(TIME_REGEX)) {
      const displayValue = m[0].replace(/\s+/g, ' ').trim();
      entities.push({
        type: 'time',
        normalizedKey: normalizeTimeValue(displayValue),
        displayValue,
        subject,
        subjectTokens: tokens,
        line: line.replace(/\|/g, ' | ').replace(/\s+/g, ' ').trim(),
      });
    }
    for (const m of line.matchAll(DATE_REGEX)) {
      const displayValue = m[0].replace(/\s+/g, ' ').trim();
      entities.push({
        type: 'date',
        normalizedKey: normalizeDateValue(displayValue),
        displayValue,
        subject,
        subjectTokens: tokens,
        line: line.replace(/\|/g, ' | ').replace(/\s+/g, ' ').trim(),
      });
    }
    for (const m of line.matchAll(AMOUNT_REGEX)) {
      const displayValue = m[0].replace(/\s+/g, ' ').trim();
      entities.push({
        type: 'amount',
        normalizedKey: normalizeAmountValue(displayValue),
        displayValue,
        subject,
        subjectTokens: tokens,
        line: line.replace(/\|/g, ' | ').replace(/\s+/g, ' ').trim(),
      });
    }
  }

  return entities;
}

function computeTokenOverlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let hits = 0;
  for (const tok of a) {
    if (b.has(tok)) hits++;
  }
  return hits / Math.min(a.size, b.size);
}

/**
 * Compares native PDF text and OCR text on a mixed page to detect conflicting
 * event timings, dates, or monetary amounts for the same event/row subject.
 * Never silently discards either value — returns explicit structured conflicts.
 */
export function detectExtractionConflicts(
  nativeText: string,
  ocrText: string
): ExtractionConflict[] {
  if (!nativeText.trim() || !ocrText.trim()) return [];

  const nativeEntities = extractEntities(nativeText);
  const ocrEntities = extractEntities(ocrText);
  if (nativeEntities.length === 0 || ocrEntities.length === 0) return [];

  const conflicts: ExtractionConflict[] = [];
  const seenKeys = new Set<string>();

  for (const nativeEnt of nativeEntities) {
    // Check if the exact same normalized value already appears on a matching OCR line
    const sameTypeOcr = ocrEntities.filter((oe) => oe.type === nativeEnt.type);
    const matchedSubjectOcr = sameTypeOcr.filter(
      (oe) => computeTokenOverlap(nativeEnt.subjectTokens, oe.subjectTokens) >= 0.6
    );

    if (matchedSubjectOcr.length === 0) continue;

    // Match OCR lines about the same event/row subject with a DIFFERENT value!
    // Exclude OCR lines that already contain nativeEnt.normalizedKey (prevents false
    // conflicts between start/end times inside the same matching "09:00 AM - 12:00 PM" row).
    const nativeKeysByLine = new Map<string, Set<string>>();
    for (const oe of matchedSubjectOcr) {
      let set = nativeKeysByLine.get(oe.line);
      if (!set) {
        set = new Set<string>();
        nativeKeysByLine.set(oe.line, set);
      }
      set.add(oe.normalizedKey);
    }

    const conflictingOcr = matchedSubjectOcr.filter(
      (oe) =>
        oe.normalizedKey !== nativeEnt.normalizedKey &&
        !nativeKeysByLine.get(oe.line)?.has(nativeEnt.normalizedKey)
    );
    if (conflictingOcr.length === 0) continue;

    // Pick the conflicting OCR line with highest subject overlap
    const bestOcr = conflictingOcr.sort(
      (a, b) =>
        computeTokenOverlap(nativeEnt.subjectTokens, b.subjectTokens) -
        computeTokenOverlap(nativeEnt.subjectTokens, a.subjectTokens)
    )[0];

    const dedupKey = [
      nativeEnt.type,
      nativeEnt.normalizedKey,
      bestOcr.normalizedKey,
      nativeEnt.subject.toLowerCase(),
    ].join('|');

    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    conflicts.push({
      type: nativeEnt.type,
      subject: nativeEnt.subject,
      nativeValue: nativeEnt.displayValue,
      ocrValue: bestOcr.displayValue,
      nativeSnippet: nativeEnt.line.slice(0, 180),
      ocrSnippet: bestOcr.line.slice(0, 180),
      severity: nativeEnt.type === 'time' || nativeEnt.type === 'amount' ? 'high' : 'medium',
    });

    if (conflicts.length >= 12) break;
  }

  return conflicts;
}
