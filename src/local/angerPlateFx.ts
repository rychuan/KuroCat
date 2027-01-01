import { createArcFx } from './angerPlateFxArc.ts';

type FxPass = 'back' | 'front';

export interface FxFrameContext {
  ctx: CanvasRenderingContext2D | null;
  pass: FxPass;
  ageSec: number;
  started: boolean;
  hCss: number;
  halfInkW: number;
  halfInkH: number;
  level: number;
  plateOpacity: number;
  centerX: number;
  centerY: number;
  punchAt: number;
}

export interface FxSettings { arcs: boolean; }

export interface FxUnit {
  readonly id: string;
  isEnabled(settings: FxSettings): boolean;
  schedule(ctx: FxFrameContext): void;
  draw(ctx: FxFrameContext): void;
  release(): void;
}

export function createPlateFx(): FxUnit[] {
  return [createArcFx()];
}
