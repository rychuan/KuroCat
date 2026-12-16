// One-shot, idempotent Keycraft ADJ9C5 asset fetcher (round 113).
//
//   node scripts/fetch-keycraft-assets.mjs [--share /tmp/kbd-glow/kc-share.json] [--out src/assets/keycraft]
//
// Reads the already-fetched share JSON, picks the 68 real placements (never the 382 kit objects),
// downloads every low-poly GLB and the legends used by those placements, verifies checksums and
// writes a small manifest. Re-running only downloads missing / mismatching files.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SHARE = argOf('--share', '/tmp/kbd-glow/kc-share.json');
const OUT = argOf('--out', path.resolve('src/assets/keycraft'));
const previousManifest = existsSync(path.join(OUT, 'manifest.json'))
  ? JSON.parse(readFileSync(path.join(OUT, 'manifest.json'), 'utf8'))
  : null;
const BASE = 'https://www.keycraft.art';
const SOURCE = 'https://www.keycraft.art/shares/ADJ9C5';

const data = JSON.parse(readFileSync(SHARE, 'utf8')).data;
const combination = data.combination;
const render = combination.sources[0].render_package;
const objects = render.scene.objects;
const layers = render.scene.container.layers;
const assets = render.resources.assets;
const models = render.resources.models;
const assetById = new Map(assets.map((a) => [a.resource_id, a]));

const ROWS = ['R1', 'R2', 'R3', 'R4', 'BOTTOM'];
const rowForY = (y) => (y < 0.95 ? 0 : y < 2.05 ? 1 : y < 3.05 ? 2 : y < 4.05 ? 3 : 4);

function pickModel(row, w, key) {
  const profile = ROWS[row];
  const sameRow = models.filter((m) => m.profile_row === profile && Number(m.footprint?.h) === 1);
  const pool = sameRow.length > 0 ? sameRow : models.filter((m) => Number(m.footprint?.h) === 1);
  const byWidth = pool
    .map((m) => ({ m, d: Math.abs(Number(m.footprint?.w ?? 0) - w) }))
    .sort((a, b) => a.d - b.d);
  const nearest = byWidth.length > 0 ? byWidth[0].d : Infinity;
  const tied = byWidth.filter((x) => x.d === nearest).map((x) => x.m);
  const wantHoming = key === 'F' || key === 'J' ? 'dish' : 'none';
  return (
    tied.find((m) => m.homing === wantHoming) ??
    tied.find((m) => m.homing === 'none') ??
    tied.sort((a, b) => Number(a.low_poly?.size_bytes ?? 0) - Number(b.low_poly?.size_bytes ?? 0))[0] ??
    models[0]
  );
}

function pickLegend(keyId) {
  for (const [id, layer] of Object.entries(layers)) {
    if (!id.includes(keyId)) continue;
    if (layer.kind !== 'artwork' || layer.visible === false || !layer.assetId) continue;
    const asset = assetById.get(layer.assetId);
    if (asset?.mime_type === 'image/svg+xml') return { layer, asset };
  }
  return null;
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function glbInfo(buf) {
  const jsonLength = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLength).toString('utf8'));
  let triangles = 0;
  for (const mesh of gltf.meshes ?? []) {
    for (const primitive of mesh.primitives) {
      const accessor = gltf.accessors[primitive.indices ?? primitive.attributes.POSITION];
      triangles += Math.floor(accessor.count / 3);
    }
  }
  return { triangles, nodeCount: gltf.nodes?.length ?? 0 };
}

async function fetchVerified(url, checksum) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = sha256(buf);
  if (checksum && got !== checksum) throw new Error(`${url} checksum ${got} != ${checksum}`);
  return buf;
}

function runGltfTransform(command, input, output, ...args) {
  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['--yes', '@gltf-transform/cli@4.5.1', command, input, output, ...args],
    { stdio: 'pipe' },
  );
}

async function prepareCompressedAsset(source, file, quality, expected) {
  const target = path.join(OUT, file);
  if (existsSync(target)) {
    const current = readFileSync(target);
    const checksum = sha256(current);
    if (!expected || (expected.file === file && expected.checksum === checksum)) {
      const info = glbInfo(current);
      if (info.triangles !== source.triangle_count) {
        throw new Error(`${file} triangles ${info.triangles} != ${source.triangle_count}`);
      }
      return { reused: true, file, checksum, bytes: current.length, ...info };
    }
  }
  const temp = mkdtempSync(path.join(tmpdir(), 'keycraft-chassis-'));
  try {
    const original = path.join(temp, 'source.glb');
    const webp = path.join(temp, 'webp.glb');
    const compressed = path.join(temp, 'compressed.glb');
    writeFileSync(original, await fetchVerified(`${BASE}${source.url}`, source.checksum));
    runGltfTransform('webp', original, webp, '--quality', String(quality));
    runGltfTransform('meshopt', webp, compressed, '--level', 'high');
    const output = readFileSync(compressed);
    const info = glbInfo(output);
    if (info.triangles !== source.triangle_count) {
      throw new Error(`${file} triangles ${info.triangles} != ${source.triangle_count}`);
    }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, output);
    return { reused: false, file, checksum: sha256(output), bytes: output.length, ...info };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

async function download(url, file, checksum) {
  const target = path.join(OUT, file);
  if (existsSync(target)) {
    const current = sha256(readFileSync(target));
    if (!checksum || current === checksum) return { reused: true, bytes: statSync(target).size };
  }
  const buf = await fetchVerified(url, checksum);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, buf);
  return { reused: false, bytes: buf.length };
}

const placements = [];
const usedModels = new Map();
const usedLegends = new Map();

for (const layout of combination.layout_preview) {
  const keyIdFull = combination.placements[layout.id];
  const keyId = keyIdFull.split('/').pop();
  const object = objects.find((o) => o.keyId === keyId);
  if (!object) throw new Error(`placement ${layout.id}: no object for ${keyId}`);
  const row = rowForY(Number(layout.y));
  const model = pickModel(row, Number(layout.w), layout.key);
  const legend = pickLegend(keyId);
  const modelFile = `models/${model.low_poly.checksum}.glb`;
  usedModels.set(model.model_id, { model, file: modelFile });
  if (legend) {
    usedLegends.set(legend.asset.resource_id, legend.asset);
  }
  placements.push({
    id: layout.id,
    key: layout.key,
    keyId,
    x: Number(layout.x),
    y: Number(layout.y),
    w: Number(layout.w),
    h: Number(layout.h),
    angle: Number(layout.angle) || 0,
    row,
    fill: object.surface?.fill?.color ?? '#888888',
    metalness: Number(object.material?.metalness ?? 0),
    roughness: Number(object.material?.roughness ?? 0.5),
    normalScale: Number(object.material?.normalScale ?? 1),
    objectPosition: object.transform?.position ?? [0, 0, 0],
    objectRotation: object.transform?.rotation ?? [0, 0, 0],
    modelId: model.model_id,
    model: modelFile,
    legend: legend ? `legends/${legend.asset.resource_id}.svg` : null,
    legendResourceId: legend ? legend.asset.resource_id : null,
    legendLayerId: legend ? legend.layer.id : null,
    legendTint: legend ? legend.layer.tintColor ?? null : null,
    legendTransform: legend ? legend.layer.transform ?? null : null,
  });
}

let modelBytes = 0;
// All 33 low-poly models are embedded (the 68 placements currently reuse 15 of them; the rest keep
// the manifest complete for future kits/kitswaps).
for (const model of models) {
  const file = `models/${model.low_poly.checksum}.glb`;
  const r = await download(`${BASE}${model.low_poly.url}`, file, model.low_poly.checksum);
  modelBytes += r.bytes;
  console.log(`${r.reused ? 'reuse' : 'fetch'} ${file} (${r.bytes})`);
}
let legendBytes = 0;
for (const asset of usedLegends.values()) {
  const r = await download(`${BASE}${asset.url}`, `legends/${asset.resource_id}.svg`, asset.checksum);
  legendBytes += r.bytes;
  console.log(`${r.reused ? 'reuse' : 'fetch'} legends/${asset.resource_id}.svg (${r.bytes})`);
}

const assembly = data.combination.assembly_snapshot;
const keyboard = assembly.keyboard;
const visual = keyboard.visual;
const badgePart = visual.parts.find((part) => part.geometry.asset.checksum !== keyboard.asset.checksum);
if (!badgePart) throw new Error('assembly has no replacement badge geometry');
const chassisAsset = await prepareCompressedAsset(keyboard.asset, 'chassis/chassis.glb', 85, previousManifest?.chassis);
const badgesAsset = await prepareCompressedAsset(badgePart.geometry.asset, 'chassis/badges.glb', 90, previousManifest?.chassis?.badges);
console.log(`${chassisAsset.reused ? 'reuse' : 'prepare'} chassis/chassis.glb (${chassisAsset.bytes})`);
console.log(`${badgesAsset.reused ? 'reuse' : 'prepare'} chassis/badges.glb (${badgesAsset.bytes})`);
const assetManifest = (asset, source, quality) => {
  const { reused, ...details } = asset;
  return {
    ...details,
    sourceChecksum: source.checksum,
    sourceBytes: source.size_bytes,
    compression: `webp-${quality}+meshopt-high`,
  };
};
const manifest = {
  source: SOURCE,
  generatedAt: new Date().toISOString().slice(0, 10),
  combination: combination.id,
  keyboardName: combination.keyboard_name,
  layoutUnits: {
    width: Math.max(...placements.map((p) => p.x + p.w)) - Math.min(...placements.map((p) => p.x)),
    height: Math.max(...placements.map((p) => p.y + p.h)) - Math.min(...placements.map((p) => p.y)),
  },
  chassis: {
    ...assetManifest(chassisAsset, keyboard.asset, 85),
    hiddenNodes: visual.hidden_nodes,
    parts: visual.parts.map((part) => ({
      id: part.id,
      nodes: part.nodes,
      replacesGeometry: part.geometry.asset.checksum !== keyboard.asset.checksum,
      materials: Object.fromEntries(Object.entries(part.materials).map(([name, material]) => [name, {
        linearRgb: material.linear_rgb,
        metalness: Number(material.metalness),
        roughness: Number(material.roughness),
        sourcePolicy: material.source_policy,
      }])),
    })),
    badges: assetManifest(badgesAsset, badgePart.geometry.asset, 90),
  },
  models: models.map((model) => ({
    id: model.model_id,
    file: `models/${model.low_poly.checksum}.glb`,
    row: model.profile_row,
    w: Number(model.footprint?.w ?? 1),
    h: Number(model.footprint?.h ?? 1),
    homing: model.homing,
    checksum: model.low_poly.checksum,
    bytes: Number(model.low_poly.size_bytes ?? 0),
  })),
  legends: [...usedLegends.values()].map((asset) => ({
    id: asset.resource_id,
    file: `legends/${asset.resource_id}.svg`,
    checksum: asset.checksum,
    bytes: Number(asset.size_bytes ?? 0),
    width: Number(asset.width ?? 0),
    height: Number(asset.height ?? 0),
    viewBox: asset.view_box ?? null,
  })),
  placements,
};
mkdirSync(OUT, { recursive: true });
writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));
writeFileSync(
  path.join(OUT, 'NOTICE.md'),
  `# Keycraft ADJ9C5 assets (local prototype)\n\n` +
    `- Source: ${SOURCE}\n- Fetched: ${manifest.generatedAt}\n` +
    `- Contents: ${manifest.models.length} low-poly GLB keycap models, ${manifest.legends.length} SVG legends,\n` +
    `  a full-geometry stone-wash silver chassis (${manifest.chassis.bytes} bytes, ${manifest.chassis.triangles} triangles),\n` +
    `  replacement deck badges (${manifest.chassis.badges.bytes} bytes, ${manifest.chassis.badges.triangles} triangles),\n` +
    `  and a trimmed \`manifest.json\` (68 placements). The chassis originals (${manifest.chassis.sourceBytes} and\n` +
    `  ${manifest.chassis.badges.sourceBytes} bytes) were compressed with WebP + Meshopt without decimation.\n` +
    `  The 745KB share JSON and the 382 kit objects are deliberately not committed.\n` +
    `- Usage: local, self-use prototype for the KuroCat 3D keyboard. Redistribution/licensing of the\n` +
    `  GMK/Matrix/community artwork has not been confirmed; do not ship these assets publicly until\n` +
    `  the owner has verified the licence.\n`,
);

const total = modelBytes + legendBytes + chassisAsset.bytes + badgesAsset.bytes + statSync(path.join(OUT, 'manifest.json')).size;
console.log(
  `\nplacements=${placements.length} models=${manifest.models.length} legends=${manifest.legends.length}\n` +
    `model bytes=${modelBytes} legend bytes=${legendBytes} chassis bytes=${chassisAsset.bytes + badgesAsset.bytes} manifest bytes=${statSync(path.join(OUT, 'manifest.json')).size}\n` +
    `total=${total} (${(total / 1024 / 1024).toFixed(2)} MB)`,
);
