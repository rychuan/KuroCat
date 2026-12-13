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
  /** Neon shards streaming past behind the cat (max `RAGE_FX_WARP_SLOTS`). */
  warpCount: number;
  warpOpacity: number;
  warpSpeed: number;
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
    warpCount: 6,
    warpOpacity: 0.35,
    warpSpeed: 0.55,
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
    warpCount: 12,
    warpOpacity: 0.5,
    warpSpeed: 0.8,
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
    warpCount: 18,
    warpOpacity: 0.65,
    warpSpeed: 1.1,
    badgeScale: 0.44,
    textOpacity: 1,
  },
};

/** Number of flame sprites the rig allocates once (one shared pool across levels). */
export const RAGE_FX_FLAME_SLOTS = 8;
/** Number of background warp shards the rig allocates once. */
export const RAGE_FX_WARP_SLOTS = 20;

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
  glow: THREE.CanvasTexture;
  shard: THREE.CanvasTexture;
  texts: Record<'chant' | 'spark' | 'ring' | 'limit', TextBake>;
  badges: Record<RageLevel, TextBake>;
}

interface FlameSlot {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  seed: number;
}

interface WarpSlot {
  sprite: THREE.Sprite;
  x: number;
  y: number;
  speed: number;
  size: number;
  phase: number;
  spin: number;
}

const FLAME_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/**
 * Code-drawn fire, not a baked sprite: domain-warped FBM scrolls upward inside a teardrop envelope,
 * and the heat ramp paints white-hot core → yellow → orange → red → magenta, with the clip's cool
 * green-violet foot. Each flame gets its own seed, so the tongues flicker independently.
 */
const FLAME_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform float uTime;
uniform float uSeed;
uniform float uOpacity;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

void main() {
  float y = vUv.y;
  float x = (vUv.x - 0.5) * 2.0;
  float t = uTime * 0.95 + uSeed * 17.0;

  // Teardrop envelope: wide at the base, narrow at the tip, with a slow lean.
  float width = 0.62 * pow(max(1.0 - y, 0.0), 0.55) + 0.035;
  float lean = sin(y * 2.7 + uSeed * 6.283 + uTime * 1.35) * 0.17 * y;
  float edge = 1.0 - smoothstep(width * 0.42, width, abs(x - lean));
  float cap = 1.0 - smoothstep(0.9, 1.0, y);
  float foot = smoothstep(0.0, 0.035, y);

  // Upward-scrolling, domain-warped turbulence.
  vec2 p = vec2(x * 2.5, y * 2.9 - t * 1.75);
  float warp = fbm(p * 0.72 + vec2(0.0, -t * 0.55));
  float body = fbm(p + vec2(warp * 1.35, 0.0));
  float detail = fbm(vec2(x * 5.2, y * 5.8 - t * 2.7) + warp * 0.9);
  float d = body * 0.64 + detail * 0.36;
  d = smoothstep(0.24, 0.62, d);
  // Thin vertical filaments, so the flame breaks into tongues instead of a solid blob.
  float lanes = 0.86 + 0.14 * sin(x * 8.5 + warp * 7.0 + t * 0.7);
  d *= lanes * edge * cap * foot;

  float heat = clamp((1.0 - y) * 1.15 + d * 0.55, 0.0, 1.0);
  vec3 col = mix(vec3(0.86, 0.08, 0.26), vec3(1.0, 0.28, 0.03), smoothstep(0.12, 0.38, heat));
  col = mix(col, vec3(1.0, 0.60, 0.05), smoothstep(0.36, 0.62, heat));
  col = mix(col, vec3(1.0, 0.86, 0.30), smoothstep(0.60, 0.82, heat));
  col = mix(col, vec3(1.0, 0.98, 0.90), smoothstep(0.82, 0.97, heat));
  float coolFoot = (1.0 - smoothstep(0.0, 0.16, y)) * (1.0 - d * 0.6);
  col = mix(col, vec3(0.30, 0.82, 0.48), coolFoot * 0.18);

  float alpha = d * (0.5 + 0.5 * heat) * uOpacity * 1.7;
  gl_FragColor = vec4(col * (1.0 + 0.4 * heat), alpha);
}
`;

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
  const glow = makeTexture(THREE_, 256, 256, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(245,208,254,0.95)');
    g.addColorStop(0.3, 'rgba(192,132,252,0.6)');
    g.addColorStop(0.62, 'rgba(139,62,220,0.24)');
    g.addColorStop(1, 'rgba(88,28,135,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });

  const shard = makeTexture(THREE_, 64, 64, (ctx, w, h) => {
    // A soft, slightly rounded square: tinted per shard and stretched by the sprite scale, it reads
    // as the reference's neon rectangle without needing a bloom pass.
    const halo = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
    halo.addColorStop(0, 'rgba(255,255,255,0.55)');
    halo.addColorStop(0.55, 'rgba(255,255,255,0.16)');
    halo.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, h);

    ctx.shadowColor = 'rgba(255,110,60,0.95)';
    ctx.shadowBlur = 12;
    const body = ctx.createLinearGradient(0, h * 0.24, 0, h * 0.76);
    body.addColorStop(0, 'rgba(255,255,255,0)');
    body.addColorStop(0.22, 'rgba(255,255,255,0.95)');
    body.addColorStop(0.78, 'rgba(255,255,255,0.95)');
    body.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = body;
    const x = w * 0.34;
    const y = h * 0.28;
    const rw = w * 0.32;
    const rh = h * 0.44;
    const r = Math.min(rw, rh) * 0.3;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + rw - r, y);
    ctx.quadraticCurveTo(x + rw, y, x + rw, y + r);
    ctx.lineTo(x + rw, y + rh - r);
    ctx.quadraticCurveTo(x + rw, y + rh, x + rw - r, y + rh);
    ctx.lineTo(x + r, y + rh);
    ctx.quadraticCurveTo(x, y + rh, x, y + rh - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    ctx.fill();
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

  return { glow, shard, texts, badges };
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
  private readonly warp: WarpSlot[] = [];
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

    const flameGeometry = new THREE_.PlaneGeometry(1, 1);
    for (let i = 0; i < RAGE_FX_FLAME_SLOTS; i += 1) {
      const material = new THREE_.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uSeed: { value: hash01(i * 3.1 + 0.7) },
          uOpacity: { value: 0 },
        },
        vertexShader: FLAME_VERTEX,
        fragmentShader: FLAME_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: THREE_.AdditiveBlending,
        side: THREE_.DoubleSide,
      });
      const mesh = new THREE_.Mesh(flameGeometry, material);
      mesh.renderOrder = 60;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.flames.push({ mesh, seed: hash01(i * 3.1 + 0.7) });
    }

    const warpColors = ['#fe3508', '#ff4a1c', '#ff2d55', '#c81e2b', '#ffd166'];
    for (let i = 0; i < RAGE_FX_WARP_SLOTS; i += 1) {
      const sprite = this.makeSprite(
        this.textures.shard,
        0,
        warpColors[i % warpColors.length],
      );
      sprite.renderOrder = 55;
      this.group.add(sprite);
      this.warp.push({
        sprite,
        x: (hash01(i * 2.7 + 1) - 0.5) * 4.4,
        y: 0.2 + hash01(i * 5.3 + 2) * 2.4,
        speed: 0.6 + 1.1 * hash01(i * 7.1 + 3),
        size: 0.05 + 0.07 * hash01(i * 3.7 + 4),
        phase: hash01(i * 9.3 + 5),
        spin: (hash01(i * 4.9 + 6) - 0.5) * 0.7,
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
    camera: THREE.PerspectiveCamera,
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

    // --- background warp shards ----------------------------------------------------------------
    const warpSpan = 4.5;
    for (let i = 0; i < this.warp.length; i += 1) {
      const slot = this.warp[i];
      const sprite = slot.sprite;
      if (i >= cfg.warpCount) {
        sprite.visible = false;
        continue;
      }
      sprite.visible = true;
      const travel = (slot.phase * warpSpan + t * slot.speed * cfg.warpSpeed) % warpSpan;
      sprite.position.set(
        slot.x + Math.sin(t * 0.4 + slot.phase * 7) * 0.12,
        slot.y + Math.sin(t * 0.6 + slot.phase * 5) * 0.05,
        -5.2 + travel,
      );
      sprite.scale.set(slot.size, slot.size * 4.2, 1);
      sprite.material.opacity =
        cfg.warpOpacity * intensity * (0.68 + 0.32 * Math.sin(t * 2.4 + slot.phase * 6.1));
      sprite.material.rotation = slot.spin + Math.sin(t * 0.7 + slot.phase * 5) * 0.16;
    }

    // --- flames --------------------------------------------------------------------------------
    for (let i = 0; i < this.flames.length; i += 1) {
      const slot = this.flames[i];
      const mesh = slot.mesh;
      if (i >= cfg.flameCount) {
        mesh.visible = false;
        continue;
      }
      mesh.visible = true;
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
      const phase = slot.seed * Math.PI * 2;
      const flicker =
        0.82 +
        0.14 * Math.sin(t * (8.5 + (i % 4)) + phase) +
        0.08 * Math.sin(t * 21.7 + phase * 2.3);
      const height = cfg.flameHeight * hMul * flicker * (0.92 + 0.08 * intensity);
      const sway = Math.sin(t * (2.1 + (i % 3) * 0.4) + phase) * 0.04 * height;
      const width = height * cfg.flameWidth * (0.94 + 0.06 * Math.sin(t * 6.3 + phase));
      mesh.position.set(x + sway, baseY + height * 0.5, z);
      mesh.scale.set(width, height, 1);
      mesh.quaternion.copy(camera.quaternion);
      const mat = mesh.material;
      mat.uniforms.uTime.value = t;
      mat.uniforms.uOpacity.value = cfg.flameOpacity * intensity * (0.82 + 0.18 * flicker);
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
    const texKeys = ['glow', 'shard'] as const;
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
  camera: THREE.PerspectiveCamera,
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
  RIG.step(camera, boardGroup, headMount, frame);
}
