/**
 * LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
 *
 * The full-body rage gag, modelled on the Xiaohongshu clip 「升级了一下键盘猫」: while the cat is
 * annoyed it now levels up in place — LV:1 → LV:2 → LV:3 MAX — with procedural fire and the four
 * shout words (ゴゴゴゴ / バチバチ!! / キィィン!! / 極・限界突破!!). Round 43 re-keyed the fire from
 * 「用代码画出温暖的火焰」: multi-colour fluid tongues (white-hot base → yellow → orange → red →
 * magenta tip, with a cool violet foot). Round 44 stripped the gag back to just the fire, the words
 * and the radial halo behind the cat: no lightning, embers, burst ball, screen flash or camera shake.
 * Everything is procedural canvas + three.js primitives: no video frame is shipped.
 *
 * Like the anger plate, `three` is only `import type`d and the namespace is injected by the engine,
 * so the game bundle, the menus and `scripts/test-*.mjs` can all load this module without pulling
 * the renderer in. The pure helpers (`rageLevelAt`, `rageLevelLabel`, `rageIntensity`, the constant
 * tables) are what the tests pin; the rig is built lazily on the first loud frame and reused.
 *
 * The engine feeds it the grumpy block's own signals (`cross`, `annoy`, `crossSince`), so this
 * feature has no clock of its own and cannot disagree with the anger plate about when the cat is
 * cross. Level thresholds are age-based on purpose: an outburst starts around the anger threshold
 * and *decays*, so an anger-based level would only ever tick down.
 */

import type * as THREE from 'three';

type ThreeNamespace = typeof THREE;

export type RageLevel = 1 | 2 | 3;

/** Pure timing rules. Changing these moves every level boundary of the gag. */
export const RAGE_FX_TIMING = {
  /** Age since `crossSince` at which LV:2 takes over. */
  level2AtSec: 0.7,
  /** Age since `crossSince` at which LV:3 MAX takes over. */
  level3AtSec: 1.8,
  /** Fade-in of the whole rig after the cat flips. */
  rampSec: 0.28,
} as const;

/** Shout words. The first three are the clip's; the last is the plate line's own shout. */
export const RAGE_FX_TEXT = {
  chant: 'ゴゴゴゴ',
  spark: 'バチバチ!!',
  ring: 'キィィン!!',
  limit: '極・限界突破!!',
} as const;

export interface RageLevelLook {
  /** Badge text. */
  label: string;
  /** Flame sprites visible at this level (max `RAGE_FX_FLAME_SLOTS`). */
  flameCount: number;
  /** Tallest flame, in world units before flicker. */
  flameHeight: number;
  /** Flame width as a fraction of its height. */
  flameWidth: number;
  flameOpacity: number;
  /** Radial halo behind the cat — the only background layer kept. */
  catGlowScale: number;
  catGlowOpacity: number;
  /** Multiplier on every shout word, so MAX reads from across the room. */
  wordScale: number;
  badgeScale: number;
  textOpacity: number;
}

/**
 * One table, three tiers. Every per-level number lives here so the gag can be retuned without
 * touching the rig; the tests assert the tiers stay monotonic.
 */
export const RAGE_FX_LEVELS: Record<RageLevel, RageLevelLook> = {
  1: {
    label: 'LV:1',
    flameCount: 4,
    flameHeight: 0.8,
    flameWidth: 0.58,
    flameOpacity: 0.34,
    catGlowScale: 2.2,
    catGlowOpacity: 0.14,
    wordScale: 1.1,
    badgeScale: 0.34,
    textOpacity: 0.9,
  },
  2: {
    label: 'LV:2',
    flameCount: 6,
    flameHeight: 1.15,
    flameWidth: 0.6,
    flameOpacity: 0.4,
    catGlowScale: 3.0,
    catGlowOpacity: 0.24,
    wordScale: 1.28,
    badgeScale: 0.38,
    textOpacity: 1,
  },
  3: {
    label: 'LV:3 MAX',
    flameCount: 8,
    flameHeight: 1.55,
    flameWidth: 0.62,
    flameOpacity: 0.45,
    catGlowScale: 4.2,
    catGlowOpacity: 0.36,
    wordScale: 1.5,
    badgeScale: 0.44,
    textOpacity: 1,
  },
};

/** Number of flame sprites the rig allocates once (one shared pool across levels). */
export const RAGE_FX_FLAME_SLOTS = 8;

/** Synthesised rumble/crackle. Quiet on purpose; set `enabled: false` to silence the gag. */
export const RAGE_FX_SOUND = {
  enabled: true,
  masterVolume: 0.045,
} as const;

/** Age/anger → tier. Anger can promote the opening frame when the cat was poked hard. */
export function rageLevelAt(ageSec: number, anger = 0): RageLevel {
  let level: RageLevel = 1;
  if (ageSec >= RAGE_FX_TIMING.level3AtSec) level = 3;
  else if (ageSec >= RAGE_FX_TIMING.level2AtSec) level = 2;
  if (anger >= 0.92) level = 3;
  else if (anger >= 0.7 && level < 2) level = 2;
  return level;
}

export function rageLevelLabel(level: RageLevel): string {
  return RAGE_FX_LEVELS[level].label;
}

/** 0…1 fade-in used by every branch of the rig. */
export function rageIntensity(cross: number, ageSec: number): number {
  const cross01 = Math.min(1, Math.max(0, cross));
  const ramp = Math.min(1, Math.max(0, ageSec / RAGE_FX_TIMING.rampSec));
  return cross01 * ramp;
}

export interface RageFxFrame {
  /** The engine's guard: naiwa / privacy / sleep / scruff all switch the gag off. */
  active: boolean;
  /** Smoothed anger 0…1 from `sCross`. */
  cross: number;
  /** Raw `annoy` (0…1); only used to promote the opening tier. */
  anger: number;
  /** `elapsed - crossSince`. */
  ageSec: number;
  /** Engine clock (seconds). */
  t: number;
  /** Frame delta (seconds). */
  dt: number;
}

// ------------------------------------------------------------------------------------------------
// Rig
// ------------------------------------------------------------------------------------------------

interface TextBake {
  tex: THREE.CanvasTexture;
  aspect: number;
}

interface RageTextures {
  flame: THREE.CanvasTexture;
  flameInner: THREE.CanvasTexture;
  glow: THREE.CanvasTexture;
  texts: Record<'chant' | 'spark' | 'ring' | 'limit', TextBake>;
  badges: Record<RageLevel, TextBake>;
}

interface FlameSlot {
  sprite: THREE.Sprite;
  inner: THREE.Sprite;
  phase: number;
  tint: THREE.Color;
}

interface TextSlot {
  sprite: THREE.Sprite;
  bake: TextBake;
  base: THREE.Vector3;
  height: number;
  bob: number;
}

const FONT_STACK =
  '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "PingFang SC", "Noto Sans CJK JP", "Segoe UI", sans-serif';

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

/** Deterministic hash in [0,1); the rig never allocates or uses `Math.random` per frame. */
function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function makeTexture(
  THREE_: ThreeNamespace,
  width: number,
  height: number,
  paint: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) paint(ctx, width, height);
  const tex = new THREE_.CanvasTexture(canvas);
  tex.colorSpace = THREE_.SRGBColorSpace;
  tex.minFilter = THREE_.LinearMipmapLinearFilter;
  tex.magFilter = THREE_.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function bakeWordTexture(
  THREE_: ThreeNamespace,
  text: string,
  opts: { fill: string; edge: string; glow: string; italic?: boolean; vertical?: boolean },
): TextBake {
  const size = 112;
  const font = `${opts.italic ? 'italic ' : ''}900 ${size}px ${FONT_STACK}`;
  const probe = document.createElement('canvas').getContext('2d')!;
  probe.font = font;

  let width: number;
  let height: number;
  if (opts.vertical) {
    const chars = Array.from(text);
    const maxW = Math.max(...chars.map((c) => probe.measureText(c).width));
    width = Math.ceil(maxW + size * 0.9);
    height = Math.ceil(chars.length * size * 1.04 + size * 0.7);
  } else {
    width = Math.ceil(probe.measureText(text).width + size * 1.1);
    height = Math.ceil(size * 1.7);
  }

  const tex = makeTexture(THREE_, width, height, (ctx) => {
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.shadowColor = opts.glow;
    ctx.shadowBlur = size * 0.36;
    const paintText = () => {
      if (opts.vertical) {
        const chars = Array.from(text);
        const step = (height - size * 0.7) / chars.length;
        chars.forEach((c, i) => ctx.fillText(c, width / 2, size * 0.35 + step * (i + 0.5)));
      } else {
        ctx.fillText(text, width / 2, height / 2 + size * 0.04);
      }
    };
    // Dark edge first, glow behind it, then the bright fill.
    ctx.strokeStyle = opts.edge;
    ctx.lineWidth = size * 0.2;
    if (opts.vertical) {
      const chars = Array.from(text);
      const step = (height - size * 0.7) / chars.length;
      chars.forEach((c, i) => ctx.strokeText(c, width / 2, size * 0.35 + step * (i + 0.5)));
    } else {
      ctx.strokeText(text, width / 2, height / 2 + size * 0.04);
    }
    const grad = ctx.createLinearGradient(0, height * 0.2, 0, height * 0.82);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.55, opts.fill);
    grad.addColorStop(1, opts.fill);
    ctx.fillStyle = grad;
    paintText();
  });
  return { tex, aspect: width / height };
}

function buildTextures(THREE_: ThreeNamespace): RageTextures {
  const flame = makeTexture(THREE_, 256, 320, (ctx, w, h) => {
    ctx.globalCompositeOperation = 'lighter';
    // Three ribbon tongues, each a different height/lean, so the silhouette is asymmetric and the
    // fire reads as flowing code rather than a symmetric teardrop. The ramp is the first clip's:
    // white-hot base → yellow → orange → red → magenta tip, with a cool violet-green foot.
    const tongues = [
      { cx: 0.5, half: 0.36, lean: 0.03, top: 0.02, alpha: 1 },
      { cx: 0.39, half: 0.2, lean: -0.16, top: 0.2, alpha: 0.72 },
      { cx: 0.62, half: 0.17, lean: 0.15, top: 0.3, alpha: 0.58 },
    ];
    for (const t of tongues) {
      const cx = w * t.cx;
      const tipX = w * (t.cx + t.lean);
      const top = h * t.top;
      const grad = ctx.createLinearGradient(0, h, 0, top);
      grad.addColorStop(0, `rgba(255,255,255,${0.9 * t.alpha})`);
      grad.addColorStop(0.08, `rgba(212,255,168,${0.82 * t.alpha})`);
      grad.addColorStop(0.24, `rgba(255,230,102,${0.92 * t.alpha})`);
      grad.addColorStop(0.52, `rgba(255,159,28,${0.9 * t.alpha})`);
      grad.addColorStop(0.76, `rgba(255,77,46,${0.72 * t.alpha})`);
      grad.addColorStop(1, 'rgba(255,45,150,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(cx - w * t.half, h * 0.99);
      ctx.bezierCurveTo(
        cx - w * t.half * 1.12, h * 0.62,
        tipX - w * t.half * 0.42, h * (t.top + 0.24),
        tipX, top,
      );
      ctx.bezierCurveTo(
        tipX + w * t.half * 0.5, h * (t.top + 0.3),
        cx + w * t.half * 1.18, h * 0.66,
        cx + w * t.half, h * 0.99,
      );
      ctx.closePath();
      ctx.fill();
    }
    // White-hot core, plus a cool violet foot so the base still belongs to KuroCat.
    const core = ctx.createLinearGradient(0, h * 0.96, 0, h * 0.24);
    core.addColorStop(0, 'rgba(255,255,255,1)');
    core.addColorStop(0.38, 'rgba(255,247,214,0.92)');
    core.addColorStop(0.72, 'rgba(255,196,110,0.5)');
    core.addColorStop(1, 'rgba(255,159,28,0)');
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.moveTo(w * 0.5, h * 0.95);
    ctx.bezierCurveTo(w * 0.32, h * 0.78, w * 0.38, h * 0.44, w * 0.52, h * 0.2);
    ctx.bezierCurveTo(w * 0.62, h * 0.44, w * 0.68, h * 0.78, w * 0.5, h * 0.95);
    ctx.closePath();
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    const foot = ctx.createLinearGradient(0, h, 0, h * 0.7);
    foot.addColorStop(0, 'rgba(150,110,255,0.5)');
    foot.addColorStop(0.55, 'rgba(90,220,200,0.28)');
    foot.addColorStop(1, 'rgba(90,220,200,0)');
    ctx.fillStyle = foot;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.97, w * 0.3, h * 0.11, 0, 0, Math.PI * 2);
    ctx.fill();
  });

  const flameInner = makeTexture(THREE_, 128, 256, (ctx, w, h) => {
    ctx.globalCompositeOperation = 'lighter';
    const grad = ctx.createLinearGradient(0, h, 0, h * 0.08);
    grad.addColorStop(0, 'rgba(255,255,255,0.98)');
    grad.addColorStop(0.34, 'rgba(255,244,196,0.9)');
    grad.addColorStop(0.68, 'rgba(255,196,92,0.62)');
    grad.addColorStop(1, 'rgba(255,122,26,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(w * 0.5, h * 0.98);
    ctx.bezierCurveTo(w * 0.14, h * 0.78, w * 0.3, h * 0.34, w * 0.54, h * 0.03);
    ctx.bezierCurveTo(w * 0.72, h * 0.38, w * 0.86, h * 0.76, w * 0.5, h * 0.98);
    ctx.closePath();
    ctx.fill();
  });

  const glow = makeTexture(THREE_, 256, 256, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(245,208,254,0.95)');
    g.addColorStop(0.3, 'rgba(192,132,252,0.6)');
    g.addColorStop(0.62, 'rgba(139,62,220,0.24)');
    g.addColorStop(1, 'rgba(88,28,135,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });

  const texts: RageTextures['texts'] = {
    chant: bakeWordTexture(THREE_, RAGE_FX_TEXT.chant, {
      fill: '#e9d5ff',
      edge: '#2b0b45',
      glow: '#a855f7',
      vertical: true,
    }),
    spark: bakeWordTexture(THREE_, RAGE_FX_TEXT.spark, {
      fill: '#f5d0fe',
      edge: '#3b0764',
      glow: '#d946ef',
    }),
    ring: bakeWordTexture(THREE_, RAGE_FX_TEXT.ring, {
      fill: '#ffffff',
      edge: '#2b0b45',
      glow: '#8b5cf6',
    }),
    limit: bakeWordTexture(THREE_, RAGE_FX_TEXT.limit, {
      fill: '#fde68a',
      edge: '#3b0764',
      glow: '#f59e0b',
    }),
  };

  const badges = {
    1: bakeWordTexture(THREE_, RAGE_FX_LEVELS[1].label, {
      fill: '#d8b4fe',
      edge: '#2b0b45',
      glow: '#a855f7',
      italic: true,
    }),
    2: bakeWordTexture(THREE_, RAGE_FX_LEVELS[2].label, {
      fill: '#f0abfc',
      edge: '#2b0b45',
      glow: '#d946ef',
      italic: true,
    }),
    3: bakeWordTexture(THREE_, RAGE_FX_LEVELS[3].label, {
      fill: '#fde68a',
      edge: '#3b0764',
      glow: '#f59e0b',
      italic: true,
    }),
  } as Record<RageLevel, TextBake>;

  return { flame, flameInner, glow, texts, badges };
}

/** Quiet synthesised rumble + a crackle on every level-up. Best effort: failures are silent. */
class RageSound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private rumbleGain: GainNode | null = null;
  private rumbleFilter: BiquadFilterNode | null = null;
  private rumble: AudioBufferSourceNode | null = null;
  private playing = false;
  private failed = false;
  private level: RageLevel = 1;

  private ensure(): boolean {
    if (this.ctx) return true;
    if (this.failed) return false;
    const g = globalThis as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Ctor = g.AudioContext ?? g.webkitAudioContext;
    if (!Ctor) {
      this.failed = true;
      return false;
    }
    try {
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0;
      this.master.connect(this.ctx.destination);
    } catch {
      this.failed = true;
      return false;
    }
    return true;
  }

  start(level: RageLevel): void {
    if (!RAGE_FX_SOUND.enabled || !this.ensure() || !this.ctx || !this.master) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
    if (this.playing) return;
    this.playing = true;
    this.level = level;
    const ctx = this.ctx;
    const frames = Math.floor(ctx.sampleRate * 2);
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < frames; i += 1) {
      last = (last + (Math.random() * 2 - 1) * 0.035) * 0.996;
      data[i] = Math.max(-1, Math.min(1, last * 6));
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 150 + level * 70;
    filter.Q.value = 0.7;
    source.connect(gain);
    gain.connect(filter);
    filter.connect(this.master);
    source.start();
    this.rumble = source;
    this.rumbleGain = gain;
    this.rumbleFilter = filter;
    const now = ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setTargetAtTime(RAGE_FX_SOUND.masterVolume, now, 0.12);
  }

  update(level: RageLevel, intensity: number): void {
    if (!this.playing) {
      if (intensity > 0.06) this.start(level);
      return;
    }
    if (!this.ctx || !this.rumbleGain || !this.rumbleFilter) return;
    const now = this.ctx.currentTime;
    this.rumbleGain.gain.setTargetAtTime(0.16 * clamp01(intensity), now, 0.2);
    this.rumbleFilter.frequency.setTargetAtTime(140 + level * 80 + 90 * clamp01(intensity), now, 0.25);
    if (level !== this.level) {
      this.level = level;
      this.crackle(level);
    }
  }

  private crackle(level: RageLevel): void {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    const frames = Math.floor(ctx.sampleRate * 0.16);
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i += 1) {
      const decay = 1 - i / frames;
      data[i] = (Math.random() * 2 - 1) * decay * decay * 0.8;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 1800 + level * 700;
    band.Q.value = 1.1;
    const gain = ctx.createGain();
    gain.gain.value = 0.12 + level * 0.06;
    source.connect(band);
    band.connect(gain);
    gain.connect(this.master);
    source.start();
    source.onended = () => {
      source.disconnect();
      band.disconnect();
      gain.disconnect();
    };
  }

  stop(): void {
    if (!this.playing) return;
    this.playing = false;
    const ctx = this.ctx;
    const source = this.rumble;
    if (ctx && this.master) {
      const now = ctx.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(0, now, 0.09);
    }
    if (ctx && source) {
      try {
        source.stop(ctx.currentTime + 0.45);
      } catch {
        // Already stopped — nothing to do.
      }
    }
    this.rumble = null;
    this.rumbleGain = null;
    this.rumbleFilter = null;
  }
}

class RageRig {
  readonly scene: THREE.Scene;
  private readonly THREE_: ThreeNamespace;
  private readonly group: THREE.Group;
  private readonly textures: RageTextures;

  private readonly flames: FlameSlot[] = [];
  private readonly texts: Record<'chant' | 'spark' | 'ring' | 'limit', TextSlot>;
  private readonly badge: TextSlot;
  private readonly ambient: THREE.Sprite;

  private readonly box: THREE.Box3;
  private boardRef: THREE.Object3D | null = null;
  private boxReady = false;

  private level: RageLevel = 1;
  private shownBadge: RageLevel | 0 = 0;
  private pulse = 0;

  private readonly sound = new RageSound();

  private readonly tmpV: THREE.Vector3;

  constructor(THREE_: ThreeNamespace, scene: THREE.Scene) {
    this.THREE_ = THREE_;
    this.scene = scene;
    this.box = new THREE_.Box3();
    this.tmpV = new THREE_.Vector3();

    this.group = new THREE_.Group();
    this.group.name = 'kurocat-rage-fx';
    this.group.renderOrder = 60;
    this.group.visible = false;
    scene.add(this.group);

    this.textures = buildTextures(THREE_);

    const flameColors = ['#ffffff', '#fff1c9', '#ffe0a3', '#ffc49a', '#e9d5ff'];
    for (let i = 0; i < RAGE_FX_FLAME_SLOTS; i += 1) {
      const sprite = this.makeSprite(this.textures.flame, 1);
      const inner = this.makeSprite(this.textures.flameInner, 0, '#fff3cf');
      this.group.add(sprite, inner);
      this.flames.push({
        sprite,
        inner,
        phase: hash01(i + 1) * Math.PI * 2,
        tint: new THREE_.Color(flameColors[i % flameColors.length]),
      });
    }

    this.ambient = this.makeSprite(this.textures.glow, 0.22, '#8b5cf6');
    this.group.add(this.ambient);

    const textDefs = [
      ['chant', new THREE_.Vector3(-1.08, 0.12, 0.36), 0.72, 0.6],
      ['spark', new THREE_.Vector3(1.1, -0.2, 0.42), 0.44, 1.4],
      ['ring', new THREE_.Vector3(1.06, 0.74, 0.34), 0.52, 2.2],
      ['limit', new THREE_.Vector3(0, 1.16, 0.3), 0.6, 3.1],
    ] as const;
    const texts = {} as Record<'chant' | 'spark' | 'ring' | 'limit', TextSlot>;
    for (const [key, base, height, bob] of textDefs) {
      const bake = this.textures.texts[key];
      const sprite = this.makeSprite(bake.tex, 0);
      this.group.add(sprite);
      texts[key] = { sprite, bake, base: base.clone(), height, bob };
    }
    this.texts = texts;

    const badgeBake = this.textures.badges[1];
    const badgeSprite = this.makeSprite(badgeBake.tex, 0);
    this.group.add(badgeSprite);
    this.badge = {
      sprite: badgeSprite,
      bake: badgeBake,
      base: new THREE_.Vector3(0.88, 0.94, 0.36),
      height: RAGE_FX_LEVELS[1].badgeScale,
      bob: 4.2,
    };
  }

  private makeSprite(
    map: THREE.Texture,
    opacity: number,
    color = '#ffffff',
    blending: THREE.Blending = this.THREE_.AdditiveBlending,
  ): THREE.Sprite {
    const THREE_ = this.THREE_;
    const mat = new THREE_.SpriteMaterial({
      map,
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      blending,
      sizeAttenuation: true,
    });
    const sprite = new THREE_.Sprite(mat);
    sprite.renderOrder = 60;
    return sprite;
  }

  private refreshBoardBox(boardGroup: THREE.Object3D): void {
    const THREE_ = this.THREE_;
    const box = this.box.makeEmpty();
    boardGroup.updateWorldMatrix(true, true);
    let found = false;
    for (const child of boardGroup.children) {
      if ((child as THREE.Object3D & { isInstancedMesh?: boolean }).isInstancedMesh) {
        box.expandByObject(child);
        found = true;
      }
    }
    if (!found || box.isEmpty()) box.setFromObject(boardGroup);
    if (box.isEmpty()) {
      box.set(new THREE_.Vector3(-0.8, 0, 0.62), new THREE_.Vector3(1.3, 0.22, 1.55));
    }
    this.boxReady = true;
    this.boardRef = boardGroup;
  }

  /** Decaying kick just after a tier boundary, so each LV feels like it lands. */
  private levelPulse(ageSec: number): number {
    let best = 0;
    for (const at of [RAGE_FX_TIMING.level2AtSec, RAGE_FX_TIMING.level3AtSec]) {
      const since = ageSec - at;
      if (since >= 0 && since < 0.5) best = Math.max(best, Math.exp(-since * 8));
    }
    return best;
  }

  private age = 0;

  step(
    boardGroup: THREE.Object3D,
    headMount: THREE.Object3D,
    frame: RageFxFrame,
  ): void {
    this.age = Math.max(0, frame.ageSec);
    const level = rageLevelAt(this.age, frame.anger);
    const intensity = rageIntensity(frame.cross, this.age);
    const t = frame.t;
    const cfg = RAGE_FX_LEVELS[level];
    const pulse = this.levelPulse(this.age);
    this.pulse = pulse;

    if (!this.boxReady || this.boardRef !== boardGroup) this.refreshBoardBox(boardGroup);

    this.group.visible = true;
    this.level = level;

    headMount.updateMatrixWorld(false);

    const sizeX = Math.max(0.4, this.box.max.x - this.box.min.x);
    const sizeZ = Math.max(0.3, this.box.max.z - this.box.min.z);
    const cx = (this.box.min.x + this.box.max.x) / 2;

    // --- flames --------------------------------------------------------------------------------
    for (let i = 0; i < this.flames.length; i += 1) {
      const slot = this.flames[i];
      const sprite = slot.sprite;
      if (i >= cfg.flameCount) {
        sprite.visible = false;
        slot.inner.visible = false;
        continue;
      }
      sprite.visible = true;
      slot.inner.visible = true;
      const baseCount = Math.min(cfg.flameCount, 6);
      const tall = i >= 6;
      const side = (i - 6) % 2 === 0 ? -1 : 1;
      const row = Math.floor((i - 6) / 2);
      let x: number;
      let z: number;
      let baseY: number;
      let hMul: number;
      if (!tall) {
        x = cx + ((i + 0.5) / baseCount - 0.5) * sizeX * 0.8;
        z = this.box.max.z - sizeZ * 0.04;
        baseY = this.box.max.y;
        hMul = 0.42 + 0.18 * hash01(i + 5);
      } else {
        x = cx + side * sizeX * (0.62 + row * 0.05);
        z = this.box.min.z + row * sizeZ * 0.26;
        baseY = this.box.min.y + 0.015;
        // Side tongues sit behind the front row: keep them at the front row's height instead of
        // towering over the cat.
        hMul = 0.48 + 0.12 * hash01(i + 9);
      }
      const flicker =
        0.82 +
        0.14 * Math.sin(t * (8.5 + (i % 4)) + slot.phase) +
        0.08 * Math.sin(t * 21.7 + slot.phase * 2.3);
      const height = cfg.flameHeight * hMul * flicker * (0.92 + 0.08 * intensity);
      // The first clip's fire is not a static tongue: it shears and leans as it climbs.
      const sway = Math.sin(t * (2.1 + (i % 3) * 0.4) + slot.phase) * 0.055 * height;
      const width = height * cfg.flameWidth * (0.92 + 0.08 * Math.sin(t * 6.3 + slot.phase));
      sprite.position.set(x + sway, baseY + height * 0.48, z);
      sprite.scale.set(width, height, 1);
      sprite.material.color.copy(slot.tint);
      sprite.material.opacity = cfg.flameOpacity * intensity * (0.78 + 0.22 * flicker);
      sprite.material.rotation = Math.sin(t * 2.4 + slot.phase) * 0.16;

      // A thinner, hotter tongue inside the same silhouette — the "rolling" read of the reference.
      const innerH = height * (0.62 + 0.08 * Math.sin(t * 7.1 + slot.phase));
      slot.inner.position.set(x + sway * 1.25, baseY + innerH * 0.46, z + 0.015);
      slot.inner.scale.set(innerH * cfg.flameWidth * 0.44, innerH, 1);
      slot.inner.material.opacity = sprite.material.opacity * 0.3;
      slot.inner.material.rotation = -Math.sin(t * 3.3 + slot.phase) * 0.2;
    }

    // --- background halo -----------------------------------------------------------------------
    this.ambient.visible = true;
    this.headLocal(this.tmpV, headMount, 0, 0.12, -0.5);
    this.ambient.position.copy(this.tmpV);
    this.ambient.scale.setScalar(cfg.catGlowScale * (0.94 + 0.06 * Math.sin(t * 9.1)));
    this.ambient.material.opacity = cfg.catGlowOpacity * intensity * (0.85 + 0.15 * Math.sin(t * 7.3));

    // --- words & badge -------------------------------------------------------------------------
    this.placeText(this.texts.chant, headMount, t, cfg.textOpacity * intensity, true, cfg.wordScale);
    this.placeText(this.texts.spark, headMount, t, cfg.textOpacity * intensity, level >= 2, cfg.wordScale);
    this.placeText(this.texts.ring, headMount, t, cfg.textOpacity * intensity, level >= 2, cfg.wordScale);
    this.placeText(this.texts.limit, headMount, t, cfg.textOpacity * intensity, level === 3, cfg.wordScale);

    if (this.shownBadge !== level) {
      this.shownBadge = level;
      this.badge.bake = this.textures.badges[level];
      this.badge.sprite.material.map = this.badge.bake.tex;
      this.badge.sprite.material.needsUpdate = true;
    }
    this.badge.height = cfg.badgeScale * (1 + pulse * 0.3);
    this.placeText(this.badge, headMount, t, intensity, true);

    this.sound.update(level, intensity);
  }

  private placeText(
    slot: TextSlot,
    headMount: THREE.Object3D,
    t: number,
    opacity: number,
    show: boolean,
    scale = 1,
  ): void {
    const sprite = slot.sprite;
    if (!show || opacity <= 0.01) {
      sprite.visible = false;
      return;
    }
    sprite.visible = true;
    const bob = 0.025 * Math.sin(t * 9.2 + slot.bob);
    this.headLocal(this.tmpV, headMount, slot.base.x, slot.base.y + bob, slot.base.z);
    sprite.position.copy(this.tmpV);
    const h = slot.height * scale * (1 + this.pulse * 0.16 + 0.03 * Math.sin(t * 12 + slot.bob));
    sprite.scale.set(h * slot.bake.aspect, h, 1);
    sprite.material.opacity = opacity;
    sprite.material.rotation = Math.sin(t * 5.4 + slot.bob) * 0.07;
  }

  private headLocal(out: THREE.Vector3, headMount: THREE.Object3D, x: number, y: number, z: number): void {
    out.set(x, y, z);
    headMount.localToWorld(out);
  }

  idle(): void {
    this.group.visible = false;
    this.sound.stop();
  }

  dispose(): void {
    this.sound.stop();
    this.group.removeFromParent();
    this.group.traverse((obj: THREE.Object3D) => {
      const mesh = obj as THREE.Mesh & { material?: THREE.Material | THREE.Material[] };
      const material = mesh.material;
      if (Array.isArray(material)) material.forEach((m) => m.dispose());
      else if (material) material.dispose();
      const geo = (obj as THREE.Mesh).geometry;
      if (geo) geo.dispose();
    });
    const texKeys = ['flame', 'flameInner', 'glow'] as const;
    for (const key of texKeys) {
      (this.textures[key] as THREE.CanvasTexture).dispose();
    }
    Object.values(this.textures.texts).forEach((t) => t.tex.dispose());
    Object.values(this.textures.badges).forEach((t) => t.tex.dispose());
  }
}

let RIG: RageRig | null = null;

/**
 * Engine entry point, called once per frame from `updateScreenEffects`.
 *
 * The rig is created on the first loud frame and reused for the rest of the session, so a calm cat
 * pays one `if` and nothing else. `scene` identity changes (2D/3D swaps, stage handover) dispose the
 * previous rig. The camera is deliberately left alone: this effect never shakes the view.
 */
export function stepRageFx(
  THREE_: ThreeNamespace,
  scene: THREE.Scene,
  _camera: THREE.PerspectiveCamera,
  boardGroup: THREE.Object3D,
  headMount: THREE.Object3D,
  frame: RageFxFrame,
): void {
  const active = frame.active && frame.cross > 0.02;
  if (!active) {
    if (RIG) RIG.idle();
    return;
  }
  if (!RIG || RIG.scene !== scene) {
    if (RIG) RIG.dispose();
    RIG = new RageRig(THREE_, scene);
  }
  RIG.step(boardGroup, headMount, frame);
}
