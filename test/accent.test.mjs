/**
 * accentColor validation, tested against the REAL Host implementation.
 *
 * The reported bug: the bar rendered solid black with only the sheen showing
 * white. A black bar means `--cfp-accent` resolved to a literal black colour.
 * The Settings page feeds `<input type="color">`, whose `value` must be a valid
 * `#rrggbb`; handed `''` the browser normalises the control to #000000, which
 * then gets committed and saved.
 *
 * Rather than re-implement the rule here (where it can drift), this drives the
 * Host's own config route and asserts on what it stores.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DATA_ROOT = mkdtempSync(join(tmpdir(), 'cfp-accent-'));
process.env.runtime_HOME = DATA_ROOT;

const realFetch = globalThis.fetch;

function makeCtx() {
  const routes = new Map();
  return {
    routes,
    ctx: {
      webServer: {
        register(route) {
          routes.set(`${route.kind}:${route.path}`, route);
          return () => {};
        },
      },
      effect(fn) { fn(); return () => {}; },
    },
  };
}

async function withRoute(fn) {
  const { routes, ctx } = makeCtx();
  const mod = await import('../index.js');
  globalThis.fetch = async () => { throw new Error('offline in test'); };
  try {
    mod.apply(ctx, {});
    const route = routes.get('exact:/comfy-progress/api/config');
    assert.ok(route, 'config route registered');
    await fn(route);
  } finally {
    globalThis.fetch = realFetch;
    rmSync(DATA_ROOT, { recursive: true, force: true });
  }
}

/** Invoke the route handler directly; returns the parsed response body. */
function call(route, query) {
  return new Promise((resolve) => {
    const req = { method: 'GET', url: '/comfy-progress/api/config' + (query || '') };
    const res = {
      statusCode: 0,
      writeHead(code) { this.statusCode = code; },
      end(text) { resolve({ status: this.statusCode, body: JSON.parse(text) }); },
    };
    route.handler(req, res);
  });
}

const set = (patch) => '?set=' + encodeURIComponent(JSON.stringify(patch));

test('a valid #rrggbb is stored verbatim', async () => {
  await withRoute(async (route) => {
    let r = await call(route, set({ accentColor: '#2f6bff' }));
    assert.equal(r.body.effective.accentColor, '#2f6bff');

    r = await call(route, set({ accentColor: '#00FF00' }));
    assert.equal(r.body.effective.accentColor, '#00FF00');
  });
});

test('pure black is rejected — it can only arrive by accident', async () => {
  await withRoute(async (route) => {
    // #000000 is what <input type="color"> hands back after being given ''.
    // Accepting it is exactly what painted the bar black.
    let r = await call(route, set({ accentColor: '#000000' }));
    assert.equal(r.body.effective.accentColor, '', 'black must fall back to the theme');

    // Shorthand is not a valid 6-digit hex either.
    r = await call(route, set({ accentColor: '#000' }));
    assert.equal(r.body.effective.accentColor, '');
  });
});

test('garbage falls back to the theme instead of corrupting the CSS variable', async () => {
  await withRoute(async (route) => {
    for (const bad of ['', '   ', 'red', 'rgb(0,128,255)', 'notacolor', '#12345', 'null', '#GGGGGG']) {
      const r = await call(route, set({ accentColor: bad }));
      assert.equal(r.body.effective.accentColor, '', `"${bad}" must not reach CSS`);
    }
  });
});

test('a near-black colour is still allowed if the user really picks it', async () => {
  await withRoute(async (route) => {
    // Only exact #000000 is treated as an accident; #010101 is a deliberate
    // choice and is honoured.
    const r = await call(route, set({ accentColor: '#010101' }));
    assert.equal(r.body.effective.accentColor, '#010101');
  });
});

test('clearing the accent restores "follow the theme"', async () => {
  await withRoute(async (route) => {
    await call(route, set({ accentColor: '#2f6bff' }));
    const r = await call(route, set({ accentColor: '' }));
    assert.equal(r.body.effective.accentColor, '', 'empty means follow the theme');
  });
});
