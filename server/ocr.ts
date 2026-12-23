import crypto from 'node:crypto';
import os from 'node:os';
import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import { createWorker, PSM, type Worker } from 'tesseract.js';
import engData from '@tesseract.js-data/eng';
import { renderPageAsImage } from 'unpdf';
import { reconstructPageLayout, type PositionedToken } from './tableExtractor.ts';
import type { ExtractedTable } from '../src/types/festora.ts';

export const MAX_OCR_PAGES = 20;
export const OCR_LOW_CONFIDENCE_THRESHOLD = 65;
export const OCR_CRITICAL_CONFIDENCE_THRESHOLD = 40;
// Optimal balance for speed & Tesseract LSTM x-height (~200 DPI on A4/Letter)
const OCR_TARGET_WIDTH_PX = 1650;
// Retry resolution for low-confidence small-text posters
const OCR_HIGH_RES_WIDTH_PX = 2150;
const OCR_MAX_DIM_PX = 2400;
const OCR_PREVIEW_WIDTH_PX = 1200;
const WORKER_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const OCR_PAGE_TIMEOUT_MS = 35_000;

// Controlled concurrency: 2 workers on 2-core hosts, scaling up to 4 on larger machines
export function getOcrPoolSize(): number {
  const cpuCount = Math.max(1, os.cpus()?.length || 2);
  const envVal = Number.parseInt(process.env.OCR_CONCURRENCY || '', 10);
  if (Number.isFinite(envVal) && envVal >= 1 && envVal <= 4) {
    return envVal;
  }
  return Math.min(4, Math.max(2, cpuCount));
}

interface PoolSlot {
  id: number;
  workerPromise: Promise<Worker>;
  busy: boolean;
}

const workerPool: PoolSlot[] = [];
const waiterQueue: Array<(slot: PoolSlot) => void> = [];
let workerIdleTimer: ReturnType<typeof setTimeout> | null = null;

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function scheduleWorkerCleanup(): void {
  if (workerIdleTimer) {
    clearTimeout(workerIdleTimer);
  }
  workerIdleTimer = setTimeout(() => {
    const anyBusy = workerPool.some((s) => s.busy);
    if (!anyBusy) {
      void terminateOcrWorker();
    }
  }, WORKER_IDLE_TIMEOUT_MS);
  workerIdleTimer.unref?.();
}

export async function terminateOcrWorker(): Promise<void> {
  if (workerIdleTimer) {
    clearTimeout(workerIdleTimer);
    workerIdleTimer = null;
  }
  const snapshot = workerPool.splice(0, workerPool.length);
  while (waiterQueue.length > 0) {
    waiterQueue.shift();
  }
  await Promise.all(
    snapshot.map(async (slot) => {
      try {
        const w = await slot.workerPromise;
        await w.terminate();
      } catch {
        // Ignore cleanup errors
      }
    })
  );
}

function createPooledWorker(id: number): PoolSlot {
  const workerPromise = createWorker('eng', 1, {
    langPath: engData.langPath,
    gzip: engData.gzip,
    cacheMethod: 'none',
  }).catch((err) => {
    // Evict broken slot so pool can recover cleanly
    const idx = workerPool.findIndex((s) => s.id === id);
    if (idx !== -1) workerPool.splice(idx, 1);
    throw err;
  });
  return { id, workerPromise, busy: false };
}

let nextSlotId = 1;

async function acquireWorkerSlot(): Promise<PoolSlot> {
  const free = workerPool.find((s) => !s.busy);
  if (free) {
    free.busy = true;
    return free;
  }

  const maxPool = getOcrPoolSize();
  if (workerPool.length < maxPool) {
    const slot = createPooledWorker(nextSlotId++);
    slot.busy = true;
    workerPool.push(slot);
    return slot;
  }

  return new Promise<PoolSlot>((resolve) => {
    waiterQueue.push((slot) => {
      slot.busy = true;
      resolve(slot);
    });
  });
}

function releaseWorkerSlot(slot: PoolSlot): void {
  const waiter = waiterQueue.shift();
  if (waiter) {
    waiter(slot);
    return;
  }
  slot.busy = false;
  scheduleWorkerCleanup();
}

/**
 * Pre-warms up to `desiredCount` Tesseract workers concurrently before a multi-page OCR batch.
 */
export function prewarmOcrPool(desiredCount: number): void {
  const target = Math.min(getOcrPoolSize(), Math.max(1, desiredCount));
  while (workerPool.length < target) {
    workerPool.push(createPooledWorker(nextSlotId++));
  }
}

export interface OcrResult {
  text: string;
  confidence: number; // 0-100 honest rounded integer
  preprocessingSteps: string[];
  detectedRotation: number; // 0, 90, 180, 270
  deskewAngle: number; // small angle in degrees
  tables: ExtractedTable[];
  lowConfidenceWordCount: number;
  totalOcrWordCount: number;
  skippedDecorative?: boolean;
  cacheHit?: boolean;
}

interface RawOcrPass {
  text: string;
  confidence: number;
  reliabilityScore: number;
  tokens: PositionedToken[];
  tables: ExtractedTable[];
  lowConfidenceWordCount: number;
  totalOcrWordCount: number;
  modeLabel: string;
}

export function hashBufferFast(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 32);
}

/* -------------------------------------------------------------------------- */
/*                     Pure-local Image Preprocessing                         */
/* -------------------------------------------------------------------------- */

function toGrayscaleAndStats(srcCanvas: Canvas): {
  width: number;
  height: number;
  gray: Uint8Array;
  medianLuma: number;
  inverted: boolean;
  pLow: number;
  pHigh: number;
} {
  const width = srcCanvas.width;
  const height = srcCanvas.height;
  const ctx = srcCanvas.getContext('2d');
  const imageData = ctx.getImageData(0, 0, width, height);
  const rgba = imageData.data;
  const total = width * height;
  const gray = new Uint8Array(total);
  const hist = new Uint32Array(256);

  for (let i = 0, p = 0; i < total; i++, p += 4) {
    const alpha = rgba[p + 3] / 255;
    if (alpha >= 0.99) {
      // Fast integer luminance approximation for opaque pixels
      const y = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
      gray[i] = y;
      hist[y]++;
    } else {
      const r = rgba[p] * alpha + 255 * (1 - alpha);
      const g = rgba[p + 1] * alpha + 255 * (1 - alpha);
      const b = rgba[p + 2] * alpha + 255 * (1 - alpha);
      const y = Math.max(0, Math.min(255, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));
      gray[i] = y;
      hist[y]++;
    }
  }

  // Median & robust percentiles in one pass over 256 bins
  const lowTarget = Math.floor(total * 0.025);
  const halfTarget = Math.floor(total * 0.5);
  const highTarget = Math.floor(total * 0.975);
  let cum = 0;
  let pLow = 0;
  let medianLuma = 255;
  let pHigh = 255;
  let gotLow = false;
  let gotMed = false;
  for (let v = 0; v < 256; v++) {
    cum += hist[v];
    if (!gotLow && cum >= lowTarget) { pLow = v; gotLow = true; }
    if (!gotMed && cum >= halfTarget) { medianLuma = v; gotMed = true; }
    if (cum >= highTarget) { pHigh = v; break; }
  }

  // Auto-invert dark-background posters so text is dark-on-light for Tesseract
  let inverted = false;
  if (medianLuma < 110) {
    inverted = true;
    for (let i = 0; i < total; i++) {
      gray[i] = 255 - gray[i];
    }
    const oldLow = pLow;
    pLow = 255 - pHigh;
    pHigh = 255 - oldLow;
  }

  return { width, height, gray, medianLuma, inverted, pLow, pHigh };
}

/**
 * Conservative fast check to skip OCR on completely blank, solid-color, or smooth
 * decorative gradient pages with zero text-like stroke transitions.
 * Never skips posters that contain crisp small text edges.
 */
function isBlankOrDecorativeWithoutText(
  gray: Uint8Array,
  width: number,
  height: number
): boolean {
  const maxDim = 220;
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const sw = Math.max(24, Math.round(width * scale));
  const sh = Math.max(24, Math.round(height * scale));
  const stepX = width / sw;
  const stepY = height / sh;

  let sum = 0;
  let sumSq = 0;
  let count = 0;
  let darkPixels = 0;
  let strongEdgeCount = 0;
  let textBandRows = 0;

  for (let y = 1; y < sh - 1; y++) {
    const sy = Math.min(height - 1, Math.floor(y * stepY));
    let rowTransitions = 0;
    let prevVal = gray[sy * width];
    for (let x = 1; x < sw - 1; x++) {
      const sx = Math.min(width - 1, Math.floor(x * stepX));
      const v = gray[sy * width + sx];
      sum += v;
      sumSq += v * v;
      count++;
      if (v < 165) darkPixels++;
      const diff = Math.abs(v - prevVal);
      if (diff > 45) {
        strongEdgeCount++;
        rowTransitions++;
      }
      prevVal = v;
    }
    // A line of text typically has multiple sharp light-dark transitions horizontally
    if (rowTransitions >= 6) textBandRows++;
  }

  if (count === 0) return true;
  const mean = sum / count;
  const stdDev = Math.sqrt(Math.max(0, sumSq / count - mean * mean));
  const inkRatio = darkPixels / count;
  const edgeRatio = strongEdgeCount / count;

  // Blank or near-solid page
  if (stdDev < 4.5 || inkRatio < 0.0012 || inkRatio > 0.92) {
    return true;
  }

  // Smooth decorative gradient/color block with virtually no sharp text transitions
  if (edgeRatio < 0.003 && textBandRows < 2) {
    return true;
  }

  return false;
}

/**
 * Fast sampled noise estimator (checks ~2% of pixels in <0.5ms) so clean digital
 * PDF renders skip expensive full-image median denoising and sharpening.
 */
function estimateImpulseNoiseDensity(gray: Uint8Array, width: number, height: number): number {
  let samples = 0;
  let outliers = 0;
  const strideY = Math.max(4, Math.floor(height / 80));
  const strideX = Math.max(4, Math.floor(width / 80));

  for (let y = 2; y < height - 2; y += strideY) {
    const row = y * width;
    for (let x = 2; x < width - 2; x += strideX) {
      const c = gray[row + x];
      const avgNeighbors =
        (gray[row + x - 1] + gray[row + x + 1] + gray[row - width + x] + gray[row + width + x]) >> 2;
      samples++;
      if (Math.abs(c - avgNeighbors) > 48) {
        outliers++;
      }
    }
  }
  return samples > 0 ? outliers / samples : 0;
}

function stretchContrastInPlace(gray: Uint8Array, pLow: number, pHigh: number): boolean {
  const range = pHigh - pLow;
  if (range < 18 || (pLow <= 10 && pHigh >= 245)) {
    return false;
  }
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    const norm = Math.max(0, Math.min(1, (v - pLow) / range));
    lut[v] = Math.max(0, Math.min(255, Math.round(Math.pow(norm, 1.05) * 255)));
  }
  for (let i = 0; i < gray.length; i++) {
    gray[i] = lut[gray[i]];
  }
  return true;
}

function denoiseImpulse(gray: Uint8Array, width: number, height: number): {
  denoised: Uint8Array;
  pixelsCleaned: number;
} {
  const out = new Uint8Array(gray);
  const win = new Uint8Array(9);
  let pixelsCleaned = 0;

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const center = gray[idx];
      const n1 = gray[idx - width];
      const n3 = gray[idx - 1];
      const n4 = gray[idx + 1];
      const n6 = gray[idx + width];

      const maxDiff = Math.max(
        Math.abs(center - n1),
        Math.abs(center - n3),
        Math.abs(center - n4),
        Math.abs(center - n6)
      );
      if (maxDiff < 42) continue;

      win[0] = gray[idx - width - 1];
      win[1] = n1;
      win[2] = gray[idx - width + 1];
      win[3] = n3;
      win[4] = center;
      win[5] = n4;
      win[6] = gray[idx + width - 1];
      win[7] = n6;
      win[8] = gray[idx + width + 1];
      for (let i = 1; i < 9; i++) {
        const key = win[i];
        let j = i - 1;
        while (j >= 0 && win[j] > key) {
          win[j + 1] = win[j];
          j--;
        }
        win[j + 1] = key;
      }
      const med = win[4];
      if (Math.abs(center - med) > 26) {
        out[idx] = med;
        pixelsCleaned++;
      }
    }
  }

  return { denoised: out, pixelsCleaned };
}

function medianDenoise5x5(gray: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(gray);
  const hist = new Uint16Array(256);

  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const center = gray[y * width + x];
      const up = gray[(y - 2) * width + x];
      const dn = gray[(y + 2) * width + x];
      const lt = gray[y * width + (x - 2)];
      const rt = gray[y * width + (x + 2)];
      if (
        Math.abs(center - up) < 40 &&
        Math.abs(center - dn) < 40 &&
        Math.abs(center - lt) < 40 &&
        Math.abs(center - rt) < 40
      ) {
        continue;
      }

      hist.fill(0);
      for (let dy = -2; dy <= 2; dy++) {
        const rOff = (y + dy) * width;
        for (let dx = -2; dx <= 2; dx++) {
          hist[gray[rOff + x + dx]]++;
        }
      }
      let cum = 0;
      let med = center;
      for (let v = 0; v < 256; v++) {
        cum += hist[v];
        if (cum >= 13) {
          med = v;
          break;
        }
      }
      if (Math.abs(center - med) > 32) {
        out[y * width + x] = med;
      }
    }
  }
  return out;
}

function sharpenLight(gray: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(gray);
  const strength = 0.35;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const center = gray[idx];
      const neighbors =
        gray[idx - width] + gray[idx + width] + gray[idx - 1] + gray[idx + 1];
      const lap = center * 4 - neighbors;
      const val = Math.round(center + strength * lap * 0.25);
      out[idx] = val < 0 ? 0 : val > 255 ? 255 : val;
    }
  }
  return out;
}

function adaptiveBinarize(gray: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width + 1;
  const integral = new Uint32Array(stride * (height + 1));

  for (let y = 1; y <= height; y++) {
    let rowSum = 0;
    const gRow = (y - 1) * width;
    const iRow = y * stride;
    const pRow = (y - 1) * stride;
    for (let x = 1; x <= width; x++) {
      rowSum += gray[gRow + x - 1];
      integral[iRow + x] = integral[pRow + x] + rowSum;
    }
  }

  const out = new Uint8Array(width * height);
  const halfWin = Math.max(12, Math.min(28, Math.round(Math.min(width, height) / 48)));
  const sensitivity = 0.13;

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - halfWin);
    const y1 = Math.min(height - 1, y + halfWin);
    const gRow = y * width;
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - halfWin);
      const x1 = Math.min(width - 1, x + halfWin);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integral[(y1 + 1) * stride + (x1 + 1)] -
        integral[y0 * stride + (x1 + 1)] -
        integral[(y1 + 1) * stride + x0] +
        integral[y0 * stride + x0];
      const localMean = sum / area;
      const val = gray[gRow + x];
      out[gRow + x] = val < localMean * (1 - sensitivity) && val < 225 ? 0 : 255;
    }
  }

  return out;
}

function grayToCanvas(gray: Uint8Array, width: number, height: number): Canvas {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const imgData = ctx.createImageData(width, height);
  const data = imgData.data;
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    const v = gray[i];
    data[p] = v;
    data[p + 1] = v;
    data[p + 2] = v;
    data[p + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function rotateCanvas(src: Canvas, degrees: number): Canvas {
  const norm = ((degrees % 360) + 360) % 360;
  if (norm === 0) return src;

  if (norm === 90 || norm === 270) {
    const dst = createCanvas(src.height, src.width);
    const ctx = dst.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, dst.width, dst.height);
    ctx.translate(dst.width / 2, dst.height / 2);
    ctx.rotate((norm * Math.PI) / 180);
    ctx.drawImage(src, -src.width / 2, -src.height / 2);
    return dst;
  }

  if (norm === 180) {
    const dst = createCanvas(src.width, src.height);
    const ctx = dst.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, dst.width, dst.height);
    ctx.translate(dst.width / 2, dst.height / 2);
    ctx.rotate(Math.PI);
    ctx.drawImage(src, -src.width / 2, -src.height / 2);
    return dst;
  }

  const rad = (degrees * Math.PI) / 180;
  const dst = createCanvas(src.width, src.height);
  const ctx = dst.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, dst.width, dst.height);
  ctx.translate(dst.width / 2, dst.height / 2);
  ctx.rotate(rad);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return dst;
}

function estimateDeskewAngle(gray: Uint8Array, width: number, height: number): number {
  const maxDim = 320;
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const sw = Math.max(32, Math.round(width * scale));
  const sh = Math.max(32, Math.round(height * scale));
  const inkPoints: Array<{ x: number; y: number }> = [];
  const stepX = width / sw;
  const stepY = height / sh;
  const cx = sw / 2;
  const cy = sh / 2;

  for (let y = 2; y < sh - 2; y++) {
    const sy = Math.min(height - 1, Math.floor(y * stepY));
    for (let x = 2; x < sw - 2; x++) {
      const sx = Math.min(width - 1, Math.floor(x * stepX));
      if (gray[sy * width + sx] < 160) {
        inkPoints.push({ x: x - cx, y: y - cy });
      }
    }
  }

  if (inkPoints.length < 180 || inkPoints.length > sw * sh * 0.45) {
    return 0;
  }

  const stride = Math.max(1, Math.floor(inkPoints.length / 4500));
  const sample = stride === 1 ? inkPoints : inkPoints.filter((_, idx) => idx % stride === 0);
  const histLen = sh + 40;
  const hist = new Uint32Array(histLen);

  const scoreAngle = (deg: number): number => {
    hist.fill(0);
    const rad = (deg * Math.PI) / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    for (let i = 0; i < sample.length; i++) {
      const pt = sample[i];
      const ry = Math.round(pt.x * sin + pt.y * cos + histLen / 2);
      if (ry >= 0 && ry < histLen) hist[ry]++;
    }
    let sumSq = 0;
    for (let i = 0; i < histLen; i++) {
      const c = hist[i];
      sumSq += c * c;
    }
    return sumSq;
  };

  const zeroScore = scoreAngle(0);
  if (zeroScore === 0) return 0;

  let bestAngle = 0;
  let bestScore = zeroScore;

  // Coarse 2° search first for speed, then fine 0.5° refinement only if promising
  for (let deg = -8; deg <= 8; deg += 2) {
    if (deg === 0) continue;
    const s = scoreAngle(deg);
    if (s > bestScore) {
      bestScore = s;
      bestAngle = deg;
    }
  }

  // Only do fine refinement when coarse search actually found improvement
  if (bestAngle !== 0 && bestScore > zeroScore * 1.04) {
    const fineCenter = bestAngle;
    for (let deg = fineCenter - 1.5; deg <= fineCenter + 1.5; deg += 0.5) {
      const s = scoreAngle(deg);
      if (s > bestScore) {
        bestScore = s;
        bestAngle = deg;
      }
    }
  }

  if (Math.abs(bestAngle) >= 0.75 && bestScore >= zeroScore * 1.12) {
    return Math.round(bestAngle * 100) / 100;
  }
  return 0;
}

function isLikelySideways(gray: Uint8Array, width: number, height: number): boolean {
  const maxDim = 280;
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const sw = Math.max(32, Math.round(width * scale));
  const sh = Math.max(32, Math.round(height * scale));
  const stepX = width / sw;
  const stepY = height / sh;

  const rowCounts = new Float64Array(sh);
  const colCounts = new Float64Array(sw);
  let inkTotal = 0;

  for (let y = 2; y < sh - 2; y++) {
    const sy = Math.min(height - 1, Math.floor(y * stepY));
    for (let x = 2; x < sw - 2; x++) {
      const sx = Math.min(width - 1, Math.floor(x * stepX));
      if (gray[sy * width + sx] < 155) {
        rowCounts[y]++;
        colCounts[x]++;
        inkTotal++;
      }
    }
  }

  if (inkTotal < 150 || inkTotal > sw * sh * 0.45) return false;

  const variance = (arr: Float64Array) => {
    let sum = 0;
    for (let i = 0; i < arr.length; i++) sum += arr[i];
    const mean = sum / arr.length;
    let v = 0;
    for (let i = 0; i < arr.length; i++) {
      const d = arr[i] - mean;
      v += d * d;
    }
    return v / arr.length;
  };

  const normRowVar = variance(rowCounts) / Math.max(1, sw * sw);
  const normColVar = variance(colCounts) / Math.max(1, sh * sh);
  return normColVar > normRowVar * 1.45;
}

function analyzeOcrResult(
  data: {
    text?: string;
    confidence?: number;
    blocks?: Array<{
      paragraphs?: Array<{
        lines?: Array<{
          words?: Array<{
            text?: string;
            confidence?: number;
            bbox?: { x0: number; y0: number; x1: number; y1: number };
          }>;
        }>;
      }>;
    }> | null;
  },
  psmModeLabel: string
): RawOcrPass {
  const tokens: PositionedToken[] = [];
  let weightedConfSum = 0;
  let weightTotal = 0;
  let substantiveWordCount = 0;
  let garbageWordCount = 0;
  let lowConfidenceWordCount = 0;

  let horizontalLineVotes = 0;
  let verticalLineVotes = 0;

  for (const block of data.blocks ?? []) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        const lineWords = (line.words ?? []).filter((w) => (w.text ?? '').trim().length > 0);
        if (lineWords.length >= 2) {
          const first = lineWords[0].bbox;
          const last = lineWords[lineWords.length - 1].bbox;
          if (first && last) {
            const dx = Math.abs(last.x0 - first.x0);
            const dy = Math.abs(last.y0 - first.y0);
            if (dx > dy * 1.5) horizontalLineVotes += lineWords.length;
            else if (dy > dx * 1.5) verticalLineVotes += lineWords.length;
          }
        }
        for (const word of lineWords) {
          const text = (word.text ?? '').trim();
          const conf = Number.isFinite(word.confidence)
            ? Math.max(0, Math.min(100, word.confidence ?? 0))
            : 0;
          const bbox = word.bbox ?? { x0: 0, y0: 0, x1: 0, y1: 0 };
          tokens.push({
            text,
            x0: bbox.x0,
            y0: bbox.y0,
            x1: bbox.x1,
            y1: bbox.y1,
            height: Math.max(4, bbox.y1 - bbox.y0),
            confidence: Math.round(conf),
          });

          const alphaNum = text.replace(/[^a-zA-Z0-9]/g, '');
          const isSubstantive = alphaNum.length >= 2 || /^\d$/.test(text);
          const isGarbage =
            text.length >= 2 &&
            alphaNum.length / text.length < 0.35 &&
            !/^[-–—:|/().,%₹$€£]+$/.test(text);

          if (isSubstantive) {
            substantiveWordCount++;
            const weight = Math.min(10, Math.max(1, alphaNum.length));
            weightedConfSum += conf * weight;
            weightTotal += weight;
            if (conf < OCR_LOW_CONFIDENCE_THRESHOLD) {
              lowConfidenceWordCount++;
            }
          }
          if (isGarbage) {
            garbageWordCount++;
          }
        }
      }
    }
  }

  const hasVerticalTextSignal =
    verticalLineVotes > horizontalLineVotes * 1.2 && verticalLineVotes >= 2;

  const layout =
    tokens.length > 0
      ? reconstructPageLayout(tokens, 'ocr')
      : { text: (data.text ?? '').trim(), tables: [], rowCount: 0 };

  const finalText = (layout.text || (data.text ?? '').trim()).trim();

  // Critical honesty guard: empty OCR output always reports 0% reliability
  if (!finalText || substantiveWordCount === 0) {
    return {
      text: '',
      confidence: 0,
      reliabilityScore: 0,
      tokens: [],
      tables: [],
      lowConfidenceWordCount: 0,
      totalOcrWordCount: 0,
      modeLabel: psmModeLabel,
    };
  }

  const rawConf = Number.isFinite(data.confidence)
    ? Math.max(0, Math.min(100, data.confidence ?? 0))
    : 0;
  const weightedConf = weightTotal > 0 ? weightedConfSum / weightTotal : rawConf;
  const garbageRatio = tokens.length > 0 ? garbageWordCount / tokens.length : 0;

  const baseConf = weightTotal > 0 ? Math.min(rawConf, weightedConf) : rawConf;
  const penalizedConf = garbageRatio > 0.2 ? baseConf * (1 - Math.min(0.45, garbageRatio)) : baseConf;
  const honestConfidence = Math.max(0, Math.min(100, Math.round(penalizedConf)));

  const readableFactor = Math.min(1, substantiveWordCount / 8);
  const qualityMultiplier = Math.max(0.25, 1 - garbageRatio);
  const orientationPenalty = hasVerticalTextSignal ? 0.55 : 1;
  const reliabilityScore =
    (honestConfidence * (0.45 + 0.55 * readableFactor) * qualityMultiplier +
      Math.min(18, substantiveWordCount * 0.22)) *
    orientationPenalty;

  return {
    text: finalText,
    confidence: honestConfidence,
    reliabilityScore,
    tokens,
    tables: layout.tables,
    lowConfidenceWordCount,
    totalOcrWordCount: substantiveWordCount,
    modeLabel: psmModeLabel,
  };
}

async function runSingleOcrPass(
  worker: Worker,
  canvas: Canvas,
  psm: PSM,
  modeLabel: string,
  preEncodedPng?: Buffer
): Promise<RawOcrPass> {
  await worker.setParameters({
    tessedit_pageseg_mode: psm,
    preserve_interword_spaces: '1',
    user_defined_dpi: '300',
  });
  const pngBuffer = preEncodedPng ?? canvas.toBuffer('image/png');
  const { data } = await worker.recognize(pngBuffer, {}, { text: true, blocks: true });
  return analyzeOcrResult(data, modeLabel);
}

function withTimeout<T>(promise: Promise<T>, ms: number, errorCode: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(errorCode)), ms);
    timer.unref?.();
    promise.then(
      (val) => { clearTimeout(timer); resolve(val); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}

/**
 * Runs optimized OCR directly on a rendered Canvas (avoiding extra PNG encode/decode!)
 * using the parallel Tesseract worker pool, smart decorative-page skipping, fast-path
 * preprocessing for clean scans, and full multi-pass fallback when confidence is low.
 */
export async function recognizeCanvas(
  sourceCanvas: Canvas,
  options: { timeoutMs?: number; sourcePngBuffer?: Buffer } = {}
): Promise<OcrResult> {
  const timeoutMs = options.timeoutMs ?? OCR_PAGE_TIMEOUT_MS;
  const origW = sourceCanvas.width;
  const origH = sourceCanvas.height;

  // 1. Scale cleanly to target resolution (upscale tiny posters, cap huge pages)
  const longest = Math.max(origW, origH);
  let scale = 1;
  if (origW < OCR_TARGET_WIDTH_PX && longest < OCR_MAX_DIM_PX) {
    scale = Math.min(
      OCR_TARGET_WIDTH_PX / Math.max(1, origW),
      OCR_MAX_DIM_PX / Math.max(1, longest),
      2.2
    );
  } else if (longest > OCR_MAX_DIM_PX) {
    scale = OCR_MAX_DIM_PX / longest;
  }

  let baseCanvas: Canvas;
  const preprocessingSteps: string[] = [];
  if (Math.abs(scale - 1) <= 0.06) {
    baseCanvas = sourceCanvas;
  } else {
    const workW = Math.max(1, Math.round(origW * scale));
    const workH = Math.max(1, Math.round(origH * scale));
    baseCanvas = createCanvas(workW, workH);
    const baseCtx = baseCanvas.getContext('2d');
    baseCtx.fillStyle = '#FFFFFF';
    baseCtx.fillRect(0, 0, workW, workH);
    baseCtx.imageSmoothingEnabled = true;
    baseCtx.drawImage(sourceCanvas, 0, 0, workW, workH);
    if (scale > 1.08) {
      preprocessingSteps.push(`Resolution enhanced (${workW}×${workH})`);
    }
  }

  const workW = baseCanvas.width;
  const workH = baseCanvas.height;

  // 2. Fast grayscale + stats + auto dark-poster inversion
  const { gray, inverted, pLow, pHigh } = toGrayscaleAndStats(baseCanvas);
  if (inverted) {
    preprocessingSteps.push('Dark poster inverted');
  }

  // 3. Conservative blank / non-text decorative image skip (saves 2-6s per decorative page!)
  if (isBlankOrDecorativeWithoutText(gray, workW, workH)) {
    return {
      text: '',
      confidence: 0,
      preprocessingSteps: ['Skipped blank/decorative image'],
      detectedRotation: 0,
      deskewAngle: 0,
      tables: [],
      lowConfidenceWordCount: 0,
      totalOcrWordCount: 0,
      skippedDecorative: true,
    };
  }

  // 4. Adaptive contrast stretch (fast single LUT pass)
  const contrastApplied = stretchContrastInPlace(gray, pLow, pHigh);
  if (contrastApplied) {
    preprocessingSteps.push('Contrast adjusted');
  }

  // 5. Fast sampled noise check: skip expensive full-image denoise/sharpen on crisp digital scans
  const sampledNoise = estimateImpulseNoiseDensity(gray, workW, workH);
  let denoised: Uint8Array = gray;
  let sharpened: Uint8Array = gray;
  let isHeavyNoise = false;

  if (sampledNoise > 0.008) {
    const pass1Denoise = denoiseImpulse(gray, workW, workH);
    denoised = pass1Denoise.denoised;
    const noiseDensity = pass1Denoise.pixelsCleaned / Math.max(1, workW * workH);
    isHeavyNoise = noiseDensity > 0.0012;
    if (isHeavyNoise) {
      denoised = medianDenoise5x5(denoised, workW, workH);
      preprocessingSteps.push('Heavy noise removed');
      sharpened = denoised;
    } else if (pass1Denoise.pixelsCleaned > 40) {
      preprocessingSteps.push('Noise removed');
      sharpened = sharpenLight(denoised, workW, workH);
      preprocessingSteps.push('Text sharpened');
    }
  }

  await yieldToEventLoop();

  // 6. Fast sideways (90°/270°) check + skew correction
  const sidewaysDetected = isLikelySideways(sharpened, workW, workH);
  const deskewAngle = sidewaysDetected ? 0 : estimateDeskewAngle(sharpened, workW, workH);
  let enhancedCanvas =
    contrastApplied || inverted || sampledNoise > 0.008
      ? grayToCanvas(sharpened, workW, workH)
      : baseCanvas;

  if (deskewAngle !== 0) {
    enhancedCanvas = rotateCanvas(enhancedCanvas, deskewAngle);
    preprocessingSteps.push(`Deskewed ${deskewAngle > 0 ? '+' : ''}${deskewAngle}°`);
  }

  const slot = await acquireWorkerSlot();
  try {
    const runTask = async (): Promise<OcrResult> => {
      const worker = await slot.workerPromise;

      // Pass A: Optimal-speed single AUTO pass (reuses original PNG if unmodified)
      const passAPng =
        enhancedCanvas === sourceCanvas ? options.sourcePngBuffer : undefined;
      let bestPass = await runSingleOcrPass(
        worker,
        enhancedCanvas,
        PSM.AUTO,
        'Standard AUTO',
        passAPng
      );
      let bestRotation = 0;

      // Pass B: Only triggered when initial confidence is low or very few words found
      if (!sidewaysDetected && (bestPass.confidence < 72 || bestPass.totalOcrWordCount < 5)) {
        await yieldToEventLoop();
        // If we skipped sharpening/denoise earlier on the fast path, try sharpened/binarized fallback
        const binPixels = adaptiveBinarize(denoised, workW, workH);
        let binCanvas = grayToCanvas(binPixels, workW, workH);
        if (deskewAngle !== 0) {
          binCanvas = rotateCanvas(binCanvas, deskewAngle);
        }

        const binPass = await runSingleOcrPass(worker, binCanvas, PSM.AUTO, 'Adaptive threshold');
        if (binPass.reliabilityScore > bestPass.reliabilityScore + 1.5) {
          bestPass = binPass;
          preprocessingSteps.push('Adaptive threshold');
        }

        // Sparse-text fallback for posters/flyers with scattered small text
        if (bestPass.confidence < 72 || bestPass.totalOcrWordCount < 8) {
          await yieldToEventLoop();
          const sparsePass = await runSingleOcrPass(
            worker,
            enhancedCanvas,
            PSM.SPARSE_TEXT,
            'Poster sparse text'
          );
          if (sparsePass.reliabilityScore > bestPass.reliabilityScore + 1.5) {
            bestPass = sparsePass;
            preprocessingSteps.push('Sparse layout mode');
          }
        }

        // High-res upscale retry for tiny low-confidence poster text (only when orig was smaller)
        if (bestPass.confidence < 68 && origW < OCR_HIGH_RES_WIDTH_PX) {
          await yieldToEventLoop();
          const hiScale = Math.min(OCR_HIGH_RES_WIDTH_PX / Math.max(1, origW), OCR_MAX_DIM_PX / Math.max(1, longest), 2.5);
          if (hiScale > scale * 1.15) {
            const hiCanvas = createCanvas(Math.round(origW * hiScale), Math.round(origH * hiScale));
            const hiCtx = hiCanvas.getContext('2d');
            hiCtx.fillStyle = '#FFFFFF';
            hiCtx.fillRect(0, 0, hiCanvas.width, hiCanvas.height);
            hiCtx.drawImage(sourceCanvas, 0, 0, hiCanvas.width, hiCanvas.height);
            const hiPass = await runSingleOcrPass(worker, hiCanvas, PSM.AUTO, 'High-res retry');
            if (hiPass.reliabilityScore > bestPass.reliabilityScore + 2) {
              bestPass = hiPass;
              preprocessingSteps.push(`Upscaled retry (${hiCanvas.width}×${hiCanvas.height})`);
            }
          }
        }
      }

      // Pass C: Automatic 90°/180°/270° rotation detection when sideways OR weak upright output
      const shouldTryRotations =
        sidewaysDetected || bestPass.confidence < 66 || bestPass.totalOcrWordCount < 4;
      if (shouldTryRotations) {
        const candidateAngles: ReadonlyArray<90 | 180 | 270> = sidewaysDetected
          ? [270, 90, 180]
          : [90, 180, 270];
        const baselineThreshold = sidewaysDetected
          ? bestPass.reliabilityScore * 0.65
          : bestPass.reliabilityScore + 6;
        let currentBestScore = baselineThreshold;

        for (const angle of candidateAngles) {
          await yieldToEventLoop();
          const rotated = rotateCanvas(enhancedCanvas, angle);
          const rotPass = await runSingleOcrPass(
            worker,
            rotated,
            PSM.AUTO,
            `Rotated ${angle}°`
          );
          if (rotPass.reliabilityScore > currentBestScore) {
            currentBestScore = rotPass.reliabilityScore;
            bestPass = rotPass;
            bestRotation = angle;
          }
          if (bestRotation === angle && rotPass.confidence >= 80 && rotPass.totalOcrWordCount >= 6) {
            break;
          }
        }

        if (bestRotation !== 0) {
          preprocessingSteps.push(`Auto-rotated ${bestRotation}°`);
        }
      }

      return {
        text: bestPass.text.trim(),
        confidence: bestPass.confidence,
        preprocessingSteps,
        detectedRotation: bestRotation,
        deskewAngle,
        tables: bestPass.tables,
        lowConfidenceWordCount: bestPass.lowConfidenceWordCount,
        totalOcrWordCount: bestPass.totalOcrWordCount,
      };
    };

    return await withTimeout(runTask(), timeoutMs, 'OCR_PAGE_TIMEOUT');
  } finally {
    releaseWorkerSlot(slot);
  }
}

/**
 * Convenience wrapper for raw PNG/JPEG image buffers (decodes once, runs optimized recognizeCanvas).
 */
export async function recognizeImageBuffer(
  imageBuffer: Buffer,
  options: { timeoutMs?: number } = {}
): Promise<OcrResult> {
  const img = await loadImage(imageBuffer);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  // Only pass the raw buffer if it's already a PNG (magic header check)
  const isPng =
    imageBuffer.length >= 8 &&
    imageBuffer[0] === 0x89 &&
    imageBuffer[1] === 0x50 &&
    imageBuffer[2] === 0x4e &&
    imageBuffer[3] === 0x47;
  return recognizeCanvas(canvas, {
    timeoutMs: options.timeoutMs,
    sourcePngBuffer: isPng ? imageBuffer : undefined,
  });
}

/**
 * Renders a PDF page via unpdf's canvasImport-backed renderer (guaranteed to load
 * @napi-rs/canvas and image decoders cleanly for embedded JPEGs/masks/transparency).
 * Returns the PNG buffer and its fast SHA-256 hash so callers can check the session
 * OCR cache before even decoding the image into a canvas.
 */
export async function renderPdfPageForOcr(
  pdfProxy: Parameters<typeof renderPageAsImage>[0],
  pageNumber: number,
  width = OCR_TARGET_WIDTH_PX
): Promise<{ pngBuffer: Buffer; contentHash: string }> {
  const pngBuffer = await renderPdfPageToPng(pdfProxy, pageNumber, width);
  return {
    pngBuffer,
    contentHash: hashBufferFast(pngBuffer),
  };
}

/**
 * Renders a PDF page to an in-memory @napi-rs/canvas Canvas using unpdf's safe renderer.
 */
export async function renderPdfPageCanvas(
  pdfProxy: Parameters<typeof renderPageAsImage>[0],
  pageNumber: number,
  width = OCR_TARGET_WIDTH_PX
): Promise<Canvas> {
  const pngBuffer = await renderPdfPageToPng(pdfProxy, pageNumber, width);
  const img = await loadImage(pngBuffer);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  return canvas;
}

/**
 * Renders a single PDF page to a PNG buffer with full @napi-rs/canvas and image decoder support.
 */
export async function renderPdfPageToPng(
  pdfProxy: Parameters<typeof renderPageAsImage>[0],
  pageNumber: number,
  width = OCR_TARGET_WIDTH_PX
): Promise<Buffer> {
  const rendered = await renderPageAsImage(pdfProxy, pageNumber, {
    canvasImport: () => import('@napi-rs/canvas'),
    width,
    toDataURL: false,
  });

  if (rendered instanceof ArrayBuffer) {
    return Buffer.from(rendered);
  }
  if (ArrayBuffer.isView(rendered)) {
    return Buffer.from(rendered.buffer, rendered.byteOffset, rendered.byteLength);
  }
  throw new Error('UNEXPECTED_RENDER_OUTPUT');
}

/**
 * Renders a PDF page to a compressed JPEG buffer for side-by-side comparison
 * in the Page Inspector modal.
 */
export async function renderPdfPagePreviewJpeg(
  pdfProxy: Parameters<typeof renderPageAsImage>[0],
  pageNumber: number,
  width = OCR_PREVIEW_WIDTH_PX
): Promise<Buffer> {
  const canvas = await renderPdfPageCanvas(pdfProxy, pageNumber, width);
  return canvas.toBuffer('image/jpeg', 82);
}

function normalizeLineForDedup(line: string): string {
  return line
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function mergeNativeAndOcrText(
  nativeText: string,
  ocrText: string
): { combinedText: string; novelOcrText: string } {
  const cleanNative = nativeText.trim();
  const cleanOcr = ocrText.trim();

  if (!cleanNative) {
    return { combinedText: cleanOcr, novelOcrText: cleanOcr };
  }
  if (!cleanOcr) {
    return { combinedText: cleanNative, novelOcrText: '' };
  }

  const normalizedNativeAll = normalizeLineForDedup(cleanNative);
  const novelLines: string[] = [];

  for (const rawLine of cleanOcr.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^\|\s*---/.test(line)) {
      if (novelLines.length > 0 && novelLines[novelLines.length - 1].startsWith('|')) {
        novelLines.push(line);
      }
      continue;
    }

    const norm = normalizeLineForDedup(line);
    if (norm.length < 3) continue;

    if (normalizedNativeAll.includes(norm)) {
      continue;
    }

    const hasDigits = /\d/.test(line);
    const tokens = norm.split(' ').filter((t) => t.length >= 3);
    if (tokens.length >= 3 && !hasDigits) {
      let hits = 0;
      for (const tok of tokens) {
        if (normalizedNativeAll.includes(tok)) hits++;
      }
      if (hits / tokens.length >= 0.85) {
        continue;
      }
    }

    novelLines.push(line);
  }

  const novelOcrText = novelLines.join('\n').trim();
  if (!novelOcrText) {
    return { combinedText: cleanNative, novelOcrText: '' };
  }

  return {
    combinedText: `${cleanNative}\n\n${novelOcrText}`,
    novelOcrText,
  };
}
