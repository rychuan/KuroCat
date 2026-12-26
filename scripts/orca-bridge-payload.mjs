/**
 * The one definition of "the bridge plugin's payload tree" and of the hash that identifies it.
 *
 * Three scripts need to answer "which bytes are the plugin, and what is their fingerprint":
 *
 *   - `scripts/test-orca-bridge-install.mjs` — the repo-side lock (and now `VERSION.lock`),
 *   - `scripts/verify-installed-bridge.mjs` — the installed copy vs the checkout,
 *   - `scripts/orca-bridge-stamp.mjs` — the tool that writes `VERSION.lock`.
 *
 * They used to spell the recipe out inline, one copy per script. A hash recipe that drifts between
 * its own readers does not fail loudly: it fails as "everything is red" or (worse) as "two different
 * trees hash the same", and the two copies then disagree about a tree neither of them changed. So
 * the recipe lives here once and is imported, exactly the way `src-tauri/src/local/orca_bridge_install.rs` is the one
 * Rust-side definition (and `test-orca-bridge-install.mjs` locks the Rust copy against this one).
 *
 * The recipe, unchanged from the install stamp:
 *
 *     sha256( orca-plugin.json + NUL + src/<name>.ts + NUL + … )
 *
 * — the manifest first, then every `src/*.ts` by file name, tests excluded, one NUL byte between
 * files (no source file contains one, so two different file sets cannot hash the same).
 *
 * Deliberately free of any path assumption beyond the repo root, so `verify-installed-bridge.mjs`
 * can hash an installed folder with the very same function it hashes the checkout with.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repo root, derived from this file's own location (`scripts/` is one level down). */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Where the plugin lives inside the repo, and where the app installs it (same relative layout). */
export const PLUGIN = 'orca-plugin/kurocat-bridge';

/** The stamp the app writes next to an installed copy. Read by `verify-installed-bridge.mjs`. */
export const STAMP_NAME = '.install-stamp';

/** The repo-side lock: the same two fields, written by `orca-bridge-stamp.mjs --write-lock`. */
export const LOCK_NAME = 'VERSION.lock';

export const VERSION_PREFIX = 'version=';
export const SHA_PREFIX = 'sha256=';

/** The plugin's source folder in the checkout. */
export const pluginDir = () => path.join(ROOT, PLUGIN);

/** The repo-side version lock. */
export const lockPath = () => path.join(pluginDir(), LOCK_NAME);

/** The runtime file set of one plugin folder: manifest first, then `src/*.ts` (tests excluded). */
export function runtimeNames(dir = pluginDir()) {
  const names = ['orca-plugin.json'];
  const srcDir = path.join(dir, 'src');
  if (!fs.existsSync(srcDir)) return names;
  const sources = fs
    .readdirSync(srcDir)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .sort()
    .map((name) => `src/${name}`);
  return [...names, ...sources];
}

/** `[{ rel, bytes }]` in hash order — this doubles as the file list a comparison walks. */
export function payloadsOf(dir = pluginDir()) {
  return runtimeNames(dir).map((rel) => ({ rel, bytes: fs.readFileSync(path.join(dir, rel)) }));
}

/** The tree hash: NUL-joined payload bytes, in `payloadsOf` order. */
export function treeHash(payloads) {
  const hash = createHash('sha256');
  payloads.forEach((payload, index) => {
    if (index > 0) hash.update(Buffer.from([0]));
    hash.update(payload.bytes);
  });
  return hash.digest('hex');
}

/** The manifest's `version`, which is what the app stamps and what Orca reports. */
export function pluginVersion(dir = pluginDir()) {
  const text = fs.readFileSync(path.join(dir, 'orca-plugin.json'), 'utf8');
  const version = JSON.parse(text).version;
  if (typeof version !== 'string' || version.trim() === '') {
    throw new Error(`${path.join(dir, 'orca-plugin.json')} has no \`version\``);
  }
  return version.trim();
}

/** `{ version, sha256 }` from a stamp or a lock, or `{ error }` when a field is unreadable. */
export function parseFields(text) {
  const fields = {};
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('#') || !line.includes('=')) continue;
    const at = line.indexOf('=');
    fields[line.slice(0, at)] = line.slice(at + 1).trim();
  }
  if (!fields.version) return { error: `no \`${VERSION_PREFIX}\` line` };
  if (!fields.sha256) return { error: `no \`${SHA_PREFIX}\` line` };
  return { version: fields.version, sha256: fields.sha256 };
}

/** Value order per field for the "0.2.4 is newer than 0.2.3" comparison. */
export function compareVersions(a, b) {
  const parts = (value) => String(value).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

/** The current checkout's identity, as every lock in this repo states it. */
export function currentIdentity(dir = pluginDir()) {
  return { version: pluginVersion(dir), sha256: treeHash(payloadsOf(dir)) };
}

/** A lock/stamp body: the two fields, with a header that says which file wrote it. */
export function renderLock({ version, sha256 }) {
  return [
    '# KuroCat Orca bridge version lock — written by `node scripts/orca-bridge-stamp.mjs --write-lock`.',
    '# Keeps the plugin version and the plugin bytes from drifting apart: `node scripts/test-orca-bridge-install.mjs`',
    '# fails when either field disagrees with the checkout. Do not hand-edit — the tool refuses a content',
    '# change that keeps the old version, which is the mistake this file exists to catch.',
    `# sha256 is the install stamp's own tree hash: manifest first, then src/*.ts by file name, one NUL byte between files.`,
    `${VERSION_PREFIX}${version}`,
    `${SHA_PREFIX}${sha256}`,
    '',
  ].join('\n');
}
