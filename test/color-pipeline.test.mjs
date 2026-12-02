/**
 * Static assertions on the client bundle's colour pipeline.
 *
 * The black-bar bug survived three rounds because each fix was invisible in
 * tests: nothing checked that the value handed to CSS was actually a colour.
 * These assertions read client.js as text and fail if the fragile patterns come
 * back. They are deliberately about *shape*, not rendered pixels — a DOM-free
 * test cannot measure colour, but it can prove the dangerous constructs are
 * gone.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, '..', 'client.js'), 'utf8');

/** The concatenated CSS template literal, with comments excluded. */
function cssSource(src) {
  const start = src.indexOf('var CSS =');
  const end = src.indexOf('function useSnapshot');
  const block = src.slice(start, end);
  // Drop whole-line // comments: they explain the old shapes and would
  // otherwise be matched as if they were live CSS.
  return block
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
}

const CSS = cssSource(SRC);

test('the fill rule carries no color-mix() expression', () => {
  // One failed substitution inside that declaration voids `background` and
  // paints the bar black.
  const start = CSS.indexOf("'.cfp-fill{");
  assert.ok(start > 0, '.cfp-fill rule exists');
  const end = CSS.indexOf("'.cfp-fill::after", start);
  const block = CSS.slice(start, end > start ? end : start + 600);
  assert.ok(!/color-mix\(/.test(block), `.cfp-fill must not use color-mix: ${block}`);
});

test('the indeterminate rule carries no color-mix() expression', () => {
  const start = CSS.indexOf("'.cfp-indeterminate{");
  assert.ok(start > 0);
  // End at the rule's closing brace, not at the next quote: the CSS is built
  // from concatenated fragments, so a rule can span several string literals.
  const close = CSS.indexOf('}', start);
  const block = CSS.slice(start, close + 1);
  assert.ok(!/color-mix\(/.test(block), `.cfp-indeterminate must not use color-mix: ${block}`);
});

test('every var(--cfp-accent) has a literal fallback', () => {
  const bare = [...CSS.matchAll(/var\(--cfp-accent(?![,\s])\)/g)];
  assert.equal(bare.length, 0, `${bare.length} var(--cfp-accent) without a fallback`);
  const all = [...CSS.matchAll(/var\(--cfp-accent,\s*([^)]+)\)/g)].map((m) => m[1].trim());
  assert.ok(all.length > 0, 'expected accent usages');
  for (const fb of all) {
    assert.ok(
      /^#[0-9a-fA-F]{3,8}$/.test(fb),
      `fallback "${fb}" must be a literal hex colour, not another var()`,
    );
  }
});

test('the accent handed to CSS is resolved through cssVar(), not a var() string', () => {
  assert.ok(/function cssVar\(/.test(SRC), 'cssVar helper present');
  // The old shape assigned a var() string directly.
  assert.ok(
    !/var accent = [^;]*'var\(--dsw-alias-brand-primary\)'/s.test(SRC),
    'accent must not be assigned a bare var() string',
  );
  // Every theme lookup goes through the resolver.
  const themeRefs = [...SRC.matchAll(/cssVar\('(--dsw-alias-[a-z-]+)'/g)].map((m) => m[1]);
  assert.ok(themeRefs.length >= 4, `expected several resolved tokens, got ${themeRefs.length}`);
});

test('the fill and percentage are painted from the inline accent', () => {
  assert.ok(/background:\s*accent/.test(SRC), 'fill uses the inline accent');
  assert.ok(/cfp-percent',\s*style:\s*\{\s*color:\s*accent/.test(SRC), 'percent uses the inline accent');
});

// The stage pill was removed outright. Its "n/m" counter was never trustworthy:
// the bridge reports every executed node, and a MOSS graph grows during a run
// (loaders, encodes, guidance, decode, save), so the total climbed from 4 to 5
// mid-job. Elapsed time replaced it — it is the one figure that cannot be wrong.
test('no stage pill remains, and elapsed time is shown instead', () => {
  assert.ok(!/key:\s*'current'/.test(SRC), 'the stage pill is gone');
  assert.ok(!/extra > 0/.test(SRC), 'the multi-pill overflow counter is gone');
  assert.ok(!/cfp-pills/.test(SRC) || !/className: 'cfp-pills'/.test(SRC), 'no pills container is rendered');

  // Elapsed time is emitted for a live job and for a finished one.
  assert.ok(/meta\.totalElapsed/.test(SRC), 'live rows show total elapsed');
  assert.ok(/meta\.lastJob/.test(SRC), 'finished rows show the last duration');

  // And the duration string carries no stage count any more.
  assert.ok(
    !/'meta\.lastJob':\s*'[^']*\{stages\}/.test(SRC),
    'the last-run text must not mention a stage count',
  );
});

// DSH 0.2.2 turned the composer into a draggable, dockable container. A
// `position: fixed` element inside a transformed ancestor is positioned against
// that ancestor, so the chip rode along with the composer and could not be
// dragged to the top of the window. `shell.overlay` sits outside every column.
test('the chip lives in shell.overlay, never inside the composer dock', () => {
  assert.ok(/slots\.inject\('shell\.overlay'/.test(SRC), 'registers into shell.overlay');
  assert.ok(
    !/slots\.inject\('conversation\.input\.dock'/.test(SRC),
    'must not register into conversation.input.dock (a transformed ancestor)',
  );
  assert.ok(
    !/slots\.inject\('conversation\.composer\.dock'/.test(SRC),
    'must not register into conversation.composer.dock',
  );
});
