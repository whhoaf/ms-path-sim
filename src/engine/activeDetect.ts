import { BounceBox, Point } from '../types';

export type CharacterSlot = 1 | 2 | 3 | 4;

export interface ActiveCharacterResult {
  activeSlot: CharacterSlot;
  slotConfidence: number;
  position: Point;
  method: 'badge' | 'fallback';
  allSlots: Partial<Record<CharacterSlot, Point>>;
}

// Clean 28x12 red-stroke bitmaps of Monster Strike's fixed-font 1st / 2nd / 3rd / 4th labels
// normalized to 320px reference width (scale = 320 / imageWidth).
const RAW_BADGE_TEMPLATES: Record<CharacterSlot, string[]> = {
  1: [
    '............................',
    '............................',
    '.....###..............#.....',
    '.......##.............#.....',
    '.......##....###.....#####..',
    '.......##...##.###..######..',
    '.......##..##...#....##.....',
    '.......#....##........#.....',
    '.......#......##......#.....',
    '.......#.......###....#.....',
    '.......#...#....##....####..',
    '.......#...#######.....###..',
  ],
  2: [
    '............................',
    '............................',
    '....####...................#',
    '..##...##..................#',
    '........##................##',
    '........##..#.###......#####',
    '.......##..####.##...###.###',
    '......##...##....#...##...##',
    '.....##....##....#..##....##',
    '....##.....##....#..##....##',
    '..####.....##....#..##...###',
    '.########..##....##..#######',
  ],
  3: [
    '............................',
    '.....##.....................',
    '....#####.................#.',
    '........##................#.',
    '........##...............##.',
    '......###...#######..######.',
    '....#####...##......##...##.',
    '........##..##......#.....#.',
    '.........#..#.......#....##.',
    '.........#..##......#....##.',
    '..#.....##..##......##..###.',
    '...######...##......#######.',
  ],
  4: [
    '............................',
    '............................',
    '.......###....##.....#......',
    '......####....##.....#......',
    '......#.##...######..#......',
    '.....#..##..#######..######.',
    '....#...#.....##.....###..#.',
    '...##...#.....#......#....#.',
    '..##....##....##.....#....#.',
    '..#########...##.....#....##',
    '........##.....###..##....##',
    '........#......###...#.....#',
  ],
};

interface CompiledTemplate {
  redOffsets: Int8Array; // [dx0, dy0, dx1, dy1, ...]
  outlineOffsets: Int8Array; // 2px halo immediately around red strokes
}

function compileTemplate(rows: string[]): CompiledTemplate {
  const th = rows.length;
  const tw = rows[0].length;
  const halfW = Math.floor(tw / 2);
  const halfH = Math.floor(th / 2);

  const rPts: number[] = [];
  const oPts: number[] = [];

  for (let j = 0; j < th; j++) {
    for (let i = 0; i < tw; i++) {
      if (rows[j][i] === '#') {
        rPts.push(i - halfW, j - halfH);
      } else {
        let near = false;
        for (let dj = -2; dj <= 2 && !near; dj++) {
          for (let di = -2; di <= 2; di++) {
            if (di * di + dj * dj <= 4) {
              const ni = i + di;
              const nj = j + dj;
              if (ni >= 0 && ni < tw && nj >= 0 && nj < th && rows[nj][ni] === '#') {
                near = true;
                break;
              }
            }
          }
        }
        if (near) {
          oPts.push(i - halfW, j - halfH);
        }
      }
    }
  }

  return {
    redOffsets: new Int8Array(rPts),
    outlineOffsets: new Int8Array(oPts),
  };
}

const COMPILED_TEMPLATES: Record<CharacterSlot, CompiledTemplate> = {
  1: compileTemplate(RAW_BADGE_TEMPLATES[1]),
  2: compileTemplate(RAW_BADGE_TEMPLATES[2]),
  3: compileTemplate(RAW_BADGE_TEMPLATES[3]),
  4: compileTemplate(RAW_BADGE_TEMPLATES[4]),
};

function scoreBadgeAt(
  redMap: Uint8Array,
  brightMap: Uint8Array,
  sw: number,
  sh: number,
  cx: number,
  cy: number,
  tpl: CompiledTemplate
): number {
  const rOff = tpl.redOffsets;
  const rCount = rOff.length >> 1;
  let rHit = 0;

  for (let k = 0; k < rOff.length; k += 2) {
    const x = cx + rOff[k];
    const y = cy + rOff[k + 1];
    if (x >= 0 && x < sw && y >= 0 && y < sh && redMap[y * sw + x]) {
      rHit++;
    }
  }

  const rRatio = rHit / rCount;
  if (rRatio < 0.4) return 0;

  const oOff = tpl.outlineOffsets;
  const oCount = oOff.length >> 1;
  let oNonRed = 0;
  let oBright = 0;

  for (let k = 0; k < oOff.length; k += 2) {
    const x = cx + oOff[k];
    const y = cy + oOff[k + 1];
    if (x >= 0 && x < sw && y >= 0 && y < sh) {
      const idx = y * sw + x;
      if (!redMap[idx]) oNonRed++;
      if (brightMap[idx]) oBright++;
    }
  }

  const nonRedRatio = oNonRed / oCount;
  if (nonRedRatio < 0.6) return 0;

  const brightRatio = oBright / oCount;
  return rRatio * 0.55 + brightRatio * 0.3 + nonRedRatio * 0.15;
}

function computeColorHist(
  data: Uint8ClampedArray,
  sw: number,
  sh: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Float32Array {
  const hist = new Float32Array(64);
  let cnt = 0;
  const minY = Math.max(0, y0);
  const maxY = Math.min(sh, y1);
  const minX = Math.max(0, x0);
  const maxX = Math.min(sw, x1);

  for (let y = minY; y < maxY; y++) {
    const rowOff = y * sw;
    for (let x = minX; x < maxX; x++) {
      const idx = (rowOff + x) << 2;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      if (r + g + b < 75) continue;
      const bi = ((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6);
      hist[bi] += 1;
      cnt += 1;
    }
  }

  if (cnt > 0) {
    const inv = 1 / cnt;
    for (let i = 0; i < 64; i++) hist[i] *= inv;
  }
  return hist;
}

/**
 * 3-Stage Universal Active Character Detector for Monster Strike:
 * 1. Bottom deck popped-up portrait scan -> identifies which slot (1st..4th) is currently playing.
 * 2. Fixed-font badge template matching -> locates 1st/2nd/3rd/4th on the battle stage.
 * 3. Occlusion fallback -> if the active badge is clipped (e.g. behind top ENEMY HP bar),
 *    excludes all confidently located inactive allies (even duplicates!) and matches the active
 *    character's portrait histogram + top-edge priority.
 */
export function detectActiveCharacter(
  img: HTMLImageElement,
  box: BounceBox
): ActiveCharacterResult {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const sw = 320;
  const scale = sw / w;
  const sh = Math.round(h * scale);
  const s = sw / 640; // 0.5 px per internal Monster Strike unit

  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const fallbackCenter: Point = {
    x: (box.left + box.right) / 2,
    y: box.bottom - (box.bottom - box.top) * 0.16,
  };

  if (!ctx) {
    return {
      activeSlot: 1,
      slotConfidence: 0,
      position: fallbackCenter,
      method: 'fallback',
      allSlots: {},
    };
  }

  ctx.drawImage(img, 0, 0, sw, sh);
  const data = ctx.getImageData(0, 0, sw, sh).data;
  const hpY = Math.round(box.hpBarY * scale);

  // Stage 1: Identify active slot (1..4) from popped-up portrait card in bottom deck
  const slotScores: number[] = [];
  for (let slot = 0; slot < 4; slot++) {
    const cx0 = Math.round((14 + slot * 122) * s);
    const cx1 = Math.round((128 + slot * 122) * s);
    const y0 = Math.round(hpY + 44 * s);
    const y1 = Math.min(sh, Math.round(hpY + 56 * s));

    let yellow = 0;
    let total = 0;
    for (let y = y0; y < y1; y++) {
      const rowOff = y * sw;
      for (let x = cx0; x < Math.min(sw, cx1); x++) {
        const idx = (rowOff + x) << 2;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        total++;
        if (r > 185 && g > 125 && b < 75 && r - b > 125) {
          yellow++;
        }
      }
    }
    slotScores.push(1 - yellow / Math.max(1, total));
  }

  let bestSlotIdx = 0;
  let secondBestScore = -1;
  for (let i = 0; i < 4; i++) {
    if (slotScores[i] > slotScores[bestSlotIdx]) {
      secondBestScore = slotScores[bestSlotIdx];
      bestSlotIdx = i;
    } else if (i !== bestSlotIdx && slotScores[i] > secondBestScore) {
      secondBestScore = slotScores[i];
    }
  }

  const activeSlot = (bestSlotIdx + 1) as CharacterSlot;
  const slotConfidence = Math.max(0, slotScores[bestSlotIdx] - Math.max(0, secondBestScore));

  // Stage 2: Precompute red stroke map & bright outline map across playfield
  const scanLeft = Math.max(0, Math.floor(20 * s));
  const scanRight = Math.min(sw, Math.ceil(sw - 20 * s));
  const scanBottom = Math.min(sh, Math.ceil(hpY - 10 * s));
  const scanTop = Math.max(4, Math.floor(scanBottom - 690 * s));

  const redMap = new Uint8Array(sw * sh);
  const brightMap = new Uint8Array(sw * sh);

  for (let y = scanTop; y < scanBottom; y++) {
    const rowOff = y * sw;
    for (let x = scanLeft; x < scanRight; x++) {
      const idx = (rowOff + x) << 2;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const isRed = r > 90 && g < 72 && b < 78 && r - g > 45 && r - b > 42;
      if (isRed) {
        redMap[rowOff + x] = 1;
      } else if (r + g + b > 395) {
        brightMap[rowOff + x] = 1;
      }
    }
  }

  // Locate all 4 badges (1st, 2nd, 3rd, 4th)
  const foundBadges: Record<CharacterSlot, { score: number; bx: number; by: number }> = {
    1: { score: 0, bx: 0, by: 0 },
    2: { score: 0, bx: 0, by: 0 },
    3: { score: 0, bx: 0, by: 0 },
    4: { score: 0, bx: 0, by: 0 },
  };

  for (const slot of [1, 2, 3, 4] as CharacterSlot[]) {
    const tpl = COMPILED_TEMPLATES[slot];
    let bestScore = 0;
    let bestX = 0;
    let bestY = 0;

    // Coarse step 2px
    for (let cy = scanTop + 7; cy < scanBottom - 7; cy += 2) {
      for (let cx = scanLeft + 14; cx < scanRight - 14; cx += 2) {
        const sc = scoreBadgeAt(redMap, brightMap, sw, sh, cx, cy, tpl);
        if (sc > bestScore) {
          bestScore = sc;
          bestX = cx;
          bestY = cy;
        }
      }
    }

    // Fine refinement +-2px at step 1
    if (bestScore > 0.45) {
      const bx0 = bestX;
      const by0 = bestY;
      for (let cy = by0 - 2; cy <= by0 + 2; cy++) {
        for (let cx = bx0 - 2; cx <= bx0 + 2; cx++) {
          const sc = scoreBadgeAt(redMap, brightMap, sw, sh, cx, cy, tpl);
          if (sc > bestScore) {
            bestScore = sc;
            bestX = cx;
            bestY = cy;
          }
        }
      }
    }

    foundBadges[slot] = { score: bestScore, bx: bestX, by: bestY };
  }

  const allSlots: Partial<Record<CharacterSlot, Point>> = {};
  const badgeToCenterDy = 46 * s; // Empirically measured +95px on 1320w = +46 internal px

  const clampToBox = (px: number, py: number): Point => ({
    x: Math.max(box.left, Math.min(box.right, px)),
    y: Math.max(box.top, Math.min(box.bottom, py)),
  });

  for (const slot of [1, 2, 3, 4] as CharacterSlot[]) {
    const fb = foundBadges[slot];
    if (fb.score >= 0.56) {
      allSlots[slot] = clampToBox(fb.bx / scale, (fb.by + badgeToCenterDy) / scale);
    }
  }

  // If active slot badge is confidently visible on stage, return it immediately!
  const actBadge = foundBadges[activeSlot];
  if (actBadge.score >= 0.56 && allSlots[activeSlot]) {
    return {
      activeSlot,
      slotConfidence,
      position: allSlots[activeSlot]!,
      method: 'badge',
      allSlots,
    };
  }

  // Stage 3 Fallback: Active badge is occluded (usually tucked under top ENEMY HP bar!)
  // Exclude all confidently located inactive allies so duplicate characters never collide.
  const otherAllies: Array<{ x: number; y: number }> = [];
  for (const slot of [1, 2, 3, 4] as CharacterSlot[]) {
    if (slot !== activeSlot && foundBadges[slot].score >= 0.56) {
      otherAllies.push({
        x: foundBadges[slot].bx,
        y: foundBadges[slot].by + badgeToCenterDy,
      });
    }
  }

  const pX0 = Math.round((36 + (activeSlot - 1) * 122) * s);
  const pX1 = Math.round((118 + (activeSlot - 1) * 122) * s);
  const pY0 = Math.round(hpY + 62 * s);
  const pY1 = Math.round(hpY + 150 * s);
  const portraitHist = computeColorHist(data, sw, sh, pX0, pY0, pX1, pY1);

  const boxL = Math.round(box.left * scale);
  const boxR = Math.round(box.right * scale);
  const boxT = Math.round(box.top * scale);
  const boxB = Math.round(box.bottom * scale);

  let bestFbScore = -1;
  let bestCx = Math.round((boxL + boxR) / 2);
  let bestCy = boxT + 14;

  for (let cy = boxT; cy <= boxB; cy += 4) {
    for (let cx = boxL; cx <= boxR; cx += 4) {
      let excluded = false;
      for (const ally of otherAllies) {
        if (Math.hypot(cx - ally.x, cy - ally.y) < 34) {
          excluded = true;
          break;
        }
      }
      if (excluded) continue;

      const patchHist = computeColorHist(data, sw, sh, cx - 14, cy - 14, cx + 14, cy + 14);
      let bhat = 0;
      for (let i = 0; i < 64; i++) {
        bhat += Math.sqrt(portraitHist[i] * patchHist[i]);
      }

      // Bonus near top wall where active badge is most commonly clipped behind ENEMY HP bar
      const topBonus = cy < boxT + 46 ? 0.14 : 0;
      const sc = bhat + topBonus;
      if (sc > bestFbScore) {
        bestFbScore = sc;
        bestCx = cx;
        bestCy = cy;
      }
    }
  }

  const fallbackPos = clampToBox(bestCx / scale, bestCy / scale);
  allSlots[activeSlot] = fallbackPos;

  return {
    activeSlot,
    slotConfidence,
    position: fallbackPos,
    method: 'fallback',
    allSlots,
  };
}
