import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = '/tmp/kurocat-plan/orca-tighten-00';
const ASSETS = path.join(ROOT, 'src/assets/alice');
const placement = JSON.parse(readFileSync(path.join(ASSETS, 'keycraft-keycap-placement.json'), 'utf8'));
const textures = JSON.parse(readFileSync(path.join(ASSETS, 'keycraft-top-textures.json'), 'utf8'));
const modelManifest = JSON.parse(readFileSync(path.join(SOURCE, 'keycraft-keycap-models.json'), 'utf8'));
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const files = (dir) => readdirSync(dir).filter((name) => statSync(path.join(dir, name)).isFile()).sort();

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function glbJson(file) {
  const bytes = readFileSync(file);
  const length = bytes.readUInt32LE(12);
  return JSON.parse(bytes.subarray(20, 20 + length).toString('utf8'));
}

test('Alice assets: exact source copies, 14 keycaps, 68 textures and no orphan files', () => {
  const expected = [
    ['case.glb', 'carnival-case.glb'],
    ['badges.glb', 'keycraft-assets/media__files__45__45f05a9458f7de9845ad05bc557ab39a72bb7dafe1862aa833364351d347e52b.glb'],
    ['keycraft-keycap-placement.json', 'keycraft-keycap-placement.json'],
    ['keycraft-top-textures.json', 'keycraft-top-textures.json'],
  ];
  for (const [target, source] of expected) assert.equal(sha(path.join(ASSETS, target)), sha(path.join(SOURCE, source)), target);
  assert.deepEqual(files(path.join(ASSETS, 'keycaps')), Object.keys(modelManifest.models).map((id) => `${id}.glb`).sort());
  for (const [id, model] of Object.entries(modelManifest.models)) {
    const target = path.join(ASSETS, 'keycaps', `${id}.glb`);
    assert.equal(sha(target), model.sha256, id);
    assert.equal(statSync(target).size, model.size_bytes, id);
  }
  assert.deepEqual(files(path.join(ASSETS, 'textures')), placement.keys.map((key) => `${key.id}.png`).sort());
  assert.equal(placement.keys.length, 68);
  assert.equal(textures.items.length, 68);
  assert.equal(Object.keys(modelManifest.models).length, 14);
  assert.equal(walk(ASSETS).reduce((sum, file) => sum + statSync(file).size, 0), 14_005_294);
});

test('Alice assets: every GLB has the glTF magic and every PNG matches the website dimensions', () => {
  for (const file of [path.join(ASSETS, 'case.glb'), path.join(ASSETS, 'badges.glb'), ...files(path.join(ASSETS, 'keycaps')).map((name) => path.join(ASSETS, 'keycaps', name))]) {
    assert.equal(readFileSync(file).subarray(0, 4).toString('ascii'), 'glTF', path.basename(file));
  }
  const byId = new Map(textures.items.map((item) => [item.id, item]));
  for (const key of placement.keys) {
    const file = path.join(ASSETS, 'textures', `${key.id}.png`);
    const sourceName = byId.get(key.id).texture.split('/').pop();
    const source = path.join(SOURCE, 'keycraft-top-textures-perkey', sourceName);
    assert.equal(sha(file), sha(source), key.id);
    const png = readFileSync(file);
    assert.equal(png.subarray(1, 4).toString('ascii'), 'PNG', key.id);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], byId.get(key.id).texture_px, key.id);
  }
});

const dist = path.join(ROOT, 'dist');
test('Alice assets: Carnival keeps 97 case parts and both website badges', () => {
  const caseNodes = glbJson(path.join(ASSETS, 'case.glb')).nodes.filter((node) => node.mesh !== undefined);
  const badgeNodes = glbJson(path.join(ASSETS, 'badges.glb')).nodes.filter((node) => node.mesh !== undefined);
  assert.equal(caseNodes.length, 97);
  assert.deepEqual(badgeNodes.map((node) => node.name).sort(), ['Navigator inset', 'Right matrix nameplate']);
});

test('Alice assets: production build contains every original GLB and PNG byte-for-byte', { skip: !existsSync(dist) && 'npm run build has not produced dist yet' }, () => {
  const builtHashes = new Set(walk(dist).filter((file) => /\.(?:glb|png)$/i.test(file)).map(sha));
  const originals = [
    path.join(ASSETS, 'case.glb'),
    path.join(ASSETS, 'badges.glb'),
    ...files(path.join(ASSETS, 'keycaps')).map((name) => path.join(ASSETS, 'keycaps', name)),
    ...files(path.join(ASSETS, 'textures')).map((name) => path.join(ASSETS, 'textures', name)),
  ];
  assert.equal(originals.length, 84);
  for (const original of originals) assert.ok(builtHashes.has(sha(original)), `missing built asset ${path.basename(original)}`);
});
