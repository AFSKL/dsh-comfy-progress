import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The bundle's source, for the structural assertions below. */
const SRC = readFileSync(join(HERE, '..', 'client.js'), 'utf8');

/**
 * Loads the browser bundle the way the Harness page does — by handing it a
 * `window.__ModuleLoader__` — then drives `apply()` with a fake client context.
 * This catches module-body mistakes and wrong slot registration without a
 * browser; it cannot prove anything about pixels.
 */

const loaded = [];

globalThis.window = {
  __ModuleLoader__: {
    load(entry) {
      loaded.push(entry);
    },
  },
};

const React = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children };
  },
  Fragment: 'Fragment',
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}];
  },
  useEffect() {},
  // The lightbox holds DOM nodes (its close button and the element to restore
  // focus to), so the stub has to provide a ref shape rather than undefined.
  useRef(initial) {
    return { current: initial === undefined ? null : initial };
  },
};

function fakeRequire(name) {
  if (name === 'react') return React;
  throw new Error(`unexpected require(${name})`);
}

// ESM modules evaluate once, so the bundle is imported here and every test
// reuses the same registration — exactly like the page's module table.
await import('../client.js');

function makeCtx() {
  const registrations = [];
  const dictionaries = [];
  const effects = [];
  const injectedSlots = [];
  const ctx = {
    // The run's `ctx` exposes optional services through `get()`; a missing one
    // must not throw here, or the whole slot registration is skipped.
    get(name) {
      if (name === 'locale') return this.locale;
      return undefined;
    },
    slots: {
      inject(slotName, callback) {
        injectedSlots.push(slotName);
        const dispose = callback();
        return () => {
          if (typeof dispose === 'function') dispose();
        };
      },
      register(options, component) {
        registrations.push({ options, component });
        return () => {};
      },
    },
    locale: {
      register(ns, dicts) {
        dictionaries.push({ ns, dicts });
        return () => {};
      },
      bind(ns) {
        return (key) => `${ns}.${key}`;
      },
    },
    effect(fn) {
      const cleanup = fn();
      effects.push(cleanup);
      return () => {
        if (typeof cleanup === 'function') cleanup();
      };
    },
  };
  return { ctx, registrations, dictionaries, effects, injectedSlots };
}

test('client bundle registers one factory under its package id', () => {
  assert.equal(loaded.length, 1, 'exactly one __ModuleLoader__.load call');
  // Regression: an id that differs from the package name makes the loader fetch
  // and execute this bundle a second time; the resulting "duplicate factory
  // registration" aborts the entire web boot.
  assert.equal(
    loaded[0].id,
    '@local/dsh-comfy-progress',
    'factory id must equal the package name',
  );
  assert.equal(typeof loaded[0].factory, 'function');
});

test('apply() registers the overlay chip with the expected id', () => {
  const exports = loaded[0].factory(fakeRequire);
  // `locale` must be declared: the restricted client context resolves only
  // declared services, so an undeclared read yields undefined, the dictionary
  // never registers, and every label renders as its raw key ("status.offline").
  assert.deepEqual(exports.inject, ['slots', 'locale']);
  assert.equal(typeof exports.apply, 'function');

  const { ctx, registrations, dictionaries, effects, injectedSlots } = makeCtx();
  exports.apply(ctx);

  assert.equal(dictionaries.length, 1, 'registers one dictionary namespace');
  assert.equal(dictionaries[0].ns, 'comfyProgress');
  assert.ok(dictionaries[0].dicts.zh['meta.title'], 'zh title present');
  assert.ok(dictionaries[0].dicts.en['meta.title'], 'en title present');

  // `shell.overlay`, not `conversation.input.dock`. DSH 0.2.2 made the composer a
  // draggable, dockable container; a `position: fixed` child of a transformed
  // ancestor is positioned against that ancestor, so the chip travelled with the
  // composer and could not be dragged to the top. The overlay layer is outside
  // every column and has no transformed ancestor.
  assert.deepEqual(
    injectedSlots,
    ['shell.overlay', 'settings.section'],
    'registers both the overlay chip and the Settings page',
  );

  assert.equal(registrations.length, 2, 'two slot registrations');

  const dock = registrations.find((r) => r.options.name === 'shell.overlay');
  assert.ok(dock, 'overlay chip registered');
  assert.equal(dock.options.id, 'comfy-progress');
  assert.equal(dock.options.order, 0);
  assert.equal(typeof dock.component, 'function');

  const section = registrations.find((r) => r.options.name === 'settings.section');
  assert.ok(section, 'Settings page registered');
  assert.equal(section.options.id, 'comfy-progress');
  assert.equal(section.options.locale, 'comfyProgress');
  assert.equal(typeof section.options.label, 'function', 'label is a thunk so it follows the locale');
  assert.equal(typeof section.component, 'function');

  assert.ok(effects.every((c) => typeof c === 'function'), 'every effect returns cleanup');
});

test('offline renders a human label, never the raw dictionary key', () => {
  const exports = loaded[0].factory(fakeRequire);
  const { ctx, registrations, dictionaries } = makeCtx();
  exports.apply(ctx);
  assert.equal(dictionaries.length, 1, 'dictionary registered, so t() resolves');

  // Render with an offline snapshot by stubbing the hook the row uses.
  const dicts = dictionaries[0].dicts;
  const t = (key) => (dicts.zh[key] !== undefined ? dicts.zh[key] : key);
  const offlineLabel = t('status.offline');
  assert.equal(offlineLabel, 'ComfyUI 未连接');
  assert.notEqual(offlineLabel, 'status.offline', 'raw key leaked into the UI');

  // Every status the row can show must resolve in both locales.
  for (const status of ['running', 'queued', 'idle', 'offline', 'finished', 'error', 'cancelled']) {
    const key = `status.${status}`;
    assert.notEqual(dicts.zh[key], key, `zh ${key} is the raw key`);
    assert.notEqual(dicts.en[key], key, `en ${key} is the raw key`);
  }
  assert.equal(typeof registrations[0].component, 'function');
});

test('the dictionary covers every key the row can ask for', () => {
  const exports = loaded[0].factory(fakeRequire);
  const registrations = [];
  // No `get()`: without the reflector the plugin must still register the row,
  // just falling back to raw keys for text.
  exports.apply({
    slots: {
      inject: (_n, cb) => { cb(); return () => {}; },
      register: (options, component) => { registrations.push({ options, component }); return () => {}; },
    },
    effect: (fn) => { const c = fn(); return () => { if (typeof c === 'function') c(); }; },
  });
  assert.equal(
    registrations.length,
    2,
    'both surfaces still register without a locale service (text falls back to raw keys)',
  );

  const { ctx, dictionaries } = makeCtx();
  const second = loaded[0].factory(fakeRequire);
  second.apply(ctx);
  const dicts = dictionaries[0].dicts;

  const required = [
    'meta.title', 'meta.description',
    'status.running', 'status.queued', 'status.idle', 'status.offline',
    'status.finished', 'status.error', 'status.cancelled',
    'stage.sampler', 'stage.vae', 'stage.vaeEncode', 'stage.upscale', 'stage.generic',
    'meta.step', 'meta.perStep', 'meta.remaining', 'meta.elapsed', 'meta.total',
    'meta.queue', 'meta.inferred', 'meta.lastJob', 'meta.noJob', 'meta.pending',
    'aria.label',
    // Settings page — every row label, hint and status line the page can render.
    'nav', 'settings.intro',
    'settings.group.display', 'settings.group.behaviour', 'settings.group.connection',
    'settings.hideWhenIdle', 'settings.hideWhenIdle.hint',
    'settings.barHeight', 'settings.barHeight.hint',
    'settings.showSheen', 'settings.showSheen.hint',
    'settings.accentColor', 'settings.accentColor.hint',
    'settings.dockInsetPx', 'settings.dockInsetPx.hint',
    'settings.showFinishedMs', 'settings.showFinishedMs.hint',
    'settings.historyCount', 'settings.historyCount.hint',
    'settings.imageCacheTasks', 'settings.imageCacheTasks.hint',
    'settings.baseUrl', 'settings.baseUrl.hint',
    'settings.saveOk', 'settings.saveFail', 'settings.reset', 'settings.resetOk',
    'settings.loading', 'settings.seconds',
    // Queue panel + task dialog. Every one of these is rendered as literal text,
    // so a missing key shows up in the UI as "queue.group.running".
    'queue.toggle',
    'queue.group.running', 'queue.group.pending', 'queue.group.finished',
    'queue.empty', 'queue.unavailable', 'queue.readonly', 'queue.view',
    'queue.pendingLabel', 'queue.runningMeta', 'queue.pendingIndex',
    'queue.elapsedMeta', 'queue.runIndex', 'queue.durationMeta',
    'task.title',
    'task.state.running', 'task.state.pending', 'task.state.finished',
    'task.state.failed', 'task.state.cancelled',
    'task.duration', 'task.positive', 'task.negative', 'task.images',
    'task.imagesOne', 'task.seed', 'task.seedCopy', 'task.noImages', 'task.noPrompt',
    'task.imageUnavailable',
    'task.copy', 'task.copied', 'task.copyFail', 'task.close', 'task.loading', 'task.loadFail',
    // Lightbox: the dialog label, the close tooltip, and the failure sentence.
    'task.lightbox', 'task.lightboxClose', 'task.lightboxFail', 'task.lightboxHint',
    'task.lightboxOpen', 'task.lightboxOpenOne',
    // Copy-original: label, hover hint, and the outcomes.
    'task.copyImage', 'task.copyImageHint', 'task.copyImageBusy',
    'task.copyImageOk', 'task.copyImageFail', 'task.copyImageNoSupport',
    // Offline the button renames itself rather than quietly copying less.
    'task.copyImageLossy', 'task.copyImageLossyHint', 'task.copyImageLossyOk',
    // A recorded job whose file is gone says so instead of "copy failed".
    'task.copyImageGone',
  ];
  for (const key of required) {
    assert.equal(typeof dicts.zh[key], 'string', `zh.${key}`);
    assert.equal(typeof dicts.en[key], 'string', `en.${key}`);
    // A key whose value still equals the key was never translated.
    assert.notEqual(dicts.zh[key], key, `zh.${key} is the raw key`);
    assert.notEqual(dicts.en[key], key, `en.${key} is the raw key`);
  }
  assert.deepEqual(Object.keys(dicts.zh).sort(), Object.keys(dicts.en).sort(), 'zh/en key parity');
});

/**
 * The dialog's state labels are built by concatenation —
 * `t('task.state.' + state)` — so a missing status would render the raw key at
 * runtime rather than fail a direct lookup here. Check the composed names.
 */
test('every task state composes to a translated label', () => {
  const { ctx, dictionaries } = makeCtx();
  loaded[0].factory(fakeRequire).apply(ctx);
  const dicts = dictionaries[0].dicts;

  // The five states the panel can hand to the dialog.
  for (const state of ['running', 'pending', 'finished', 'failed', 'cancelled']) {
    const key = `task.state.${state}`;
    assert.equal(typeof dicts.zh[key], 'string', `zh.${key}`);
    assert.equal(typeof dicts.en[key], 'string', `en.${key}`);
  }
});

/**
 * A finished row shows two distinct things: which run it was (`#3`) and how it
 * ended (`已完成` / `失败`). Dropping either one loses information — without the
 * number a batch is indistinguishable, and without the state word a failed run
 * looks exactly like a successful one in the list.
 */
test('finished rows carry both a run number and a state word', () => {
  const { ctx, dictionaries } = makeCtx();
  loaded[0].factory(fakeRequire).apply(ctx);
  const zh = dictionaries[0].dicts.zh;
  const en = dictionaries[0].dicts.en;

  // The number is `#N`, matching the pending rows' numbering style.
  assert.match(zh['queue.runIndex'], /#/, 'zh run number is written with #');
  assert.match(zh['queue.runIndex'], /\{n\}/, 'zh run number interpolates the counter');
  assert.match(en['queue.runIndex'], /#/, 'en run number is written with #');

  // And the state words are the same ones the dialog header uses, so the list
  // and the detail view cannot disagree about what "this row" means.
  for (const state of ['finished', 'failed', 'cancelled']) {
    assert.equal(
      typeof zh[`task.state.${state}`],
      'string',
      `zh task.state.${state} must exist for the finished row`,
    );
  }
  assert.notEqual(zh['task.state.finished'], zh['task.state.failed'], 'the two states read differently');
});

/**
 * The running row is the only live entry in the panel, so it must show the
 * job's own numbers. It used to repeat the group heading — "正在运行" under a
 * heading reading "正在运行" — which told the user nothing the section header had
 * not already said.
 */
test('the running row shows live progress, not the section heading again', () => {
  const zh = (() => {
    const { ctx, dictionaries } = makeCtx();
    loaded[0].factory(fakeRequire).apply(ctx);
    return dictionaries[0].dicts.zh;
  })();

  // A key exists for each of the two figures the row appends.
  assert.match(zh['queue.elapsedMeta'], /\{time\}/, 'elapsed template interpolates a duration');
  assert.ok(
    zh['queue.group.running'] !== zh['queue.elapsedMeta'],
    'the row must not fall back to the heading text as its only content',
  );

  // The panel passes the live figures down to the running row; the row reads
  // them. Both halves are asserted so neither can be dropped silently.
  assert.ok(/liveStage/.test(SRC), 'the panel accepts a live stage');
  assert.ok(/livePercent/.test(SRC), 'the panel accepts a live percent');
  assert.ok(/liveElapsed/.test(SRC), 'the panel accepts a live elapsed time');
});

/**
 * The image lightbox.
 *
 * Three facts, each of which was a deliberate decision and each of which a
 * future edit could silently undo:
 *
 *   1. It opens in the window, not inside the 520px dialog card, so it needs a
 *      stacking layer of its own above the dialog's 2147483002.
 *   2. Clicking an image opens the lightbox instead of `window.open`-ing a new
 *      browser tab, which on the desktop shell is a whole new window.
 *   3. It closes on Escape, on a backdrop press, and on its close button, and
 *      keeps its Escape from also reaching the dialog underneath.
 */
test('the image lightbox is its own layer above the dialog', () => {
  // Its own layer, above the dialog (2147483002) and the panel (2147483001).
  const z = /\.cfp-lightbox\{[^}]*z-index:(\d+)/.exec(SRC);
  assert.ok(z, '.cfp-lightbox declares a z-index');
  assert.ok(
    Number(z[1]) > 2147483002,
    `the lightbox (${z && z[1]}) must sit above the dialog (2147483002)`,
  );

  // Fixed to the viewport: `inset:0` on a fixed element is what makes it cover
  // the whole window rather than the dialog's box.
  assert.ok(/\.cfp-lightbox\{[^}]*position:fixed/.test(SRC), 'the lightbox is fixed to the viewport');
  assert.ok(/\.cfp-lightbox\{[^}]*inset:0/.test(SRC), 'the lightbox covers the viewport');

  // The original is scaled to fit, never cropped.
  assert.ok(/\.cfp-lightboxImg\{[^}]*object-fit:contain/.test(SRC), 'the image fits inside the viewport');
  assert.ok(/\.cfp-lightboxImg\{[^}]*max-width:100%/.test(SRC), 'the image is bounded by the viewport');
  assert.ok(/\.cfp-lightboxImg\{[^}]*max-height:100%/.test(SRC), 'the image is bounded by the viewport');
});

test('clicking an image opens the lightbox instead of a new tab', () => {
  // The old behaviour: hand the proxy URL to a new browser tab.
  assert.ok(
    !/window\.open\(API_IMAGE/.test(SRC),
    'the image cells must not window.open() the proxy URL any more',
  );

  // Opening is state, set from the click: one path for the grid, one for the
  // single-image layout.
  assert.ok(/setLightboxIndex\(index\)/.test(SRC), 'grid cells open the lightbox at their index');
  assert.ok(/setLightboxIndex\(0\)/.test(SRC), 'the single-image layout opens index 0');
  assert.ok(/setLightboxIndex\(null\)/.test(SRC), 'closing clears the index');

  // A thumbnail is a button that opens a viewer, so its accessible name has to
  // say so. A bare filename would leave a screen-reader user guessing.
  assert.ok(
    /'aria-label':\s*fill\(t\('task\.lightboxOpen'\),\s*\{\s*index:\s*i \+ 1,\s*count:\s*count\s*\}\)/.test(SRC),
    'grid cells carry a "view image i of n" accessible name',
  );
  assert.ok(
    /'aria-label':\s*t\('task\.lightboxOpenOne'\)/.test(SRC),
    'the single-image button carries a "view the original" accessible name',
  );
});

test('the lightbox closes on Escape, the image, backdrop and its close control', () => {
  // Escape is captured so it cannot reach the dialog's own Escape handler in
  // the same keypress, which would close the dialog behind the lightbox.
  // The `true` third argument to addEventListener is the whole point: the
  // dialog below listens in the bubble phase, so a captured listener sees the
  // key first and can stop it from reaching the dialog.
  //
  // The handler reads the latest `onClose` through a ref rather than closing
  // over the prop: the prop is an inline arrow at the call site, so closing
  // over it would tear down and re-add this listener on every parent render.
  const escapeHandler = /function onKeyDown\(event\) \{\s*if \(event\.key !== 'Escape'\) return;\s*event\.stopPropagation\(\);\s*if \(onCloseRef\.current\) onCloseRef\.current\(\);\s*\}/;
  assert.ok(escapeHandler.test(SRC), 'the lightbox handles Escape and stops it propagating');
  assert.ok(
    /document\.addEventListener\('keydown', onKeyDown, true\)/.test(SRC),
    'the Escape listener runs in the capture phase so the dialog does not also see it',
  );
  assert.ok(
    /document\.removeEventListener\('keydown', onKeyDown, true\)/.test(SRC),
    'the listener is removed on unmount',
  );

  // Backdrop press — target identity, not "any press inside the lightbox".
  assert.ok(
    /className: 'cfp-lightbox'[\s\S]{0,600}?event\.target === event\.currentTarget/.test(SRC),
    'only a press on the backdrop closes the lightbox',
  );

  // The close control must clear the desktop shell's own title bar: the window
  // controls (minimise / maximise / close) are drawn OVER the page in its
  // top-right corner, and a button at `top:16px` was almost entirely hidden
  // behind them. `TOP_SAFE_INSET` is 44 for the same reason elsewhere in this
  // file; the lightbox needs more because it also has to clear its own padding.
  const closeTop = /\.cfp-lightboxClose\{[^}]*top:(\d+)px/.exec(SRC);
  assert.ok(closeTop, '.cfp-lightboxClose declares an explicit top');
  assert.ok(
    Number(closeTop[1]) >= 44,
    `the close button (top:${closeTop && closeTop[1]}px) must clear the title bar band (44px)`,
  );
  // And the picture itself starts below that band, so the button never covers
  // the image it belongs to.
  const pad = /\.cfp-lightbox\{[^}]*padding:(\d+)px 24px/.exec(SRC);
  assert.ok(pad, 'the lightbox declares an asymmetric top padding');
  assert.ok(
    Number(pad[1]) >= 44,
    `the picture must start below the title bar band, got padding-top ${pad && pad[1]}px`,
  );
  assert.ok(Number(pad[1]) > Number(closeTop[1]), 'the close button sits above the picture, not on it');

  // Clicking the picture closes it. Explicitly requested: the image fills the
  // screen, so it is what a user aims at.
  assert.ok(
    /className: 'cfp-lightboxImg'[\s\S]{0,900}?onClick: function \(\) \{ onClose\(\); \}/.test(SRC),
    'clicking the image closes the lightbox',
  );

  // The close control exists and is labelled.
  assert.ok(/className: 'cfp-lightboxClose'/.test(SRC), 'the lightbox has a close control');
  assert.ok(/'aria-label': t\('task\.lightboxClose'\)/.test(SRC), 'the close control is labelled');

  // aria-modal on the lightbox itself, matching DSH's ImageLightbox.
  assert.ok(
    /className: 'cfp-lightbox'[\s\S]{0,600}?'aria-modal': 'true'/.test(SRC),
    'the lightbox is announced as a modal dialog',
  );
});

/**
 * "Copy the original image".
 *
 * The whole feature turns on one fact that is easy to get wrong: Chromium's
 * clipboard accepts `image/png` and nothing else, while this plugin's proxy
 * serves webp (that is what stops a 4K PNG being carried at full weight for a
 * thumbnail). Handing the fetched blob straight to `ClipboardItem` would be
 * rejected at runtime, on every single press, and no unit test would notice
 * unless it checks for the re-encode.
 */
test('copying an image re-encodes webp to png for the clipboard', () => {
  // The clipboard item is built with a png key.
  assert.ok(
    /new ClipboardItem\(\{ 'image\/png': canvasBlob \}\)/.test(SRC),
    'the clipboard item declares image/png',
  );

  // A non-png blob goes through a canvas before it reaches the clipboard.
  assert.ok(
    /if \(blob && blob\.type === 'image\/png'\) return writeAsPng\(blob\)/.test(SRC),
    'a png short-circuits without a re-encode',
  );
  assert.ok(/canvas\.toBlob\(function \(png\)/.test(SRC), 'the picture is repainted to png');
  assert.ok(/'image\/png'\)/.test(SRC), 'canvas.toBlob is asked for png');

  // A transparent picture pasted into a dark app is unreadable, so the canvas
  // is primed with white rather than left transparent.
  assert.ok(
    /ctx\.fillStyle = '#ffffff';[\s\S]{0,80}?ctx\.fillRect\(0, 0, canvas\.width, canvas\.height\)/.test(SRC),
    'the canvas is filled white so transparency does not paste as black',
  );

  // Clipboard support is probed, not assumed: both halves can be missing.
  assert.ok(/typeof navigator\.clipboard\.write !== 'function'/.test(SRC), 'clipboard.write is checked');
  assert.ok(/typeof ClipboardItem === 'undefined'/.test(SRC), 'ClipboardItem is checked');

  // The bytes come from the plugin's own proxy, so fetch is same-origin and no
  // canvas-tainting or CORS round-trip is involved.
  assert.ok(
    /fetch\(\s*API_IMAGE \+ '\?id=' \+ encodeURIComponent\(taskId\) \+ '&i=' \+ index/.test(SRC),
    'the copy path fetches through the plugin proxy',
  );
});

/**
 * Online means the original; offline means the cached re-encode, and the
 * button says which one it is offering.
 *
 * The distinction is the whole point: a 2880x1632 PNG is 6.5 MB and the same
 * picture as webp is 0.6 MB. Handing back the webp while the button still
 * reads "复制原图" would be a quiet lie about what the user just put on their
 * clipboard.
 */
test('copy asks for the original when online and says so when it cannot', () => {
  // Online: the request carries raw=1, which makes the Host skip the webp
  // re-encode entirely.
  assert.ok(/var raw = !!online;/.test(SRC), 'the copy path keys off the online flag');
  assert.ok(
    /\(raw \? '&raw=1' : ''\)/.test(SRC),
    'an online copy asks the proxy for the raw original',
  );

  // Offline: the label itself changes, rather than silently downgrading.
  assert.ok(/var idleLabel = online \? t\('task\.copyImage'\) : t\('task\.copyImageLossy'\)/.test(SRC),
    'the idle label depends on whether ComfyUI is reachable');
  assert.ok(/data-lossy': online \? 'false' : 'true'/.test(SRC), 'the button marks itself as lossy');

  // Both labels are real sentences in both languages.
  const zh = (() => {
    const { ctx, dictionaries } = makeCtx();
    loaded[0].factory(fakeRequire).apply(ctx);
    return dictionaries[0].dicts.zh;
  })();
  assert.notEqual(zh['task.copyImage'], zh['task.copyImageLossy'], 'the two labels differ');
  assert.ok(/ComfyUI/.test(zh['task.copyImageLossyHint']), 'the offline hint names ComfyUI as the cause');

  // A recorded task whose file is gone gets its own sentence, not "copy failed".
  assert.ok(/res\.status === 404/.test(SRC), 'a 404 is detected');
  assert.ok(/task\.copyImageGone/.test(SRC), 'the gone case has its own message');
  assert.equal(zh['task.copyImageGone'], '原图已被删除或移动', 'the gone message is the agreed wording');

  // The dialog takes the flag as a prop instead of polling again: the chip
  // already re-renders every 400 ms, and a second poll inside the dialog would
  // be a second stream of requests for one boolean.
  assert.ok(/var online = props\.online !== false;/.test(SRC), 'the dialog reads an online prop');
  assert.ok(/online: status !== 'offline'/.test(SRC), 'the chip passes its existing status down');
});

test('the copy confirmation reports the byte size that was actually copied', () => {
  // The size template exists in both dictionaries and is filled from the
  // response, not hard-coded.
  const { ctx, dictionaries } = makeCtx();
  loaded[0].factory(fakeRequire).apply(ctx);
  const zh = dictionaries[0].dicts.zh;
  const en = dictionaries[0].dicts.en;

  assert.match(zh['task.copyImageOk'], /\{size\}/, 'zh original confirmation interpolates a size');
  assert.match(zh['task.copyImageLossyOk'], /\{size\}/, 'zh lossy confirmation interpolates a size');
  assert.match(en['task.copyImageOk'], /\{size\}/, 'en original confirmation interpolates a size');

  // The size is read off the response blob, so it describes what was copied
  // rather than what was expected.
  assert.ok(/sourceBytes = blob\.size \|\| 0/.test(SRC), 'the size comes from the fetched blob');
  assert.ok(/formatBytes\(sourceBytes\)/.test(SRC), 'the size is formatted for display');

  // The formatter is defensive: a missing size must not print "NaN MB".
  assert.ok(/if \(!Number\.isFinite\(n\) \|\| n <= 0\) return ''/.test(SRC), 'the formatter handles a bad size');
  assert.ok(/function formatBytes\(bytes\)/.test(SRC), 'the formatter exists');
});

test('each image gets its own copy button and its own state', () => {
  // One control per picture, labelled and disabled while it works.
  assert.ok(/className: 'cfp-imgCopy'/.test(SRC), 'the copy control exists');
  assert.ok(/disabled: !!\(entry && entry\.state === 'busy'\)/.test(SRC), 'the control disables while copying');

  // State is keyed by index, not held once for the whole dialog: three
  // pictures means three independent buttons.
  assert.ok(/next\[index\] = \{ state: state, label: label \}/.test(SRC), 'copy state is per image index');

  // The button sits under the picture, beside it in the cell. The window is
  // wide because the cell wraps a button, its <img>, the error handler and the
  // comments explaining them before the control is appended.
  assert.ok(
    /className: 'cfp-cell'[\s\S]{0,3200}?copyControl\(i\)/.test(SRC),
    'the grid places a copy control in each cell',
  );
  assert.ok(
    /className: 'cfp-cell'[\s\S]{0,3200}?copyControl\(0\)/.test(SRC),
    'the single-image layout places a copy control too',
  );

  // Pressing it must not also open the lightbox behind it.
  assert.ok(
    /onClick: function \(event\) \{\s*event\.stopPropagation\(\);\s*onCopyImage\(index\);/.test(SRC),
    'the copy control stops the press from reaching the image',
  );
});
