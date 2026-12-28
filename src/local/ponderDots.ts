/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * The ellipsis above the cat's head while it ponders (src/local/ponder.ts): three dots that light
 * up one after another and go dark the same way, like someone reading in silence. It is drawn on
 * one small canvas laid over the pet window and follows the head.
 *
 * The timing is pure (`ponderDotAlpha`); only `createPonderDots` touches the document, and only
 * from its first `step`, so importing this module in a Node test draws nothing.
 */

import { ANGER_PLATE_OVERLAY } from './angerPlate.ts';

export const PONDER_DOTS = {
  count: 3,
  /** Length of one light-up / go-dark cycle, in seconds. */
  cycleSec: 1.2,
  /** Each dot starts this long after the previous one. */
  staggerSec: 0.15,
  /** How long one dot stays lit. */
  litSec: 0.6,
  /** Fade-in and fade-out of a single dot, so it appears and leaves without popping. */
  edgeSec: 0.08,
  radiusPx: 4,
  gapPx: 6,
  /** Space around the dots, so the outline is never clipped. */
  padPx: 4,
  /** How far above the head's centre the dots sit. */
  risePx: 38,
  ink: '#fff6dc',
  edge: '#142033',
} as const;

const mod1 = (x: number): number => ((x % 1) + 1) % 1;

/**
 * How visible each dot is at time `t`: 0 is dark, 1 fully lit. Dot `i` lights at `i * stagger`,
 * stays lit for `lit`, then fades; the cycle repeats. Soft edges of `edge` on both sides.
 */
export function ponderDotAlpha(t: number): number[] {
  return Array.from({ length: PONDER_DOTS.count }, (_, i) => {
    const since = mod1(t / PONDER_DOTS.cycleSec - (i * PONDER_DOTS.staggerSec) / PONDER_DOTS.cycleSec) * PONDER_DOTS.cycleSec;
    if (since >= PONDER_DOTS.litSec) return 0;
    return Math.min(1, since / PONDER_DOTS.edgeSec, (PONDER_DOTS.litSec - since) / PONDER_DOTS.edgeSec);
  });
}

export interface PonderDotsStep {
  /** The head's centre in normalised device coordinates (-1..1, y up). */
  ndcX: number;
  ndcY: number;
  /** The pose's weight, 0..1: the dots fade with the pose. */
  weight: number;
  t: number;
}

export interface PonderDots {
  step(where: PonderDotsStep): void;
}

/** The size of the overlay, in CSS pixels. */
export function ponderDotsSize(): { width: number; height: number } {
  const d = PONDER_DOTS;
  return {
    width: d.padPx * 2 + d.count * d.radiusPx * 2 + (d.count - 1) * d.gapPx,
    height: d.padPx * 2 + d.radiusPx * 2,
  };
}

export function createPonderDots(): PonderDots {
  let overlay: HTMLCanvasElement | null = null;

  const hide = (): void => {
    if (overlay) overlay.style.display = 'none';
  };

  return {
    step({ ndcX, ndcY, weight, t }: PonderDotsStep): void {
      if (typeof document === 'undefined') return;
      if (weight < 0.02 || ndcX < -1.4 || ndcX > 1.4 || ndcY < -1.4 || ndcY > 1.4) {
        hide();
        return;
      }
      if (!overlay) {
        overlay = document.createElement('canvas');
        overlay.id = 'kuro-ponder-dots';
        overlay.setAttribute('aria-hidden', 'true');
        overlay.style.position = 'fixed';
        overlay.style.left = '0px';
        overlay.style.top = '0px';
        overlay.style.pointerEvents = 'none';
        overlay.style.zIndex = String(ANGER_PLATE_OVERLAY.zIndex);
        document.body.appendChild(overlay);
      }
      // The same lookup the anger plate uses: the pet window's canvas or the OBS overlay's, never cached.
      const host = ANGER_PLATE_OVERLAY.hostIds
        .map((id) => document.getElementById(id))
        .find((element) => element !== null);
      if (!host) {
        hide();
        return;
      }
      const box = host.getBoundingClientRect();
      const size = ponderDotsSize();
      const dpr = Math.min(4, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.round(size.width * dpr));
      const height = Math.max(1, Math.round(size.height * dpr));
      if (overlay.width !== width || overlay.height !== height) {
        overlay.width = width;
        overlay.height = height;
      }
      overlay.style.display = 'block';
      overlay.style.width = `${size.width}px`;
      overlay.style.height = `${size.height}px`;
      overlay.style.left = `${box.left + ((ndcX + 1) / 2) * box.width - size.width / 2}px`;
      overlay.style.top = `${box.top + ((1 - ndcY) / 2) * box.height - PONDER_DOTS.risePx - size.height}px`;

      const ctx = overlay.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size.width, size.height);
      const alphas = ponderDotAlpha(t);
      const d = PONDER_DOTS;
      for (let i = 0; i < alphas.length; i += 1) {
        const alpha = alphas[i] * weight;
        if (alpha <= 0.01) continue;
        const cx = d.padPx + d.radiusPx + i * (d.radiusPx * 2 + d.gapPx);
        const cy = size.height / 2;
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(cx, cy, d.radiusPx, 0, Math.PI * 2);
        ctx.fillStyle = d.ink;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = d.edge;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    },
  };
}
