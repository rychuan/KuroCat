import { createCanvas } from '@napi-rs/canvas';
import fs from 'node:fs';

const W = 260;
const H = 380;

const fract = (v) => v - Math.floor(v);
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (v) => Math.min(1, Math.max(0, v));
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

function hash(px, py) {
  let x = fract(px * 123.34);
  let y = fract(py * 456.21);
  const d = x * x + y * y + x * 45.32 + y * 45.32;
  x += d;
  y += d;
  return fract(x * y);
}
function noise(px, py) {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  let fx = px - ix;
  let fy = py - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy);
  const b = hash(ix + 1, iy);
  const c = hash(ix, iy + 1);
  const d = hash(ix + 1, iy + 1);
  return mix(mix(a, b, fx), mix(c, d, fx), fy);
}
function fbm(px, py) {
  let v = 0;
  let a = 0.5;
  let x = px;
  let y = py;
  for (let i = 0; i < 4; i += 1) {
    v += a * noise(x, y);
    x = x * 2.03 + 1.7;
    y = y * 2.03 + 9.2;
    a *= 0.5;
  }
  return v;
}
function shade(u, v, time, seed, opacity) {
  const y = v;
  const x = (u - 0.5) * 2;
  const t = time * 0.95 + seed * 17;
  const width = 0.62 * Math.pow(Math.max(1 - y, 0), 0.55) + 0.035;
  const lean = Math.sin(y * 2.7 + seed * 6.283 + time * 1.35) * 0.17 * y;
  const edge = 1 - smoothstep(width * 0.42, width, Math.abs(x - lean));
  const cap = 1 - smoothstep(0.9, 1, y);
  const foot = smoothstep(0, 0.035, y);
  const pX = x * 2.5;
  const pY = y * 2.9 - t * 1.75;
  const warp = fbm(pX * 0.72, pY * 0.72 - t * 0.55);
  const body = fbm(pX + warp * 1.35, pY);
  const detail = fbm(x * 5.2 + warp * 0.9, y * 5.8 - t * 2.7 + warp * 0.9);
  let d = body * 0.64 + detail * 0.36;
  d = smoothstep(0.24, 0.62, d);
  const lanes = 0.86 + 0.14 * Math.sin(x * 8.5 + warp * 7 + t * 0.7);
  d *= lanes * edge * cap * foot;
  const heat = clamp((1 - y) * 1.15 + d * 0.55);
  let r = mix(0.86, 1, smoothstep(0.12, 0.38, heat));
  let g = mix(0.08, 0.28, smoothstep(0.12, 0.38, heat));
  let b = mix(0.26, 0.03, smoothstep(0.12, 0.38, heat));
  r = mix(r, 1, smoothstep(0.36, 0.62, heat));
  g = mix(g, 0.6, smoothstep(0.36, 0.62, heat));
  b = mix(b, 0.05, smoothstep(0.36, 0.62, heat));
  r = mix(r, 1, smoothstep(0.6, 0.82, heat));
  g = mix(g, 0.86, smoothstep(0.6, 0.82, heat));
  b = mix(b, 0.3, smoothstep(0.6, 0.82, heat));
  r = mix(r, 1, smoothstep(0.82, 0.97, heat));
  g = mix(g, 0.98, smoothstep(0.82, 0.97, heat));
  b = mix(b, 0.9, smoothstep(0.82, 0.97, heat));
  const coolFoot = (1 - smoothstep(0, 0.16, y)) * (1 - d * 0.6);
  r = mix(r, 0.3, coolFoot * 0.18);
  g = mix(g, 0.82, coolFoot * 0.18);
  b = mix(b, 0.48, coolFoot * 0.18);
  const boost = 1 + 0.4 * heat;
  const alpha = d * (0.5 + 0.5 * heat) * opacity * 1.7;
  return [r * boost * alpha, g * boost * alpha, b * boost * alpha];
}

const canvas = createCanvas(W * 3, H);
const ctx = canvas.getContext('2d');
const img = ctx.createImageData(W * 3, H);
for (let panel = 0; panel < 3; panel += 1) {
  const time = 1.2 + panel * 0.9;
  for (let py = 0; py < H; py += 1) {
    for (let px = 0; px < W; px += 1) {
      const u = px / (W - 1);
      const v = 1 - py / (H - 1);
      const [r, g, b] = shade(u, v, time, 0.37, 0.55);
      const i = (py * W * 3 + panel * W + px) * 4;
      img.data[i] = Math.min(255, 10 + r * 255);
      img.data[i + 1] = Math.min(255, 7 + g * 255);
      img.data[i + 2] = Math.min(255, 14 + b * 255);
      img.data[i + 3] = 255;
    }
  }
}
ctx.putImageData(img, 0, 0);
fs.writeFileSync('/tmp/flame-preview.png', canvas.toBuffer('image/png'));
console.log('wrote /tmp/flame-preview.png');
