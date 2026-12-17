import React, { useEffect, useRef, useState } from 'react';
import {
  AimStyle,
  BounceBox,
  MarkerType,
  Point,
  RouteEvaluation,
  StageMarker,
  ToolMode,
} from '../types';
import { normalizeAngleDeg } from '../engine/physics';

interface SimulatorCanvasProps {
  image: HTMLImageElement;
  box: BounceBox;
  origin: Point;
  angleDeg: number;
  evaluation: RouteEvaluation;
  markers: StageMarker[];
  mode: ToolMode;
  aimStyle: AimStyle;
  showBounceBox: boolean;
  showAimArrow: boolean;
  onChangeOrigin: (p: Point) => void;
  onChangeAngle: (deg: number) => void;
  onChangeMarkers: (markers: StageMarker[]) => void;
  onChangeBox: (box: BounceBox) => void;
}

const SEGMENT_COLORS = [
  '#38bdf8', // Seg 0: Cyan
  '#34d399', // Seg 1: Emerald
  '#fbbf24', // Seg 2: Amber
  '#fb923c', // Seg 3: Orange
  '#fb7185', // Seg 4: Rose
  '#a78bfa', // Seg 5: Violet
  '#e879f9', // Seg 6: Fuchsia
];

const MARKER_META: Record<
  MarkerType,
  { stroke: string; fill: string; text: string; short: string }
> = {
  bomb: {
    stroke: '#22d3ee',
    fill: 'rgba(34, 211, 238, 0.25)',
    text: '#ecfeff',
    short: '炸',
  },
  target: {
    stroke: '#facc15',
    fill: 'rgba(250, 204, 21, 0.22)',
    text: '#fefce8',
    short: '敵',
  },
  switch: {
    stroke: '#f43f5e',
    fill: 'rgba(244, 63, 94, 0.28)',
    text: '#fff1f2',
    short: '關',
  },
  sensor: {
    stroke: '#c084fc',
    fill: 'rgba(192, 132, 252, 0.25)',
    text: '#faf5ff',
    short: '感',
  },
};

interface ViewTransform {
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
  drawX: number;
  drawY: number;
  drawW: number;
  drawH: number;
  scale: number; // canvas CSS px per image px
}

type DragAction =
  | { kind: 'aim'; startScreen: Point; currentScreen: Point }
  | { kind: 'origin' }
  | { kind: 'marker'; id: string; moved: boolean; startImg: Point }
  | { kind: 'wall'; side: 'left' | 'right' | 'top' | 'bottom' };

export const SimulatorCanvas: React.FC<SimulatorCanvasProps> = ({
  image,
  box,
  origin,
  angleDeg,
  evaluation,
  markers,
  mode,
  aimStyle,
  showBounceBox,
  showAimArrow,
  onChangeOrigin,
  onChangeAngle,
  onChangeMarkers,
  onChangeBox,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 390, height: 520 });
  const dragRef = useRef<DragAction | null>(null);
  const [loupePoint, setLoupePoint] = useState<{ screen: Point; img: Point } | null>(null);
  const [pullVisual, setPullVisual] = useState<{ start: Point; current: Point } | null>(null);

  // Observe container resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setSize({ width, height });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Compute smart viewport crop focused on the battle arena (hiding black iPhone letterbox bars)
  const getTransform = (): ViewTransform => {
    const iw = image.naturalWidth;
    const ih = image.naturalHeight;
    const s = iw / 640;

    // Show slightly above top wall (enemy HP bar) down to top of yellow HP bar
    const cropX = 0;
    const cropW = iw;
    const cropY = Math.max(0, Math.min(box.top - 115 * s, ih * 0.12));
    const cropBottom = Math.min(ih, Math.max(box.hpBarY + 35 * s, box.bottom + 85 * s));
    const cropH = Math.max(iw * 0.8, cropBottom - cropY);

    const scaleX = size.width / cropW;
    const scaleY = size.height / cropH;
    const scale = Math.min(scaleX, scaleY);

    const drawW = cropW * scale;
    const drawH = cropH * scale;
    const drawX = (size.width - drawW) / 2;
    const drawY = (size.height - drawH) / 2;

    return { cropX, cropY, cropW, cropH, drawX, drawY, drawW, drawH, scale };
  };

  const imgToScreen = (p: Point, vt: ViewTransform): Point => ({
    x: vt.drawX + (p.x - vt.cropX) * vt.scale,
    y: vt.drawY + (p.y - vt.cropY) * vt.scale,
  });

  const screenToImg = (p: Point, vt: ViewTransform): Point => ({
    x: vt.cropX + (p.x - vt.drawX) / vt.scale,
    y: vt.cropY + (p.y - vt.drawY) / vt.scale,
  });

  // Render entire scene at 60fps
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(size.width * dpr);
    canvas.height = Math.round(size.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const vt = getTransform();

    // Background fill
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, size.width, size.height);

    // Draw cropped battle stage screenshot
    ctx.drawImage(
      image,
      vt.cropX,
      vt.cropY,
      vt.cropW,
      vt.cropH,
      vt.drawX,
      vt.drawY,
      vt.drawW,
      vt.drawH
    );

    // Subtle dark vignette so bright neon guide lines pop clearly
    ctx.fillStyle = 'rgba(4, 8, 18, 0.18)';
    ctx.fillRect(vt.drawX, vt.drawY, vt.drawW, vt.drawH);

    // 1. Draw calibrated bounce box
    const bTL = imgToScreen({ x: box.left, y: box.top }, vt);
    const bBR = imgToScreen({ x: box.right, y: box.bottom }, vt);
    const bW = bBR.x - bTL.x;
    const bH = bBR.y - bTL.y;

    if (showBounceBox || mode === 'calibrate') {
      ctx.save();
      ctx.strokeStyle =
        mode === 'calibrate' ? 'rgba(52, 211, 153, 0.95)' : 'rgba(56, 189, 248, 0.32)';
      ctx.lineWidth = mode === 'calibrate' ? 2.5 : 1.25;
      ctx.setLineDash(mode === 'calibrate' ? [8, 5] : [5, 5]);
      ctx.strokeRect(bTL.x, bTL.y, bW, bH);
      ctx.restore();

      if (mode === 'calibrate') {
        const handles: Array<{ x: number; y: number; label: string }> = [
          { x: bTL.x + bW / 2, y: bTL.y, label: '上牆' },
          { x: bTL.x + bW / 2, y: bBR.y, label: '下牆' },
          { x: bTL.x, y: bTL.y + bH / 2, label: '左牆' },
          { x: bBR.x, y: bTL.y + bH / 2, label: '右牆' },
        ];
        for (const h of handles) {
          ctx.save();
          ctx.fillStyle = '#10b981';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(h.x, h.y, 13, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 10px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(h.label, h.x, h.y);
          ctx.restore();
        }
      }
    }

    // 2. Draw Cerebola stage markers
    const eventByMarker = new Map<
      string,
      { order: number; isEarly?: boolean; isDet?: boolean; attachLv?: number; sensorCount?: number }
    >();
    for (const ev of evaluation.events) {
      if (!eventByMarker.has(ev.markerId) || ev.isDetonation || ev.isEarlySwitch) {
        eventByMarker.set(ev.markerId, {
          order: ev.order,
          isEarly: ev.isEarlySwitch,
          isDet: ev.isDetonation,
          attachLv: ev.attachLevel,
          sensorCount: ev.sensorCountAfter,
        });
      }
    }

    for (const m of markers) {
      const sp = imgToScreen(m, vt);
      const r = m.radius * vt.scale;
      const meta = MARKER_META[m.type];
      const hitInfo = eventByMarker.get(m.id);

      ctx.save();
      let stroke = meta.stroke;
      let fill = meta.fill;
      if (hitInfo?.isEarly) {
        stroke = '#ff2a55';
        fill = 'rgba(255, 42, 85, 0.42)';
      } else if (hitInfo?.isDet) {
        stroke = '#22c55e';
        fill = 'rgba(34, 197, 94, 0.4)';
      }

      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = hitInfo ? 3 : 2;

      if (m.type === 'switch') {
        // Square switch silhouette
        ctx.beginPath();
        ctx.roundRect(sp.x - r, sp.y - r, r * 2, r * 2, 6);
        ctx.fill();
        ctx.stroke();
      } else if (m.type === 'bomb') {
        // Rotated diamond/circle for bomb pickup
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (m.type === 'target') {
          // Crosshair inside target
          ctx.beginPath();
          ctx.moveTo(sp.x - r * 0.55, sp.y);
          ctx.lineTo(sp.x + r * 0.55, sp.y);
          ctx.moveTo(sp.x, sp.y - r * 0.55);
          ctx.lineTo(sp.x, sp.y + r * 0.55);
          ctx.stroke();
        }
      }

      // Label inside marker
      ctx.fillStyle = meta.text;
      ctx.font = 'bold 11px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(meta.short, sp.x, sp.y);

      // Hit sequence pill badge on top-right of marker
      if (hitInfo) {
        const badgeText = hitInfo.isEarly
          ? '早踩!'
          : hitInfo.isDet
            ? `爆#${hitInfo.order}`
            : hitInfo.attachLv && hitInfo.attachLv > 0
              ? `Lv${hitInfo.attachLv}`
              : `#${hitInfo.order}`;

        const bx = sp.x + r * 0.78;
        const by = sp.y - r * 0.78;
        ctx.font = 'bold 10px -apple-system, BlinkMacSystemFont, sans-serif';
        const tw = ctx.measureText(badgeText).width + 10;
        ctx.fillStyle = hitInfo.isEarly
          ? '#e11d48'
          : hitInfo.isDet
            ? '#16a34a'
            : '#0f172a';
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(bx - tw / 2, by - 9, tw, 18, 9);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.fillText(badgeText, bx, by + 0.5);
      }
      ctx.restore();
    }

    // 3. Draw Monster Strike-style Pierce launch arrow along Segment 0
    const segs = evaluation.segments;
    if (showAimArrow && segs.length > 0) {
      const s0 = segs[0];
      const p1 = imgToScreen(s0.p1, vt);
      const rad = (angleDeg * Math.PI) / 180;
      const arrowLen = Math.min(185, Math.hypot(s0.p2.x - s0.p1.x, s0.p2.y - s0.p1.y) * vt.scale);
      const tipX = p1.x + Math.cos(rad) * arrowLen;
      const tipY = p1.y + Math.sin(rad) * arrowLen;

      ctx.save();
      const grad = ctx.createLinearGradient(p1.x, p1.y, tipX, tipY);
      grad.addColorStop(0, 'rgba(37, 99, 235, 0.52)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0.14)');

      const perpX = -Math.sin(rad);
      const perpY = Math.cos(rad);
      const baseHalf = Math.max(9, box.ballRadius * vt.scale * 0.52);

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(p1.x + perpX * baseHalf, p1.y + perpY * baseHalf);
      ctx.lineTo(tipX, tipY);
      ctx.lineTo(p1.x - perpX * baseHalf, p1.y - perpY * baseHalf);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // 4. Draw multi-bounce Pierce path segments
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const p1 = imgToScreen(seg.p1, vt);
      const p2 = imgToScreen(seg.p2, vt);
      const color = SEGMENT_COLORS[i % SEGMENT_COLORS.length];
      const alpha = Math.max(0.38, 1 - i * 0.09);

      ctx.save();
      ctx.globalAlpha = alpha;

      // Soft outer glow
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)';
      ctx.lineWidth = i === 0 ? 6 : 4.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();

      // Main colored ray
      ctx.strokeStyle = color;
      ctx.lineWidth = i === 0 ? 3.2 : 2.4;
      if (i >= 4) {
        ctx.setLineDash([7, 5]);
      }
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();

      // Direction chevron midpoint on segments 0..2
      if (i <= 2) {
        const mx = (p1.x + p2.x) / 2;
        const my = (p1.y + p2.y) / 2;
        const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        ctx.setLineDash([]);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(mx + Math.cos(ang) * 7, my + Math.sin(ang) * 7);
        ctx.lineTo(mx + Math.cos(ang + 2.45) * 7, my + Math.sin(ang + 2.45) * 7);
        ctx.lineTo(mx + Math.cos(ang - 2.45) * 7, my + Math.sin(ang - 2.45) * 7);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // Wall bounce marker dot
      if (seg.wallHit) {
        ctx.save();
        ctx.fillStyle = '#0f172a';
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(p2.x, p2.y, i === 0 ? 10 : 8.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 10px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), p2.x, p2.y + 0.5);

        // Aiming reference crosshair on 1st wall impact (helps replicate shot in-game!)
        if (i === 0) {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.arc(p2.x, p2.y, 16, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 5. Draw active character origin circle (calibrated physical hitbox!)
    const op = imgToScreen(origin, vt);
    const ballR = box.ballRadius * vt.scale;

    ctx.save();
    // Outer hitbox ring
    ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.strokeStyle = mode === 'origin' ? '#facc15' : '#38bdf8';
    ctx.lineWidth = mode === 'origin' ? 3 : 2.2;
    ctx.beginPath();
    ctx.arc(op.x, op.y, ballR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Inner precision center dot + crosshair
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(op.x - 8, op.y);
    ctx.lineTo(op.x + 8, op.y);
    ctx.moveTo(op.x, op.y - 8);
    ctx.lineTo(op.x, op.y + 8);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(op.x, op.y, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 6. Slingshot pull feedback line (subtle thumb guide when dragging in slingshot mode)
    if (pullVisual && aimStyle === 'slingshot') {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pullVisual.start.x, pullVisual.start.y);
      ctx.lineTo(pullVisual.current.x, pullVisual.current.y);
      ctx.stroke();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.7)';
      ctx.beginPath();
      ctx.arc(pullVisual.start.x, pullVisual.start.y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 7. Floating Magnifier Loupe above thumb when placing origin / markers / calibrating
    if (loupePoint) {
      const loupeR = 54;
      const zoom = 2.0;
      const lx = Math.max(loupeR + 10, Math.min(size.width - loupeR - 10, loupePoint.screen.x));
      const ly =
        loupePoint.screen.y > loupeR * 2 + 30
          ? loupePoint.screen.y - loupeR - 52
          : loupePoint.screen.y + loupeR + 52;

      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, loupeR, 0, Math.PI * 2);
      ctx.clip();

      ctx.fillStyle = '#090d16';
      ctx.fillRect(lx - loupeR, ly - loupeR, loupeR * 2, loupeR * 2);

      const srcSpan = (loupeR * 2) / (vt.scale * zoom);
      ctx.drawImage(
        image,
        loupePoint.img.x - srcSpan / 2,
        loupePoint.img.y - srcSpan / 2,
        srcSpan,
        srcSpan,
        lx - loupeR,
        ly - loupeR,
        loupeR * 2,
        loupeR * 2
      );

      // Crosshair inside loupe
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(lx - 14, ly);
      ctx.lineTo(lx + 14, ly);
      ctx.moveTo(lx, ly - 14);
      ctx.lineTo(lx, ly + 14);
      ctx.stroke();

      // Hitbox ring preview inside loupe when placing origin
      if (mode === 'origin') {
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(lx, ly, box.ballRadius * vt.scale * zoom, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();

      // Loupe border ring
      ctx.save();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(lx, ly, loupeR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }, [
    image,
    box,
    origin,
    angleDeg,
    evaluation,
    markers,
    mode,
    aimStyle,
    showBounceBox,
    showAimArrow,
    size,
    loupePoint,
    pullVisual,
  ]);

  const getLocalPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const sp = getLocalPoint(e);
    const vt = getTransform();
    const ip = screenToImg(sp, vt);

    if (mode === 'aim') {
      dragRef.current = { kind: 'aim', startScreen: sp, currentScreen: sp };
      if (aimStyle === 'direct') {
        const op = imgToScreen(origin, vt);
        const deg = (Math.atan2(sp.y - op.y, sp.x - op.x) * 180) / Math.PI;
        onChangeAngle(normalizeAngleDeg(deg));
      } else {
        setPullVisual({ start: sp, current: sp });
      }
      return;
    }

    if (mode === 'origin') {
      dragRef.current = { kind: 'origin' };
      const clamped = {
        x: Math.max(box.left, Math.min(box.right, ip.x)),
        y: Math.max(box.top, Math.min(box.bottom, ip.y)),
      };
      onChangeOrigin(clamped);
      setLoupePoint({ screen: sp, img: clamped });
      return;
    }

    if (mode === 'calibrate') {
      const bTL = imgToScreen({ x: box.left, y: box.top }, vt);
      const bBR = imgToScreen({ x: box.right, y: box.bottom }, vt);
      const dists: Array<{ side: 'left' | 'right' | 'top' | 'bottom'; d: number }> = [
        { side: 'top', d: Math.abs(sp.y - bTL.y) },
        { side: 'bottom', d: Math.abs(sp.y - bBR.y) },
        { side: 'left', d: Math.abs(sp.x - bTL.x) },
        { side: 'right', d: Math.abs(sp.x - bBR.x) },
      ];
      dists.sort((a, b) => a.d - b.d);
      dragRef.current = { kind: 'wall', side: dists[0].side };
      setLoupePoint({ screen: sp, img: ip });
      return;
    }

    // Marker stamping / dragging / tapping-to-remove
    const markerType: MarkerType = mode;
    const hitMarker = markers.find((m) => {
      const mp = imgToScreen(m, vt);
      return Math.hypot(mp.x - sp.x, mp.y - sp.y) <= Math.max(24, m.radius * vt.scale * 1.25);
    });

    if (hitMarker) {
      dragRef.current = { kind: 'marker', id: hitMarker.id, moved: false, startImg: ip };
      setLoupePoint({ screen: sp, img: { x: hitMarker.x, y: hitMarker.y } });
    } else {
      const s = image.naturalWidth / 640;
      const defaultRadius: Record<MarkerType, number> = {
        bomb: 28 * s,
        target: 42 * s,
        switch: 30 * s,
        sensor: 26 * s,
      };
      const newMarker: StageMarker = {
        id: `${markerType}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: markerType,
        x: Math.max(box.left - box.ballRadius, Math.min(box.right + box.ballRadius, ip.x)),
        y: Math.max(box.top - box.ballRadius, Math.min(box.bottom + box.ballRadius, ip.y)),
        radius: defaultRadius[markerType],
      };
      onChangeMarkers([...markers, newMarker]);
      dragRef.current = { kind: 'marker', id: newMarker.id, moved: true, startImg: ip };
      setLoupePoint({ screen: sp, img: ip });
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag) return;

    const sp = getLocalPoint(e);
    const vt = getTransform();
    const ip = screenToImg(sp, vt);

    if (drag.kind === 'aim') {
      drag.currentScreen = sp;
      if (aimStyle === 'slingshot') {
        const dx = drag.startScreen.x - sp.x;
        const dy = drag.startScreen.y - sp.y;
        setPullVisual({ start: drag.startScreen, current: sp });
        if (Math.hypot(dx, dy) > 8) {
          const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
          onChangeAngle(normalizeAngleDeg(deg));
        }
      } else {
        const op = imgToScreen(origin, vt);
        const dx = sp.x - op.x;
        const dy = sp.y - op.y;
        if (Math.hypot(dx, dy) > 6) {
          const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
          onChangeAngle(normalizeAngleDeg(deg));
        }
      }
      return;
    }

    if (drag.kind === 'origin') {
      const clamped = {
        x: Math.max(box.left, Math.min(box.right, ip.x)),
        y: Math.max(box.top, Math.min(box.bottom, ip.y)),
      };
      onChangeOrigin(clamped);
      setLoupePoint({ screen: sp, img: clamped });
      return;
    }

    if (drag.kind === 'wall') {
      const next = { ...box };
      if (drag.side === 'left') {
        next.left = Math.max(10, Math.min(box.right - 120, ip.x));
      } else if (drag.side === 'right') {
        next.right = Math.min(image.naturalWidth - 10, Math.max(box.left + 120, ip.x));
      } else if (drag.side === 'top') {
        next.top = Math.max(10, Math.min(box.bottom - 120, ip.y));
      } else {
        next.bottom = Math.min(image.naturalHeight - 10, Math.max(box.top + 120, ip.y));
      }
      onChangeBox(next);
      setLoupePoint({ screen: sp, img: ip });
      return;
    }

    if (drag.kind === 'marker') {
      if (Math.hypot(ip.x - drag.startImg.x, ip.y - drag.startImg.y) > 10) {
        drag.moved = true;
      }
      if (drag.moved) {
        const next = markers.map((m) =>
          m.id === drag.id
            ? {
                ...m,
                x: Math.max(box.left - box.ballRadius, Math.min(box.right + box.ballRadius, ip.x)),
                y: Math.max(box.top - box.ballRadius, Math.min(box.bottom + box.ballRadius, ip.y)),
              }
            : m
        );
        onChangeMarkers(next);
        setLoupePoint({ screen: sp, img: ip });
      }
    }
  };

  const handlePointerUp = () => {
    const drag = dragRef.current;
    if (drag && drag.kind === 'marker' && !drag.moved) {
      // Tap on an existing marker without dragging -> remove it cleanly!
      onChangeMarkers(markers.filter((m) => m.id !== drag.id));
    }
    dragRef.current = null;
    setLoupePoint(null);
    setPullVisual(null);
  };

  return (
    <div ref={containerRef} className="canvas-wrap">
      <canvas
        ref={canvasRef}
        className="sim-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      />
    </div>
  );
};
