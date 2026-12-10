/**
 * The two new Host routes, driven end to end against a fake ComfyUI.
 *
 * `accent.test.mjs` and `settings.test.mjs` call a route handler with hand-made
 * request/response objects; that is enough for pure validation but cannot show
 * a payload travelling through `fetch`, a timeout, or a fallback. This file
 * starts a real HTTP server standing in for ComfyUI, points the plugin at it,
 * and asserts on what the routes actually return.
 *
 * The behaviours pinned here:
 *   - /api/task resolves running and pending ids from the poller alone
 *   - /api/task falls back to /api/jobs/{id} for a finished id, then caches it
 *   - /api/image only ever serves a file that the task's own outputs list
 *   - both routes reject a non-GET verb, matching the desktop shell's contract
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DATA_ROOT = mkdtempSync(join(tmpdir(), 'cfp-routes-'));
process.env.DSH_HOME = DATA_ROOT;

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

function makePrompt(positive, negative) {
  const prompt = {
    '3': {
      class_type: 'KSampler',
      inputs: { positive: ['6', 0], negative: ['7', 0], steps: 20 },
    },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: positive } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: negative } },
  };
  return prompt;
}

/**
 * A stand-in for ComfyUI. Tracks how many times each path was requested so the
 * caching behaviour can be asserted by request count rather than by timing.
 */
async function startFakeComfy() {
  const state = {
    hits: [],
    /** Query strings the fake /view was asked for, for the injection test. */
    viewQueries: [],
    /** Set true to make every request behave as if ComfyUI were shut down. */
    dead: false,
    running: [
      [10, 'run-1', makePrompt('running prompt', 'running negative'), { create_time: 1_700_000_000_000 }, []],
    ],
    pending: [
      [12, 'p-2', makePrompt('second prompt', 'second negative'), { create_time: 1_700_000_000_200 }, []],
      [11, 'p-1', makePrompt('first prompt', 'first negative'), { create_time: 1_700_000_000_100 }, []],
      // Flux-style graph: the sampler has no `negative` pin at all. Queued third
      // so the priority sort is still observable in the snapshot test.
      [
        13,
        'p-none',
        {
          '3': { class_type: 'KSampler', inputs: { positive: ['6', 0], steps: 8 } },
          '6': { class_type: 'CLIPTextEncode', inputs: { text: 'solo positive' } },
        },
        { create_time: 1_700_000_000_300 },
        [],
      ],
    ],
    jobs: {
      'job-done': {
        id: 'job-done',
        status: 'completed',
        execution_start_time: 1_700_000_000_000,
        execution_end_time: 1_700_000_061_000,
        outputs: {
          '9': { images: [{ filename: 'done_00001_.png', subfolder: 'sub', type: 'output' }] },
        },
        workflow: { prompt: makePrompt('finished prompt', 'finished negative'), extra_data: {} },
      },
    },
    // Filenames the fake /view will serve; anything else is a 404.
    files: new Set(['done_00001_.png']),
    // Forces /view to answer with webp even when `preview` was omitted. Used to
    // prove the raw path refuses a downgrade instead of quietly serving one.
    alwaysWebp: false,
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    state.hits.push(url.pathname);

    // Simulates ComfyUI being shut down mid-test: every request fails the way a
    // dead server does, without tearing down the listener (so the plugin's own
    // routes stay reachable).
    if (state.dead) {
      req.destroy();
      res.destroy();
      return;
    }

    const json = (value, status = 200) => {
      const body = JSON.stringify(value);
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(body);
    };

    if (url.pathname === '/queue') {
      json({ queue_running: state.running, queue_pending: state.pending });
      return;
    }
    if (url.pathname === '/dsh/progress') {
      json({ error: 'not installed' }, 503);
      return;
    }
    if (url.pathname.startsWith('/api/jobs/')) {
      const id = decodeURIComponent(url.pathname.slice('/api/jobs/'.length));
      const job = state.jobs[id];
      if (!job) json({ error: 'Job not found' }, 404);
      else json(job);
      return;
    }
    if (url.pathname === '/api/jobs') {
      const rows = Object.values(state.jobs).map((job) => ({
        id: job.id,
        status: job.status,
        execution_start_time: job.execution_start_time,
        execution_end_time: job.execution_end_time,
        previewable_outputs_count: 1,
      }));
      json({ jobs: rows, pagination: { total: rows.length } });
      return;
    }
    if (url.pathname === '/history') {
      const out = {};
      for (const job of Object.values(state.jobs)) {
        out[job.id] = {
          prompt: [10, job.id, job.workflow.prompt, {}, []],
          outputs: job.outputs,
          status: {
            status_str: 'success',
            completed: true,
            messages: [
              ['execution_start', { timestamp: job.execution_start_time }],
              ['execution_success', { timestamp: job.execution_end_time }],
            ],
          },
        };
      }
      json(out);
      return;
    }
    if (url.pathname === '/view') {
      state.viewQueries.push(url.search);
      const filename = url.searchParams.get('filename');
      if (!filename || !state.files.has(filename)) {
        json({ error: 'not found' }, 404);
        return;
      }
      // Mirror ComfyUI: `preview` makes it re-encode to webp, its absence makes
      // it serve the stored PNG untouched. The content type is what the raw
      // path checks, so a fake that always said webp would be lying about the
      // very behaviour under test.
      if (state.alwaysWebp || url.searchParams.has('preview')) {
        res.writeHead(200, { 'content-type': 'image/webp' });
      } else {
        res.writeHead(200, { 'content-type': 'image/png' });
      }
      res.end(PNG_BYTES);
      return;
    }
    json({ error: 'unexpected path ' + url.pathname }, 500);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    state,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        // keep-alive sockets keep close() from settling; drop them first.
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Boot the plugin against the fake ComfyUI and return its route table. */
async function boot(baseUrl, config) {
  const routes = new Map();
  const cleanups = [];
  const mod = await import('../index.js');
  const ctx = {
    webServer: {
      register(route) {
        routes.set(`${route.kind}:${route.path}`, route);
        return () => routes.delete(`${route.kind}:${route.path}`);
      },
    },
    effect(fn) {
      const cleanup = fn();
      cleanups.push(cleanup);
      return () => {
        if (typeof cleanup === 'function') cleanup();
      };
    },
  };
  mod.apply(ctx, {
    baseUrl,
    pollMs: 60_000,
    idlePollMs: 60_000,
    requestTimeoutMs: 3000,
    ...config,
  });
  return {
    routes,
    dispose() {
      for (const cleanup of cleanups) if (typeof cleanup === 'function') cleanup();
    },
  };
}

/** Let the initial poll (and its history fetch) settle. */
function settle(ms = 120) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function call(route, { method = 'GET', url = '/' } = {}) {
  return new Promise((resolve) => {
    const req = { method, url };
    const res = {
      statusCode: 0,
      headers: {},
      body: null,
      writeHead(code, headers) {
        this.statusCode = code;
        this.headers = headers || {};
      },
      end(body) {
        resolve({ status: this.statusCode, headers: this.headers, body });
      },
    };
    route.handler(req, res);
  });
}

async function withPlugin(fn, config) {
  const comfy = await startFakeComfy();
  const plugin = await boot(comfy.baseUrl, { historyCount: 5, ...config });
  try {
    // Let the first poll run.
    await settle();
    await fn(plugin.routes, comfy);
  } finally {
    plugin.dispose();
    await comfy.close();
    rmSync(DATA_ROOT, { recursive: true, force: true });
  }
}

/**
 * Make ComfyUI finish a queued task while the plugin is watching.
 *
 * The panel no longer reads ComfyUI's history: it records a task when that task
 * leaves the live queue, which is what makes the list session-scoped. So a test
 * that wants a finished task in the cache has to run it through that transition
 * rather than seeding a history endpoint.
 */
async function finishTask(comfy, id, overrides) {
  // 1. It is in the queue, so the poller sees it as pending/running.
  comfy.state.pending = comfy.state.pending.filter((item) => item[1] !== id);
  // 2. It has left the queue and now reports a finished job.
  comfy.state.jobs[id] = {
    id,
    status: 'completed',
    execution_start_time: 1_700_000_000_000,
    execution_end_time: 1_700_000_061_000,
    outputs: { '9': { images: [{ filename: 'done_00001_.png', subfolder: 'sub', type: 'output' }] } },
    workflow: { prompt: makePrompt('finished prompt', 'finished negative'), extra_data: {} },
    ...(overrides || {}),
  };
  // 3. Give the poller two cycles: one to notice the queue change, one for the
  //    one-shot detail lookup that follows.
  await new Promise((resolve) => setTimeout(resolve, 220));
}

// ------------------------------------------------------------- /api/task

test('a pending task resolves from the poller with no upstream request', async () => {
  await withPlugin(async (routes, comfy) => {
    const route = routes.get('exact:/comfy-progress/api/task');
    assert.ok(route, 'task route registered');

    const before = comfy.state.hits.length;
    const res = await call(route, { url: '/comfy-progress/api/task?id=p-1' });
    assert.equal(res.status, 200);
    const payload = JSON.parse(res.body);
    assert.equal(payload.ok, true);
    assert.equal(payload.task.id, 'p-1');
    assert.equal(payload.task.state, 'pending');
    assert.equal(payload.task.positive, 'first prompt');
    assert.equal(payload.task.negative, 'first negative');
    assert.equal(payload.task.negativeMissing, false);
    // A queued job has produced nothing yet.
    assert.deepEqual(payload.task.images, []);

    // The graph came from the /queue payload the poller already had, so this
    // call must not have touched ComfyUI at all.
    assert.equal(comfy.state.hits.length, before, 'no upstream request for a pending task');
  });
});

test('a running task resolves from the poller', async () => {
  await withPlugin(async (routes) => {
    const res = await call(routes.get('exact:/comfy-progress/api/task'), {
      url: '/comfy-progress/api/task?id=run-1',
    });
    assert.equal(res.status, 200);
    const payload = JSON.parse(res.body);
    assert.equal(payload.task.state, 'running');
    assert.equal(payload.task.positive, 'running prompt');
  });
});

// --- round assignment --------------------------------------------------------
//
// The round is decided by the poller from what it observes, not from a clock:
// "the queue was empty, then these tasks appeared" is a fact, and GPU speed
// cannot change it. These tests drive real polls through that transition.

/** Put a batch of prompts into the fake queue and wait until the poller sees them. */
async function submitBatch(comfy, ids, routes) {
  comfy.state.pending = ids.map((id, i) => [
    100 + i,
    id,
    makePrompt('prompt ' + id, 'negative ' + id),
    { create_time: Date.now() },
    [],
  ]);
  // Wait until a snapshot actually reports them as pending. Draining before the
  // poller has seen them would mean they never "arrived", so the task would
  // never be recorded as finished either.
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const res = await call(routes.get('exact:/comfy-progress/api/snapshot'), {
      url: '/comfy-progress/api/snapshot',
    });
    const snap = JSON.parse(res.body);
    const seen = new Set((snap.queue || []).filter((r) => r.state === 'pending').map((r) => r.id));
    if (ids.every((id) => seen.has(id))) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error('the poller never saw the submitted batch: ' + ids.join(','));
}

/** Drain the queue and wait until a snapshot reports it empty. */
async function drainQueue(comfy, routes) {
  comfy.state.running = [];
  comfy.state.pending = [];
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const res = await call(routes.get('exact:/comfy-progress/api/snapshot'), {
      url: '/comfy-progress/api/snapshot',
    });
    const snap = JSON.parse(res.body);
    const live = (snap.queue || []).filter((r) => r.state === 'running' || r.state === 'pending');
    if (!live.length) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error('the poller never saw the queue empty');
}

/** The finished rows the snapshot currently reports, in display order. */
async function finishedRows(routes) {
  const res = await call(routes.get('exact:/comfy-progress/api/snapshot'), {
    url: '/comfy-progress/api/snapshot',
  });
  const snap = JSON.parse(res.body);
  return snap.queue.filter((row) => row.state !== 'running' && row.state !== 'pending');
}

/**
 * Finished rows, waiting until *these specific* ids appear.
 *
 * Asserting on a count is wrong here: the plugin keeps history for the whole
 * process, so rows recorded earlier in the same test are already present.
 * Waiting for the ids is what makes the round assertions meaningful.
 */
async function waitForIds(routes, ids, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  let rows = [];
  while (Date.now() < deadline) {
    rows = await finishedRows(routes);
    const have = new Set(rows.map((row) => row.id));
    if (ids.every((id) => have.has(id))) return rows;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return rows;
}

test('a batch that arrives after an empty queue starts a fresh round', async () => {
  await withPlugin(async (routes, comfy) => {
    // Seed the fake so these two tasks report a finished job when they leave.
    for (const id of ['q1a', 'q1b']) {
      comfy.state.jobs[id] = {
        id, status: 'completed',
        execution_start_time: 1_700_000_000_000, execution_end_time: 1_700_000_010_000,
        outputs: {}, workflow: { prompt: makePrompt('prompt ' + id, 'n'), extra_data: {} },
      };
    }

    await drainQueue(comfy, routes);
    await submitBatch(comfy, ['q1a', 'q1b'], routes);
    await drainQueue(comfy, routes);

    const rows = await waitForIds(routes, ['q1a', 'q1b']);
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
    assert.ok(byId.q1a, 'the first task is recorded');
    assert.ok(byId.q1b, 'the second task is recorded');
    // Both arrived in the same poll, so they share one round. This is the
    // guarantee that a multi-prompt batch is never split.
    assert.equal(
      byId.q1a.roundIndex,
      byId.q1b.roundIndex,
      'one batch is one round',
    );
    // The absolute number depends on what the fake queue held at boot, so the
    // assertion is that they are *a* round of their own, not which integer.
    assert.equal(byId.q1a.roundPos, 1);
    assert.equal(byId.q1b.roundPos, 2);
  }, { pollMs: 50, idlePollMs: 50, historyCount: 10 });
});

test('a second batch after the queue empties gets a later round, however fast it arrives', async () => {
  // The whole point: a fast machine can submit the next batch seconds later.
  // Time must not merge them, because the queue emptied in between.
  await withPlugin(async (routes, comfy) => {
    for (const id of ['R1', 'R2']) {
      comfy.state.jobs[id] = {
        id, status: 'completed',
        execution_start_time: 1_700_000_000_000, execution_end_time: 1_700_000_010_000,
        outputs: {}, workflow: { prompt: makePrompt('prompt ' + id, 'n'), extra_data: {} },
      };
    }

    await drainQueue(comfy, routes);
    await submitBatch(comfy, ['R1'], routes);
    await drainQueue(comfy, routes);
    // Immediately: no delay at all between the batches.
    await submitBatch(comfy, ['R2'], routes);
    await drainQueue(comfy, routes);

    const rows = await waitForIds(routes, ['R1', 'R2']);
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
    assert.ok(byId.R1, 'the first batch is recorded');
    assert.ok(byId.R2, 'the second batch is recorded');
    assert.ok(
      byId.R2.roundIndex > byId.R1.roundIndex,
      `an emptied queue must separate the rounds (got ${byId.R1.roundIndex} then ${byId.R2.roundIndex}), ` +
      'not a clock reading',
    );
  }, { pollMs: 50, idlePollMs: 50, historyCount: 10 });
});

test('a finished task is fetched once and then cached', async () => {
  await withPlugin(async (routes, comfy) => {
    const route = routes.get('exact:/comfy-progress/api/task');

    // Run it through the queue-exit transition the plugin watches.
    await finishTask(comfy, 'p-1');

    const first = await call(route, { url: '/comfy-progress/api/task?id=p-1' });
    assert.equal(first.status, 200);
    const payload = JSON.parse(first.body);
    assert.equal(payload.task.positive, 'finished prompt');
    assert.equal(payload.task.negative, 'finished negative');
    assert.equal(payload.task.images.length, 1);
    assert.equal(payload.task.durationMs, 61_000);

    const afterFirst = comfy.state.hits.filter((path) => path === '/api/jobs/p-1').length;
    assert.ok(afterFirst >= 1, 'the detail endpoint was called at least once');

    const second = await call(route, { url: '/comfy-progress/api/task?id=p-1' });
    assert.equal(second.status, 200);
    const again = comfy.state.hits.filter((path) => path === '/api/jobs/p-1').length;
    // Reopening the same dialog must not re-hit ComfyUI: the task cache is the
    // whole reason the panel feels instant on a second click.
    assert.equal(again, afterFirst, 'the cached task was served without another request');
  }, { pollMs: 50, idlePollMs: 50 });
});

test('a task with no negative conditioning omits it', async () => {
  // This one appends a queue row after boot, so it needs a real (short) poll
  // interval; every other case reads the state the first poll already gathered.
  await withPlugin(async (routes, comfy) => {
    const res = await call(routes.get('exact:/comfy-progress/api/task'), {
      url: '/comfy-progress/api/task?id=p-none',
    });
    assert.equal(res.status, 200);
    const payload = JSON.parse(res.body);
    assert.equal(payload.task.positive, 'solo positive');
    assert.equal(payload.task.negative, null);
    assert.equal(payload.task.negativeMissing, true);
  });
});

test('/api/task rejects a missing or unknown id', async () => {
  await withPlugin(async (routes) => {
    const route = routes.get('exact:/comfy-progress/api/task');

    const missing = await call(route, { url: '/comfy-progress/api/task' });
    assert.equal(missing.status, 400);

    const unknown = await call(route, { url: '/comfy-progress/api/task?id=does-not-exist' });
    assert.equal(unknown.status, 404);
  });
});

test('a task opened while running shows its images once it finishes', async () => {
  // The reported bug: opening the dialog while a job was still running cached
  // { state: 'running', outputs: null }. Because the prompt was already cached,
  // the detail fetch was skipped on every later open, so those first tasks said
  // "no images" forever while later ones were fine.
  //
  // `p-1` starts in the pending queue and is not in `state.jobs`, so it stands
  // in for a real queued prompt that later completes.
  const comfy = await startFakeComfy();
  // A short poll interval: these tests move a task out of the queue and need the
  // poller to actually notice, which the default 60s interval would prevent.
  const plugin = await boot(comfy.baseUrl, { historyCount: 5, pollMs: 50, idlePollMs: 50 });
  try {
    await settle();
    const route = plugin.routes.get('exact:/comfy-progress/api/task');

    // 1. While it is queued, the dialog sees a queued task with no images.
    const queued = await call(route, { url: '/comfy-progress/api/task?id=p-1' });
    assert.equal(queued.status, 200);
    const queuedPayload = JSON.parse(queued.body);
    assert.equal(queuedPayload.task.state, 'pending');
    assert.deepEqual(queuedPayload.task.images, [], 'no images while queued');

    // 2. It finishes: ComfyUI moves it out of the queue into history.
    comfy.state.pending = comfy.state.pending.filter((item) => item[1] !== 'p-1');
    comfy.state.jobs['p-1'] = {
      id: 'p-1',
      status: 'completed',
      execution_start_time: 1_700_000_000_000,
      execution_end_time: 1_700_000_030_000,
      outputs: { '9': { images: [{ filename: 'done_00001_.png', subfolder: 'sub', type: 'output' }] } },
      workflow: { prompt: makePrompt('first prompt', 'first negative') },
    };
    // Let the poller pick the change up. Two cycles: one to stop seeing it in
    // the queue, one for the history refresh (which is rate-limited).
    await new Promise((resolve) => setTimeout(resolve, 300));

    // 3. Reopening the same dialog must now show the image, not the old answer.
    const after = await call(route, { url: '/comfy-progress/api/task?id=p-1' });
    assert.equal(after.status, 200);
    const payload = JSON.parse(after.body);
    assert.equal(payload.task.state, 'finished');
    assert.equal(payload.task.images.length, 1, 'the finished job\'s image must appear');
    assert.equal(payload.task.images[0].filename, 'done_00001_.png');
    // The prompt is still the one from the queue row.
    assert.equal(payload.task.positive, 'first prompt');
  } finally {
    plugin.dispose();
    await comfy.close();
    rmSync(DATA_ROOT, { recursive: true, force: true });
  }
});

test('a task reopened after it finishes is not served the stale "pending" answer', async () => {
  // The dialog was opened while the task was queued, so the cache holds
  // { state: 'pending', outputs: null }. It must not be served that way once the
  // job is done — that was the reported "the first two finished tasks have no
  // images" bug.
  await withPlugin(async (routes, comfy) => {
    const route = routes.get('exact:/comfy-progress/api/task');

    // Seed the cache by opening a queued task.
    const seeded = await call(route, { url: '/comfy-progress/api/task?id=p-1' });
    assert.equal(JSON.parse(seeded.body).task.state, 'pending');

    // Let it finish through the transition the plugin watches.
    await finishTask(comfy, 'p-1', {
      execution_start_time: 1_700_000_000_000,
      execution_end_time: 1_700_000_030_000,
      workflow: { prompt: makePrompt('first prompt', 'first negative'), extra_data: {} },
    });

    const res = await call(route, { url: '/comfy-progress/api/task?id=p-1' });
    assert.equal(res.status, 200);
    const payload = JSON.parse(res.body);
    // The finished answer wins over the cached "pending", and the images are
    // there now.
    assert.equal(payload.task.state, 'finished');
    assert.equal(payload.task.images.length, 1, 'the finished task\'s image appears');
  }, { pollMs: 50, idlePollMs: 50 });
});

test('a stale entry survives an upstream 404 with its prompt intact', async () => {
  // If the job vanished from the queue and the detail endpoint 404s (history
  // was wiped, or the build has no /api/jobs/{id}), the dialog must still show
  // the prompt it already had instead of turning into an error page.
  await withPlugin(async (routes, comfy) => {
    const route = routes.get('exact:/comfy-progress/api/task');
    await call(route, { url: '/comfy-progress/api/task?id=p-1' });

    comfy.state.pending = comfy.state.pending.filter((item) => item[1] !== 'p-1');
    // No entry added to state.jobs, so /api/jobs/p-1 answers 404.
    await new Promise((resolve) => setTimeout(resolve, 200));

    const res = await call(route, { url: '/comfy-progress/api/task?id=p-1' });
    assert.equal(res.status, 200, 'a 404 upstream must not become a 500');
    const payload = JSON.parse(res.body);
    assert.equal(payload.task.positive, 'first prompt', 'the cached prompt is kept');
    assert.deepEqual(payload.task.images, [], 'and there are simply no images');
  }, { pollMs: 50, idlePollMs: 50 });
});

test('/api/task rejects every non-GET verb', async () => {
  await withPlugin(async (routes) => {
    const route = routes.get('exact:/comfy-progress/api/task');
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const res = await call(route, { method, url: '/comfy-progress/api/task?id=run-1' });
      assert.equal(res.status, 405, `${method} must be refused`);
    }
  });
});

// ------------------------------------------------------------ /api/image

test('an image is proxied from the task outputs, not from a user filename', async () => {
  await withPlugin(async (routes, comfy) => {
    await finishTask(comfy, 'p-1');
    const res = await call(routes.get('exact:/comfy-progress/api/image'), {
      url: '/comfy-progress/api/image?id=p-1&i=0',
    });
    assert.equal(res.status, 200);
    assert.ok(String(res.headers['content-type']).startsWith('image/'));
    assert.equal(res.headers['content-length'], String(PNG_BYTES.length));
    // Bytes, not JSON: an <img> has to be able to decode this directly.
    assert.deepEqual(Buffer.from(res.body), PNG_BYTES);
  }, { pollMs: 50, idlePollMs: 50 });
});

test('/api/image rejects an out-of-range or malformed index', async () => {
  await withPlugin(async (routes, comfy) => {
    const route = routes.get('exact:/comfy-progress/api/image');
    // Give the fake a filename that exists, so a 404 can only come from the
    // index check rather than from a missing file.
    for (const i of ['1', '999', '-1', '1.5', 'abc', '']) {
      const res = await call(route, { url: `/comfy-progress/api/image?id=job-done&i=${encodeURIComponent(i)}` });
      assert.equal(res.status, 404, `i=${i} must not resolve to an image`);
    }
    // The guard is index-based only: no filename ever reaches the fake /view.
    const viewHits = comfy.state.hits.filter((p) => p === '/view');
    assert.equal(viewHits.length, 0, 'a rejected index must not reach upstream');
  });
});

test('/api/image cannot be pointed at an arbitrary file', async () => {
  await withPlugin(async (routes, comfy) => {
    await finishTask(comfy, 'p-1');
    const route = routes.get('exact:/comfy-progress/api/image');
    // A crafted request trying to smuggle a filename in must simply fail: the
    // route only reads `id` and `i`, and looks the name up from the job itself.
    const res = await call(route, {
      url: '/comfy-progress/api/image?id=p-1&i=0&filename=../../etc/passwd&type=output',
    });
    assert.equal(res.status, 200, 'the extra parameters are ignored, not honoured');
    assert.ok(String(res.headers['content-type']).startsWith('image/'));

    // Whatever filename reached ComfyUI must be the job's own, never the
    // injected one.
    const upstream = comfy.state.hits.filter((p) => p === '/view').length;
    assert.equal(upstream, 1);
    assert.ok(
      !comfy.state.viewQueries.some((q) => String(q).includes('passwd')),
      'the injected filename must never reach ComfyUI',
    );
  }, { pollMs: 50, idlePollMs: 50 });
});

test('/api/image reports a missing upstream file as 404, not as an image', async () => {
  await withPlugin(async (routes, comfy) => {
    // The job lists a file the fake /view refuses to serve.
    comfy.state.jobs['job-done'].outputs = {
      '9': { images: [{ filename: 'deleted.png', subfolder: '', type: 'output' }] },
    };
    const res = await call(routes.get('exact:/comfy-progress/api/image'), {
      url: '/comfy-progress/api/image?id=job-done&i=0',
    });
    assert.equal(res.status, 404);
    const payload = JSON.parse(res.body);
    assert.equal(payload.ok, false);
  });
});

test('/api/image rejects a non-GET verb and a missing id', async () => {
  await withPlugin(async (routes) => {
    const route = routes.get('exact:/comfy-progress/api/image');
    const missing = await call(route, { url: '/comfy-progress/api/image' });
    assert.equal(missing.status, 400);

    for (const method of ['POST', 'DELETE']) {
      const res = await call(route, { method, url: '/comfy-progress/api/image?id=job-done&i=0' });
      assert.equal(res.status, 405);
    }
  });
});

/**
 * `raw=1` is what makes "copy the original" true.
 *
 * The whole feature rests on one upstream detail: ComfyUI returns the stored
 * file untouched when `preview` is absent, and a lossy webp re-encode when it
 * is present. So the test asserts on the QUERY the fake ComfyUI actually
 * received — a thumbnail request must carry `preview`, a raw one must not.
 *
 * It also pins the caching split: a finished task's thumbnail is already
 * prefetched, so it must NOT go upstream again, while a raw original is never
 * cached and therefore must.
 */
test('/api/image sends preview for thumbnails and omits it for raw originals', async () => {
  await withPlugin(async (routes, comfy) => {
    await finishTask(comfy, 'p-1');
    const route = routes.get('exact:/comfy-progress/api/image');

    // The completed job's thumbnail was pulled down by the prefetch; asking
    // for it again is a pure memory read.
    comfy.state.viewQueries.length = 0;
    const thumb = await call(route, { url: '/comfy-progress/api/image?id=p-1&i=0' });
    assert.equal(thumb.status, 200);
    assert.equal(comfy.state.viewQueries.length, 0, 'the prefetched thumbnail is served from memory');

    // A raw request must never be answered from that cache: it holds webp.
    comfy.state.viewQueries.length = 0;
    const raw = await call(route, { url: '/comfy-progress/api/image?id=p-1&i=0&raw=1' });
    assert.equal(raw.status, 200);
    assert.equal(comfy.state.viewQueries.length, 1, 'the raw request reached upstream');
    assert.doesNotMatch(
      comfy.state.viewQueries[0],
      /preview=/,
      'a raw request must NOT ask for a re-encode, or it is not the original',
    );

    // And it is not kept: a second press fetches again rather than replaying
    // the first answer.
    comfy.state.viewQueries.length = 0;
    const rawAgain = await call(route, { url: '/comfy-progress/api/image?id=p-1&i=0&raw=1' });
    assert.equal(rawAgain.status, 200);
    assert.equal(comfy.state.viewQueries.length, 1, 'a raw request is not cached');
    assert.doesNotMatch(comfy.state.viewQueries[0], /preview=/, 'and still without preview');

    // The cached thumbnail is still there, untouched by the raw fetches.
    comfy.state.viewQueries.length = 0;
    const thumbAgain = await call(route, { url: '/comfy-progress/api/image?id=p-1&i=0' });
    assert.equal(thumbAgain.status, 200);
    assert.equal(comfy.state.viewQueries.length, 0, 'the thumbnail is still served from memory');
  }, { pollMs: 50, idlePollMs: 50 });
});

test('a raw request refuses to pass off a webp as the original', async () => {
  await withPlugin(async (routes, comfy) => {
    await finishTask(comfy, 'p-1');
    // Upstream misbehaves: it re-encodes even though `preview` was omitted. A
    // proxy, a different ComfyUI build, or an added channel parameter can all
    // cause this. Serving those bytes while the button says "复制原图" would be
    // exactly the quiet lie the raw path exists to prevent, so the route fails
    // instead of returning them.
    comfy.state.alwaysWebp = true;

    const res = await call(routes.get('exact:/comfy-progress/api/image'), {
      url: '/comfy-progress/api/image?id=p-1&i=0&raw=1',
    });
    assert.equal(res.status, 502, 'a downgraded raw request is an error, not a success');
    const payload = JSON.parse(res.body);
    assert.equal(payload.ok, false, 'no image bytes are handed over');

    // The thumbnail path is unaffected: it wants the re-encode.
    const thumb = await call(routes.get('exact:/comfy-progress/api/image'), {
      url: '/comfy-progress/api/image?id=p-1&i=0',
    });
    assert.equal(thumb.status, 200, 'thumbnails still work');
  }, { pollMs: 50, idlePollMs: 50 });
});

test('a deleted output file is reported as deleted, not as a copy failure', async () => {
  await withPlugin(async (routes, comfy) => {
    // The task must be one the poller actually watched, so its recorded outputs
    // are what the route reads; a job the plugin never saw would fall through
    // to "no such image" and prove nothing. The filename is absent from
    // `state.files`, so the fake /view answers 404 exactly like a deleted file.
    await finishTask(comfy, 'p-1', {
      outputs: { '9': { images: [{ filename: 'deleted.png', subfolder: '', type: 'output' }] } },
    });
    const res = await call(routes.get('exact:/comfy-progress/api/image'), {
      url: '/comfy-progress/api/image?id=p-1&i=0&raw=1',
    });
    assert.equal(res.status, 404);
    const payload = JSON.parse(res.body);
    assert.equal(payload.ok, false);
    // The user pressed "copy the original" on a task the list still shows, so
    // the honest reason is that the file is gone — not a generic error.
    assert.equal(payload.error, '原图已被删除或移动');
  }, { pollMs: 50, idlePollMs: 50 });
});

// --------------------------------------------------------------- snapshot

test('the snapshot carries the queue without prompt text', async () => {
  await withPlugin(async (routes) => {
    const res = await call(routes.get('exact:/comfy-progress/api/snapshot'), {
      url: '/comfy-progress/api/snapshot',
    });
    assert.equal(res.status, 200);
    const snap = JSON.parse(res.body);

    assert.ok(Array.isArray(snap.queue), 'queue rows present');
    const states = snap.queue.map((row) => row.state);
    assert.ok(states.includes('running'), 'running row present');
    assert.ok(states.includes('pending'), 'pending rows present');
    // Pending order follows the priority, not the array order the fake returned.
    const pendingIds = snap.queue.filter((row) => row.state === 'pending').map((row) => row.id);
    assert.deepEqual(pendingIds, ['p-1', 'p-2', 'p-none']);

    const serialized = JSON.stringify(snap.queue);
    assert.ok(!serialized.includes('first prompt'), 'no prompt text may reach the snapshot');
    assert.ok(!serialized.includes('/view'), 'no image URL may reach the snapshot');

    assert.equal(snap.historyCount, 5);
    assert.equal(snap.historyOk, true);
  });
});


// ------------------------------------------------------ image cache
//
// Reported: after ComfyUI is stopped, the finished panel shows no pictures.
// Every thumbnail went through a live `/view` request, so the proxy failed as
// soon as the server was gone. Finished images are now pulled into memory when
// the job completes, and the route answers from there.

test('a finished image is served from cache after ComfyUI goes away', async () => {
  const comfy = await startFakeComfy();
  const plugin = await boot(comfy.baseUrl, { historyCount: 5, pollMs: 50, idlePollMs: 50 });
  try {
    await settle();
    await finishTask(comfy, 'p-1');
    // Give the prefetch (fired on completion) a moment to land.
    await new Promise((resolve) => setTimeout(resolve, 200));

    const route = plugin.routes.get('exact:/comfy-progress/api/image');
    const online = await call(route, { url: '/comfy-progress/api/image?id=p-1&i=0' });
    assert.equal(online.status, 200, 'the image is available while ComfyUI runs');

    // ComfyUI disappears. Any further /view request would now fail.
    comfy.state.dead = true;

    const offline = await call(route, { url: '/comfy-progress/api/image?id=p-1&i=0' });
    assert.equal(offline.status, 200, 'the cached bytes still answer with ComfyUI gone');
    assert.deepEqual(Buffer.from(offline.body), PNG_BYTES, 'and they are the same bytes');
  } finally {
    plugin.dispose();
    await comfy.close();
    rmSync(DATA_ROOT, { recursive: true, force: true });
  }
});

test('the image cache honours the configured task limit', async () => {
  // The limit used to be a constant. It is a setting now, so what matters is
  // that a configured value actually bounds what is held — and that 0 turns the
  // cache off rather than keeping a token entry, which would still answer a
  // thumbnail after ComfyUI went away and make "off" a lie.
  const comfy = await startFakeComfy();
  const plugin = await boot(comfy.baseUrl, {
    historyCount: 5,
    imageCacheTasks: 1,
    pollMs: 50,
    idlePollMs: 50,
  });
  try {
    await settle();
    await finishTask(comfy, 'p-1');
    await new Promise((resolve) => setTimeout(resolve, 200));

    const route = plugin.routes.get('exact:/comfy-progress/api/image');
    const first = await call(route, { url: '/comfy-progress/api/image?id=p-1&i=0' });
    assert.equal(first.status, 200, 'the first task is cached');

    // Second task pushes the first out: only one may be held.
    await finishTask(comfy, 'p-2');
    await new Promise((resolve) => setTimeout(resolve, 250));

    comfy.state.dead = true;
    const evicted = await call(route, { url: '/comfy-progress/api/image?id=p-1&i=0' });
    assert.ok(evicted.status >= 400, 'the evicted task is no longer served from memory');

    // With the cache off, even the task that just finished has no stored bytes.
  } finally {
    plugin.dispose();
    await comfy.close();
    rmSync(DATA_ROOT, { recursive: true, force: true });
  }
});

test('with the cache disabled nothing is retained', async () => {
  const comfy = await startFakeComfy();
  const plugin = await boot(comfy.baseUrl, {
    historyCount: 5,
    imageCacheTasks: 0,
    pollMs: 50,
    idlePollMs: 50,
  });
  try {
    await settle();
    await finishTask(comfy, 'p-1');
    await new Promise((resolve) => setTimeout(resolve, 250));

    comfy.state.dead = true;
    const route = plugin.routes.get('exact:/comfy-progress/api/image');
    const res = await call(route, { url: '/comfy-progress/api/image?id=p-1&i=0' });
    assert.ok(res.status >= 400, 'with the cache off nothing survives ComfyUI going away');
    const payload = JSON.parse(res.body);
    assert.equal(payload.ok, false);
  } finally {
    plugin.dispose();
    await comfy.close();
    rmSync(DATA_ROOT, { recursive: true, force: true });
  }
});

test('an uncached image reports that ComfyUI is gone', async () => {
  // The cache only holds what it watched finish. A task known from an earlier
  // session has no bytes, so the route has to say why rather than emit a broken
  // image or a raw network error.
  const comfy = await startFakeComfy();
  const plugin = await boot(comfy.baseUrl, { historyCount: 5, pollMs: 50, idlePollMs: 50 });
  try {
    await settle();
    await finishTask(comfy, 'p-1');
    await new Promise((resolve) => setTimeout(resolve, 200));

    // Wipe the cache by reloading the plugin's state: dispose and boot again
    // against the same fake server, which has no cache to start with.
    plugin.dispose();
    const second = await boot(comfy.baseUrl, { historyCount: 5, pollMs: 50, idlePollMs: 50 });
    try {
      comfy.state.dead = true;
      const route = second.routes.get('exact:/comfy-progress/api/image');
      const res = await call(route, { url: '/comfy-progress/api/image?id=p-1&i=0' });
      assert.ok(res.status >= 400, 'a missing image is an error, not a 200');
      const payload = JSON.parse(res.body);
      assert.equal(payload.ok, false);
    } finally {
      second.dispose();
    }
  } finally {
    await comfy.close();
    rmSync(DATA_ROOT, { recursive: true, force: true });
  }
});
