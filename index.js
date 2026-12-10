/**
 * dsh-comfy-progress — Host half.
 *
 * One poller for the whole process: it reads ComfyUI over HTTP and folds the
 * observations into a single snapshot that every open page reads. Progress is
 * derived state, so it lives here and never enters the session log.
 *
 * No third-party imports: this package installs as a junction, so Node resolves
 * imports from the workspace directory and cannot see the profile's
 * node_modules. Only `node:` builtins and the injected `webServer` service.
 */
import { ComfyProgressTracker, parseTqdmDump } from './lib/pure.js';
import {
  normalizeQueueEntries,
  numberRounds,
  ARRIVAL_GAP_MS,
  summarizeTask,
  extractImages,
  imageAt,
} from './lib/tasks.js';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';

export const name = 'dsh-comfy-progress';
export const inject = ['webServer'];

// Settings written from the UI live here, beside the other profile-scoped data.
// `cordis.patch.yml` supplies the startup defaults; this file holds only what the
// user changed, so a patch edit still takes effect for untouched fields.
//
// `DSH_HOME` is the ecosystem's standard override (chicheng-peak and the rest of
// the local plugins read it too), so an isolated DSH_HOME — a test instance, a
// second profile — keeps this plugin's config inside that home instead of writing
// to the real user's ~/.dsh. An older draft of this file read `runtime_HOME`,
// which nothing sets; DSH_HOME now wins when both are absent/present respectively.
const DATA_ROOT = join(
  process.env.DSH_HOME || join(homedir(), '.dsh'),
  'comfy-progress',
);
const CONFIG_PATH = join(DATA_ROOT, 'config.json');

const DEFAULTS = {
  baseUrl: 'http://127.0.0.1:8188',
  pollMs: 500,
  idlePollMs: 2000,
  offlineMaxMs: 3000,
  requestTimeoutMs: 1500,
  hideWhenIdle: false,
  showFinishedMs: 8000,
  accentColor: '',
  barHeight: 6,
  showSheen: true,
  historyCount: 10,
  imageCacheTasks: 50,
};

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Accent colour guard.
 *
 * Only a real `#rrggbb` is accepted; anything else means "follow the theme".
 * Pure black is rejected too: it can only arrive by accident, because the
 * Settings page feeds `<input type="color">` and that control silently
 * normalises an empty/invalid `value` to #000000 — which then gets committed
 * on the next interaction and paints the bar solid black.
 */
function normalizeAccent(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!/^#[0-9a-fA-F]{6}$/.test(raw)) return '';
  // #000000 (and near-black) is never an intentional accent for a progress bar.
  if (/^#0{6}$/i.test(raw)) return '';
  return raw;
}

/** Accepts only http(s) origins; a typo must not turn into a relative URL. */
function normalizeBaseUrl(value) {
  const raw = typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
  if (!raw) return DEFAULTS.baseUrl;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return DEFAULTS.baseUrl;
    return url.origin;
  } catch {
    return DEFAULTS.baseUrl;
  }
}

function readConfig(input) {
  const cfg = input && typeof input === 'object' ? input : {};
  const accentColor = typeof cfg.accentColor === 'string' ? cfg.accentColor.trim() : '';
  return {
    baseUrl: normalizeBaseUrl(cfg.baseUrl),
    pollMs: clampInt(cfg.pollMs, 200, 10000, DEFAULTS.pollMs),
    idlePollMs: clampInt(cfg.idlePollMs, 500, 60000, DEFAULTS.idlePollMs),
    offlineMaxMs: clampInt(cfg.offlineMaxMs, 1000, 60000, DEFAULTS.offlineMaxMs),
    requestTimeoutMs: clampInt(cfg.requestTimeoutMs, 300, 10000, DEFAULTS.requestTimeoutMs),
    hideWhenIdle: cfg.hideWhenIdle === true,
    showFinishedMs: clampInt(cfg.showFinishedMs, 0, 300000, DEFAULTS.showFinishedMs),
    accentColor: normalizeAccent(accentColor),
    barHeight: clampInt(cfg.barHeight, 3, 16, DEFAULTS.barHeight),
    showSheen: cfg.showSheen !== false,
    // 0 disables the finished list entirely; the cap keeps the poller's history
    // request and the panel's scroll height bounded.
    historyCount: clampInt(cfg.historyCount, 0, 50, DEFAULTS.historyCount),
    // How many finished tasks keep their images in memory. The default suits
    // ordinary 1–3 MP renders; a user running 4K+ outputs can easily hold
    // several MB per task even after the webp re-encode, so this is theirs to
    // tune. 0 turns the cache off: images are then fetched live on every view,
    // which is exactly the behaviour before the cache existed (thumbnails stop
    // working once ComfyUI goes away).
    imageCacheTasks: clampInt(cfg.imageCacheTasks, 0, 500, DEFAULTS.imageCacheTasks),
  };
}

async function getJson(url, timeoutMs) {
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} for ${url}`);
    err.status = res.status;
    throw err;
  }
  return await res.json();
}

/**
 * Fetch an image and buffer it.
 *
 * The panel shows thumbnails from a different origin (ComfyUI on 8188), so the
 * browser cannot draw them without either a permissive CSP or a CORS response
 * header ComfyUI does not send. Proxying through this Host makes every image
 * same-origin, which works regardless of how ComfyUI was launched.
 *
 * The body is buffered rather than streamed: ComfyUI's `/view` has already
 * re-encoded the file to webp at this point, so it is small, and a Buffer keeps
 * the response headers (content-type, cache-control) trivial to set.
 */
async function getImage(url, timeoutMs) {
  const res = await fetch(url, {
    headers: { accept: 'image/*' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} for ${url}`);
    err.status = res.status;
    throw err;
  }
  const type = String(res.headers.get('content-type') || '');
  // ComfyUI answers a missing file with a JSON error under some builds; never
  // let that reach an <img> and be decoded as a broken image.
  if (!type.startsWith('image/')) {
    const err = new Error(`upstream content-type was "${type}"`);
    err.status = 502;
    throw err;
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  return { buffer, contentType: type };
}

/** Saved settings, or `{}` when the file is absent/corrupt. Never throws. */
async function loadSaved() {
  try {
    const raw = await readFile(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Persist through a temp file + rename so a crash mid-write cannot leave a
 * truncated config that would silently reset every setting on next boot.
 */
async function saveSaved(patch) {
  await mkdir(dirname(CONFIG_PATH), { recursive: true });
  const tmp = `${CONFIG_PATH}.tmp`;
  await writeFile(tmp, JSON.stringify(patch, null, 2), 'utf8');
  await rename(tmp, CONFIG_PATH);
}

/**
 * ComfyUI's queue tuple is [priority, prompt_id, prompt, extra_data, outputs];
 * `/queue` trims it to five elements, so the graph is index 2.
 */
export function readRunning(queue) {
  const running = queue && Array.isArray(queue.queue_running) ? queue.queue_running : [];
  if (!running.length) return { running: null, queueDepth: (queue && Array.isArray(queue.queue_pending) ? queue.queue_pending.length : 0) };
  const item = Array.isArray(running[0]) ? running[0] : null;
  const promptId = item && typeof item[1] === 'string' ? item[1] : null;
  const prompt = item && item[2] && typeof item[2] === 'object' ? item[2] : null;
  const pending = queue && Array.isArray(queue.queue_pending) ? queue.queue_pending.length : 0;
  return { running: promptId ? { promptId, prompt } : null, queueDepth: pending };
}

/** `/api/jobs/{id}` is the only place that distinguishes success from cancel. */
function readJob(job) {
  if (!job || typeof job !== 'object') return null;
  const status = typeof job.status === 'string' ? job.status : null;
  if (!status) return null;
  return {
    status,
    execution_start_time: Number(job.execution_start_time) || null,
    execution_end_time: Number(job.execution_end_time) || null,
  };
}

export function apply(ctx, config) {
  if (!ctx.webServer) return;
  // `base` is what cordis.patch.yml supplies; `saved` is what the Settings page
  // wrote. Merging keeps a patch edit live for any field the UI never touched.
  const base = readConfig(config);
  let cfg = readConfig(config);
  let saved = {};
  let ready = false;

  const tracker = new ComfyProgressTracker({ showFinishedMs: cfg.showFinishedMs });

  let timer = null;
  let stopped = false;
  let inFlight = false;
  let failures = 0;
  let lastJobProbe = 0;
  let jobCache = null;
  // Last diagnostic report from the Client half (see the /api/diag route). Kept
  // so a colour question can be answered by curling a URL instead of guessing:
  // three blind colour fixes in a row is the reason this exists.
  let clientDiag = null;

  // ------------------------------------------------------------ task queue
  //
  // Three cooperating pieces, each with a different refresh cost:
  //
  //   queueState   running + pending, refreshed by the existing poll (the
  //                `/queue` response is already in hand, so this is free)
  //   historyState finished jobs, rate-limited to HISTORY_MIN_INTERVAL_MS
  //   taskCache    per-task prompt + images, filled on demand when a dialog
  //                opens and capped at TASK_CACHE_MAX entries
  //
  // The snapshot exposes only ids and small numbers from these; prompt text and
  // image lists are served per task, because the snapshot is re-sent every
  // 400 ms and must not grow with the length of the user's prompts.
  const HISTORY_MIN_INTERVAL_MS = 2500;
  const TASK_CACHE_MAX = 30;
  const QUEUE_STALE_MS = 15000;

  let queueState = { running: [], pending: [], updatedAt: 0 };
  // Tasks this process has watched run to completion, in the order ComfyUI
  // finished them. Deliberately in-memory only: a reload (the unlag button) or
  // an app restart clears it, so the panel only ever lists what happened in this
  // session. That is the point — a persisted list would mix a previous batch
  // with the current one and there would be no way to tell them apart.
  let historyState = { rows: [], ok: true, updatedAt: 0 };
  let lastHistoryProbe = 0;
  let historyInFlight = false;
  /** promptId -> { prompt, outputs, state, task, cachedAt } */
  const taskCache = new Map();
  /** promptId -> 'running' | 'pending' — what we saw last poll, for edge detection. */
  const lastSeenState = new Map();
  /** promptId -> prompt graph, captured while it was still queued. */
  const promptByPromptId = new Map();
  /** promptId -> round number, assigned on arrival and never revised. */
  const roundByPromptId = new Map();

  // ------------------------------------------------------------ round tracking
  //
  // A "round" is one batch the user submitted. It is NOT inferred from elapsed
  // time: a fast GPU lets someone submit the next batch sooner, and a queue that
  // never drains makes two batches temporally adjacent, so any time threshold
  // has counter-examples.
  //
  // The reliable signal is one this poller can see directly: did the queue go
  // empty before these tasks arrived? A queue that was empty and now has three
  // ids has simply started a new batch — that is an observation, and GPU speed
  // cannot change it. Two batches submitted while the first is still running
  // never empty the queue, so they fall back to ARRIVAL_GAP_MS below.
  let currentRound = 0;
  let lastArrivalAt = 0;
  let queueWasEmptySince = true;

  const TERMINAL_STATES = new Set(['finished', 'failed', 'cancelled']);

  // --------------------------------------------------------- image cache
  //
  // Finished images are held in memory so the dialog keeps working after
  // ComfyUI shuts down. Without this, every thumbnail went through a live
  // `/view` request and stopping ComfyUI emptied every picture in the panel.
  //
  // Deliberately in memory, not on disk: the finished list is already
  // session-scoped, so images that outlived a restart would be orphaned with no
  // list pointing at them.
  /** promptId -> Map<index, { buffer, contentType }> */
  const imageCache = new Map();
  /** promptIds currently being fetched, so concurrent requests share one fetch. */
  const imagePrefetch = new Map();

  /**
   * Trim the image cache to the configured number of tasks.
   *
   * The budget is a task count rather than a byte limit because the payload is
   * a re-encoded webp of unknown size; a count is predictable and is what the
   * settings page can meaningfully offer. The number now comes from
   * `cfg.imageCacheTasks`, so a user rendering very large pictures can lower it
   * (or raise it, at their own memory cost) instead of living with a constant.
   *
   * Eviction is by insertion order (Map keeps it), which approximates
   * least-recently-used closely enough for a cache only read when a dialog
   * opens — `readCachedImage` re-inserts on every hit, so it is genuinely LRU.
   */
  function trimImageCache() {
    const limit = Math.max(0, Number(cfg.imageCacheTasks) || 0);
    while (imageCache.size > limit) {
      const oldest = imageCache.keys().next();
      if (oldest.done) break;
      imageCache.delete(oldest.value);
    }
  }

  function cacheImage(id, index, entry) {
    if (!id || !entry) return;
    // A disabled cache must not accumulate anything at all: skip the store
    // rather than store-then-evict, which would still hold one task.
    if (!(Number(cfg.imageCacheTasks) > 0)) return;
    let perTask = imageCache.get(id);
    if (!perTask) {
      perTask = new Map();
      imageCache.set(id, perTask);
    }
    perTask.set(index, entry);
    // Re-insert so the LRU order reflects use, not first fetch.
    imageCache.delete(id);
    imageCache.set(id, perTask);
    trimImageCache();
  }

  function readCachedImage(id, index) {
    const perTask = imageCache.get(id);
    if (!perTask) return null;
    const hit = perTask.get(index);
    if (!hit) return null;
    // Touch: move the task to the end of the insertion order.
    imageCache.delete(id);
    imageCache.set(id, perTask);
    return hit;
  }

  /**
   * Fetch one image from ComfyUI and keep it.
   *
   * Concurrent callers for the same task share a single fetch: the dialog
   * renders its thumbnails at once, and without this every grid cell would open
   * its own request for a picture that is already on its way.
   *
   * `raw` asks for the ORIGINAL file instead of the webp re-encode. "Copy the
   * original" is only honest if the bytes really are the original: a webp that
   * has been through a lossy re-encode is not, however good it looks (a real
   * 2880x1632 PNG comes out at 6.5 MB and its webp at 0.6 MB — a 10:1 loss).
   * Raw results are NOT cached: they are ten times the size, they are wanted
   * once per copy press, and the 50-task budget is sized for the webp payload.
   */
  async function fetchAndCacheImage(id, index, entry, options) {
    const raw = !!(options && options.raw);
    const images = extractImages(entry && entry.outputs);
    const image = imageAt(images, index);
    if (!image) return null;

    const query = new URLSearchParams({ filename: image.filename, type: image.type });
    if (image.subfolder) query.set('subfolder', image.subfolder);
    // Re-encode to webp (no resize) so a 4K PNG is not carried at full weight.
    // Omitting the parameter is what makes ComfyUI send the stored file as-is.
    if (!raw) query.set('preview', 'webp;90');

    const { buffer, contentType } = await getImage(
      `${cfg.baseUrl}/view?${query.toString()}`,
      // A raw original can be several megabytes, so it gets a longer timeout
      // than a thumbnail: 5 s is generous for a thumbnail and tight for a
      // 4K PNG on a busy disk.
      Math.max(cfg.requestTimeoutMs, raw ? 15000 : 5000),
    );
    // A raw request must not come back as a webp. If it does, upstream served
    // the re-encode anyway (a proxy, a changed ComfyUI, a channel parameter),
    // and handing those bytes to the user while the button says "复制原图"
    // would be exactly the quiet lie the raw path exists to prevent. Failing
    // is better than silently downgrading.
    if (raw && /^image\/webp\b/i.test(String(contentType || ''))) {
      const err = new Error('upstream returned a webp for a raw request');
      err.status = 502;
      throw err;
    }
    const cached = { buffer, contentType };
    if (!raw) cacheImage(id, index, cached);
    return cached;
  }

  /** Every image of a finished task, fetched once so the dialog can open offline. */
  async function prefetchTaskImages(id, entry) {
    if (!id || imagePrefetch.has(id)) return;
    if (imageCache.has(id)) return;
    imagePrefetch.set(id, true);
    try {
      const images = extractImages(entry && entry.outputs);
      for (let i = 0; i < images.length; i += 1) {
        try {
          await fetchAndCacheImage(id, i, entry);
        } catch {
          // One missing file must not abort the rest of the grid.
        }
      }
    } finally {
      imagePrefetch.delete(id);
    }
  }

  function cacheTask(id, entry) {
    if (!id) return;
    taskCache.delete(id);
    taskCache.set(id, entry);
    // Map preserves insertion order, so the first key is the least recently used.
    while (taskCache.size > TASK_CACHE_MAX) {
      const oldest = taskCache.keys().next();
      if (oldest.done) break;
      taskCache.delete(oldest.value);
    }
  }

  function findCachedTask(id) {
    const entry = taskCache.get(id);
    if (!entry) return null;
    // Refresh recency: re-insert so the LRU order reflects actual use rather
    // than mere insertion time.
    taskCache.delete(id);
    taskCache.set(id, entry);
    return entry;
  }

  /**
   * Everything currently known about a task, or null if the id is unknown.
   *
   * An entry cached while the job was still running can never be served as-is:
   * it holds `outputs: null` and `state: 'running'`, and because its prompt is
   * already present the detail fetch would be skipped — the dialog would say
   * "no images" forever. That is exactly the reported bug ("the first two
   * finished tasks have no images, the later three do": the first two were
   * opened while they were still running).
   *
   * So a cached non-terminal entry is only trusted while the task is still in
   * the live queue. Once it is gone from the queue it has finished, and the
   * entry comes back with `stale: true`, which the routes treat as "ask
   * ComfyUI again" rather than as a final answer.
   */
  function lookupTask(id) {
    if (!id) return null;

    const runningRow = queueState.running.find((row) => row.id === id) || null;
    const pendingRow = runningRow ? null : (queueState.pending.find((row) => row.id === id) || null);
    const liveRow = runningRow || pendingRow;

    const cached = findCachedTask(id);
    if (cached) {
      if (TERMINAL_STATES.has(cached.state)) return cached;
      // Still in the live queue: the cached entry matches reality, and the
      // queue's own prompt graph is the freshest copy.
      if (liveRow) {
        const fresh = {
          prompt: liveRow.prompt || cached.prompt,
          outputs: null,
          state: runningRow ? 'running' : 'pending',
          task: cached.task,
          cachedAt: Date.now(),
        };
        cacheTask(id, fresh);
        return fresh;
      }
      // Gone from the queue: the job finished (or failed) since this was
      // cached. Force the caller to fetch the real answer.
      return { ...cached, stale: true };
    }

    if (liveRow) {
      const entry = {
        prompt: liveRow.prompt,
        outputs: null,
        state: runningRow ? 'running' : 'pending',
        task: null,
        cachedAt: Date.now(),
      };
      cacheTask(id, entry);
      return entry;
    }

    const historyRow = historyState.rows.find((row) => row.id === id);
    if (historyRow) {
      // `/history` carries the graph; `/api/jobs` does not. When the graph is
      // already here, the dialog opens without a second round trip.
      const entry = {
        prompt: historyRow.prompt || null,
        outputs: null,
        state: historyRow.state,
        task: historyRow,
        cachedAt: Date.now(),
      };
      cacheTask(id, entry);
      return entry;
    }
    return null;
  }

  /**
   * Notice tasks that left the live queue, and record how they ended.
   *
   * This replaces the old approach of reading ComfyUI's own history. That list
   * mixes everything ComfyUI has ever run with the current batch, so #1..#10
   * could not tell a task from this round apart from one from twenty minutes ago.
   * Watching the queue means the list contains exactly the tasks this session
   * saw run, in the order they finished, and nothing else.
   *
   * A task "leaves the queue" when it was in `running`/`pending` last poll and is
   * in neither now. That transition is what triggers the one `/api/jobs/{id}`
   * lookup needed to learn its outcome, which is cheap because it happens once
   * per task rather than on a timer.
   */
  async function recordFinished() {
    const live = new Set();
    for (const row of queueState.running) live.add(row.id);
    for (const row of queueState.pending) live.add(row.id);

    const gone = [];
    for (const id of lastSeenState.keys()) {
      if (!live.has(id)) gone.push(id);
    }
    if (!gone.length) return;

    historyInFlight = true;
    try {
      for (const id of gone) {
        lastSeenState.delete(id);
        // A task known only from a stale poll (queue cleared while ComfyUI was
        // unreachable) has nothing to report.
        let job = null;
        try {
          job = await getJson(`${cfg.baseUrl}/api/jobs/${encodeURIComponent(id)}`, cfg.requestTimeoutMs);
        } catch {
          job = null;
        }
        const status = job && typeof job.status === 'string' ? job.status : 'completed';
        const state = status === 'failed' ? 'failed'
          : status === 'cancelled' ? 'cancelled'
            : 'finished';
        const startedAt = job ? readTimestamp(job.execution_start_time) : null;
        const finishedAt = job ? readTimestamp(job.execution_end_time) : null;

        const row = {
          id,
          state,
          status,
          // The round was decided at arrival, not here: by the time a task
          // finishes the queue has moved on and the evidence is gone.
          roundIndex: roundByPromptId.get(id) || currentRound || 1,
          durationMs: startedAt !== null && finishedAt !== null ? Math.round(finishedAt - startedAt) : null,
          startedAt,
          finishedAt,
          createdAt: promptByPromptId.has(id) || job ? readTimestamp(job && job.create_time) : null,
          imageCount: job && Number.isFinite(Number(job.previewable_outputs_count))
            ? Number(job.previewable_outputs_count)
            : null,
          prompt: promptByPromptId.get(id) || null,
        };
        promptByPromptId.delete(id);
        roundByPromptId.delete(id);

        // Replace an earlier row for the same id (a task that was cancelled and
        // re-submitted keeps one entry, the newest).
        const existing = historyState.rows.findIndex((r) => r.id === id);
        if (existing >= 0) historyState.rows.splice(existing, 1);
        historyState.rows.push(row);

        // The dialog will want the graph and outputs; keep them so opening it
        // does not need another request.
        if (job) {
          const graph = job.workflow && job.workflow.prompt;
          const entry = {
            prompt: graph && typeof graph === 'object' ? graph : row.prompt,
            outputs: job.outputs && typeof job.outputs === 'object' ? job.outputs : null,
            state,
            task: row,
            cachedAt: Date.now(),
          };
          cacheTask(id, entry);
          // Pull the images down now, while ComfyUI is certainly still up. Not
          // awaited: a slow image must not hold up the next poll, and the panel
          // can already show its thumbnails once this finishes.
          if (state === 'finished') {
            prefetchTaskImages(id, entry).catch(() => {});
          }
        }
      }

      // Keep only the newest `historyCount` rounds' worth; the panel only ever
      // renders that many, and an unbounded list would grow for a long session.
      const limit = Math.max(1, cfg.historyCount);
      if (historyState.rows.length > limit) {
        historyState.rows = historyState.rows.slice(historyState.rows.length - limit);
      }
      historyState.ok = true;
      historyState.updatedAt = Date.now();
    } finally {
      historyInFlight = false;
    }
  }

  /** Epoch milliseconds from a ComfyUI timestamp, or null. */
  function readTimestamp(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  /** Re-derive the effective config from patch defaults + saved overrides. */
  function reapply(nextSaved) {
    saved = nextSaved && typeof nextSaved === 'object' ? nextSaved : {};
    cfg = readConfig({ ...base, ...saved });
    tracker.showFinishedMs = cfg.showFinishedMs;
    // Apply a lowered cache limit at once. Without this the new number would
    // only take effect the next time an image is cached, so a user who just cut
    // the limit would keep holding the old amount of memory until another job
    // finished.
    trimImageCache();
  }

  const snapshot = () => {
    const snap = tracker.last || {};
    return {
      ...snap,
      baseUrl: cfg.baseUrl,
      hideWhenIdle: cfg.hideWhenIdle,
      pollMs: cfg.pollMs,
      accentColor: cfg.accentColor,
      barHeight: cfg.barHeight,
      showSheen: cfg.showSheen,
      // Queue rows: ids, states and small numbers only. Prompt text and image
      // URLs are served per task by /api/task, so this payload stays flat no
      // matter how long the prompts are — it is re-sent every 400 ms.
      queue: buildQueueRows(),
      historyCount: cfg.historyCount,
      historyOk: historyState.ok,
      // Counts, not bytes: the client does not need to know the payload size,
      // but exposing how many tasks are actually held lets the settings page
      // show a truthful statement instead of repeating the configured ceiling.
      imageCacheTasks: cfg.imageCacheTasks,
      imageCacheHeld: imageCache.size,
      // Exposed so the actual painted colour can be inspected from outside
      // instead of inferred from the stylesheet.
      clientDiag,
      serverTime: Date.now(),
    };
  };

  /**
   * The queue block of the snapshot.
   *
   * Running and pending come from the poller; finished rows come from the
   * history fetch, truncated to `historyCount`. `stale` lets the panel say
   * "history unavailable" without hiding the queue it can still see.
   */
  function buildQueueRows() {
    const now = Date.now();
    const rows = [];
    const queueFresh = now - queueState.updatedAt < QUEUE_STALE_MS;
    if (queueFresh) {
      // ComfyUI executes one prompt at a time; a second running row would be
      // a lie the UI cannot represent.
      if (queueState.running.length) {
        rows.push({ id: queueState.running[0].id, state: 'running', index: null });
      }
      for (const row of queueState.pending) {
        rows.push({ id: row.id, state: 'pending', index: row.index });
      }
    }
    if (cfg.historyCount > 0 && historyState.rows.length) {
      // Positions within each round come from execution order; the round itself
      // was decided when the task arrived. Present newest-first because the
      // thing that just finished is what the user is looking for, but `#2.1`
      // keeps meaning "first task of the second batch" wherever it appears.
      const numbered = numberRounds(historyState.rows);
      for (let i = numbered.length - 1; i >= 0; i -= 1) {
        const job = numbered[i];
        if (!job || !job.id) continue;
        rows.push({
          id: job.id,
          state: job.state || 'finished',
          index: null,
          roundIndex: job.roundIndex,
          roundPos: job.roundPos,
          runIndex: job.runIndex,
          durationMs: job.durationMs,
          startedAt: job.startedAt,
          finishedAt: job.finishedAt,
          imageCount: job.imageCount,
        });
      }
    }
    return rows;
  }

  async function pollOnce() {
    if (inFlight || stopped) return;
    inFlight = true;
    try {
      let queue;
      try {
        queue = await getJson(`${cfg.baseUrl}/queue`, cfg.requestTimeoutMs);
      } catch (error) {
        failures += 1;
        // ComfyUI is unreachable, so the queue board is no longer evidence of
        // anything. Clearing it immediately beats letting the panel show a
        // queue that this process can no longer confirm.
        queueState = { running: [], pending: [], updatedAt: 0 };
        tracker.markOffline();
        return;
      }
      failures = 0;
      const { running, queueDepth } = readRunning(queue);

      // The queue board costs nothing extra here: `/queue` is already in hand,
      // and its pending tuples carry the full prompt graphs, so a queued task's
      // dialog opens without another request.
      const board = normalizeQueueEntries(queue);
      queueState = { running: board.running, pending: board.pending, updatedAt: Date.now() };

      // Remember what is in flight and the prompt graph it was submitted with.
      // A queued task's graph is only available from `/queue`; once the task
      // finishes ComfyUI keeps it, but capturing it here means the panel never
      // has to ask twice.
      //
      // Round assignment happens here, at arrival, because that is the only
      // moment the queue's own emptiness is meaningful.
      const arrived = [];
      for (const row of board.running) {
        lastSeenState.set(row.id, 'running');
        if (row.prompt && !promptByPromptId.has(row.id)) promptByPromptId.set(row.id, row.prompt);
        if (!roundByPromptId.has(row.id)) arrived.push(row.id);
      }
      for (const row of board.pending) {
        lastSeenState.set(row.id, 'pending');
        if (row.prompt && !promptByPromptId.has(row.id)) promptByPromptId.set(row.id, row.prompt);
        if (!roundByPromptId.has(row.id)) arrived.push(row.id);
      }

      const liveCount = board.running.length + board.pending.length;
      const now = Date.now();

      if (!arrived.length) {
        // Nothing new. Note whether the queue is empty: that is the fact the
        // next arrival will be judged against.
        if (liveCount === 0) queueWasEmptySince = true;
      } else {
        // A batch starts when the queue was empty just before it, or when the
        // queue never drained but this arrival is clearly separated in time from
        // the previous one. Assign the whole arrival group one round so a
        // multi-prompt batch is never split.
        const startsRound = queueWasEmptySince || (now - lastArrivalAt) > ARRIVAL_GAP_MS;
        if (startsRound || currentRound === 0) {
          currentRound += 1;
        }
        for (const id of arrived) roundByPromptId.set(id, currentRound);
        lastArrivalAt = now;
        queueWasEmptySince = false;
      }

      let bridge = null;
      let logs = null;
      if (running) {
        try {
          bridge = await getJson(`${cfg.baseUrl}/dsh/progress`, cfg.requestTimeoutMs);
        } catch {
          bridge = null;
        }
        if (!bridge || !bridge.nodes) {
          // Fallback: ComfyUI's own log ring carries the tqdm lines that the
          // sampler and the tiled VAE helper write to stderr.
          try {
            logs = parseTqdmDump(await getJson(`${cfg.baseUrl}/internal/logs/raw`, cfg.requestTimeoutMs));
          } catch {
            logs = null;
          }
        }
      }

      let job = null;
      if (!running && tracker.promptId && !tracker.finishedAt) {
        const now = performance.now();
        if (!jobCache || now - lastJobProbe > 900) {
          lastJobProbe = now;
          try {
            jobCache = readJob(await getJson(`${cfg.baseUrl}/api/jobs/${tracker.promptId}`, cfg.requestTimeoutMs));
          } catch {
            jobCache = null;
          }
        }
        job = jobCache;
      }

      tracker.update({ now: performance.now(), running, queueDepth, bridge, logs, job });
      // Record anything that just left the queue. Not awaited: a slow lookup must
      // not delay the progress bar's next sample, and `recordFinished` guards
      // itself against overlapping runs.
      if (!historyInFlight) recordFinished().catch(() => {});
    } finally {
      inFlight = false;
      schedule();
    }
  }

  function schedule() {
    if (stopped) return;
    clearTimeout(timer);
    const status = tracker.last && tracker.last.status;
    let delay = cfg.idlePollMs;
    if (status === 'running' || status === 'queued') delay = cfg.pollMs;
    else if (status === 'offline' && failures > 0) {
      delay = Math.min(cfg.offlineMaxMs, cfg.idlePollMs * Math.pow(1.6, Math.min(failures, 6)));
    }
    timer = setTimeout(() => {
      pollOnce().catch(() => {});
    }, delay);
    // A background poller must never be the reason the process stays alive:
    // without unref() a host shutdown would wait on this timer, and any
    // in-process test would hang forever. The effect's cleanup also clears it.
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  ctx.effect(() => {
    const writeJson = (res, status, value) => {
      const body = JSON.stringify(value);
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(body);
    };

    const readMethod = (req) => String(req.method || '').toUpperCase();

    /**
     * Settings read/write.
     *
     * Both are GET, deliberately: this runtime's desktop shell answers every
     * non-GET/HEAD request on an unclaimed path with 405 before it reaches the
     * route (verified against this build — a POST to the snapshot route returns
     * 405). chirchneg-peak documents the same constraint, so the verb is carried
     * in the query string instead.
     *
     *   GET /comfy-progress/api/config                  -> { ok, effective, defaults, saved }
     *   GET /comfy-progress/api/config?set=<json>&...   -> validate, persist, apply
     *   GET /comfy-progress/api/config?reset=1          -> drop saved overrides
     */
    const disposeConfigRoute = ctx.webServer.register({
      kind: 'exact',
      path: '/comfy-progress/api/config',
      handler: async (req, res) => {
        const verb = readMethod(req);
        if (verb !== 'GET' && verb !== 'HEAD') {
          res.statusCode = 405;
          res.end();
          return;
        }
        if (verb === 'HEAD') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end();
          return;
        }

        let query;
        try {
          query = new URL(req.url || '/', 'http://127.0.0.1').searchParams;
        } catch {
          query = new URLSearchParams();
        }

        try {
          if (query.get('reset') === '1') {
            await saveSaved({});
            reapply({});
            writeJson(res, 200, { ok: true, effective: cfg, defaults: base, saved });
            return;
          }

          const rawSet = query.get('set');
          if (rawSet !== null) {
            let incoming;
            try {
              incoming = JSON.parse(rawSet);
            } catch {
              writeJson(res, 400, { ok: false, error: 'set must be a JSON object' });
              return;
            }
            if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
              writeJson(res, 400, { ok: false, error: 'set must be a JSON object' });
              return;
            }
            // Store the raw request, but only the keys this plugin understands,
            // so a stray field cannot become permanent dead weight.
            const nextSaved = { ...saved };
            for (const key of Object.keys(DEFAULTS)) {
              if (Object.prototype.hasOwnProperty.call(incoming, key)) nextSaved[key] = incoming[key];
            }
            await saveSaved(nextSaved);
            reapply(nextSaved);
            writeJson(res, 200, { ok: true, effective: cfg, defaults: base, saved });
            return;
          }

          writeJson(res, 200, { ok: true, effective: cfg, defaults: base, saved });
        } catch (error) {
          writeJson(res, 500, { ok: false, error: String((error && error.message) || error) });
        }
      },
    });

    /**
     * Client diagnostics sink.
     *
     * The Client half posts what it actually painted (computed colours, whether
     * the fill element was found, the stage list it rendered). Without this the
     * only way to debug a colour problem was to guess from the stylesheet, which
     * failed three times running.
     *
     * GET with the payload in the query string, for the same reason the config
     * route uses GET: this shell answers non-GET on unclaimed paths with 405.
     */
    const disposeDiagRoute = ctx.webServer.register({
      kind: 'exact',
      path: '/comfy-progress/api/diag',
      handler: (req, res) => {
        const write = (status, value) => {
          res.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          });
          res.end(JSON.stringify(value));
        };
        const verb = String(req.method || 'GET').toUpperCase();
        if (verb !== 'GET' && verb !== 'HEAD') {
          res.statusCode = 405;
          res.end();
          return;
        }
        try {
          const query = new URL(req.url || '/', 'http://127.0.0.1').searchParams;
          const raw = query.get('report');
          if (raw) {
            try {
              const parsed = JSON.parse(raw);
              clientDiag = {
                ...(parsed && typeof parsed === 'object' ? parsed : { value: parsed }),
                receivedAt: Date.now(),
              };
            } catch {
              clientDiag = { error: 'report was not JSON', raw: String(raw).slice(0, 500), receivedAt: Date.now() };
            }
          }
          write(200, { ok: true, diag: clientDiag });
        } catch (error) {
          write(500, { ok: false, error: String((error && error.message) || error) });
        }
      },
    });

    /**
     * One task's prompt text and image list, fetched when its dialog opens.
     *
     *   GET /comfy-progress/api/task?id=<promptId>
     *
     * Running and pending ids resolve from the poller's own state with no
     * upstream request at all. A finished id may need `/api/jobs/{id}` — the
     * only endpoint that returns a job's outputs — and that answer is cached,
     * so reopening the same dialog does not hit ComfyUI again.
     */
    const disposeTaskRoute = ctx.webServer.register({
      kind: 'exact',
      path: '/comfy-progress/api/task',
      handler: async (req, res) => {
        const write = (status, value, extraHeaders) => {
          res.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            ...(extraHeaders || {}),
          });
          res.end(JSON.stringify(value));
        };

        const verb = String(req.method || 'GET').toUpperCase();
        if (verb !== 'GET' && verb !== 'HEAD') {
          res.statusCode = 405;
          res.end();
          return;
        }

        let id;
        try {
          id = new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('id');
        } catch {
          id = null;
        }
        if (!id) {
          write(400, { ok: false, error: 'id is required' });
          return;
        }

        try {
          let entry = lookupTask(id);

          // A stale entry was cached while its job was still running: ask
          // ComfyUI for the finished detail instead of serving the snapshot that
          // said "no images yet". Also covers a terminal summary that has no
          // prompt or outputs yet.
          const needsDetail = entry && (entry.stale || (!entry.prompt && !entry.outputs));
          if (needsDetail) {
            try {
              const job = await getJson(
                `${cfg.baseUrl}/api/jobs/${encodeURIComponent(id)}`,
                cfg.requestTimeoutMs,
              );
              if (job && typeof job === 'object') {
                const graph = job.workflow && job.workflow.prompt;
                const status = typeof job.status === 'string' ? job.status : 'completed';
                const state = status === 'in_progress' ? 'running'
                  : status === 'pending' ? 'pending'
                    : status === 'failed' ? 'failed'
                      : status === 'cancelled' ? 'cancelled'
                        : 'finished';
                entry = {
                  prompt: graph && typeof graph === 'object' ? graph : (entry ? entry.prompt : null),
                  outputs: job.outputs && typeof job.outputs === 'object' ? job.outputs : null,
                  state,
                  task: {
                    id,
                    state,
                    status,
                    durationMs: job.execution_start_time && job.execution_end_time
                      ? Math.round(Number(job.execution_end_time) - Number(job.execution_start_time))
                      : null,
                    startedAt: Number(job.execution_start_time) || null,
                    finishedAt: Number(job.execution_end_time) || null,
                    createdAt: Number(job.create_time) || null,
                    imageCount: Number(job.previewable_outputs_count) || null,
                  },
                  cachedAt: Date.now(),
                };
                cacheTask(id, entry);
              }
            } catch {
              // Keep the stale entry: the dialog still shows the prompt and can
              // say the images are unavailable, which beats an error page.
            }
          }

          if (!entry) {
            write(404, { ok: false, error: 'unknown task id' });
            return;
          }

          const summary = summarizeTask({
            id,
            state: entry.state || (entry.task && entry.task.state) || 'finished',
            status: entry.task ? entry.task.status : null,
            prompt: entry.prompt,
            outputs: entry.outputs,
            durationMs: entry.task ? entry.task.durationMs : null,
            finishedAt: entry.task ? entry.task.finishedAt : null,
            createdAt: entry.task ? entry.task.createdAt : null,
          });
          write(200, { ok: true, task: summary });
        } catch (error) {
          write(500, { ok: false, error: String((error && error.message) || error) });
        }
      },
    });

    /**
     * Image proxy for the dialog's thumbnails.
     *
     *   GET /comfy-progress/api/image?id=<promptId>&i=<index>
     *
     * Accepts an id and an index — never a filename. The filename is looked up
     * from the task's own outputs, so a crafted request cannot turn this into a
     * reader for arbitrary files on the ComfyUI host; `imageAt` bounds-checks
     * the index against the list it found.
     *
     * `preview=webp` asks ComfyUI to re-encode (it does not resize), which keeps
     * a 4K PNG from being sent at full size just to fill a 100px thumbnail.
     */
    const disposeImageRoute = ctx.webServer.register({
      kind: 'exact',
      path: '/comfy-progress/api/image',
      handler: async (req, res) => {
        const fail = (status, error) => {
          res.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          });
          res.end(JSON.stringify({ ok: false, error }));
        };

        const verb = String(req.method || 'GET').toUpperCase();
        if (verb !== 'GET' && verb !== 'HEAD') {
          res.statusCode = 405;
          res.end();
          return;
        }

        let params;
        try {
          params = new URL(req.url || '/', 'http://127.0.0.1').searchParams;
        } catch {
          params = new URLSearchParams();
        }
        const id = params.get('id');
        if (!id) {
          fail(400, 'id is required');
          return;
        }
        const index = Number(params.get('i'));
        // `raw=1` returns the stored original instead of the webp re-encode.
        // It deliberately bypasses the memory cache: that cache holds webp, so
        // a cache hit here would hand back exactly the lossy bytes this flag
        // exists to avoid.
        const wantRaw = params.get('raw') === '1';

        try {
          // The cache answers first. That is what keeps the panel usable after
          // ComfyUI shuts down: a finished task's bytes were pulled down when it
          // completed, so no upstream request is needed to show them again.
          const cached = wantRaw ? null : readCachedImage(id, index);
          if (cached) {
            res.writeHead(200, {
              'content-type': cached.contentType,
              'content-length': String(cached.buffer.length),
              // The bytes never change once a job has finished, and they are the
              // whole point of the cache, so let the browser keep them too.
              'cache-control': 'private, max-age=3600',
            });
            res.end(verb === 'HEAD' ? undefined : cached.buffer);
            return;
          }

          let entry = lookupTask(id);
          // Same rule as /api/task: a stale entry (cached while the job was
          // still running) knows no image filenames, so the outputs have to be
          // fetched rather than read from it.
          if (entry && (entry.stale || !entry.outputs)) {
            try {
              const job = await getJson(
                `${cfg.baseUrl}/api/jobs/${encodeURIComponent(id)}`,
                cfg.requestTimeoutMs,
              );
              if (job && job.outputs) {
                const status = typeof job.status === 'string' ? job.status : 'completed';
                const state = status === 'in_progress' ? 'running'
                  : status === 'pending' ? 'pending'
                    : status === 'failed' ? 'failed'
                      : status === 'cancelled' ? 'cancelled'
                        : 'finished';
                entry = { ...entry, outputs: job.outputs, state, stale: false };
                cacheTask(id, entry);
              }
            } catch {
              /* reported below as "no such image" */
            }
          }

          const images = extractImages(entry && entry.outputs);
          const image = imageAt(images, index);
          if (!image) {
            fail(404, 'no such image');
            return;
          }

          // Not cached: fetch once and keep it, so a second view — and any view
          // after ComfyUI goes away — is served from memory. A raw request is
          // not kept: it is ten times the size and is wanted once per press.
          const fetched = await fetchAndCacheImage(id, index, entry, { raw: wantRaw });

          res.writeHead(200, {
            'content-type': fetched.contentType,
            'content-length': String(fetched.buffer.length),
            // A finished job's files never change, so the browser may cache
            // them; a running job's preview may, so use no-store for that.
            // A raw original is never cached here either — it is fetched fresh
            // so that "copy the original" cannot be served from a stale copy.
            'cache-control': (wantRaw || entry.state !== 'finished')
              ? 'no-store'
              : 'private, max-age=3600',
          });
          res.end(verb === 'HEAD' ? undefined : fetched.buffer);
        } catch (error) {
          const status = error && Number(error.status) === 404 ? 404 : 502;
          // A finished task whose image is not cached and cannot be fetched means
          // ComfyUI is gone. Say so plainly instead of surfacing a raw network
          // error, because the user cannot do anything about "ECONNREFUSED".
          const offline = status === 502;
          fail(
            status,
            offline
              ? 'ComfyUI 未连接，这张图没有缓存'
              : // A 404 here means the file is no longer on the ComfyUI host —
                // the job is recorded but its output was deleted or moved.
                '原图已被删除或移动',
          );
        }
      },
    });

    const disposeRoute = ctx.webServer.register({
      kind: 'exact',
      path: '/comfy-progress/api/snapshot',
      handler: (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.statusCode = 405;
          res.end();
          return;
        }
        const body = JSON.stringify(snapshot());
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
      },
    });

    stopped = false;
    // Pick up anything the user saved in a previous session, then start polling.
    loadSaved()
      .then((value) => {
        if (stopped) return;
        ready = true;
        reapply(value);
      })
      .catch(() => {})
      .finally(() => {
        if (stopped) return;
        pollOnce().catch(() => {});
      });

    return () => {
      stopped = true;
      clearTimeout(timer);
      timer = null;
      taskCache.clear();
      // Release the image buffers explicitly. They are the largest thing this
      // plugin holds, and a reload (the unlag button) would otherwise wait for
      // the GC while a new generation starts filling its own cache.
      imageCache.clear();
      imagePrefetch.clear();
      disposeRoute();
      disposeConfigRoute();
      disposeDiagRoute();
      disposeTaskRoute();
      disposeImageRoute();
    };
  }, 'comfy-progress: routes and poller');
}
