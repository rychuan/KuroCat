/**
 * The edge-leak effect (rounds 63–66): eight short arcs crawling the plate's edge for the first 2 s.
 *
 * Round 66 moved this out of `angerPlate.ts` unchanged except for the length table: the plate module
 * now only owns the mount and the pass loop, and this file owns the constants, the deterministic
 * schedule and the drawing. `createArcFx()` is the on/off switch's hook — it stores its own bursts,
 * buffers and rotation, and `release()` forgets them without touching the plate's pool, its line
 * cursor or the content revision.
 */

import type { FxFrameContext, FxSettings, FxUnit } from './angerPlateFx.ts';

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/**
 * Edge-leak tuning, in units of the plate's drawn height `H` (the quad's, not the ink's: `H` is
 * 73.4 CSS px at `settings.scale` 1.0 and 32.7 at the owner's 0.47, which is what the small-size
 * degrade keys on).
 */
export const ANGER_PLATE_ARC = {
  /** Concurrent slots — one per octant (`octant = i + rotation mod 8`) — and the 2 s hard window. */
  count: 8,
  windowMs: 2000,
  /** First life, 840–900 ms; the respawn's life is clipped to the window (`plateArcSchedule`). */
  durMinMs: 840,
  durMaxMs: 900,
  /** Silence between a slot's two lives, 40–120 ms. */
  gapMinMs: 40,
  gapMaxMs: 120,
  /** Round 66 「更短」: 0.30–0.38 × H (was 0.40–0.55). */
  lenMin: 0.3,
  lenMax: 0.38,
  /** Fold points: 5 at the shipped size, 4 for the 0.47-size plate (`arcSteps`). */
  stepsBig: 5,
  stepsSmall: 4,
  /** How far the arc leans along the edge (the reference's `skim`): its whole character. */
  skim: 0.72,
  /** `H` under this is the 0.47-size plate: one branch, shortest arc, thinnest main stroke. */
  smallH: 60,
  /** Main stroke width in CSS px at the shipped (middle) tier; the context is DPR-scaled. */
  mainMinW: 2.6,
  mainMaxW: 3.2,
  /** Degraded main stroke floor (scale 0.47). */
  smallMainW: 1.8,
  coreFactor: 0.6,
  branchFactor: 0.55,
  branchMin: 2,
  /** Main/branch colours follow the row (glow / hardEdge); the core is always white. */
  coreColor: '#FFFFFF',
} as const;

/** One concurrent slot. Written in place by `plateArcSchedule`; never allocated per frame. */
export interface PlateArcBurst {
  /** 0–420 ms, staggered so the eight do not appear on the same frame. */
  birthMs: number;
  /** First life, 840–900 ms. */
  lifeMs: number;
  /** Absolute start of the single respawn, `birthMs + lifeMs + gap`. */
  respawnMs: number;
  /** Second life, clipped at 900 ms and at the 2 s window end. */
  respawnLifeMs: number;
  /** Length in `H`, 0.30–0.38 (the shipped minimum when degraded). */
  lenFactor: number;
  /** 0…7, `−90° + 45° × octant` in the plate's local space (canvas y down). */
  octant: number;
  /** Branches drawn from this slot's arc: 2–3, 1 when degraded. */
  branches: number;
  /** 0…1 pick inside the 2.6–3.2 CSS px main-stroke band (before the strength tier). */
  widthFactor: number;
  /** The arc's fold points are re-hashed every 45–60 ms (the electric 「滋滋」). */
  jitterMs: number;
  /** The slot starts under the plate: painted in the `back` pass, so the plate hides its root. */
  behind: boolean;
  seed: number;
}

/** Deterministic 0…1 hash — the reference's, so the schedule can be reasoned about offline. */
function arcHash(k: number): number {
  const x = Math.sin(k * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Fold points for this plate size (round 66: one fewer when degraded). */
export function arcSteps(small: boolean): number {
  return small ? ANGER_PLATE_ARC.stepsSmall : ANGER_PLATE_ARC.stepsBig;
}

/**
 * Main stroke width in CSS px for one slot: 2.6–3.2 at the middle tier, the small-size floor when
 * degraded. The strength tier only scales the width (and the alpha), never the structure.
 */
export function arcStrokeWidth(widthFactor: number, strength: number, small: boolean): number {
  const s = Math.max(0.7, Math.min(1.2, strength));
  return small
    ? Math.max(ANGER_PLATE_ARC.smallMainW, ANGER_PLATE_ARC.mainMinW * 0.6 * s)
    : (ANGER_PLATE_ARC.mainMinW + widthFactor * (ANGER_PLATE_ARC.mainMaxW - ANGER_PLATE_ARC.mainMinW)) * s;
}

/**
 * Effective arc length in CSS px. Round 66: shorter, but never so short that it stops reading as
 * electricity — `L ≥ max(6 × mainW, 1.4 × steps × mainW)` guarantees a ≥6:1 aspect and ≥1.4 stroke
 * widths per segment, and the result is capped at `lenMax × H`. At the shipped size the floor only
 * raises the shortest slot by ~0.3 %; at 0.47 it makes 0.30H land on ~0.33H.
 */
export function arcEffectiveLength(lenFactor: number, hCss: number, mainW: number, small: boolean): number {
  const steps = arcSteps(small);
  const raw = lenFactor * hCss;
  const floor = Math.max(6 * mainW, 1.4 * steps * mainW);
  return Math.min(Math.max(raw, floor), ANGER_PLATE_ARC.lenMax * hCss);
}

// ---------------------------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------------------------

/**
 * Fill `out` (exactly `ANGER_PLATE_ARC.count` slots) for one shout. Deterministic: same inputs, same
 * table. One slot per octant, births staggered 0–420 ms, each slot living 840–900 ms and respawning
 * once in the same sector with the second life clipped to the 2 s window.
 *
 * `rotation` (0…7) shifts which slot takes which octant; the effect advances it once per shout.
 */
export function plateArcSchedule(
  hCss: number,
  strength: number,
  out: PlateArcBurst[],
  rotation = 0,
): readonly PlateArcBurst[] {
  const { count, windowMs, durMinMs, durMaxMs, gapMinMs, gapMaxMs, lenMin, lenMax } = ANGER_PLATE_ARC;
  const small = hCss < ANGER_PLATE_ARC.smallH;
  const strengthTier = Math.max(0.7, Math.min(1.4, strength));
  for (let i = 0; i < count; i += 1) {
    const burst = out[i];
    // Evenly spaced 0–420 ms, then a small hashed nudge: the hash decides the birth order, the ticks
    // stay far enough apart that the eight never appear together on one frame.
    const span = Math.max(1, count - 1);
    const nudge = (arcHash(i * 5.3 + 7) - 0.5) * 40;
    burst.birthMs = Math.max(0, Math.min(420, Math.round((i * 420) / span + nudge)));
    burst.lifeMs = durMinMs + Math.floor(arcHash(i * 3.7 + 1) * (durMaxMs - durMinMs + 1));
    const gap = gapMinMs + Math.floor(arcHash(i * 11.1 + 5) * (gapMaxMs - gapMinMs + 1));
    burst.respawnMs = burst.birthMs + burst.lifeMs + gap;
    const room = windowMs - burst.respawnMs;
    // One respawn only; its length fills the rest of the 2 s window (clipped at 900, and at the
    // window's end when there is less room than a full life).
    burst.respawnLifeMs = room > 0 ? Math.min(durMaxMs, room) : 0;
    burst.lenFactor = small ? lenMin : lenMin + arcHash(i * 4.4 + 6) * (lenMax - lenMin);
    burst.octant = (i + rotation) % 8;
    burst.branches = small ? 1 : ANGER_PLATE_ARC.branchMin + (arcHash(i * 2.7 + 3) < 0.5 ? 0 : 1);
    burst.widthFactor = arcHash(i * 6.1 + 2);
    burst.jitterMs = 45 + arcHash(i * 8.8 + 4) * 15;
    // 2 of 8 (25 %, 「约 30%」) start under the plate.
    burst.behind = arcHash(i * 9.3 + 17) < 0.3;
    burst.seed = i * 13 + 5;
  }
  // `strength` only widens/brightens the stroke (`drawPlateArcs`); structure never changes.
  void strengthTier;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------------------------

/** The slice of `CanvasRenderingContext2D` the arcs need — the tests pass a counting stub. */
export interface PlateArcContext {
  globalAlpha: number;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
}

/**
 * Paint the arcs of one frame in the plate's local space (origin = the plate's centre, canvas y down).
 * Returns how many bursts were painted — `0` once the 2 s window has passed (the hard stop the tests
 * count), `0` whenever `enabled` is false, and only the requested side when `only` is given (`back`
 * paints the behind slots before the plate, `front` the others after it).
 *
 * `glow` and `branchColor` are read from the row in play every frame — main arc and branches — so a
 * line/preset change moves the colour without touching the schedule. The core stays white.
 *
 * Nothing allocates: points go into `points` / `branch`, and the same polyline is replayed for the
 * white core instead of building a path object.
 */
export function drawPlateArcs(
  ctx: PlateArcContext,
  bursts: readonly PlateArcBurst[],
  ageSec: number,
  halfW: number,
  halfH: number,
  hCss: number,
  strength: number,
  glow: string,
  branchColor: string,
  enabled: boolean,
  only: 'behind' | 'front' | null,
  points: Float32Array,
  branch: Float32Array,
): number {
  const ms = ageSec * 1000;
  if (!enabled || !(ms >= 0) || ms >= ANGER_PLATE_ARC.windowMs || !(halfW > 0) || !(halfH > 0)) return 0;
  const small = hCss < ANGER_PLATE_ARC.smallH;
  const s = Math.max(0.7, Math.min(1.2, strength));
  const alphaScale = Math.min(1, 0.8 + 0.2 * s);
  const { skim, coreColor } = ANGER_PLATE_ARC;
  const steps = arcSteps(small);
  const tan = Math.PI / 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  let drawn = 0;
  for (let b = 0; b < bursts.length; b += 1) {
    const burst = bursts[b];
    if (only === 'behind' && !burst.behind) continue;
    if (only === 'front' && burst.behind) continue;
    // One slot can be in either of its two lives; outside both it is simply not on screen.
    let local = -1;
    let span = 0;
    if (ms >= burst.birthMs && ms < burst.birthMs + burst.lifeMs) {
      local = ms - burst.birthMs;
      span = burst.lifeMs;
    } else if (burst.respawnLifeMs > 0 && ms >= burst.respawnMs && ms < burst.respawnMs + burst.respawnLifeMs) {
      local = ms - burst.respawnMs;
      span = burst.respawnLifeMs;
    }
    if (local < 0) continue;
    const fin = local / span;
    const op = fin < 0.15 ? fin / 0.15 : fin > 0.8 ? (1 - fin) / 0.2 : 1;
    const tick = Math.floor(local / burst.jitterMs);
    const base = ((burst.octant * 45 - 90) * Math.PI) / 180;
    const mainW = arcStrokeWidth(burst.widthFactor, s, small);
    const coreW = mainW * ANGER_PLATE_ARC.coreFactor;
    const branchW = Math.max(1, mainW * ANGER_PLATE_ARC.branchFactor);
    // Front slots sit on the ink's edge; behind slots start inside it, so the plate painted
    // afterwards covers their root.
    const rf = burst.behind ? 0.72 : 1;
    const ax = Math.cos(base) * halfW * rf;
    const ay = Math.sin(base) * halfH * rf;
    const rx = Math.cos(base);
    const ry = Math.sin(base);
    const tx = Math.cos(base + tan);
    const ty = Math.sin(base + tan);
    const len = arcEffectiveLength(small ? ANGER_PLATE_ARC.lenMin : burst.lenFactor, hCss, mainW, small);
    points[0] = ax;
    points[1] = ay;
    for (let i = 1; i <= steps; i += 1) {
      const u = i / steps;
      const jit = (arcHash(burst.seed * 1.7 + tick * 2.3 + i) - 0.5) * 2;
      const off = skim * u * len * 0.42 + jit * len * (0.1 + skim * 0.16) * u;
      const rad = u * len;
      points[i * 2] = ax + rx * rad + tx * off;
      points[i * 2 + 1] = ay + ry * rad + ty * off;
    }
    // Main (glow) then the white core over the identical polyline.
    ctx.globalAlpha = op * alphaScale;
    ctx.strokeStyle = glow;
    ctx.lineWidth = mainW;
    ctx.beginPath();
    ctx.moveTo(points[0], points[1]);
    for (let i = 1; i <= steps; i += 1) ctx.lineTo(points[i * 2], points[i * 2 + 1]);
    ctx.stroke();
    ctx.globalAlpha = op * 0.95 * alphaScale;
    ctx.strokeStyle = coreColor;
    ctx.lineWidth = coreW;
    ctx.beginPath();
    ctx.moveTo(points[0], points[1]);
    for (let i = 1; i <= steps; i += 1) ctx.lineTo(points[i * 2], points[i * 2 + 1]);
    ctx.stroke();
    // Branches — the row's hardEdge only, never white; one when small so the detail does not smear.
    const branchCount = small ? 1 : burst.branches;
    for (let k = 0; k < branchCount; k += 1) {
      const at = 1 + Math.floor(arcHash(burst.seed + k * 3.1) * (steps - 1));
      let bx = points[at * 2];
      let by = points[at * 2 + 1];
      const sign = arcHash(burst.seed + k * 5.7) < 0.5 ? -1 : 1;
      const bang = base + sign * (0.55 + arcHash(burst.seed + k) * 0.35);
      const bLen = len * (0.3 + arcHash(burst.seed + k * 2.2) * 0.2);
      branch[0] = bx;
      branch[1] = by;
      for (let seg = 1; seg <= 2; seg += 1) {
        const a2 = bang + (arcHash(burst.seed + k * 9 + seg + tick) - 0.5) * 0.8;
        bx += Math.cos(a2) * (bLen / 2);
        by += Math.sin(a2) * (bLen / 2);
        branch[seg * 2] = bx;
        branch[seg * 2 + 1] = by;
      }
      ctx.globalAlpha = op * alphaScale;
      ctx.strokeStyle = branchColor;
      ctx.lineWidth = branchW;
      ctx.beginPath();
      ctx.moveTo(branch[0], branch[1]);
      ctx.lineTo(branch[2], branch[3]);
      ctx.lineTo(branch[4], branch[5]);
      ctx.stroke();
    }
    drawn += 1;
  }
  ctx.globalAlpha = 1;
  return drawn;
}

// ---------------------------------------------------------------------------------------------
// The effect unit
// ---------------------------------------------------------------------------------------------

/**
 * One arc effect for one mount: owns its eight bursts, its write buffers and its sector rotation.
 * `schedule` runs once per shout; `release` is called when the switch goes off or the mount hides.
 */
export function createArcFx(): FxUnit {
  const bursts: PlateArcBurst[] = Array.from({ length: ANGER_PLATE_ARC.count }, () => ({
    birthMs: 0,
    lifeMs: 0,
    respawnMs: 0,
    respawnLifeMs: 0,
    lenFactor: 0,
    octant: 0,
    branches: 0,
    widthFactor: 0,
    jitterMs: 50,
    behind: false,
    seed: 0,
  }));
  const points = new Float32Array((Math.max(ANGER_PLATE_ARC.stepsBig, ANGER_PLATE_ARC.stepsSmall) + 1) * 2);
  const branch = new Float32Array(6);
  let rotation = 0;
  let armed = false;
  return {
    id: 'arc',
    isEnabled: (settings: FxSettings) => settings.arcs !== false,
    schedule(ctx: FxFrameContext): void {
      plateArcSchedule(ctx.hCss, ctx.strength, bursts, rotation);
      rotation = (rotation + 1) % 8;
      armed = true;
    },
    draw(ctx: FxFrameContext): void {
      if (!armed || !ctx.ctx) return;
      drawPlateArcs(
        ctx.ctx,
        bursts,
        ctx.ageSec,
        ctx.halfInkW,
        ctx.halfInkH,
        ctx.hCss,
        ctx.strength,
        ctx.glow,
        ctx.branch,
        true,
        ctx.pass === 'back' ? 'behind' : 'front',
        points,
        branch,
      );
    },
    release(): void {
      armed = false;
    },
  };
}
