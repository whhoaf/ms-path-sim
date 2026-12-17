import {
  BounceBox,
  Point,
  RaySegment,
  RouteEvaluation,
  RouteEvent,
  SensorPreference,
  SolverCandidate,
  StageMarker,
  WallSide,
} from '../types';

const EPS = 1e-6;

export function normalizeAngleDeg(deg: number): number {
  let a = deg % 360;
  if (a < 0) a += 360;
  return a;
}

/**
 * Analytical Pierce (貫通) ray reflection inside the calibrated Monster Strike bounce box.
 * angleDeg: 0° = right (+x), -90°/270° = up (-y), 90° = down (+y), 180° = left (-x).
 */
export function tracePiercePath(
  origin: Point,
  angleDeg: number,
  box: BounceBox,
  maxBounces: number
): RaySegment[] {
  const segments: RaySegment[] = [];
  const rad = (angleDeg * Math.PI) / 180;
  let vx = Math.cos(rad);
  let vy = Math.sin(rad);

  // Clamp starting point softly inside bounce box so rays never escape immediately
  let x = Math.max(box.left + 0.5, Math.min(box.right - 0.5, origin.x));
  let y = Math.max(box.top + 0.5, Math.min(box.bottom - 0.5, origin.y));

  let cumDist = 0;
  const totalSegs = Math.max(1, maxBounces + 1);

  for (let i = 0; i < totalSegs; i++) {
    let tx = Infinity;
    let ty = Infinity;
    let hitX: WallSide = 'right';
    let hitY: WallSide = 'bottom';

    if (vx > EPS) {
      tx = (box.right - x) / vx;
      hitX = 'right';
    } else if (vx < -EPS) {
      tx = (box.left - x) / vx;
      hitX = 'left';
    }

    if (vy > EPS) {
      ty = (box.bottom - y) / vy;
      hitY = 'bottom';
    } else if (vy < -EPS) {
      ty = (box.top - y) / vy;
      hitY = 'top';
    }

    const t = Math.min(tx, ty);
    if (!Number.isFinite(t) || t <= EPS) break;

    const nx = x + vx * t;
    const ny = y + vy * t;

    const hitBoth = Math.abs(tx - ty) < 1e-3;
    const wallHit: WallSide = tx <= ty ? hitX : hitY;

    segments.push({
      p1: { x, y },
      p2: { x: nx, y: ny },
      bounceIndex: i,
      wallHit: i < maxBounces ? wallHit : null,
      startDist: cumDist,
      endDist: cumDist + t,
    });

    cumDist += t;
    x = nx;
    y = ny;

    if (hitBoth) {
      vx = -vx;
      vy = -vy;
    } else if (tx < ty) {
      vx = -vx;
    } else {
      vy = -vy;
    }
  }

  return segments;
}

/**
 * Earliest parameter t in [0, 1] where moving circle (radius rA) along p1->p2
 * touches static circle at center c with radius rB.
 * Also returns closest distance ratio for margin-of-error scoring.
 */
function segmentCircleFirstHit(
  p1: Point,
  p2: Point,
  center: Point,
  combinedRadius: number
): { t: number; point: Point; closestDist: number } | null {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < EPS) return null;

  const fx = p1.x - center.x;
  const fy = p1.y - center.y;

  // Closest point on segment
  const tClosest = Math.max(0, Math.min(1, -(fx * dx + fy * dy) / lenSq));
  const cx = p1.x + dx * tClosest;
  const cy = p1.y + dy * tClosest;
  const closestDist = Math.hypot(cx - center.x, cy - center.y);

  if (closestDist > combinedRadius) return null;

  // Solve quadratic for earliest entry t in [0, 1]
  const a = lenSq;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - combinedRadius * combinedRadius;
  const disc = b * b - 4 * a * c;

  let tEntry = tClosest;
  if (disc >= 0) {
    const sqrtD = Math.sqrt(disc);
    const t1 = (-b - sqrtD) / (2 * a);
    const t2 = (-b + sqrtD) / (2 * a);
    if (t1 >= 0 && t1 <= 1) {
      tEntry = t1;
    } else if (t1 < 0 && t2 >= 0) {
      // Segment starts inside the circle
      tEntry = 0;
    }
  }

  return {
    t: tEntry,
    point: {
      x: p1.x + dx * tEntry,
      y: p1.y + dy * tEntry,
    },
    closestDist,
  };
}

interface RawHit {
  marker: StageMarker;
  dist: number;
  bounceIndex: number;
  point: Point;
  centrality: number; // 1 = dead center, 0 = barely grazing edge
}

/**
 * Evaluates a Pierce path against Cerebola (黎絕 瑟雷波拉) Stock Set Bomb mechanics:
 * 1. Collect cyan bombs (max stock = 4, each pickup collected once per turn)
 * 2. Touch target enemy/weakpoint while holding bombs -> attach all stocked bombs (Lv1..Lv4)
 * 3. Touch red switch -> detonates attached bombs (each switch usable once per turn).
 *    Touching switch BEFORE attaching wastes stocked bombs!
 * 4. Sensors toggle weakpoint ON/OFF on each pass.
 */
export function evaluateCerebolaRoute(
  segments: RaySegment[],
  markers: StageMarker[],
  ballRadius: number
): RouteEvaluation {
  const totalDist = segments.length > 0 ? segments[segments.length - 1].endDist : 0;

  if (markers.length === 0) {
    return {
      segments,
      events: [],
      bombsCollected: 0,
      bombsAttached: 0,
      bestAttachLevel: 0,
      detonated: false,
      detonationDist: null,
      detonationBounces: null,
      earlySwitch: false,
      sensorCount: 0,
      totalDist,
      score: 0,
      status: 'neutral',
      summary: '拖曳畫面瞄準方向，或標記場上炸彈／目標／開關進行路線分析',
    };
  }

  // Collect all segment-marker intersections in travel order
  const rawHits: RawHit[] = [];
  for (const seg of segments) {
    const segLen = seg.endDist - seg.startDist;
    for (const marker of markers) {
      // Slightly tighter effective radius (0.85 * ballRadius) so routes aren't unrealistically grazing
      const hitRadius = ballRadius * 0.78 + marker.radius;
      const hit = segmentCircleFirstHit(seg.p1, seg.p2, marker, hitRadius);
      if (hit) {
        const dist = seg.startDist + hit.t * segLen;
        const centrality = Math.max(0, 1 - hit.closestDist / hitRadius);
        rawHits.push({
          marker,
          dist,
          bounceIndex: seg.bounceIndex,
          point: hit.point,
          centrality,
        });
      }
    }
  }

  rawHits.sort((a, b) => a.dist - b.dist);

  // Deduplicate immediate consecutive hits on the exact same marker (e.g. crossing a bounce while still overlapping)
  const usedBombs = new Set<string>();
  const usedSwitches = new Set<string>();
  const lastHitDistByMarker = new Map<string, number>();

  let stock = 0;
  let bombsCollected = 0;
  let bombsAttached = 0;
  let bestAttachLevel = 0;
  let detonated = false;
  let detonationDist: number | null = null;
  let detonationBounces: number | null = null;
  let earlySwitch = false;
  let sensorCount = 0;
  let centralitySum = 0;

  const events: RouteEvent[] = [];

  for (const h of rawHits) {
    const m = h.marker;
    const prevDist = lastHitDistByMarker.get(m.id);
    if (prevDist !== undefined && h.dist - prevDist < ballRadius * 1.6) {
      continue;
    }

    if (m.type === 'bomb') {
      if (usedBombs.has(m.id)) continue;
      usedBombs.add(m.id);
      lastHitDistByMarker.set(m.id, h.dist);
      if (stock < 4) {
        stock += 1;
        bombsCollected += 1;
      }
      centralitySum += h.centrality;
      events.push({
        type: 'bomb',
        markerId: m.id,
        order: events.length + 1,
        dist: h.dist,
        bounceIndex: h.bounceIndex,
        point: h.point,
        stockAfter: stock,
        attachedAfter: bombsAttached,
      });
    } else if (m.type === 'target') {
      lastHitDistByMarker.set(m.id, h.dist);
      const level = stock;
      if (stock > 0) {
        bombsAttached += stock;
        if (stock > bestAttachLevel) bestAttachLevel = stock;
        stock = 0;
      }
      centralitySum += h.centrality * 1.4;
      events.push({
        type: 'target',
        markerId: m.id,
        order: events.length + 1,
        dist: h.dist,
        bounceIndex: h.bounceIndex,
        point: h.point,
        stockAfter: stock,
        attachedAfter: bombsAttached,
        attachLevel: level,
      });
    } else if (m.type === 'switch') {
      if (usedSwitches.has(m.id)) continue;
      usedSwitches.add(m.id);
      lastHitDistByMarker.set(m.id, h.dist);

      if (bombsAttached > 0) {
        detonated = true;
        if (detonationDist === null) {
          detonationDist = h.dist;
          detonationBounces = h.bounceIndex;
        }
        // Detonating also consumes any unattached stock
        stock = 0;
        centralitySum += h.centrality;
        events.push({
          type: 'switch',
          markerId: m.id,
          order: events.length + 1,
          dist: h.dist,
          bounceIndex: h.bounceIndex,
          point: h.point,
          stockAfter: 0,
          attachedAfter: bombsAttached,
          isDetonation: true,
        });
      } else {
        // Touched switch before attaching bombs!
        if (stock > 0) {
          earlySwitch = true;
          stock = 0;
        } else {
          earlySwitch = true;
        }
        events.push({
          type: 'switch',
          markerId: m.id,
          order: events.length + 1,
          dist: h.dist,
          bounceIndex: h.bounceIndex,
          point: h.point,
          stockAfter: 0,
          attachedAfter: 0,
          isEarlySwitch: true,
        });
      }
    } else if (m.type === 'sensor') {
      lastHitDistByMarker.set(m.id, h.dist);
      sensorCount += 1;
      events.push({
        type: 'sensor',
        markerId: m.id,
        order: events.length + 1,
        dist: h.dist,
        bounceIndex: h.bounceIndex,
        point: h.point,
        stockAfter: stock,
        attachedAfter: bombsAttached,
        sensorCountAfter: sensorCount,
      });
    }
  }

  // Compute score for solver ranking
  const hasSwitches = markers.some((m) => m.type === 'switch');
  const hasTargets = markers.some((m) => m.type === 'target');
  const hasBombs = markers.some((m) => m.type === 'bomb');

  let score = 0;
  // Exponential damage scaling matches Cerebola Lv1->Lv4 bomb power
  const levelWeights = [0, 120, 320, 680, 1300];
  score += levelWeights[Math.min(4, bestAttachLevel)];
  score += bombsAttached * 40;
  score += bombsCollected * 25;

  if (detonated) {
    score += 2000;
    // Prefer shorter travel distance to detonation so Pierce doesn't run out of speed!
    const normDist = (detonationDist ?? totalDist) / Math.max(1, ballRadius * 20);
    score -= normDist * 55;
    score -= (detonationBounces ?? 0) * 35;
  } else if (!hasSwitches && bombsAttached > 0) {
    // If user only marked bombs + target (no switches), reward attaching cleanly
    score += 900;
  }

  if (earlySwitch) {
    score -= 900;
  }

  // Reward hitting closer to center (more forgiving thumb angle!)
  score += centralitySum * 30;

  // Determine status & Traditional Chinese summary
  let status: RouteEvaluation['status'] = 'neutral';
  let summary = '';

  if (detonated && !earlySwitch) {
    status = bestAttachLevel >= 4 || !hasBombs ? 'ideal' : 'valid';
    const bTxt = detonationBounces !== null ? `・${detonationBounces}反` : '';
    summary = `引爆成功！安裝 Lv.${bestAttachLevel}（共${bombsAttached}顆${bTxt}）`;
  } else if (detonated && earlySwitch) {
    status = 'warn';
    summary = `途中先踩到開關！後續仍引爆 Lv.${bestAttachLevel}（建議避開前段開關）`;
  } else if (earlySwitch) {
    status = 'warn';
    summary = '警告：尚未安裝炸彈就先踩到開關，炸彈將被消耗！';
  } else if (bombsAttached > 0 && hasSwitches) {
    status = 'warn';
    summary = `已安裝 Lv.${bestAttachLevel} 炸彈，但路徑尚未踩到開關引爆`;
  } else if (bombsAttached > 0 && !hasSwitches) {
    status = bestAttachLevel >= 4 ? 'ideal' : 'valid';
    summary = `命中目標！安裝 Lv.${bestAttachLevel} 炸彈（共${bombsAttached}顆）`;
  } else if (bombsCollected > 0 && hasTargets) {
    status = 'neutral';
    summary = `已回收 ${bombsCollected} 顆炸彈，尚未碰觸目標敵人`;
  } else if (events.some((e) => e.type === 'target')) {
    status = hasBombs ? 'neutral' : 'valid';
    summary = hasBombs ? '有碰到目標，但身上還沒有炸彈' : '路線已命中目標！';
  } else {
    status = 'neutral';
    summary = '目前路線尚未經過標記物件';
  }

  if (sensorCount > 0) {
    summary += `｜感應器 ×${sensorCount}`;
  }

  return {
    segments,
    events,
    bombsCollected,
    bombsAttached,
    bestAttachLevel,
    detonated,
    detonationDist,
    detonationBounces,
    earlySwitch,
    sensorCount,
    totalDist,
    score,
    status,
    summary,
  };
}

/**
 * Fast 360° angular sweep solver (<15ms on mobile Safari).
 * Returns top N distinct optimal launch angles using angular non-maximum suppression.
 */
export function solveBestRoutes(
  origin: Point,
  box: BounceBox,
  markers: StageMarker[],
  maxBounces: number,
  sensorPref: SensorPreference = 'any',
  topK = 5
): SolverCandidate[] {
  if (markers.length === 0) return [];

  const stepDeg = 0.25; // 1440 rays -> ultra-fast on iPhone Safari
  const candidates: SolverCandidate[] = [];

  for (let deg = 0; deg < 360; deg += stepDeg) {
    const segments = tracePiercePath(origin, deg, box, maxBounces);
    const evaluation = evaluateCerebolaRoute(segments, markers, box.ballRadius);

    if (evaluation.score <= 0) continue;

    // Apply optional sensor parity preference
    if (sensorPref === 'odd' && evaluation.sensorCount % 2 === 0) continue;
    if (sensorPref === 'even' && evaluation.sensorCount % 2 === 1) continue;

    candidates.push({ angleDeg: deg, evaluation });
  }

  candidates.sort((a, b) => b.evaluation.score - a.evaluation.score);

  // Cluster distinct routes (minimum 4.5° separation on circle)
  const picked: SolverCandidate[] = [];
  const minSepDeg = 4.5;

  for (const cand of candidates) {
    const tooClose = picked.some((p) => {
      const diff = Math.abs(cand.angleDeg - p.angleDeg);
      const wrapDiff = Math.min(diff, 360 - diff);
      return wrapDiff < minSepDeg;
    });
    if (!tooClose) {
      picked.push(cand);
      if (picked.length >= topK) break;
    }
  }

  return picked;
}
