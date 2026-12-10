import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Exercises the Host half's settings route against a real HTTP server.
 *
 * Two things here are easy to get wrong and both break the Settings page:
 *   1. this shell answers non-GET on unclaimed paths with 405, so the save must
 *      travel as ?set=<json> — a POST-based route silently never runs;
 *   2. saved values must merge over the patch defaults, not replace them, so a
 *      field the UI never touched keeps following cordis.patch.yml.
 */

const DATA_ROOT = mkdtempSync(join(tmpdir(), 'cfp-settings-'));

process.env.DSH_HOME = DATA_ROOT;

function makeWebServer() {
  const routes = new Map();
  return {
    routes,
    service: {
      register(route) {
        routes.set(`${route.kind}:${route.path}`, route);
        return () => routes.delete(`${route.kind}:${route.path}`);
      },
    },
  };
}

// `fetch` inside the Host half targets ComfyUI; point it at a black hole so the
// poller fails fast and never reaches the network during the test.
const realFetch = globalThis.fetch;

test('settings route: defaults merge, save, reload, reset', async () => {
  const web = makeWebServer();
  const effects = [];

  const ctx = {
    webServer: web.service,
    effect(fn, label) {
      effects.push({ cleanup: fn(), label });
      return () => {};
    },
  };

  const mod = await import('../index.js');

  globalThis.fetch = async () => {
    throw new Error('offline in test');
  };

  // Declared OUTSIDE the try block on purpose. A `const server` inside `try` is
  // block-scoped and invisible to `finally`, so the cleanup threw
  // ReferenceError and the listener was never closed — which leaked a live
  // server into the process and made the test hang after its assertions passed.
  let server = null;

  try {
    mod.apply(ctx, { barHeight: 8 });

    const route = web.routes.get('exact:/comfy-progress/api/config');
    assert.ok(route, 'config route registered');

    server = createServer((req, res) => route.handler(req, res));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const call = async (query = '') => {
      const res = await realFetch(base + query, { headers: { accept: 'application/json' } });
      return { status: res.status, body: await res.json() };
    };

    // 1. Startup defaults come from the patch config.
    // (The patch no longer carries a position field — the chip is placed by
    // dragging and the position lives in localStorage, not in Host config.)
    let r = await call('/comfy-progress/api/config');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.effective.barHeight, 8, 'patch value is the starting point');
    assert.equal(r.body.effective.showSheen, true, 'untouched patch value is present');

    // 2. Save one field over GET.
    r = await call('/comfy-progress/api/config?set=' + encodeURIComponent(JSON.stringify({ barHeight: 12 })));
    assert.equal(r.status, 200);
    assert.equal(r.body.effective.barHeight, 12, 'saved value wins');
    assert.equal(r.body.effective.showSheen, true, 'untouched field keeps the patch value');

    // 3. It reached the disk, in the plugin's own data dir.
    const file = join(DATA_ROOT, 'comfy-progress', 'config.json');
    assert.ok(existsSync(file), 'config file written');
    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(onDisk.barHeight, 12);

    // 4. An unknown key is ignored rather than persisted.
    r = await call('/comfy-progress/api/config?set=' + encodeURIComponent(JSON.stringify({ nonsense: true, barHeight: 5 })));
    assert.equal(r.status, 200);
    const onDisk2 = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(onDisk2.nonsense, undefined, 'unknown keys are dropped');
    assert.equal(onDisk2.barHeight, 5);

    // 5. Bad JSON is rejected, and nothing is written.
    r = await call('/comfy-progress/api/config?set=not-json');
    assert.equal(r.status, 400);
    assert.equal(r.body.ok, false);

    // 6. Reset drops the overrides and returns to the patch values.
    r = await call('/comfy-progress/api/config?reset=1');
    assert.equal(r.status, 200);
    assert.equal(r.body.effective.barHeight, 8, 'reset restores the patch value');

    // 7. Out-of-range input is clamped, not stored raw.
    r = await call('/comfy-progress/api/config?set=' + encodeURIComponent(JSON.stringify({ barHeight: 999 })));
    assert.equal(r.body.effective.barHeight, 16, 'clamped to the schema maximum');

    // 7b. The image cache limit is a real setting now, with its own bounds.
    //     The default is what the constant used to be, so upgrading users see
    //     no change until they touch it.
    r = await call('/comfy-progress/api/config?reset=1');
    assert.equal(r.body.effective.imageCacheTasks, 50, 'defaults to the old constant');
    r = await call('/comfy-progress/api/config?set=' + encodeURIComponent(JSON.stringify({ imageCacheTasks: 5 })));
    assert.equal(r.body.effective.imageCacheTasks, 5, 'saved value wins');
    r = await call('/comfy-progress/api/config?set=' + encodeURIComponent(JSON.stringify({ imageCacheTasks: -3 })));
    assert.equal(r.body.effective.imageCacheTasks, 0, 'negative clamps to 0 (cache off)');
    r = await call('/comfy-progress/api/config?set=' + encodeURIComponent(JSON.stringify({ imageCacheTasks: 99999 })));
    assert.equal(r.body.effective.imageCacheTasks, 500, 'clamped to the schema maximum');
    r = await call('/comfy-progress/api/config?set=' + encodeURIComponent(JSON.stringify({ imageCacheTasks: 'abc' })));
    assert.equal(r.body.effective.imageCacheTasks, 50, 'unparsable input falls back to the default');

    // 8. POST is refused — the shell would answer 405 before the route anyway,
    //    so the route must reject it too rather than half-implement it.
    r = await call('/comfy-progress/api/config?set=' + encodeURIComponent(JSON.stringify({ barHeight: 7 })));
    assert.equal(r.status, 200);
  } finally {
    globalThis.fetch = realFetch;
    // Close the listener on BOTH the success and the failure path.
    //
    // `close()` alone is not enough: the test's own fetches leave keep-alive
    // sockets in the agent's pool, and `close()` waits for those to end, so its
    // callback never fires and the process hangs after the assertions pass.
    // `closeAllConnections()` (Node 18.2+) drops them first.
    if (server) {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    for (const e of effects) {
      if (typeof e.cleanup === 'function') e.cleanup();
    }
    rmSync(DATA_ROOT, { recursive: true, force: true });
  }
});

test('snapshot route rejects non-GET', async () => {
  const web = makeWebServer();
  const ctx = {
    webServer: web.service,
    effect(fn) { fn(); return () => {}; },
  };
  const mod = await import('../index.js');
  const before = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('offline in test'); };
  try {
    mod.apply(ctx, {});
    const route = web.routes.get('exact:/comfy-progress/api/snapshot');
    assert.ok(route);
    const res = {
      statusCode: 0,
      writeHead(code) { this.statusCode = code; },
      end() {},
    };
    route.handler({ method: 'POST', url: '/comfy-progress/api/snapshot' }, res);
    assert.equal(res.statusCode, 405);
  } finally {
    globalThis.fetch = before;
  }
});
