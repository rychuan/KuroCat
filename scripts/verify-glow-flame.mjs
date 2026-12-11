/**
 * Projects the flame aura (`KEYBOARD_GLOW.flame` in `src/local/keyboardGlow.ts`) onto the real
 * 420x440 main window and prints the table the numbers in the hand-off come from: the flame's top
 * and bottom edge, its width and on-screen height at L1/L2/L3, next to the keyboard's own top edge
 * and the cat's lower eye edge. It also replays the baked flame texture through a small software
 * rasteriser, so the red/violet area split and the alpha the flame puts on the key faces are
 * measured from pixels rather than asserted.
 *
 * It runs the real THREE, the real `KeyboardAndMouse3D`, the real `createKeyboardGlowMount` and the
 * engine's own default framing (fov 22, elevation 24.5 deg, renderScale 1.0, trackpad off).
 *
 * Deliberately NOT named `test-*.mjs`: it is a measuring instrument, not a gate. Run it by hand:
 *
 *   node scripts/verify-glow-flame.mjs
 */

import * as THREE from 'three';
import { createServer } from 'vite';

const W = 420;
const H = 440;
const FRAME = 1 / 60;

// ---------------------------------------------------------------------------------------------
// A tiny software 2D canvas: enough of the CanvasRenderingContext2D surface for the glow's bakers
// (polygon fills, `fillRect`, linear/radial gradients, arcs, text), so `bakeFlameTexture` runs for
// real and we can count its pixels afterwards.
// ---------------------------------------------------------------------------------------------

function parseColor(css) {
  if (!css) return [255, 255, 255, 1];
  const s = String(css).trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    const n = parseInt(hex.length === 3 ? hex.replace(/./g, (c) => c + c) : hex, 16);
    return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff, 1];
  }
  const m = s.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const parts = m[1].split(',').map((v) => Number(v.trim()));
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0, parts.length > 3 ? parts[3] : 1];
  }
  return [255, 255, 255, 1];
}

/** Palette of the flame layers, so a fill can be attributed to one of the three colours. */
const ROLES = [
  { role: 'outer', rgb: [0x4c, 0x1d, 0x95] },
  { role: 'red', rgb: [0xe1, 0x1d, 0x48] },
  { role: 'red', rgb: [0xf4, 0x3f, 0x5e] },
  { role: 'purple', rgb: [0xa8, 0x55, 0xf7] },
  { role: 'core', rgb: [0xfd, 0xe6, 0x8a] },
  { role: 'core', rgb: [0xff, 0xf7, 0xed] },
];

function roleOf(rgb) {
  let best = null;
  let bestD = Infinity;
  for (const r of ROLES) {
    const d = Math.abs(r.rgb[0] - rgb[0]) + Math.abs(r.rgb[1] - rgb[1]) + Math.abs(r.rgb[2] - rgb[2]);
    if (d < bestD) {
      bestD = d;
      best = r.role;
    }
  }
  return bestD <= 12 ? best : null;
}

class SoftCanvas {
  constructor() {
    this.width = 1;
    this.height = 1;
    this.buf = new Uint8ClampedArray(4);
    this.roleBuf = new Int8Array(1);
  }

  resize(w, h) {
    if (this.width === w && this.height === h) return;
    this.width = w;
    this.height = h;
    this.buf = new Uint8ClampedArray(w * h * 4);
    this.roleBuf = new Int8Array(w * h);
  }

  getContext() {
    if (!this.ctx) {
      const target = new SoftContext(this);
      // Everything the glow's other bakers reach for but this instrument does not measure
      // (strokes, text, shadows, rounded-rect helpers) answers a no-op.
      this.ctx = new Proxy(target, {
        get(obj, prop) {
          if (prop in obj) {
            const v = obj[prop];
            return typeof v === 'function' ? v.bind(obj) : v;
          }
          return () => {};
        },
        set(obj, prop, value) {
          obj[prop] = value;
          return true;
        },
      });
    }
    return this.ctx;
  }
}

const ROLE_ID = { outer: 1, red: 2, purple: 3, core: 4 };

class SoftContext {
  constructor(canvas) {
    this.canvas = canvas;
    this.fillStyle = '#fff';
    this.strokeStyle = '#fff';
    this.globalAlpha = 1;
    this.lineWidth = 1;
    this.lineCap = 'butt';
    this.lineJoin = 'miter';
    this.shadowColor = 'rgba(0,0,0,0)';
    this.shadowBlur = 0;
    this.font = '16px sans-serif';
    this.textAlign = 'left';
    this.textBaseline = 'alphabetic';
    this.path = [];
    this.subpaths = [];
    this.globalCompositeOperation = 'source-over';
  }

  // -- path building ------------------------------------------------------------------------
  beginPath() {
    this.subpaths = [];
    this.path = [];
  }
  moveTo(x, y) {
    if (this.path.length > 1) this.subpaths.push(this.path);
    this.path = [[x, y]];
  }
  lineTo(x, y) {
    this.path.push([x, y]);
  }
  closePath() {
    if (this.path.length > 1) {
      this.subpaths.push(this.path);
      this.path = [];
    }
  }
  arc(cx, cy, r, a0 = 0, a1 = Math.PI * 2) {
    const steps = 48;
    for (let i = 0; i <= steps; i += 1) {
      const a = a0 + ((a1 - a0) * i) / steps;
      this.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
  }
  rect(x, y, w, h) {
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
  }

  // -- paint styles -------------------------------------------------------------------------
  createLinearGradient(x0, y0, x1, y1) {
    return { kind: 'linear', x0, y0, x1, y1, stops: [], addColorStop(t, c) { this.stops.push([t, c]); } };
  }
  createRadialGradient(cx, cy, r0, cx1, cy1, r1) {
    return { kind: 'radial', cx, cy, r0, r1, stops: [], addColorStop(t, c) { this.stops.push([t, c]); } };
  }

  colorAt(style, x, y) {
    if (!style || typeof style === 'string') return parseColor(style);
    let t = 0;
    if (style.kind === 'linear') {
      const dx = style.x1 - style.x0;
      const dy = style.y1 - style.y0;
      const len2 = dx * dx + dy * dy || 1;
      t = ((x - style.x0) * dx + (y - style.y0) * dy) / len2;
    } else {
      const d = Math.hypot(x - style.cx, y - style.cy);
      t = (d - style.r0) / ((style.r1 - style.r0) || 1);
    }
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const stops = style.stops;
    if (stops.length === 0) return [255, 255, 255, 1];
    for (let i = 0; i < stops.length - 1; i += 1) {
      const [t0, c0] = stops[i];
      const [t1, c1] = stops[i + 1];
      if (t >= t0 && t <= t1) {
        const k = t1 === t0 ? 0 : (t - t0) / (t1 - t0);
        const a = parseColor(c0);
        const b = parseColor(c1);
        return [
          a[0] + (b[0] - a[0]) * k,
          a[1] + (b[1] - a[1]) * k,
          a[2] + (b[2] - a[2]) * k,
          a[3] + (b[3] - a[3]) * k,
        ];
      }
    }
    return parseColor(stops[stops.length - 1][1]);
  }

  // -- compositing --------------------------------------------------------------------------
  blend(x, y, rgba) {
    const cv = this.canvas;
    if (x < 0 || y < 0 || x >= cv.width || y >= cv.height) return;
    const a = Math.min(1, rgba[3] * this.globalAlpha);
    if (this.globalCompositeOperation === 'destination-in') {
      // Keep the destination, scaled by the source alpha (what the flame's edge mask uses). An
      // alpha of 0 has to erase, so this runs before the early return below.
      const i0 = (y * cv.width + x) * 4;
      cv.buf[i0 + 3] = Math.round(cv.buf[i0 + 3] * Math.max(0, a));
      if (a < 0.05) cv.roleBuf[y * cv.width + x] = 0;
      return;
    }
    if (a <= 0.001) return;
    const i = (y * cv.width + x) * 4;
    const b = cv.buf;
    b[i] = rgba[0] * a + b[i] * (1 - a);
    b[i + 1] = rgba[1] * a + b[i + 1] * (1 - a);
    b[i + 2] = rgba[2] * a + b[i + 2] * (1 - a);
    b[i + 3] = Math.round(255 * (a + (b[i + 3] / 255) * (1 - a)));
    const role = roleOf([rgba[0], rgba[1], rgba[2]]);
    if (role && a >= 0.05) cv.roleBuf[y * cv.width + x] = ROLE_ID[role];
  }

  fill() {
    const subpaths = this.subpaths.length ? this.subpaths : [this.path];
    const cv = this.canvas;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const sp of subpaths) {
      for (const [, y] of sp) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (!isFinite(minY)) return;
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(cv.height - 1, Math.ceil(maxY));
    for (let y = y0; y <= y1; y += 1) {
      const sy = y + 0.5;
      const xs = [];
      for (const sp of subpaths) {
        for (let i = 0; i < sp.length; i += 1) {
          const [x0, yy0] = sp[i];
          const [x1, yy1] = sp[(i + 1) % sp.length];
          if (yy0 === yy1) continue;
          if (sy >= Math.min(yy0, yy1) && sy < Math.max(yy0, yy1)) {
            xs.push([x0 + ((sy - yy0) / (yy1 - yy0)) * (x1 - x0), yy1 > yy0 ? 1 : -1]);
          }
        }
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a[0] - b[0]);
      let wind = 0;
      for (let i = 0; i < xs.length - 1; i += 1) {
        wind += xs[i][1];
        if (wind === 0) continue;
        const xa = Math.max(0, Math.ceil(xs[i][0] - 0.5));
        const xb = Math.min(cv.width - 1, Math.floor(xs[i + 1][0] - 0.5));
        for (let x = xa; x <= xb; x += 1) this.blend(x, y, this.colorAt(this.fillStyle, x + 0.5, sy));
      }
    }
  }

  fillRect(x, y, w, h) {
    const cv = this.canvas;
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(cv.width, Math.round(x + w));
    const y1 = Math.min(cv.height, Math.round(y + h));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) this.blend(px, py, this.colorAt(this.fillStyle, px + 0.5, py + 0.5));
    }
  }

  // Text and strokes are not measured; the glow's plates are checked by verify-glow-labels.mjs.
  stroke() {}
  strokeText() {}
  fillText() {}
  measureText(text) {
    return { width: String(text ?? '').length * 14 };
  }
}

function makeSoftDocument() {
  return {
    createElement: () => {
      const canvas = new SoftCanvas();
      return new Proxy(canvas, {
        set(target, prop, value) {
          if (prop === 'width' || prop === 'height') {
            target.resize(prop === 'width' ? value : target.width, prop === 'height' ? value : target.height);
            return true;
          }
          target[prop] = value;
          return true;
        },
      });
    },
  };
}

globalThis.document = makeSoftDocument();

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});

const { KeyboardAndMouse3D } = await vite.ssrLoadModule('/src/keyboard3d.ts');
const { KuroCatEngine3D } = await vite.ssrLoadModule('/src/catEngine3d.ts');
const { createKeyboardGlowMount, KEYBOARD_GLOW, flameCoverage, flameTonguePlan } = await vite.ssrLoadModule(
  '/src/local/keyboardGlow.ts',
);

const CAM_ANCHOR = new THREE.Vector3(0.06, 0.82, 0.36);
const ELEV_DEG = 24.5;

function makeCamera(layoutId) {
  const aspect = W / H;
  const camera = new THREE.PerspectiveCamera(22, aspect, 0.1, 100);
  const baseDist = { '108': 9.7, '98': 8.95, '65': 8.1 }[layoutId] ?? 8.1;
  const reqHalfW = { '108': 1.98, '98': 1.79, '65': 1.56 }[layoutId] ?? 1.56;
  const tanHalfFov = Math.tan((camera.fov * Math.PI) / 360);
  const dist = Math.max(baseDist, reqHalfW / (tanHalfFov * Math.max(0.55, aspect)));
  const el = (ELEV_DEG * Math.PI) / 180;
  camera.position.set(
    CAM_ANCHOR.x,
    CAM_ANCHOR.y + Math.sin(el) * dist,
    CAM_ANCHOR.z + Math.cos(el) * dist,
  );
  camera.lookAt(CAM_ANCHOR);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return camera;
}

function project(camera, point) {
  const v = point.clone().project(camera);
  return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H, ndcX: Math.abs(v.x), ndcY: Math.abs(v.y) };
}

/** The cat's lower eye edge, from the engine's own eye-patch geometry at its rest pose. */
function catEyeEdge(camera) {
  const outline = new THREE.CatmullRomCurve3(
    [
      [0.0, 0.0], [0.46, 0.006], [0.6, 0.06], [0.74, 0.19], [0.8, 0.43], [0.76, 0.67],
      [0.68, 0.91], [0.6, 1.12], [0.57, 1.32], [0.65, 1.5], [0.61, 1.69], [0.52, 1.87],
      [0.34, 1.948], [0.0, 1.98],
    ].map(([r, y]) => new THREE.Vector3(r, y, 0)),
    false,
    'centripetal',
  );
  const engine = Object.create(KuroCatEngine3D.prototype);
  engine.outlineSamplePts = outline.getSpacedPoints(360);
  engine.currentContour = { jawSquareness: 0 };
  const catRoot = new THREE.Group();
  catRoot.position.set(0.02, 0, -0.02);
  catRoot.scale.setScalar(0.9);
  const headMount = new THREE.Group();
  headMount.position.set(0, 1.56, 0);
  headMount.rotation.set(-0.04, 0, 0, 'YXZ');
  catRoot.add(headMount);
  for (const s of [-1, 1]) {
    headMount.add(new THREE.Mesh(engine.makeCurvedFacePatchGeo(s * 0.232, 0.105, 0.175, 0.16, 0.024, 20)));
  }
  catRoot.updateMatrixWorld(true);
  let bottom = -Infinity;
  catRoot.traverse((obj) => {
    if (!obj.isMesh) return;
    const attr = obj.geometry.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < attr.count; i += 1) {
      obj.localToWorld(v.fromBufferAttribute(attr, i));
      const p = project(camera, v);
      bottom = Math.max(bottom, p.y);
    }
  });
  return bottom;
}

/** Screen bounds of the keyboard: the chassis' own box plus the keycap tops. */
function keyboardBounds(camera, desk) {
  desk.boardGroup.updateMatrixWorld(true);
  const chassis = desk.boardGroup.children.find(
    (c) => c.isMesh && c.material?.vertexColors && !c.isInstancedMesh,
  );
  chassis.geometry.computeBoundingBox();
  const b = chassis.geometry.boundingBox;
  let top = Infinity;
  let bottom = -Infinity;
  let left = Infinity;
  let right = -Infinity;
  const v = new THREE.Vector3();
  for (const x of [b.min.x, b.max.x]) {
    for (const z of [b.min.z, b.max.z]) {
      for (const y of [b.max.y, desk.keyCapTopY()]) {
        const p = project(camera, chassis.localToWorld(v.set(x, y, z)));
        top = Math.min(top, p.y);
        bottom = Math.max(bottom, p.y);
        left = Math.min(left, p.x);
        right = Math.max(right, p.x);
      }
    }
  }
  return { top, bottom, left, right };
}

/** Screen bounds of the key faces (every keycap's top surface), to test character readability. */
function keyFaceBounds(camera, desk) {
  const top = desk.boardGroup.children.find(
    (c) => c.isInstancedMesh && c.geometry.getAttribute('aUvRect'),
  );
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  const m = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let i = 0; i < top.count; i += 1) {
    top.getMatrixAt(i, m);
    m.decompose(pos, quat, scale);
    for (const dx of [-0.5, 0.5]) {
      for (const dz of [-0.5, 0.5]) {
        v.set(dx * scale.x, scale.y * 0.5, dz * scale.z).applyMatrix4(m);
        top.localToWorld(v);
        const p = project(camera, v);
        x0 = Math.min(x0, p.x);
        x1 = Math.max(x1, p.x);
        y0 = Math.min(y0, p.y);
        y1 = Math.max(y1, p.y);
      }
    }
  }
  return { left: x0, right: x1, top: y0, bottom: y1 };
}

const LABELS = { max: 'LV.3 MAX!', cry: 'キィイン!!', burst: '極・限界突破!!', menacing: 'ゴゴゴ…' };

/** Corners of a flame plane on screen, plus the |ndc| its corners reach. */
function planeRect(camera, mesh) {
  camera.updateMatrixWorld(true);
  const m = mesh.matrixWorld;
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  let ndcX = 0;
  let ndcY = 0;
  const v = new THREE.Vector3();
  for (const sx of [-0.5, 0.5]) {
    for (const sy of [-0.5, 0.5]) {
      v.set(sx, sy, 0).applyMatrix4(m);
      const p = project(camera, v);
      x0 = Math.min(x0, p.x);
      x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y);
      y1 = Math.max(y1, p.y);
      ndcX = Math.max(ndcX, p.ndcX);
      ndcY = Math.max(ndcY, p.ndcY);
    }
  }
  return { left: x0, right: x1, top: y0, bottom: y1, width: x1 - x0, height: y1 - y0, ndcX, ndcY };
}

/** The alpha a plane puts on screen at a given screen pixel, read out of its baked texture. */
function alphaAtScreen(camera, mesh, px, py, texture) {
  const img = texture.image;
  if (!img || !img.buf) return 0;
  const ndcX = (px / W) * 2 - 1;
  const ndcY = 1 - (py / H) * 2;
  const v = new THREE.Vector3(ndcX, ndcY, 0.5).unproject(camera);
  const origin = camera.position;
  const dir = v.sub(origin).normalize();
  // Where the camera ray through this pixel crosses the plane, in the plane's own space.
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
    new THREE.Vector3(0, 0, 1).transformDirection(mesh.matrixWorld),
    new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld),
  );
  const hit = new THREE.Vector3();
  if (!new THREE.Ray(origin, dir).intersectPlane(plane, hit)) return 0;
  const local = mesh.worldToLocal(hit.clone());
  const u = local.x + 0.5;
  const vv = local.y + 0.5;
  if (u < 0 || u > 1 || vv < 0 || vv > 1) return 0;
  const texX = Math.min(img.width - 1, Math.max(0, Math.round(u * img.width)));
  const texY = Math.min(img.height - 1, Math.max(0, Math.round((1 - vv) * img.height)));
  return (img.buf[(texY * img.width + texX) * 4 + 3] / 255) * mesh.material.opacity;
}

/** Rasterised texture statistics: how much of the plane each colour owns, and its alpha profile. */
function textureStats(texture) {
  const img = texture.image;
  const counts = { outer: 0, red: 0, purple: 0, core: 0 };
  let opaque = 0;
  let alphaSum = 0;
  const rows = new Array(img.height).fill(0);
  const rowCount = new Array(img.height).fill(0);
  const cols = new Array(img.width).fill(0);
  const colCount = new Array(img.width).fill(0);
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      const i = y * img.width + x;
      const a = img.buf[i * 4 + 3] / 255;
      alphaSum += a;
      rows[y] += a;
      rowCount[y] += 1;
      cols[x] += a;
      colCount[x] += 1;
      const role = img.roleBuf[i];
      if (a > 0.05) {
        opaque += 1;
        if (role === 1) counts.outer += 1;
        else if (role === 2) counts.red += 1;
        else if (role === 3) counts.purple += 1;
        else if (role === 4) counts.core += 1;
      }
    }
  }
  const columnMeanAlpha = cols.map((s, i) => s / colCount[i]);
  const px = img.width * img.height;
  const share = {};
  for (const k of Object.keys(counts)) share[k] = counts[k] / opaque;
  return {
    width: img.width,
    height: img.height,
    opaqueFraction: opaque / px,
    meanAlpha: alphaSum / px,
    share,
    rowMeanAlpha: rows.map((s, i) => s / rowCount[i]),
    columnMeanAlpha,
  };
}

function measure(layoutId) {
  const scene = new THREE.Scene();
  const desk = new KeyboardAndMouse3D(scene);
  desk.rebuildBoard(layoutId, 'cat', false);
  const camera = makeCamera(layoutId);
  const mount = createKeyboardGlowMount({ THREE, scene, camera, desk, labels: LABELS });

  const seen = new Map();
  let now = 0;
  for (let frame = 0; frame < 60 * 6; frame += 1) {
    now += FRAME;
    for (let k = 0; k < 10; k += 1) mount.noteKey(`k${frame % 7}`, now);
    const level = mount.step(FRAME, now, 12, false);
    if (level < 1) continue;
    desk.boardGroup.updateMatrixWorld(true);
    const layers = desk.boardGroup.children.filter((c) => c.isMesh && c.userData.flameLayer);
    for (const mesh of layers) {
      const name = mesh.userData.flameLayer;
      if (name === 'halo' && level < 3) continue;
      const rect = planeRect(camera, mesh);
      const prev = seen.get(name + level);
      const entry = prev ?? { rect, opacity: 0, level, name };
      entry.rect = {
        left: Math.min(prev?.rect.left ?? Infinity, rect.left),
        right: Math.max(prev?.rect.right ?? -Infinity, rect.right),
        top: Math.min(prev?.rect.top ?? Infinity, rect.top),
        bottom: Math.max(prev?.rect.bottom ?? -Infinity, rect.bottom),
        width: 0,
        height: 0,
        ndcX: Math.max(prev?.rect.ndcX ?? 0, rect.ndcX),
        ndcY: Math.max(prev?.rect.ndcY ?? 0, rect.ndcY),
      };
      entry.rect.width = entry.rect.right - entry.rect.left;
      entry.rect.height = entry.rect.bottom - entry.rect.top;
      entry.opacity = Math.max(prev?.opacity ?? 0, mesh.material.opacity);
      entry.mesh = mesh;
      seen.set(name + level, entry);
    }
  }

  const kb = keyboardBounds(camera, desk);
  const keys = keyFaceBounds(camera, desk);
  const eyes = catEyeEdge(camera);

  // Read the key-face region back through each flame plane: any alpha there would sit on the
  // keycap characters.
  const keyCover = [];
  for (const [id, entry] of seen) {
    const mesh = entry.mesh;
    const tex = mesh.material.map;
    let maxOnKeys = 0;
    let sumOnKeys = 0;
    let hits = 0;
    const stepPx = 3;
    for (let py = Math.ceil(keys.top); py <= keys.bottom; py += stepPx) {
      for (let px = Math.ceil(keys.left); px <= keys.right; px += stepPx) {
        const a = alphaAtScreen(camera, mesh, px + 0.5, py + 0.5, tex);
        if (a > 0) {
          sumOnKeys += a;
          hits += 1;
          maxOnKeys = Math.max(maxOnKeys, a);
        }
      }
    }
    keyCover.push({ id, maxOnKeys, meanOnKeys: hits ? sumOnKeys / hits : 0, hits });
  }

  // How far each plane's visible part reaches, and what it leaves at the window border.
  for (const entry of seen.values()) {
    const mesh = entry.mesh;
    const tex = mesh.material.map;
    const r = entry.rect;
    let visLeft = Infinity;
    let visRight = -Infinity;
    for (let px = Math.max(0, r.left); px <= Math.min(W - 1, r.right); px += 1) {
      let hit = false;
      for (let py = Math.ceil(r.top); py <= r.bottom && !hit; py += 4) {
        const a = alphaAtScreen(camera, mesh, px + 0.5, py + 0.5, tex);
        // Judged on the texture's own alpha, so a level's material opacity cannot move the band.
        if (a / Math.max(mesh.material.opacity, 1e-6) >= 0.05) hit = true;
      }
      if (hit) {
        visLeft = Math.min(visLeft, px);
        visRight = Math.max(visRight, px);
      }
    }
    entry.visible = { left: visLeft, right: visRight };
    const edgeAlpha = { left: 0, right: 0 };
    for (const [side, px] of [['left', 0.5], ['right', W - 0.5]]) {
      for (let py = Math.ceil(r.top); py <= r.bottom; py += 2) {
        edgeAlpha[side] = Math.max(edgeAlpha[side], alphaAtScreen(camera, mesh, px, py + 0.5, tex));
      }
    }
    entry.borderAlpha = edgeAlpha;
    entry.centrePx = (r.left + r.right) / 2;
  }

  const tex = desk.boardGroup.children
    .filter((c) => c.isMesh && c.userData.flameLayer === 'back')[0]?.material.map;
  // Read the baked texture before `dispose()` (which shrinks every canvas to 1x1).
  const texStats = tex ? textureStats(tex) : null;
  mount.dispose();
  return { seen, kb, keys, eyes, keyCover, texStats, boardW: desk.getBoardWidth(), boardD: desk.getBoardDepth() };
}

const f = (v, n = 1) => (Number.isFinite(v) ? v.toFixed(n) : String(v)).padStart(n + 6);
const pct = (v) => `${(v * 100).toFixed(1)}%`.padStart(7);

console.log(`KuroCat main window ${W}x${H}, fov 22, elevation ${ELEV_DEG}, renderScale 1.0, trackpad off`);
console.log(
  `flame constants: width×${KEYBOARD_GLOW.flame.widthRatio}, height×[${KEYBOARD_GLOW.flame.heightRatio}], opacity [${KEYBOARD_GLOW.flame.opacity}], tongues ${KEYBOARD_GLOW.flame.tongues}\n`,
);

for (const layoutId of ['65', '108']) {
  const { seen, kb, keys, eyes, keyCover, texStats, boardW, boardD } = measure(layoutId);
  console.log(`=== ${layoutId}% layout (board ${boardW.toFixed(3)} × ${boardD.toFixed(3)}) ===`);
  console.log(
    'level layer   topPx   botPx  widthPx  heightPx  |ndc.x|  |ndc.y|  alpha  border  clear-face  plane-in-frame',
  );
  for (const level of [1, 2, 3]) {
    for (const name of ['halo', 'back', 'front']) {
      const e = seen.get(name + level);
      if (!e) continue;
      const r = e.rect;
      const clearFace = r.top >= eyes;
      const inFrame = r.ndcX <= 0.98 && r.ndcY <= 0.98;
      console.log(
        `  L${level}  ${name.padEnd(6)}${f(r.top)}${f(r.bottom)}${f(r.width)}${f(r.height)}${f(
          r.ndcX,
          3,
        )}${f(r.ndcY, 3)}${f(e.opacity, 2)}${f(e.borderAlpha?.right ?? 0, 3)}     ${clearFace ? 'ok' : 'FAIL'}       ${
          inFrame ? 'ok' : 'over'
        }`,
      );
    }
  }
  const back3 = seen.get('back3');
  const front3 = seen.get('front3');
  console.log(
    `  reference: keyboard top py ${kb.top.toFixed(1)} / bottom py ${kb.bottom.toFixed(1)} (x ${kb.left.toFixed(
      1,
    )}..${kb.right.toFixed(1)}); key faces py ${keys.top.toFixed(1)}..${keys.bottom.toFixed(1)} (x ${keys.left.toFixed(
      1,
    )}..${keys.right.toFixed(1)}); cat lower eye edge py ${eyes.toFixed(1)}`,
  );
  if (back3 && front3) {
    const unionTop = Math.min(...[1, 2, 3].map((l) => seen.get('back' + l)?.rect.top ?? Infinity));
    const unionBottom = Math.max(...[1, 2, 3].map((l) => seen.get('front' + l)?.rect.bottom ?? -Infinity));
    console.log(
      `  aura band at L3: py ${back3.rect.top.toFixed(1)} (top) .. ${front3.rect.bottom.toFixed(
        1,
      )} (bottom), i.e. ${(front3.rect.bottom - back3.rect.top).toFixed(
        1,
      )} px tall around a keyboard ${(kb.bottom - kb.top).toFixed(1)} px tall; widest top edge over all levels py ${unionTop.toFixed(
        1,
      )}, lowest bottom py ${unionBottom.toFixed(1)}`,
    );
    console.log(
      `  width vs keyboard: back ${(back3.rect.width / (kb.right - kb.left)).toFixed(3)}× the keyboard's screen width (${
        KEYBOARD_GLOW.flame.widthRatio
      }× its world width)`,
    );
  }
  console.log('  where the aura actually shows (alpha >= 0.05), against the keyboard and the window:');
  for (const level of [1, 3]) {
    const e = seen.get('back' + level);
    if (!e) continue;
    const v = e.visible;
    console.log(
      `    L${level} back: visible px ${v.left.toFixed(0)}..${v.right.toFixed(0)} vs keyboard ${
        kb.left.toFixed(0)
      }..${kb.right.toFixed(0)} (left gap ${(kb.left - v.left).toFixed(0)} px, right gap ${(v.right - kb.right).toFixed(
        0,
      )} px); plane centre px ${e.centrePx.toFixed(1)} vs window centre ${(W / 2).toFixed(
        0,
      )}; flame alpha on the window border left ${e.borderAlpha.left.toFixed(3)} / right ${e.borderAlpha.right.toFixed(3)}`,
    );
  }
  const back3v = seen.get('back3');
  if (back3v) {
    console.log(
      `    plane centre offset from the keyboard's screen centre: ${(
        back3v.centrePx -
        (kb.left + kb.right) / 2
      ).toFixed(1)} px (centreShift ${KEYBOARD_GLOW.flame.centreShift} x board width = ${(
        boardW * KEYBOARD_GLOW.flame.centreShift
      ).toFixed(3)} world)`,
    );
  }
  console.log('  flame alpha landing on the key faces (character readability, L3 worst case):');
  for (const k of keyCover) {
    console.log(`    ${k.id.padEnd(6)} max ${k.maxOnKeys.toFixed(3)}  mean ${k.meanOnKeys.toFixed(3)}  samples ${k.hits}`);
  }
  if (texStats) {
    const st = texStats;
    console.log(
      `  baked texture ${st.width}x${st.height}px: opaque ${pct(st.opaqueFraction)}, mean alpha ${st.meanAlpha.toFixed(
        3,
      )}, colour shares of the opaque pixels — outer ${pct(st.share.outer)}, red ${pct(st.share.red)}, violet ${pct(
        st.share.purple,
      )}, core ${pct(st.share.core)}`,
    );
    console.log(
      `    red vs violet only: red ${pct(st.share.red / (st.share.red + st.share.purple))} of the mid layer`,
    );
    const rowsAt = [0.05, 0.25, 0.5, 0.75, 0.95];
    console.log(
      `    baked texture alpha in the outer columns: ${[0.0, 0.02, 0.04, 0.06, 0.08, 0.5]
        .map((x) => `x=${(x * 100).toFixed(0)}%:${st.columnMeanAlpha[Math.min(st.width - 1, Math.round(x * (st.width - 1)))].toFixed(3)}`)
        .join('  ')}`,
    );
    console.log(
      `    alpha profile (0 = tip edge .. 1 = keyboard edge): ${rowsAt
        .map((r) => `${r.toFixed(2)}:${st.rowMeanAlpha[Math.round(r * (st.height - 1))].toFixed(3)}`)
        .join('  ')}`,
    );
  }
  const plan0 = flameTonguePlan(0);
  const cov = flameCoverage(plan0);
  console.log(
    `  tongue plan (frame 0): ${plan0.map((t) => (t.kind === 'red' ? 'R' : 'V')).join('')} tips [${plan0
      .map((t) => t.tip.toFixed(2))
      .join(', ')}]; geometric coverage red ${pct(cov.red)} violet ${pct(cov.purple)}`,
  );
  console.log('');
}

await vite.close();
