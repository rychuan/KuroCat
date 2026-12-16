// Round 113: Keycraft ADJ9C5 asset manifest locks.
//
//   node --test scripts/test-keycraft-assets.mjs
//
// Verifies the trimmed manifest (68 placements, 33 low-poly models, 63 used legends), every file's
// sha256, and that the fetcher never mistakes the 382 kit objects for placements.

import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'src/assets/keycraft');
const manifest = JSON.parse(readFileSync(path.join(DIR, 'manifest.json'), 'utf8'));

function glbInfo(file) {
  const buf = readFileSync(file);
  const jsonLength = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLength).toString('utf8'));
  let triangles = 0;
  for (const mesh of gltf.meshes ?? []) {
    for (const primitive of mesh.primitives) {
      const accessor = gltf.accessors[primitive.indices ?? primitive.attributes.POSITION];
      triangles += Math.floor(accessor.count / 3);
    }
  }
  return { triangles, nodeCount: gltf.nodes?.length ?? 0, required: gltf.extensionsRequired ?? [] };
}

test('round 113: keycraft manifest uses the 68 placements, never the 382 kit objects', () => {
  assert.equal(manifest.placements.length, 68, 'placements 不是 68');
  assert.equal(new Set(manifest.placements.map((p) => p.id)).size, 68, 'placement id 不唯一');
  assert.equal(manifest.models.length, 33, '模型清单不是 33');
  assert.equal(manifest.legends.length, 63, '用到的字符 SVG 不是 63');
  // The Alice layout really has 68 positions, 5 row bands and ±12° clusters.
  assert.ok(manifest.layoutUnits.width > 17 && manifest.layoutUnits.width < 20, 'Alice 宽度不对');
  const angles = new Set(manifest.placements.map((p) => p.angle));
  for (const a of angles) assert.ok(Math.abs(a) === 0 || Math.abs(a) === 12, `角度 ${a} 不是 ±12`);
  assert.equal(new Set(manifest.placements.map((p) => p.row)).size, 5, '不是 5 行');
  // Repeated key names (B / Y / SPACE) are fine because the placement id is the key.
  const names = manifest.placements.map((p) => p.key);
  assert.ok(names.filter((n) => n === 'B').length >= 2, '测试前提：B 有重名');
  assert.ok(names.filter((n) => n === 'SPACE').length >= 2, '测试前提：SPACE 有重名');
  for (const p of manifest.placements) {
    assert.ok(p.model.startsWith('models/') && p.model.endsWith('.glb'), `${p.id} 模型路径不对`);
    assert.ok(p.fill.startsWith('#'), `${p.id} 没有 fill`);
  }
  const fetcher = readFileSync(path.join(ROOT, 'scripts/fetch-keycraft-assets.mjs'), 'utf8');
  assert.ok(fetcher.includes('combination.layout_preview'), '抓取脚本没有用 layout_preview');
  assert.ok(fetcher.includes('combination.placements'), '抓取脚本没有用 placements');
  assert.ok(!fetcher.includes('objects.length) placements'), '抓取脚本把 objects 当 placements');
});

test('round 113: every embedded model and legend matches its manifest checksum', () => {
  const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
  for (const model of manifest.models) {
    const file = path.join(DIR, model.file);
    assert.ok(existsSync(file), `缺少 ${model.file}`);
    assert.equal(sha(file), model.checksum, `${model.file} sha256 不对`);
  }
  for (const legend of manifest.legends) {
    const file = path.join(DIR, legend.file);
    assert.ok(existsSync(file), `缺少 ${legend.file}`);
    assert.equal(sha(file), legend.checksum, `${legend.file} sha256 不对`);
  }
  assert.equal(readdirSync(path.join(DIR, 'models')).length, 33, 'models 目录不是 33 个文件');
  assert.equal(readdirSync(path.join(DIR, 'legends')).length, 63, 'legends 目录不是 63 个文件');
  const notice = readFileSync(path.join(DIR, 'NOTICE.md'), 'utf8');
  assert.ok(notice.includes('keycraft.art/shares/ADJ9C5'), 'NOTICE 没有来源');
  assert.ok(/redistribution|licence/i.test(notice), 'NOTICE 没有许可边界');
});

test('round 116: full chassis geometry is compressed, mapped, and reproducible', () => {
  const chassis = manifest.chassis;
  assert.equal(chassis.sourceChecksum, '808a96ec799c14b2e563297a9d7f4afbaf0aaba057afa98cf2d91d571229f73a');
  assert.equal(chassis.sourceBytes, 12115464);
  assert.equal(chassis.bytes, 1889324);
  assert.equal(chassis.triangles, 156558);
  assert.equal(chassis.nodeCount, 97);
  assert.equal(chassis.checksum, '641a49ce94f6adff917059ffc4c66f7752c279ae299f58902cdc72a2564f0a06');
  assert.equal(chassis.badges.sourceBytes, 134140);
  assert.equal(chassis.badges.bytes, 29044);
  assert.equal(chassis.badges.triangles, 24);
  assert.equal(chassis.badges.nodeCount, 2);
  assert.equal(chassis.badges.checksum, 'be13834ff56e543f8e59a8cf54a1aa2e5ae94c1ad34da4b2146688f1b2e8c1a3');
  for (const asset of [chassis, chassis.badges]) {
    const file = path.join(DIR, asset.file);
    assert.ok(existsSync(file), `缺少 ${asset.file}`);
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), asset.checksum);
    const info = glbInfo(file);
    assert.equal(info.triangles, asset.triangles, `${asset.file} 被减面`);
    assert.equal(info.nodeCount, asset.nodeCount);
    assert.ok(info.required.includes('EXT_meshopt_compression'));
    assert.ok(info.required.includes('EXT_texture_webp'));
    assert.ok(asset.bytes < asset.sourceBytes * 0.25, `${asset.file} 压缩收益不足`);
  }
  assert.equal(chassis.hiddenNodes.length, 28);
  const partNodes = new Set(chassis.parts.flatMap((part) => part.nodes));
  assert.deepEqual([...partNodes].sort(), [...chassis.hiddenNodes].sort());
  const replacements = chassis.parts.filter((part) => part.replacesGeometry);
  assert.equal(replacements.length, 1);
  assert.deepEqual(replacements[0].nodes, [
    'carnival_alice_Right_matrix_nameplate',
    'carnival_alice_Navigator_inset',
  ]);
  for (const part of chassis.parts) {
    for (const material of Object.values(part.materials)) {
      assert.equal(material.linearRgb.length, 3);
      for (const channel of material.linearRgb) assert.ok(channel >= 0 && channel <= 1);
      assert.ok(['inherit', 'replace'].includes(material.sourcePolicy));
    }
  }
  const fetcher = readFileSync(path.join(ROOT, 'scripts/fetch-keycraft-assets.mjs'), 'utf8');
  assert.ok(fetcher.includes('data.combination.assembly_snapshot'));
  assert.ok(fetcher.includes("'@gltf-transform/cli@4.5.1'"));
  assert.ok(fetcher.includes('source.checksum'));
  const notice = readFileSync(path.join(DIR, 'NOTICE.md'), 'utf8');
  assert.ok(notice.includes('without decimation'));
});
