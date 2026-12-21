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

test('the panel content is border-box, matching the design draft', () => {
  // The draft sets `*{box-sizing:border-box}` globally. This stylesheet is
  // injected into a live app and must not ship a universal selector, so the two
  // surfaces scope it themselves. Without it every `padding` is added on top of
  // the declared size: a row with min-height:30px and padding 6px became 42px,
  // which made the panel read as wider than the draft even though both are
  // 340px — the extra height changed its proportions.
  assert.ok(
    /\.cfp-panel\{[^}]*box-sizing:border-box/.test(CSS),
    'the panel is border-box',
  );
  assert.ok(
    /\.cfp-panel \*,[^{]*\{box-sizing:border-box\}/.test(CSS),
    'the panel scopes border-box to its descendants',
  );
  assert.ok(
    /\.cfp-mask \*,[^{]*\{box-sizing:border-box\}/.test(CSS),
    'the dialog scopes border-box to its descendants',
  );
  // A bare universal selector would re-layout all of DSH.
  assert.ok(
    !/(^|[},])\s*\*\s*\{[^}]*box-sizing/.test(CSS),
    'never ship a universal box-sizing rule into the host app',
  );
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
  // Read the z-index out of the `z-index:...;` declaration itself rather than
  // out of a fixed-size window after the selector: the window silently returns
  // NaN as soon as a comment above the declaration grows, which is a test
  // failure for a harmless edit.
  const chipZ = Number((/z-index:(\d+)/.exec(SRC.slice(SRC.indexOf('.cfp-root{'))) || [])[1]);
  assert.ok(zIndexOf(panel) > chipZ, `panel z ${zIndexOf(panel)} must clear the chip z ${chipZ}`);
  assert.ok(zIndexOf(mask) > zIndexOf(panel), 'the dialog must cover the panel');
});

test('the dialog can render prompt text without collapsing newlines', () => {
  const prompt = CSS.slice(CSS.indexOf('.cfp-prompt{'), CSS.indexOf('.cfp-prompt{') + 600);
  assert.ok(/white-space:pre-wrap/.test(prompt), 'prompts keep their line breaks');
  assert.ok(/word-break:break-word/.test(prompt), 'a long token must not overflow');
  // One enormous prompt must not push everything else out of reach.
  assert.ok(/max-height:/.test(prompt), 'the prompt block is height-capped');
  assert.ok(/overflow-y:auto/.test(prompt), 'an overlong prompt scrolls inside its box');
});

// --- image layout ------------------------------------------------------------
//
// The images carry the answer once a job succeeds, so they lead the dialog and
// their cells follow each image's own aspect ratio. Both properties are easy to
// undo by accident — a stray `aspect-ratio` letterboxes every non-matching
// image, and `object-fit: cover` crops it — so they are asserted here.

const IMAGE_CSS = (() => {
  const start = CSS.indexOf('.cfp-grid{');
  assert.ok(start > 0, 'the image CSS block exists');
  return CSS.slice(start, CSS.indexOf('.cfp-noImages{'));
})();

test('image cells take their shape from the image, not a fixed ratio', () => {
  // A hard-coded aspect-ratio is what forces letterboxing: a 16:9 render inside
  // a 2:3 cell can only be cropped (cover) or padded (contain), never right.
  assert.ok(!/aspect-ratio/.test(IMAGE_CSS), 'no cell may pin an aspect ratio');
  assert.ok(
    /\.cfp-thumb img\{[^}]*width:100%[^}]*height:auto/.test(IMAGE_CSS),
    'the image sizes itself by width and lets height follow',
  );
  // `cover` would crop a mismatched image instead of showing all of it.
  assert.ok(
    !/\.cfp-thumb img\{[^}]*object-fit:cover/.test(IMAGE_CSS),
    'a thumbnail must not crop its image',
  );
});

test('a mixed-ratio row is top-aligned rather than stretched', () => {
  const grid = CSS.slice(CSS.indexOf('.cfp-grid{'), CSS.indexOf('.cfp-grid{') + 300);
  assert.ok(/align-items:start/.test(grid), 'short cells stay top-aligned');
});

test('a single image gets its own full-width element', () => {
  // A one-column grid would cap one image at a third of the card; single results
  // are the common case, so they are rendered outside the grid.
  assert.ok(/\.cfp-imgSingle\{/.test(CSS), 'the single-image rule exists');
  const single = CSS.slice(CSS.indexOf('.cfp-imgSingle{'), CSS.indexOf('.cfp-imgSingle{') + 400);
  assert.ok(/width:100%/.test(single), 'a single image spans the card');
  assert.ok(/max-height:/.test(single), 'a very tall single image is bounded');
  assert.ok(/height:auto/.test(single), 'its height follows its aspect ratio');
});

test('the grid switches column count instead of always using three', () => {
  assert.ok(/data-cols="2"/.test(IMAGE_CSS) || /data-cols=\\"2\\"/.test(SRC), 'two images use two columns');
  assert.ok(/data-cols="3"/.test(IMAGE_CSS) || /data-cols=\\"3\\"/.test(SRC), 'three or more use three');
  // Two images in a three-column grid leaves a third of the row empty.
  assert.ok(
    !/\.cfp-grid\{[^}]*grid-template-columns:repeat\(3/.test(IMAGE_CSS),
    'the base grid rule must not hard-code three columns',
  );
});

test('images are rendered before the prompts', () => {
  // Once a job has succeeded the image is the answer; the prompts are reference.
  // Queued and failed jobs have no images, so prompts lead by default there.
  const body = SRC.slice(SRC.indexOf("key: 'images'"), SRC.indexOf("key: 'positive'"));
  assert.ok(body.length > 0, 'the image section is emitted before the prompt section');
  assert.ok(!/is rendered after/.test(body));
});

test('the seed sits between the image and the prompt', () => {
  // The seed belongs with "what produced this", so it goes directly under the
  // image rather than after both prompts.
  const imageAt = SRC.indexOf("key: 'images'");
  const seedAt = SRC.indexOf("key: 'seed'");
  const positiveAt = SRC.indexOf("key: 'positive'");
  assert.ok(imageAt > 0 && seedAt > 0 && positiveAt > 0, 'all three sections exist');
  assert.ok(seedAt > imageAt, 'the seed follows the image');
  assert.ok(seedAt < positiveAt, 'and precedes the positive prompt');
});

test('the seed row is a distinct, readable surface', () => {
  const row = CSS.slice(CSS.indexOf('.cfp-seedRow{'), CSS.indexOf('.cfp-seedRow{') + 500);
  assert.ok(/display:flex/.test(row), 'label and value sit on one line');
  // The box hugs the number instead of spanning the card: a full-width grey bar
  // for five digits reads like a form field and pulls focus off the image.
  assert.ok(/width:fit-content/.test(row), 'the row is only as wide as its contents');
  assert.ok(/max-width:100%/.test(row), 'but never overflows the dialog');

  const value = CSS.slice(CSS.indexOf('.cfp-seedValue{'), CSS.indexOf('.cfp-seedValue{') + 400);
  // Same face as the prompt boxes: the seed belongs to the same block of text,
  // and a code font made the row look like a different kind of field.
  assert.ok(/font-family:inherit/.test(value), 'the value inherits the dialog font');
  assert.ok(!/mono/.test(value), 'not a monospace face');
  assert.ok(/tabular-nums/.test(value), 'digits still align between two seeds');
  assert.ok(/user-select:all/.test(value), 'one click selects the whole seed');

  // The button stays inside the box, beside the number.
  const copy = CSS.slice(CSS.indexOf('.cfp-seedCopy{'), CSS.indexOf('.cfp-seedCopy{') + 400);
  assert.ok(
    !/margin-left:auto/.test(copy),
    'auto margin collapses in a fit-content row; the button would lose its gap',
  );
});

// --- surface tokens ----------------------------------------------------------
//
// This DSH build defines the two layer tokens and the overlay token with values
// that are easy to mix up, so the rule is written down here. Verified by reading
// the stylesheet out of app.asar, not guessed:
//
//   --dsw-alias-bg-layer-1           #fff      / bluish-875   (raised)
//   --dsw-alias-bg-layer-2           #fff      / bluish-850   (same in light!)
//   --dsw-alias-bg-overlay           #e9ecf2   / bluish-700   (popover grey)
//   --dsw-alias-bg-skeleton          black 4%  / white 8%     (translucent wash)
//   --dsw-alias-button-floating-hover #f1f3f5  / bluish-800   (hover tint)
//
// The first cut used bg-overlay for the panel background and bg-layer-2 for the
// row hover. That inverts them: the panel painted grey and rows turned white on
// hover. And because layer-2 equals layer-1 in light mode, that hover was
// invisible against a white panel — it only appeared to work because the panel
// behind it was the wrong colour.
//
// Then bg-overlay proved too dark for the recessed fills: #e9ecf2 against a
// white card is a popover, not the faint wash a code block carries. bg-skeleton
// is that wash, and being translucent it composites correctly in both themes.

/** Every `background:` or `background-color:` declaration and its selectors. */
function surfaceDeclarations(source) {
  const out = [];
  const re = /\.(cfp-[\w-]+)(?:\[[^\]]*\])?(?::hover)?\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    const body = m[2];
    const bg = /background(?:-color)?:\s*(var\(--dsw-alias-[\w-]+[^)]*\))/.exec(body);
    if (bg) out.push({ selector: `.${m[1]}`, token: bg[1] });
  }
  return out;
}

test('the panel and the dialog are raised surfaces, not recessed ones', () => {
  const panel = CSS.slice(CSS.indexOf('.cfp-panel{'), CSS.indexOf('.cfp-panel{') + 400);
  const modal = CSS.slice(CSS.indexOf('.cfp-modal{'), CSS.indexOf('.cfp-modal{') + 400);
  for (const [name, block] of [['panel', panel], ['dialog', modal]]) {
    assert.ok(
      /background:var\(--dsw-alias-bg-layer-1\)/.test(block),
      `the ${name} must use the raised layer-1 surface`,
    );
    // Both of these are wrong for a floating surface, in opposite directions:
    // bg-overlay is a mid grey, bg-layer-2 is indistinguishable from layer-1.
    assert.ok(
      !/background:var\(--dsw-alias-bg-overlay\)/.test(block),
      `the ${name} must not use bg-overlay: it is a popover grey in light mode`,
    );
    assert.ok(
      !/background:var\(--dsw-alias-bg-layer-2\)/.test(block),
      `the ${name} must not use bg-layer-2: it equals layer-1 in light mode`,
    );
  }
});

test('recessed fills use the faint wash, not the popover grey', () => {
  // The prompt boxes and the thumbnail beds sit *inside* a card. bg-overlay
  // (#e9ecf2) contrasted so hard against white that they read as separate
  // panels; bg-skeleton is a translucent 4%/8% wash that composites on
  // whatever it covers and therefore stays correct in both themes.
  for (const selector of ['.cfp-prompt{', '.cfp-thumb{', '.cfp-imgSingle{']) {
    const start = CSS.indexOf(selector);
    assert.ok(start > 0, `${selector} exists`);
    const block = CSS.slice(start, start + 400);
    assert.ok(
      /background:var\(--dsw-alias-bg-skeleton/.test(block),
      `${selector} must use the translucent skeleton wash`,
    );
    assert.ok(
      !/background:var\(--dsw-alias-bg-overlay/.test(block),
      `${selector} must not use the popover grey: it is too dark for a recessed fill`,
    );
  }
});

test('a recessed fill has a literal fallback for a theme without the token', () => {
  // Every var() here needs a value that parses on its own; a bare token that a
  // future theme omits would leave the box transparent instead of faintly grey.
  for (const selector of ['.cfp-prompt{', '.cfp-thumb{', '.cfp-imgSingle{', '.cfp-panelFoot{']) {
    const start = CSS.indexOf(selector);
    assert.ok(start > 0, `${selector} exists`);
    const block = CSS.slice(start, start + 400);
    const m = /background:var\(--dsw-alias-bg-skeleton,\s*([^)]+)\)/.exec(block);
    assert.ok(m, `${selector} uses bg-skeleton with a fallback`);
    assert.ok(
      /rgba?\(/.test(m[1]),
      `${selector} fallback "${m[1]}" must be a literal colour`,
    );
  }
});

test('row hover uses the hover tint, never a layer token', () => {
  // layer-2 is the same #fff as layer-1 in light mode, so hovering with it does
  // nothing; and against the old grey panel it read as "rows light up on hover".
  const row = CSS.slice(CSS.indexOf('.cfp-qrow:hover{'), CSS.indexOf('.cfp-qrow:hover{') + 200);
  assert.ok(
    /background:var\(--dsw-alias-button-floating-hover/.test(row),
    'the hovered row must use the dedicated hover tint',
  );
  assert.ok(!/background:var\(--dsw-alias-bg-layer-\d/.test(row), 'never a layer token');
  assert.ok(!/background:var\(--dsw-alias-bg-overlay/.test(row), 'never the recessed fill');
});

test('bg-layer-2 is not used as a "slightly different" surface', () => {
  // The trap: it looks like the natural "nested surface" token, but it resolves
  // to the same colour as layer-1 in light mode, so any contrast built on it
  // silently disappears for exactly the users running light themes.
  const uses = surfaceDeclarations(CSS).filter((d) => d.token.includes('bg-layer-2'));
  assert.deepEqual(
    uses.map((d) => d.selector),
    [],
    `bg-layer-2 resolves to the same colour as layer-1 in light mode: ${JSON.stringify(uses)}`,
  );
});
