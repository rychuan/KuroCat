/**
 * Auto-crops a crisp square head-and-collar portrait from a transparent pet/character frame data URL.
 * Scans row-by-row silhouette bounds and measures the true head strictly from the upper ear-to-cheek
 * band (median center + 75th-percentile width + wide keyboard/desk base detection), so both Host cats
 * (behind a keyboard/mouse with paws & sideways tail) and Guest cats (no keyboard, plus custom 2D/3D
 * characters) produce matching tight close-up portraits with zero keyboard visible.
 */

const PORTRAIT_SCAN_MAX = 256;
const ALPHA_BOUNDS_THRESHOLD = 24;
const ALPHA_ROW_THRESHOLD = 28;
const MIN_VALID_ROW_PIXELS = 4;

interface RowScanSummary {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  rowMinX: Int32Array;
  rowMaxX: Int32Array;
  rowCount: Int32Array;
}

function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function percentile(sortedAsc: number[], p: number): number {
  const len = sortedAsc.length;
  if (len === 0) return 0;
  if (len === 1) return sortedAsc[0];
  const idx = clamp(p, 0, 1) * (len - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
}

function scanSilhouetteRows(
  pixels: Uint8ClampedArray,
  scanW: number,
  scanH: number,
): RowScanSummary | null {
  const rowMinX = new Int32Array(scanH);
  const rowMaxX = new Int32Array(scanH);
  const rowCount = new Int32Array(scanH);
  rowMinX.fill(scanW);
  rowMaxX.fill(-1);

  let minX = scanW;
  let maxX = -1;
  let minY = scanH;
  let maxY = -1;

  for (let y = 0; y < scanH; y++) {
    const rowOff = y * scanW * 4;
    let rMinX = scanW;
    let rMaxX = -1;
    let rCount = 0;
    for (let x = 0; x < scanW; x++) {
      const a = pixels[rowOff + x * 4 + 3];
      if (a > ALPHA_BOUNDS_THRESHOLD) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (a > ALPHA_ROW_THRESHOLD) {
          if (x < rMinX) rMinX = x;
          if (x > rMaxX) rMaxX = x;
          rCount++;
        }
      }
    }
    rowMinX[y] = rMinX;
    rowMaxX[y] = rMaxX;
    rowCount[y] = rCount;
  }

  if (maxX <= minX || maxY <= minY) return null;
  return { minX, maxX, minY, maxY, rowMinX, rowMaxX, rowCount };
}

function collectBandMetrics(
  scan: RowScanSummary,
  yStart: number,
  yEnd: number,
  minPixels: number,
): { centers: number[]; widths: number[] } {
  const fromY = clamp(yStart, scan.minY, scan.maxY);
  const toY = clamp(Math.max(yStart, yEnd), scan.minY, scan.maxY);
  const centers: number[] = [];
  const widths: number[] = [];
  for (let y = fromY; y <= toY; y++) {
    const count = scan.rowCount[y];
    const rMin = scan.rowMinX[y];
    const rMax = scan.rowMaxX[y];
    if (count >= minPixels && rMax >= rMin) {
      widths.push(rMax - rMin + 1);
      centers.push((rMin + rMax + 1) * 0.5);
    }
  }
  return { centers, widths };
}

export async function cropHeadPortraitFromDataUrl(
  rawDataUrl: string | null | undefined,
  outputSize = 144,
): Promise<string | null> {
  if (!rawDataUrl || typeof rawDataUrl !== 'string' || !rawDataUrl.startsWith('data:image/')) {
    return null;
  }
  const img = await loadImageElement(rawDataUrl);
  if (!img || img.naturalWidth < 8 || img.naturalHeight < 8) return null;

  const srcW = img.naturalWidth;
  const srcH = img.naturalHeight;
  const scale = Math.min(1, PORTRAIT_SCAN_MAX / Math.max(srcW, srcH));
  const scanW = Math.max(16, Math.round(srcW * scale));
  const scanH = Math.max(16, Math.round(srcH * scale));

  const scanCanvas = document.createElement('canvas');
  scanCanvas.width = scanW;
  scanCanvas.height = scanH;
  const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
  if (!scanCtx) return null;

  scanCtx.clearRect(0, 0, scanW, scanH);
  scanCtx.drawImage(img, 0, 0, scanW, scanH);

  let pixels: Uint8ClampedArray;
  try {
    pixels = scanCtx.getImageData(0, 0, scanW, scanH).data;
  } catch {
    return null;
  }

  // 1. Scan row-by-row non-transparent bounds (rowMinX[y], rowMaxX[y], rowCount[y]) for y = minY..maxY.
  const scan = scanSilhouetteRows(pixels, scanW, scanH);
  if (!scan) return null;

  const boxW = scan.maxX - scan.minX + 1;
  const boxH = scan.maxY - scan.minY + 1;

  // 2. Measure the TRUE head horizontally from the upper ear-to-cheek band ONLY (4%..28% of boxH),
  // ignoring sparse noise rows (< 4 opaque pixels) so keyboards, paws, and sideways tails never skew it.
  const upperBandTop = Math.round(scan.minY + boxH * 0.04);
  const cxBandTop = Math.round(scan.minY + boxH * 0.05);
  const cxBandBottom = Math.round(scan.minY + boxH * 0.26);
  const widthBandTop = Math.round(scan.minY + boxH * 0.06);
  const widthBandBottom = Math.round(scan.minY + boxH * 0.28);

  let cxSamples = collectBandMetrics(scan, cxBandTop, cxBandBottom, MIN_VALID_ROW_PIXELS).centers;
  if (cxSamples.length === 0) {
    cxSamples = collectBandMetrics(scan, upperBandTop, widthBandBottom, 1).centers;
  }

  let widthSamples = collectBandMetrics(scan, widthBandTop, widthBandBottom, MIN_VALID_ROW_PIXELS).widths;
  if (widthSamples.length === 0) {
    widthSamples = collectBandMetrics(scan, upperBandTop, widthBandBottom, 1).widths;
  }

  const headCxScan =
    cxSamples.length > 0
      ? percentile(cxSamples.slice().sort((a, b) => a - b), 0.5)
      : (scan.minX + scan.maxX + 1) * 0.5;
  const headWScan =
    widthSamples.length > 0
      ? percentile(widthSamples.slice().sort((a, b) => a - b), 0.75)
      : boxW;

  // 3. Detect whether the bottom 30% of the silhouette is a wide keyboard/desk base
  // by comparing bottom median/max widths against the top-28% head width and overall aspect ratio.
  const bottomBandTop = Math.round(scan.minY + boxH * 0.70);
  const bottomWidths = collectBandMetrics(scan, bottomBandTop, scan.maxY, MIN_VALID_ROW_PIXELS).widths;
  const sortedBottomWidths = bottomWidths.slice().sort((a, b) => a - b);
  const bottomMedianW =
    sortedBottomWidths.length > 0 ? percentile(sortedBottomWidths, 0.5) : 0;
  const bottomMaxW =
    sortedBottomWidths.length > 0 ? sortedBottomWidths[sortedBottomWidths.length - 1] : 0;
  const safeHeadWScan = Math.max(1, headWScan);
  const heightToHeadRatio = boxH / safeHeadWScan;
  const hasWideDeskBase =
    (bottomMedianW >= safeHeadWScan * 1.42 || bottomMaxW >= safeHeadWScan * 1.62) &&
    heightToHeadRatio >= 1.45;

  // Locate the top edge of any solid keyboard/desk slab below the upper torso so crouched cats
  // sitting close to a high-perspective keyboard still crop cleanly above the desk edge.
  let deskTopYScan: number | null = null;
  if (hasWideDeskBase) {
    const searchFromY = Math.min(scan.maxY, Math.round(scan.minY + boxH * 0.44));
    let consecutiveWideSolidRows = 0;
    for (let y = searchFromY; y <= scan.maxY; y++) {
      const span = scan.rowMaxX[y] >= scan.rowMinX[y] ? scan.rowMaxX[y] - scan.rowMinX[y] + 1 : 0;
      const count = scan.rowCount[y];
      if (span >= safeHeadWScan * 1.50 && count >= safeHeadWScan * 1.35) {
        consecutiveWideSolidRows++;
        if (consecutiveWideSolidRows >= 3) {
          deskTopYScan = y - 2;
          break;
        }
      } else {
        consecutiveWideSolidRows = 0;
      }
    }
  }

  const invScale = 1 / scale;
  const realMinY = scan.minY * invScale;
  const realBoxH = boxH * invScale;
  const realHeadW = Math.max(16, headWScan * invScale);
  const realHeadCx = headCxScan * invScale;

  // 4. Compute tight square crop anchored to trueHeadW (1.24x), with a gentle floor for tall slender
  // custom characters (0.30 * realBoxH, tightened to 0.22 when a wide keyboard/desk base is present).
  const minSrcSide = Math.min(srcW, srcH);
  const minCropSide = Math.min(32, minSrcSide);
  const heightFloorFactor = hasWideDeskBase ? 0.22 : 0.30;
  const heightCapFactor = hasWideDeskBase ? 0.42 : 0.56;
  const widthCapFactor = hasWideDeskBase ? 1.32 : 1.38;

  const desiredSide = Math.max(realHeadW * 1.24, realBoxH * heightFloorFactor);
  const maxAllowedSide = Math.min(
    minSrcSide,
    Math.max(realHeadW * widthCapFactor, realBoxH * heightCapFactor),
  );
  let cropSide = clamp(desiredSide, minCropSide, Math.max(minCropSide, maxAllowedSide));

  if (deskTopYScan !== null) {
    const realDeskTopY = deskTopYScan * invScale;
    const tentativeSy = clamp(realMinY - cropSide * 0.08, 0, Math.max(0, srcH - cropSide));
    if (
      tentativeSy + cropSide > realDeskTopY &&
      realDeskTopY > realMinY + realHeadW * 0.90
    ) {
      const keyboardFreeSide = Math.min(realDeskTopY, (realDeskTopY - realMinY) / 0.92);
      const tightenedSide = Math.max(realHeadW * 1.14, keyboardFreeSide);
      if (tightenedSide < cropSide) {
        cropSide = clamp(tightenedSide, minCropSide, Math.max(minCropSide, maxAllowedSide));
      }
    }
  }

  // 5. Center horizontally on trueHeadCx and reserve 8% headroom above ear/hat tips.
  const sx = clamp(realHeadCx - cropSide * 0.5, 0, Math.max(0, srcW - cropSide));
  const sy = clamp(realMinY - cropSide * 0.08, 0, Math.max(0, srcH - cropSide));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outputSize;
  outCanvas.height = outputSize;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return null;

  outCtx.clearRect(0, 0, outputSize, outputSize);
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, outputSize, outputSize);

  try {
    const webp = outCanvas.toDataURL('image/webp', 0.9);
    if (webp && webp.startsWith('data:image/webp')) return webp;
  } catch {
    // fallback to png below
  }
  try {
    return outCanvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

/**
 * Tightly trims and centers a direct 3D orthographic head capture (where the 3D camera
 * ALREADY framed exclusively the character's head, excluding dorsal fins / wings / keyboard)
 * into a crisp square avatar with ~6% breathing margin and zero clipping of horns, ears, or jaw.
 */
export async function centerSquareFromDirectHeadCapture(
  rawDataUrl: string | null | undefined,
  outputSize = 144,
): Promise<string | null> {
  if (!rawDataUrl || typeof rawDataUrl !== 'string' || !rawDataUrl.startsWith('data:image/')) {
    return null;
  }
  const img = await loadImageElement(rawDataUrl);
  if (!img || img.naturalWidth < 8 || img.naturalHeight < 8) return null;

  const srcW = img.naturalWidth;
  const srcH = img.naturalHeight;
  const scale = Math.min(1, PORTRAIT_SCAN_MAX / Math.max(srcW, srcH));
  const scanW = Math.max(16, Math.round(srcW * scale));
  const scanH = Math.max(16, Math.round(srcH * scale));

  const scanCanvas = document.createElement('canvas');
  scanCanvas.width = scanW;
  scanCanvas.height = scanH;
  const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
  if (!scanCtx) return null;

  scanCtx.clearRect(0, 0, scanW, scanH);
  scanCtx.drawImage(img, 0, 0, scanW, scanH);

  let pixels: Uint8ClampedArray;
  try {
    pixels = scanCtx.getImageData(0, 0, scanW, scanH).data;
  } catch {
    return null;
  }

  let minX = scanW;
  let maxX = -1;
  let minY = scanH;
  let maxY = -1;
  for (let y = 0; y < scanH; y++) {
    const rowOff = y * scanW * 4;
    for (let x = 0; x < scanW; x++) {
      if (pixels[rowOff + x * 4 + 3] > 18) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX <= minX || maxY <= minY) return null;

  const invScale = 1 / scale;
  const realMinX = clamp(Math.floor(minX * invScale), 0, Math.max(0, srcW - 4));
  const realMaxX = Math.min(srcW, Math.max(realMinX + 1, Math.ceil((maxX + 1) * invScale)));
  const realMinY = clamp(Math.floor(minY * invScale), 0, Math.max(0, srcH - 4));
  const realMaxY = Math.min(srcH, Math.max(realMinY + 1, Math.ceil((maxY + 1) * invScale)));

  const bw = realMaxX - realMinX;
  const bh = realMaxY - realMinY;
  const cx = (realMinX + realMaxX) * 0.5;
  const cy = (realMinY + realMaxY) * 0.5;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outputSize;
  outCanvas.height = outputSize;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return null;

  outCtx.clearRect(0, 0, outputSize, outputSize);
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';

  const padFrac = 0.06;
  const desiredSide = Math.max(bw, bh) * (1 + padFrac * 2);
  const minSrcSide = Math.min(srcW, srcH);

  if (desiredSide <= minSrcSide) {
    const sx = clamp(cx - desiredSide * 0.5, 0, Math.max(0, srcW - desiredSide));
    const sy = clamp(cy - desiredSide * 0.5, 0, Math.max(0, srcH - desiredSide));
    outCtx.drawImage(img, sx, sy, desiredSide, desiredSide, 0, 0, outputSize, outputSize);
  } else {
    const touchesBottom = realMaxY >= srcH - 2;
    const availW = outputSize * (1 - padFrac * 2);
    const availH = outputSize * (touchesBottom ? 1 - padFrac : 1 - padFrac * 2);
    const fit = Math.min(availW / Math.max(1, bw), availH / Math.max(1, bh));
    const dw = bw * fit;
    const dh = bh * fit;
    const dx = (outputSize - dw) * 0.5;
    const dy = touchesBottom ? outputSize - dh : (outputSize - dh) * 0.5;
    outCtx.drawImage(img, realMinX, realMinY, bw, bh, dx, dy, dw, dh);
  }

  try {
    const webp = outCanvas.toDataURL('image/webp', 0.9);
    if (webp && webp.startsWith('data:image/webp')) return webp;
  } catch {
    // fallback to png below
  }
  try {
    return outCanvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

/**
 * Tightly trims a transparent vertical arm+paw capture (shoulder at top, paw at bottom)
 * so it can be cleanly stretched/positioned from an avatar frame onto a mini-game board.
 */
export async function trimVerticalArmSpriteFromDataUrl(
  rawDataUrl: string | null | undefined,
  maxHeight = 256,
): Promise<string | null> {
  if (!rawDataUrl || typeof rawDataUrl !== 'string' || !rawDataUrl.startsWith('data:image/')) {
    return null;
  }
  const img = await loadImageElement(rawDataUrl);
  if (!img || img.naturalWidth < 8 || img.naturalHeight < 8) return null;

  const srcW = img.naturalWidth;
  const srcH = img.naturalHeight;
  const scanScale = Math.min(1, PORTRAIT_SCAN_MAX / Math.max(srcW, srcH));
  const scanW = Math.max(16, Math.round(srcW * scanScale));
  const scanH = Math.max(16, Math.round(srcH * scanScale));

  const scanCanvas = document.createElement('canvas');
  scanCanvas.width = scanW;
  scanCanvas.height = scanH;
  const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
  if (!scanCtx) return null;

  scanCtx.clearRect(0, 0, scanW, scanH);
  scanCtx.drawImage(img, 0, 0, scanW, scanH);

  let pixels: Uint8ClampedArray;
  try {
    pixels = scanCtx.getImageData(0, 0, scanW, scanH).data;
  } catch {
    return null;
  }

  let minX = scanW;
  let maxX = -1;
  let minY = scanH;
  let maxY = -1;
  for (let y = 0; y < scanH; y++) {
    const rowOff = y * scanW * 4;
    for (let x = 0; x < scanW; x++) {
      if (pixels[rowOff + x * 4 + 3] > 16) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX <= minX || maxY <= minY) return null;

  const invScale = 1 / scanScale;
  const padX = Math.max(2, Math.round((maxX - minX + 1) * invScale * 0.06));
  const padY = 2;
  const sx = clamp(Math.floor(minX * invScale) - padX, 0, Math.max(0, srcW - 4));
  const sy = clamp(Math.floor(minY * invScale) - padY, 0, Math.max(0, srcH - 4));
  const ex = Math.min(srcW, Math.max(sx + 1, Math.ceil((maxX + 1) * invScale) + padX));
  const ey = Math.min(srcH, Math.max(sy + 1, Math.ceil((maxY + 1) * invScale) + padY));
  const cropW = ex - sx;
  const cropH = ey - sy;

  const outScale = Math.min(1, maxHeight / Math.max(cropH, 1));
  const outW = Math.max(16, Math.round(cropW * outScale));
  const outH = Math.max(24, Math.round(cropH * outScale));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return null;

  outCtx.clearRect(0, 0, outW, outH);
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(img, sx, sy, cropW, cropH, 0, 0, outW, outH);

  try {
    const webp = outCanvas.toDataURL('image/webp', 0.92);
    if (webp && webp.startsWith('data:image/webp')) return webp;
  } catch {
    // fallback to png below
  }
  try {
    return outCanvas.toDataURL('image/png');
  } catch {
    return null;
  }
}
