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
const manifestPath = path.join(SOURCE, 'keycraft-keycap-models.json');
/** The original keycap manifest and website textures are not part of the repo (a scratch folder). */
const manifestMissing = !existsSync(manifestPath);
const modelManifest = manifestMissing ? null : JSON.parse(readFileSync(manifestPath, 'utf8'));
const firstTextureSource = path.join(SOURCE, 'keycraft-top-textures-perkey', textures.items[0].texture.split('/').pop());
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

/** `[checked-in file, original it was copied from]`; the originals sit in a scratch folder outside the repo. */
const SOURCE_COPIES = [
  ['case.glb', 'carnival-case.glb'],
  ['badges.glb', 'keycraft-assets/media__files__45__45f05a9458f7de9845ad05bc557ab39a72bb7dafe1862aa833364351d347e52b.glb'],
  ['keycraft-keycap-placement.json', 'keycraft-keycap-placement.json'],
  ['keycraft-top-textures.json', 'keycraft-top-textures.json'],
];
const missingSources = SOURCE_COPIES.filter(([, source]) => !existsSync(path.join(SOURCE, source))).map(([, source]) => source);

// The originals are not part of the repo. Without them this comparison cannot run, so it says so
// instead of failing on a missing file; the checks that need only the checked-in assets still run.
test(
  'Alice assets: the checked-in copies are byte-identical to the original sources',
  { skip: missingSources.length > 0 && `original sources are absent from ${SOURCE}: ${missingSources.join(', ')}` },
  () => {
    for (const [target, source] of SOURCE_COPIES) {
      assert.equal(sha(path.join(ASSETS, target)), sha(path.join(SOURCE, source)), target);
    }
  },
);

test('Alice assets: 68 textures, no orphan files and the same total size', () => {
  assert.deepEqual(files(path.join(ASSETS, 'textures')), placement.keys.map((key) => `${key.id}.png`).sort());
  assert.equal(placement.keys.length, 68);
  assert.equal(textures.items.length, 68);
  assert.equal(walk(ASSETS).reduce((sum, file) => sum + statSync(file).size, 0), 14_005_294);
});

// The comparisons against the originals skip, saying why, when the originals are not there.
test(
  'Alice assets: the 14 keycaps are the ones in the original manifest, byte for byte',
  { skip: manifestMissing && `the original keycap manifest is absent: ${manifestPath}` },
  () => {
    assert.deepEqual(files(path.join(ASSETS, 'keycaps')), Object.keys(modelManifest.models).map((id) => `${id}.glb`).sort());
    for (const [id, model] of Object.entries(modelManifest.models)) {
      const target = path.join(ASSETS, 'keycaps', `${id}.glb`);
      assert.equal(sha(target), model.sha256, id);
      assert.equal(statSync(target).size, model.size_bytes, id);
    }
    assert.equal(Object.keys(modelManifest.models).length, 14);
  },
);

test(
  'Alice assets: every PNG is byte-identical to the website original',
  { skip: !existsSync(firstTextureSource) && `the original textures are absent from ${SOURCE}` },
  () => {
    const byId = new Map(textures.items.map((item) => [item.id, item]));
    for (const key of placement.keys) {
      const sourceName = byId.get(key.id).texture.split('/').pop();
      const source = path.join(SOURCE, 'keycraft-top-textures-perkey', sourceName);
      assert.equal(sha(path.join(ASSETS, 'textures', `${key.id}.png`)), sha(source), key.id);
    }
  },
);

test('Alice assets: every GLB has the glTF magic and every PNG matches the website dimensions', () => {
  for (const file of [path.join(ASSETS, 'case.glb'), path.join(ASSETS, 'badges.glb'), ...files(path.join(ASSETS, 'keycaps')).map((name) => path.join(ASSETS, 'keycaps', name))]) {
    assert.equal(readFileSync(file).subarray(0, 4).toString('ascii'), 'glTF', path.basename(file));
  }
  const byId = new Map(textures.items.map((item) => [item.id, item]));
  for (const key of placement.keys) {
    const file = path.join(ASSETS, 'textures', `${key.id}.png`);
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
