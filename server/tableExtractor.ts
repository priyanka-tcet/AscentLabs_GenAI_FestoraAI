import type { ExtractedTable } from '../src/types/festora.ts';

export interface PositionedToken {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  height: number;
  confidence?: number;
}

interface VisualRow {
  yCenter: number;
  yMin: number;
  yMax: number;
  height: number;
  tokens: PositionedToken[];
}

interface RowCell {
  text: string;
  x0: number;
  x1: number;
  confidence?: number;
}

const HEADER_KEYWORD_RE =
  /^(?:sr\.?|s\.?\s*no\.?|sl\.?\s*no\.?|no\.?|#|id|event|events|event\s*name|competition|activity|session|program|round|title|name|date|day|time|timing|timings|slot|time\s*slot|schedule|start|end|from|to|duration|venue|location|room|hall|stage|fee|fees|entry\s*fee|prize|prizes|team|team\s*size|members|coordinator|contact|remarks|notes|category|track|eligibility)$/i;

const HEADER_TOKEN_RE =
  /(?:^|\b)(?:sr|s\.?no|sl\.?no|event|competition|activity|session|program|round|date|day|time|timing|slot|venue|location|hall|room|stage|fee|prize|team|category|track|duration|coordinator)(?:\b|$)/i;

function computeMedian(values: number[]): number {
  if (values.length === 0) return 12;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Groups positioned tokens into top-to-bottom visual rows using adaptive Y tolerance,
 * preserving strict left-to-right reading order within each row.
 */
function groupIntoVisualRows(tokens: PositionedToken[]): VisualRow[] {
  const clean = tokens
    .map((t) => ({ ...t, text: t.text.trim() }))
    .filter((t) => t.text.length > 0 && Number.isFinite(t.x0) && Number.isFinite(t.y0));

  if (clean.length === 0) return [];

  const medianH = Math.max(4, computeMedian(clean.map((t) => Math.max(4, t.height || t.y1 - t.y0))));
  const yTolerance = medianH * 0.58;

  // Sort by vertical center first, then x0
  const sorted = [...clean].sort((a, b) => {
    const ya = (a.y0 + a.y1) / 2;
    const yb = (b.y0 + b.y1) / 2;
    if (Math.abs(ya - yb) > yTolerance * 0.5) return ya - yb;
    return a.x0 - b.x0;
  });

  const rows: VisualRow[] = [];
  for (const tok of sorted) {
    const tokCenter = (tok.y0 + tok.y1) / 2;
    let bestRow: VisualRow | null = null;
    let bestDist = Infinity;

    // Search recent rows (since sorted by y)
    for (let i = rows.length - 1; i >= Math.max(0, rows.length - 6); i--) {
      const row = rows[i];
      const dist = Math.abs(tokCenter - row.yCenter);
      const allowed = Math.max(yTolerance, Math.min(row.height, tok.height || medianH) * 0.65);
      if (dist <= allowed && dist < bestDist) {
        bestDist = dist;
        bestRow = row;
      }
    }

    if (bestRow) {
      bestRow.tokens.push(tok);
      const n = bestRow.tokens.length;
      bestRow.yCenter = (bestRow.yCenter * (n - 1) + tokCenter) / n;
      bestRow.yMin = Math.min(bestRow.yMin, tok.y0);
      bestRow.yMax = Math.max(bestRow.yMax, tok.y1);
      bestRow.height = Math.max(bestRow.height, tok.height || tok.y1 - tok.y0);
    } else {
      rows.push({
        yCenter: tokCenter,
        yMin: tok.y0,
        yMax: tok.y1,
        height: Math.max(4, tok.height || tok.y1 - tok.y0),
        tokens: [tok],
      });
    }
  }

  for (const row of rows) {
    row.tokens.sort((a, b) => a.x0 - b.x0);
  }
  rows.sort((a, b) => a.yCenter - b.yCenter);
  return rows;
}

/**
 * Computes typical inter-word gap and splits a visual row into cell spans
 * whenever there is a column-like horizontal gap between tokens.
 */
function splitRowIntoCells(row: VisualRow, colGapThreshold: number): RowCell[] {
  if (row.tokens.length === 0) return [];
  const cells: RowCell[] = [];
  let current: RowCell = {
    text: row.tokens[0].text,
    x0: row.tokens[0].x0,
    x1: row.tokens[0].x1,
    confidence: row.tokens[0].confidence,
  };
  let confSum = row.tokens[0].confidence ?? 0;
  let confCount = typeof row.tokens[0].confidence === 'number' ? 1 : 0;

  for (let i = 1; i < row.tokens.length; i++) {
    const prev = row.tokens[i - 1];
    const curr = row.tokens[i];
    const gap = curr.x0 - prev.x1;

    // Also split on explicit pipe separators sometimes rendered by PDFs/OCR borders
    const isPipeDivider = prev.text === '|' || curr.text === '|';

    if (gap >= colGapThreshold || isPipeDivider) {
      if (confCount > 0) current.confidence = Math.round(confSum / confCount);
      const cleaned = current.text.replace(/^\|+|\|+$/g, '').trim();
      if (cleaned) {
        cells.push({ ...current, text: cleaned });
      }
      if (curr.text === '|') {
        current = { text: '', x0: curr.x1, x1: curr.x1 };
        confSum = 0;
        confCount = 0;
      } else {
        current = { text: curr.text, x0: curr.x0, x1: curr.x1, confidence: curr.confidence };
        confSum = curr.confidence ?? 0;
        confCount = typeof curr.confidence === 'number' ? 1 : 0;
      }
    } else {
      const sep = current.text ? ' ' : '';
      current.text = `${current.text}${sep}${curr.text}`.trim();
      current.x1 = Math.max(current.x1, curr.x1);
      if (typeof curr.confidence === 'number') {
        confSum += curr.confidence;
        confCount++;
      }
    }
  }

  if (confCount > 0) current.confidence = Math.round(confSum / confCount);
  const lastCleaned = current.text.replace(/^\|+|\|+$/g, '').trim();
  if (lastCleaned) {
    cells.push({ ...current, text: lastCleaned });
  }

  return cells;
}

function estimateColumnGapThreshold(rows: VisualRow[]): number {
  const positiveGaps: number[] = [];
  const charWidths: number[] = [];

  for (const row of rows) {
    for (let i = 0; i < row.tokens.length; i++) {
      const t = row.tokens[i];
      if (t.text.length >= 2) {
        const w = (t.x1 - t.x0) / t.text.length;
        if (w > 1 && w < 80) charWidths.push(w);
      }
      if (i > 0) {
        const gap = t.x0 - row.tokens[i - 1].x1;
        if (gap > 0.5) positiveGaps.push(gap);
      }
    }
  }

  const medianCharW = charWidths.length > 0 ? computeMedian(charWidths) : 6;
  const medianRowH = computeMedian(rows.map((r) => r.height));

  // Column gap should be meaningfully wider than a normal single space (~0.35-0.6x char height)
  // but small enough to separate compact columns like Sr. No | Event Name | Time Slot | Venue
  const minByFont = Math.max(medianCharW * 2.1, medianRowH * 0.85);

  // Only estimate inter-word space width from gaps that actually look like word spaces,
  // NOT from table-cell column gaps when each PDF cell is emitted as a separate item!
  const spaceLikeGaps = positiveGaps.filter((g) => g <= medianCharW * 2.2);
  if (spaceLikeGaps.length < 4) return minByFont;

  const sortedSpaces = [...spaceLikeGaps].sort((a, b) => a - b);
  const p70Space = sortedSpaces[Math.floor(sortedSpaces.length * 0.7)];
  return Math.max(minByFont, p70Space * 1.9);
}

/**
 * Estimates column X-boundaries from cells across a candidate table block
 * so empty cells in some rows never shift subsequent columns left!
 */
function buildColumnAnchors(cellRows: RowCell[][], colGapThreshold: number): number[] {
  const starts: number[] = [];
  for (const cells of cellRows) {
    for (const c of cells) {
      starts.push(c.x0);
    }
  }
  starts.sort((a, b) => a - b);
  if (starts.length === 0) return [];

  const clusterTol = Math.max(10, Math.min(28, colGapThreshold * 0.72));
  const clusters: Array<{ sum: number; count: number; maxX: number }> = [];

  for (const x of starts) {
    const last = clusters[clusters.length - 1];
    if (last && x - last.maxX <= clusterTol) {
      last.sum += x;
      last.count++;
      last.maxX = Math.max(last.maxX, x);
    } else {
      clusters.push({ sum: x, count: 1, maxX: x });
    }
  }

  // Keep clusters that appear in at least 2 rows (or >= 40% of rows for short tables)
  const minRows = Math.max(2, Math.floor(cellRows.length * 0.35));
  const significant = clusters.filter((cl) => cl.count >= minRows);
  const chosen = significant.length >= 2 ? significant : clusters;

  return chosen.map((cl) => cl.sum / cl.count).sort((a, b) => a - b);
}

function assignCellsToColumns(cells: RowCell[], anchors: number[]): string[] {
  const cols = new Array<string>(anchors.length).fill('');
  for (const cell of cells) {
    let bestCol = 0;
    let bestDist = Infinity;
    for (let i = 0; i < anchors.length; i++) {
      // Slightly prefer the anchor just to the left of cell.x0 if within tolerance
      const dist = Math.abs(cell.x0 - anchors[i]);
      if (dist < bestDist) {
        bestDist = dist;
        bestCol = i;
      }
    }
    cols[bestCol] = cols[bestCol] ? `${cols[bestCol]} ${cell.text}` : cell.text;
  }
  return cols.map((c) => c.trim());
}

function looksLikeTableHeader(cells: string[]): boolean {
  const nonEmpty = cells.filter((c) => c.trim().length > 0);
  if (nonEmpty.length < 2) return false;
  let hits = 0;
  for (const cell of nonEmpty) {
    const trimmed = cell.trim();
    if (HEADER_KEYWORD_RE.test(trimmed) || HEADER_TOKEN_RE.test(trimmed)) {
      hits++;
    }
  }
  return hits >= 2 && hits / nonEmpty.length >= 0.5;
}

function formatTableAsMarkdown(table: ExtractedTable): string {
  const colCount = table.headers.length;
  if (colCount === 0) return '';
  const sanitizeCell = (v: string) => v.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();

  const lines: string[] = [];
  if (table.hasHeaderRow) {
    lines.push(`| ${table.headers.map(sanitizeCell).join(' | ')} |`);
    lines.push(`| ${table.headers.map(() => '---').join(' | ')} |`);
  }
  for (const row of table.rows) {
    const padded = Array.from({ length: colCount }, (_, i) => sanitizeCell(row[i] ?? ''));
    lines.push(`| ${padded.join(' | ')} |`);
  }
  return lines.join('\n');
}

function isRowTableCandidate(cells: RowCell[]): boolean {
  if (cells.length >= 2) {
    // Reject obvious two-column prose where both sides are very long sentences
    const longCells = cells.filter((c) => c.text.length > 65).length;
    if (cells.length === 2 && longCells === 2) return false;
    return true;
  }
  return false;
}

function looksLikeScheduleDataRow(cells: RowCell[]): boolean {
  const joined = cells.map((c) => c.text).join(' ');
  const hasTime = /\b\d{1,2}[:.]\d{2}\s*(?:am|pm|hrs)?\b/i.test(joined);
  const hasDate =
    /\b(?:\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|day\s*\d+)\b/i.test(
      joined
    );
  const hasSerial = /^\s*\d{1,3}[.)]?\s*$/.test(cells[0]?.text ?? '');
  const hasAmount = /(?:inr|rs\.?|₹|\$)\s*\d/i.test(joined);
  return hasTime || hasDate || hasSerial || hasAmount;
}

export interface LayoutReconstructionResult {
  text: string;
  tables: ExtractedTable[];
  rowCount: number;
}

/**
 * Reconstructs clean reading-order text and structured tables from positioned
 * tokens (either PDF.js native text items OR Tesseract OCR word bounding boxes).
 * Never mixes adjacent table rows or columns when cells are aligned or empty.
 */
export function reconstructPageLayout(
  tokens: PositionedToken[],
  source: 'text' | 'ocr'
): LayoutReconstructionResult {
  const rows = groupIntoVisualRows(tokens);
  if (rows.length === 0) {
    return { text: '', tables: [], rowCount: 0 };
  }

  const colGapThreshold = estimateColumnGapThreshold(rows);
  const splitRows = rows.map((row) => ({
    row,
    cells: splitRowIntoCells(row, colGapThreshold),
  }));

  const tables: ExtractedTable[] = [];
  const outputBlocks: string[] = [];

  let i = 0;
  while (i < splitRows.length) {
    const current = splitRows[i];

    // Check if a contiguous block of rows forms a table
    if (isRowTableCandidate(current.cells)) {
      let j = i + 1;
      let multiCellRows = 1;
      let singleCellStreak = 0;
      const candidateEndLimit = Math.min(splitRows.length, i + 80);

      while (j < candidateEndLimit) {
        const nextCells = splitRows[j].cells;
        if (isRowTableCandidate(nextCells)) {
          multiCellRows++;
          singleCellStreak = 0;
          j++;
          continue;
        }
        // Allow up to 1 sparse wrapped/continuation line inside a table if next row returns to table shape
        if (
          nextCells.length === 1 &&
          nextCells[0].text.length <= 42 &&
          singleCellStreak === 0 &&
          j + 1 < splitRows.length &&
          isRowTableCandidate(splitRows[j + 1].cells)
        ) {
          singleCellStreak++;
          j++;
          continue;
        }
        break;
      }

      const slice = splitRows.slice(i, j).map((r) => r.cells);
      const hasScheduleSignals = slice.some((cells) => looksLikeScheduleDataRow(cells));
      const firstRowHeaderHint = looksLikeTableHeader(slice[0].map((c) => c.text));
      const isRealTable =
        (multiCellRows >= 3 && slice.length >= 3) ||
        (multiCellRows >= 2 && (firstRowHeaderHint || hasScheduleSignals));

      if (isRealTable) {
        const anchors = buildColumnAnchors(slice, colGapThreshold);
        if (anchors.length >= 2) {
          const grid = slice.map((cells) => assignCellsToColumns(cells, anchors));
          // Remove any completely empty columns
          const keepColIndices: number[] = [];
          for (let c = 0; c < anchors.length; c++) {
            if (grid.some((r) => (r[c] ?? '').trim().length > 0)) {
              keepColIndices.push(c);
            }
          }

          const compactGrid = grid.map((r) => keepColIndices.map((idx) => r[idx] ?? ''));
          if (keepColIndices.length >= 2 && compactGrid.length >= 2) {
            const hasHeaderRow = looksLikeTableHeader(compactGrid[0]);
            const headers = hasHeaderRow
              ? compactGrid[0].map((h, idx) => h.trim() || `Column ${idx + 1}`)
              : keepColIndices.map((_, idx) => `Column ${idx + 1}`);
            const dataRows = hasHeaderRow ? compactGrid.slice(1) : compactGrid;

            // Merge orphan single-cell continuation lines back into the previous data row if aligned
            const mergedRows: string[][] = [];
            for (const r of dataRows) {
              const populated = r.filter((v) => v.length > 0);
              if (
                populated.length === 1 &&
                mergedRows.length > 0 &&
                !looksLikeScheduleDataRow([{ text: populated[0], x0: 0, x1: 10 }])
              ) {
                const colIdx = r.findIndex((v) => v.length > 0);
                const prevRow = mergedRows[mergedRows.length - 1];
                prevRow[colIdx] = prevRow[colIdx]
                  ? `${prevRow[colIdx]} ${r[colIdx]}`
                  : r[colIdx];
              } else {
                mergedRows.push(r);
              }
            }

            if (mergedRows.length >= 1) {
              const table: ExtractedTable = {
                headers,
                rows: mergedRows,
                source,
                hasHeaderRow,
              };
              tables.push(table);
              outputBlocks.push(formatTableAsMarkdown(table));
              i = j;
              continue;
            }
          }
        }
      }
    }

    // Normal prose / heading line — preserve spaces cleanly
    const lineText = current.cells.length > 1
      ? current.cells.map((c) => c.text).join('  ')
      : current.row.tokens.map((t) => t.text).join(' ');
    if (lineText.trim()) {
      outputBlocks.push(lineText.trim());
    }
    i++;
  }

  return {
    text: outputBlocks.join('\n').trim(),
    tables,
    rowCount: rows.length,
  };
}
