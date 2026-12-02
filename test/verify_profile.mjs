/**
 * Boot-graph linter for this DSH profile.
 *
 * The 2026-11-26 crash was: a client bundle called
 * `window.__ModuleLoader__.load({ id: '<something>' })` whose id did not equal
 * its package name. The Loader resolves a boot-graph entry by package name, so
 * it could not find that factory, fetched and executed the bundle a second time,
 * and the resulting "duplicate factory registration" aborted the whole web boot
 * ("web boot: 1 entry did not activate").
 *
 * Run this after adding or editing any client plugin:
 *
 *   node test/verify_profile.mjs
 *
 * Exit code 0 = every client bundle registers under its package name.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

// Resolve the profile without hard-coding anyone's home directory:
//   DSH_PROFILE_DIR=<path>  explicit override
//   ~/.dsh/profiles/desktop the default layout
const profileDir = process.env.DSH_PROFILE_DIR
  || join(homedir(), '.dsh', 'profiles', 'desktop');
const pkgPath = join(profileDir, 'package.json');

if (!existsSync(pkgPath)) {
  console.error(`profile package.json not found: ${pkgPath}`);
  console.error('Set DSH_PROFILE_DIR to the profile directory and retry.');
  process.exit(2);
}

const profile = JSON.parse(readFileSync(pkgPath, 'utf8'));
const bundles = profile.dsh?.profile?.bundles ?? [];
console.log(`profile: ${profileDir}`);
console.log(`bundles: ${bundles.length}`);

/** Resolve a package directory the way Node would from the profile. */
function packageDir(name) {
  const direct = join(profileDir, 'node_modules', name);
  if (existsSync(join(direct, 'package.json'))) return direct;
  return null;
}

/** Pull the `id:` of the single `__ModuleLoader__.load({...})` call. */
function factoryId(source) {
  const callAt = source.indexOf('__ModuleLoader__.load(');
  if (callAt < 0) return { found: false };
  const window = source.slice(callAt, callAt + 800);
  const m = /\bid\s*:\s*(['"])([^'"]+)\1/.exec(window);
  return m ? { found: true, id: m[2] } : { found: true, id: null };
}

const problems = [];
const checked = [];

for (const name of bundles) {
  const dir = packageDir(name);
  if (!dir) continue;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  } catch (error) {
    problems.push(`${name}: unusable package.json (${error.message})`);
    continue;
  }
  const decl = manifest.dsh?.client;
  if (!decl) continue;
  if (decl.platform !== 'web') {
    problems.push(`${name}: dsh.client.platform is ${JSON.stringify(decl.platform)}, expected "web"`);
    continue;
  }
  const clientExport = manifest.exports?.['./client'];
  const rel = typeof clientExport === 'string'
    ? clientExport
    : clientExport && typeof clientExport === 'object'
      ? clientExport.default
      : null;
  if (!rel) {
    problems.push(`${name}: dsh.client declared but exports["./client"] is missing`);
    continue;
  }
  const clientFile = join(dir, rel);
  if (!existsSync(clientFile)) {
    problems.push(`${name}: client bundle missing at ${clientFile}`);
    continue;
  }
  const source = readFileSync(clientFile, 'utf8');
  const { found, id } = factoryId(source);
  if (!found) {
    problems.push(`${name}: no __ModuleLoader__.load() call in ${rel}`);
    continue;
  }
  if (!id) {
    problems.push(`${name}: __ModuleLoader__.load() has no literal id`);
    continue;
  }
  const ok = id === name;
  checked.push({ name, id, ok });
  if (!ok) {
    problems.push(
      `${name}: factory id is "${id}" but the package name is "${name}" — ` +
        'the Loader will execute the bundle twice and abort the web boot',
    );
  }
}

console.log('\nclient bundles:');
if (!checked.length) console.log('  (none)');
for (const row of checked) {
  console.log(`  ${row.ok ? 'OK  ' : 'FAIL'} ${row.name}  ->  ${row.id}`);
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

console.log('\nall client factory ids match their package names');
