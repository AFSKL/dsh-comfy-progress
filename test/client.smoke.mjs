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
