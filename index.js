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

  /** Re-derive the effective config from patch defaults + saved overrides. */
  function reapply(nextSaved) {
    saved = nextSaved && typeof nextSaved === 'object' ? nextSaved : {};
    cfg = readConfig({ ...base, ...saved });
    tracker.showFinishedMs = cfg.showFinishedMs;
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
      // Exposed so the actual painted colour can be inspected from outside
      // instead of inferred from the stylesheet.
      clientDiag,
      serverTime: Date.now(),
    };
  };

  async function pollOnce() {
    if (inFlight || stopped) return;
    inFlight = true;
    try {
      let queue;
      try {
        queue = await getJson(`${cfg.baseUrl}/queue`, cfg.requestTimeoutMs);
      } catch (error) {
        failures += 1;
        tracker.markOffline();
        return;
      }
      failures = 0;
      const { running, queueDepth } = readRunning(queue);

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
      disposeRoute();
      disposeConfigRoute();
      disposeDiagRoute();
    };
  }, 'comfy-progress: routes and poller');
}
