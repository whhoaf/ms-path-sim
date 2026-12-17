export interface Point {
  x: number;
  y: number;
}

export interface BounceBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
  ballRadius: number;
  hpBarY: number;
}

export type WallSide = 'left' | 'right' | 'top' | 'bottom';

export type MarkerType = 'bomb' | 'target' | 'switch' | 'sensor';

export interface StageMarker {
  id: string;
  type: MarkerType;
  x: number;
  y: number;
  radius: number;
}

export interface RaySegment {
  p1: Point;
  p2: Point;
  bounceIndex: number; // 0 = initial launch segment, 1 = after 1st wall bounce, etc.
  wallHit: WallSide | null;
  startDist: number;
  endDist: number;
}

export interface RouteEvent {
  type: MarkerType;
  markerId: string;
  order: number;
  dist: number;
  bounceIndex: number;
  point: Point;
  stockAfter: number;
  attachedAfter: number;
  attachLevel?: number;
  isEarlySwitch?: boolean;
  isDetonation?: boolean;
  sensorCountAfter?: number;
}

export interface RouteEvaluation {
  segments: RaySegment[];
  events: RouteEvent[];
  bombsCollected: number;
  bombsAttached: number;
  bestAttachLevel: number;
  detonated: boolean;
  detonationDist: number | null;
  detonationBounces: number | null;
  earlySwitch: boolean;
  sensorCount: number;
  totalDist: number;
  score: number;
  status: 'ideal' | 'valid' | 'warn' | 'neutral';
  summary: string;
}

export interface SolverCandidate {
  angleDeg: number;
  evaluation: RouteEvaluation;
}

export type ToolMode =
  | 'aim'
  | 'origin'
  | 'bomb'
  | 'target'
  | 'switch'
  | 'sensor'
  | 'calibrate';

export type AimStyle = 'slingshot' | 'direct';

export type SensorPreference = 'any' | 'odd' | 'even';
