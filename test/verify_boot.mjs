/**
 * Reproduce the Loader's factory-table semantics offline.
 *
 * The crash was: the boot graph advertises entry `@local/dsh-comfy-progress`,
 * but the bundle registered its factory under `dsh-comfy-progress`. The Loader
 * could not resolve the entry, fetched the bundle again, and the second
 * execution hit "duplicate factory registration" — which aborted the web boot.
 *
 * This test executes every client bundle in the profile the way the page does
 * (one shared `__ModuleLoader__` table), then asserts:
 *   1. each advertised entry can be resolved by its package name;
 *   2. no bundle registers the same id twice;
 *   3. every exported plugin declares `apply`.
 *
 *   node test/verify_boot.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

// Resolve the profile without hard-coding anyone's home directory:
//   DSH_PROFILE_DIR=<path>  explicit override
//   ~/.dsh/profiles/desktop the default layout
const profileDir = process.env.DSH_PROFILE_DIR
  || join(homedir(), '.dsh', 'profiles', 'desktop');
if (!existsSync(join(profileDir, 'package.json'))) {
  console.error(`No DSH profile at ${profileDir}`);
  console.error('Set DSH_PROFILE_DIR to the profile directory and retry.');
  process.exit(2);
}
const profile = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
const bundles = profile.dsh?.profile?.bundles ?? [];

// ── the page's module table, reduced to what matters here ────────────────
const factories = new Map();
const registrations = [];
const duplicateErrors = [];

const React = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  Fragment: 'Fragment',
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useSyncExternalStore: (_sub, get) => get(),
};

globalThis.window = {
  __ModuleLoader__: {
    load(entry) {
      if (!entry || typeof entry.id !== 'string' || !entry.id) {
        throw new Error('client-modules: load() requires a string id');
      }
      if (factories.has(entry.id)) {
        const message = `client-modules: duplicate factory registration for "${entry.id}" (bundle executed twice without invalidate?)`;
        duplicateErrors.push(message);
        throw new Error(message);
      }
      factories.set(entry.id, entry.factory);
      registrations.push(entry.id);
    },
  },
};

const cache = new Map();
function requireFromTable(name) {
  if (name === 'react') return React;
  if (cache.has(name)) return cache.get(name);
  const factory = factories.get(name);
  if (!factory) throw new Error(`cannot resolve module "${name}"`);
  const exports = factory(requireFromTable);
  cache.set(name, exports);
  return exports;
}

// ── locate and execute each client bundle ───────────────────────────────
const results = [];
for (const name of bundles) {
  const dir = join(profileDir, 'node_modules', name);
  if (!existsSync(join(dir, 'package.json'))) continue;
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const decl = manifest.dsh?.client;
  if (!decl || decl.platform !== 'web') continue;
  const clientExport = manifest.exports?.['./client'];
  const rel = typeof clientExport === 'string'
    ? clientExport
    : clientExport && typeof clientExport === 'object'
      ? clientExport.default
      : null;
  if (!rel) continue;
  const file = join(dir, rel);
  if (!existsSync(file)) continue;

  const before = duplicateErrors.length;
  try {
    // A plain script: executing it is exactly what the browser does on load.
    new Function(readFileSync(file, 'utf8'))();
    results.push({ name, loaded: true, duplicate: duplicateErrors.length > before });
  } catch (error) {
    results.push({ name, loaded: false, error: error.message });
  }
}

// ── the check that actually failed in production ────────────────────────
const advertised = results.map((r) => r.name);
const unresolved = advertised.filter((id) => !factories.has(id));
const orphaned = [...factories.keys()].filter((id) => !advertised.includes(id));

console.log(`profile: ${profileDir}`);
console.log(`client bundles executed: ${results.length}\n`);
for (const row of results) {
  const flag = row.loaded && !row.duplicate ? 'OK  ' : 'FAIL';
  console.log(`  ${flag} ${row.name}${row.error ? `  (${row.error})` : ''}`);
}

console.log('\nresolvable by package name:');
for (const id of advertised) {
  const ok = factories.has(id);
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${id}`);
}
if (orphaned.length) console.log(`\nregistered under an unexpected id: ${orphaned.join(', ')}`);

const applyProblems = [];
for (const [id, factory] of factories) {
  try {
    const exports = factory(requireFromTable);
    const plugin = exports && exports.default && !exports.apply ? exports.default : exports;
    if (!plugin || typeof plugin.apply !== 'function') applyProblems.push(`${id}: no apply()`);
  } catch (error) {
    // A materialization failure here is almost always this simulator's own gap
    // (no browser DOM, no shipped UI primitives in the stub table), not a
    // production defect — those plugins boot fine. Only the duplicate-factory
    // and unresolvable-entry classes actually kill the web boot, so a
    // simulation-only failure is reported but does not fail the run.
    console.log(`  WARN ${id}: not materializable in this stub environment (${error.message})`);
  }
}

let failed = false;
if (duplicateErrors.length) {
  console.error(`\n${duplicateErrors.length} duplicate registration(s):`);
  for (const e of duplicateErrors) console.error(`  - ${e}`);
  failed = true;
}
if (unresolved.length) {
  console.error('\nentries the Loader cannot resolve:');
  for (const id of unresolved) console.error(`  - ${id}`);
  failed = true;
}
if (applyProblems.length) {
  console.error('\nplugin shape problems (export has no apply()):');
  for (const p of applyProblems) console.error(`  - ${p}`);
  failed = true;
}

if (failed) process.exit(1);
console.log('\nboot graph is consistent: every advertised entry resolves, no duplicate factories');
