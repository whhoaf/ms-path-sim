import { BounceBox, StageMarker } from '../types';

const CALIBRATION_STORAGE_KEY = 'ms_path_sim_calibration_v1';

interface SavedCalibration {
  leftRatio: number;
  rightRatio: number;
  topRatio: number;
  bottomRatio: number;
  ballRadiusRatio: number;
}

/**
 * Automatically locates the bright yellow Monster Strike HP bar border in the screenshot,
 * then applies the empirically calibrated 640px internal physics proportions verified against
 * real 60fps iPhone gameplay footage.
 */
export function detectStageBounceBox(img: HTMLImageElement): BounceBox {
  const w = img.naturalWidth;
  const h = img.naturalHeight;

  // Check if user saved a custom calibration for this exact aspect ratio
  const saved = loadCalibration(w, h);
  if (saved) {
    return {
      left: saved.leftRatio * w,
      right: saved.rightRatio * w,
      top: saved.topRatio * h,
      bottom: saved.bottomRatio * h,
      ballRadius: saved.ballRadiusRatio * w,
      hpBarY: Math.min(h, saved.bottomRatio * h + (48 / 640) * w),
    };
  }

  // Downsample to width=320 for fast scan (<5ms on mobile)
  const scanW = 320;
  const scale = scanW / w;
  const scanH = Math.round(h * scale);

  const canvas = document.createElement('canvas');
  canvas.width = scanW;
  canvas.height = scanH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  let hpBarY = Math.round(h * 0.6956); // Calibrated iPhone default (1995 / 2868)

  if (ctx) {
    ctx.drawImage(img, 0, 0, scanW, scanH);
    const data = ctx.getImageData(0, 0, scanW, scanH).data;

    // Scan from 52% to 88% height for the crisp golden-yellow HP bar top strip
    const yStart = Math.floor(scanH * 0.52);
    const yEnd = Math.floor(scanH * 0.88);
    const xStart = Math.floor(scanW * 0.12);
    const xEnd = Math.floor(scanW * 0.88);
    const span = xEnd - xStart;

    for (let y = yStart; y < yEnd; y++) {
      let yellowCount = 0;
      for (let x = xStart; x < xEnd; x++) {
        const idx = (y * scanW + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        // Monster Strike yellow HUD bar: approx RGB(251, 193, 15)
        if (r > 205 && g > 150 && b < 75 && r - b > 145) {
          yellowCount++;
        }
      }
      if (yellowCount / span > 0.48) {
        hpBarY = Math.round(y / scale);
        break;
      }
    }
  }

  // Empirically verified Monster Strike 640-base internal physics grid:
  // Horizontal inset = 45/640 = 7.031% (15px wall + 30px ball hitbox radius)
  // Bottom inset from HP bar = 48/640 = 7.50%
  // Vertical bounce height = 640/640 = 100.0% of width (measured 1323px on 1320px width!)
  const s = w / 640;
  const left = 45 * s;
  const right = w - 45 * s;
  const bottom = Math.min(h - 20 * s, hpBarY - 48 * s);
  const top = Math.max(20 * s, bottom - 640 * s);
  const ballRadius = 30 * s;

  return { left, right, top, bottom, ballRadius, hpBarY };
}

function aspectKey(w: number, h: number): string {
  return `${Math.round((w / h) * 1000)}`;
}

export function saveCalibration(w: number, h: number, box: BounceBox): void {
  try {
    const raw = localStorage.getItem(CALIBRATION_STORAGE_KEY);
    const map: Record<string, SavedCalibration> = raw ? JSON.parse(raw) : {};
    map[aspectKey(w, h)] = {
      leftRatio: box.left / w,
      rightRatio: box.right / w,
      topRatio: box.top / h,
      bottomRatio: box.bottom / h,
      ballRadiusRatio: box.ballRadius / w,
    };
    localStorage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors in private mode
  }
}

export function loadCalibration(w: number, h: number): SavedCalibration | null {
  try {
    const raw = localStorage.getItem(CALIBRATION_STORAGE_KEY);
    if (!raw) return null;
    const map: Record<string, SavedCalibration> = JSON.parse(raw);
    return map[aspectKey(w, h)] ?? null;
  } catch {
    return null;
  }
}

export function clearCalibration(w: number, h: number): void {
  try {
    const raw = localStorage.getItem(CALIBRATION_STORAGE_KEY);
    if (!raw) return;
    const map: Record<string, SavedCalibration> = JSON.parse(raw);
    delete map[aspectKey(w, h)];
    localStorage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore
  }
}

/**
 * Fast client-side color-cluster scanner tailored for Cerebola (黎絕 瑟雷波拉):
 * Detects bright red square switches (開關按鈕) and cyan bomb pickups (炸彈)
 * inside the playfield so the user saves taps mid-turn.
 */
export function autoDetectCerebolaMarkers(
  img: HTMLImageElement,
  box: BounceBox
): StageMarker[] {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const scanW = 330;
  const scale = scanW / w;
  const scanH = Math.round(h * scale);

  const canvas = document.createElement('canvas');
  canvas.width = scanW;
  canvas.height = scanH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  ctx.drawImage(img, 0, 0, scanW, scanH);
  const data = ctx.getImageData(0, 0, scanW, scanH).data;

  // Restrict scan strictly inside the playfield (avoiding blue speed/decel walls on edges)
  const padX = Math.round(box.ballRadius * 0.55 * scale);
  const padY = Math.round(box.ballRadius * 0.35 * scale);
  const x0 = Math.max(0, Math.floor(box.left * scale) + padX);
  const x1 = Math.min(scanW - 1, Math.ceil(box.right * scale) - padX);
  const y0 = Math.max(0, Math.floor((box.top - box.ballRadius * 0.3) * scale));
  const y1 = Math.min(scanH - 1, Math.ceil((box.bottom + box.ballRadius * 0.2) * scale) - padY);

  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  if (bw <= 0 || bh <= 0) return [];

  const redMask = new Uint8Array(bw * bh);
  const cyanMask = new Uint8Array(bw * bh);

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const idx = (y * scanW + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const mIdx = (y - y0) * bw + (x - x0);

      // Active red detonation switch tile: vibrant pure red center
      if (r > 185 && g < 50 && b < 55 && r - g > 145) {
        redMask[mIdx] = 1;
      }

      // Cyan bomb pickup tile: bright icy sky-cyan (measured avg RGB ~135..165, 218..240, 225..248)
      if (b > 195 && g > 195 && r < 180 && b - r > 52 && g - r > 45) {
        cyanMask[mIdx] = 1;
      }
    }
  }

  function extractClusters(
    mask: Uint8Array,
    minPixels: number,
    maxPixels: number,
    maxAspect: number
  ): Array<{ x: number; y: number; size: number }> {
    const visited = new Uint8Array(bw * bh);
    const results: Array<{ x: number; y: number; size: number }> = [];
    const queue = new Int32Array(bw * bh);

    for (let i = 0; i < bw * bh; i++) {
      if (!mask[i] || visited[i]) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = i;
      visited[i] = 1;

      let sumX = 0;
      let sumY = 0;
      let minX = bw;
      let maxX = 0;
      let minY = bh;
      let maxY = 0;
      let count = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % bw;
        const cy = (cur - cx) / bw;
        count++;
        sumX += cx;
        sumY += cy;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        // 4-connected neighbors
        const neighbors = [
          cx > 0 ? cur - 1 : -1,
          cx < bw - 1 ? cur + 1 : -1,
          cy > 0 ? cur - bw : -1,
          cy < bh - 1 ? cur + bw : -1,
        ];
        for (const n of neighbors) {
          if (n >= 0 && mask[n] && !visited[n]) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }

      const spanW = maxX - minX + 1;
      const spanH = maxY - minY + 1;
      const aspect = Math.max(spanW, spanH) / Math.max(1, Math.min(spanW, spanH));
      const fillRatio = count / (spanW * spanH);

      if (count >= minPixels && count <= maxPixels && aspect <= maxAspect && fillRatio > 0.16) {
        results.push({
          x: (x0 + sumX / count) / scale,
          y: (y0 + sumY / count) / scale,
          size: Math.max(spanW, spanH) / scale,
        });
      }
    }

    return results;
  }

  // Merge nearby clusters belonging to the same tile (e.g. cyan tile split by center dark bar)
  function mergeNearby(
    pts: Array<{ x: number; y: number; size: number }>,
    mergeDist: number
  ): Array<{ x: number; y: number; size: number }> {
    const merged: Array<{ x: number; y: number; size: number; n: number }> = [];
    for (const p of pts) {
      const existing = merged.find((m) => Math.hypot(m.x - p.x, m.y - p.y) < mergeDist);
      if (existing) {
        existing.x = (existing.x * existing.n + p.x) / (existing.n + 1);
        existing.y = (existing.y * existing.n + p.y) / (existing.n + 1);
        existing.size = Math.max(existing.size, p.size);
        existing.n += 1;
      } else {
        merged.push({ ...p, n: 1 });
      }
    }
    return merged;
  }

  const markers: StageMarker[] = [];
  const s = w / 640;

  // Red switches are compact dense red squares (~25-45 internal px wide)
  const redClusters = mergeNearby(extractClusters(redMask, 75, 1100, 1.8), 40 * s);
  for (const c of redClusters) {
    // Filter out tiny enemy numbers or huge red enemy sprites
    if (c.size > 16 * s && c.size < 70 * s) {
      markers.push({
        id: `sw_${Math.round(c.x)}_${Math.round(c.y)}`,
        type: 'switch',
        x: c.x,
        y: c.y,
        radius: 30 * s,
      });
    }
  }

  // Cyan bomb pickups: bright icy-cyan tilted tiles (~18-55 internal px)
  const cyanClusters = mergeNearby(extractClusters(cyanMask, 16, 700, 3.0), 42 * s);
  for (const c of cyanClusters) {
    if (c.size > 9 * s && c.size < 72 * s) {
      markers.push({
        id: `bm_${Math.round(c.x)}_${Math.round(c.y)}`,
        type: 'bomb',
        x: c.x,
        y: c.y,
        radius: 28 * s,
      });
    }
  }

  return markers;
}
