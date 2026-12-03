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

// --- the queue panel and the task dialog -------------------------------------
//
// The same rule applies to everything added with them. `--cfp-accent` is set
// inline on the chip, and a nested var() or a colour function anywhere in the
// chain can void a whole declaration — which is how the bar once painted black.
// These rules are new, so they get their own guard rather than relying on the
// ones above, which only look at the bar's own rules.

/** The CSS block for the queue panel and dialog, comments excluded. */
const QUEUE_CSS = (() => {
  const start = CSS.indexOf('.cfp-divider{');
  assert.ok(start > 0, 'the queue CSS block exists');
  return CSS.slice(start);
})();

test('the new panel and dialog rules carry no color-mix()', () => {
  assert.ok(!/color-mix\(/.test(QUEUE_CSS), 'no colour function in the panel/dialog rules');
});

test('every accent reference in the new rules has a literal fallback', () => {
  const bare = [...QUEUE_CSS.matchAll(/var\(--cfp-accent(?![,\s])\)/g)];
  assert.equal(bare.length, 0, `${bare.length} var(--cfp-accent) without a fallback`);
  const all = [...QUEUE_CSS.matchAll(/var\(--cfp-accent,\s*([^)]+)\)/g)].map((m) => m[1].trim());
  assert.ok(all.length > 0, 'expected accent usages in the new rules');
  for (const fb of all) {
    assert.ok(/^#[0-9a-fA-F]{3,8}$/.test(fb), `fallback "${fb}" must be a hex colour`);
  }
});

test('the divider is a 1px rule with margins on both sides', () => {
  // The separator between the toggle and the pin. It is its own element rather
  // than a border so it keeps equal air on both sides; a border would sit flush
  // against the button and read as part of it.
  const block = QUEUE_CSS.slice(0, QUEUE_CSS.indexOf('}') + 1);
  assert.ok(/\.cfp-divider\{/.test(block), 'divider rule exists');
  assert.ok(/width:1px/.test(block), 'divider is 1px wide');
  assert.ok(/height:12px/.test(block), 'divider is 12px tall');
  assert.ok(/margin:0 4px/.test(block), 'divider has the same margin on both sides');
});

test('the toggle and the pin share their geometry', () => {
  const toggle = CSS.slice(CSS.indexOf('.cfp-toggle{'), CSS.indexOf('.cfp-toggle{') + 400);
  const pin = CSS.slice(CSS.indexOf('.cfp-pin{'), CSS.indexOf('.cfp-pin{') + 400);
  for (const prop of ['width:16px', 'height:16px', 'border-radius:4px', 'background:transparent']) {
    assert.ok(toggle.includes(prop), `toggle has ${prop}`);
    assert.ok(pin.includes(prop), `pin has ${prop}`);
  }
});

test('the dialog and panel are fixed layers above the chip', () => {
  // Both are siblings of the chip, not children: the chip is a 24px pill and a
  // nested popover would be clipped by it.
  const panel = CSS.slice(CSS.indexOf('.cfp-panel{'), CSS.indexOf('.cfp-panel{') + 400);
  const mask = CSS.slice(CSS.indexOf('.cfp-mask{'), CSS.indexOf('.cfp-mask{') + 400);
  assert.ok(/position:fixed/.test(panel), 'panel is fixed');
  assert.ok(/position:fixed/.test(mask), 'dialog mask is fixed');
  const zIndexOf = (block) => Number((/z-index:(\d+)/.exec(block) || [])[1]);
  const chipZ = Number((/z-index:(\d+)/.exec(SRC.slice(SRC.indexOf('.cfp-root{'), SRC.indexOf('.cfp-root{') + 900)) || [])[1]);
  assert.ok(zIndexOf(panel) > chipZ, `panel z ${zIndexOf(panel)} must clear the chip z ${chipZ}`);
  assert.ok(zIndexOf(mask) > zIndexOf(panel), 'the dialog must cover the panel');
});

test('the dialog can render prompt text without collapsing newlines', () => {
  const prompt = CSS.slice(CSS.indexOf('.cfp-prompt{'), CSS.indexOf('.cfp-prompt{') + 500);
  assert.ok(/white-space:pre-wrap/.test(prompt), 'prompts keep their line breaks');
  assert.ok(/word-break:break-word/.test(prompt), 'a long token must not overflow');
  // One enormous prompt must not push the images out of reach.
  assert.ok(/max-height:/.test(prompt), 'the prompt block is height-capped');
});
