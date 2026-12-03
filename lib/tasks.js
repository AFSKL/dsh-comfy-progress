/**
 * dsh-comfy-progress — task queue helpers.
 *
 * The Host half polls ComfyUI's `/queue`, `/api/jobs` and `/history`; these
 * functions turn those three very different payloads into one row shape, and
 * pull the positive/negative prompt text out of an API-format graph.
 *
 * Everything here is deterministic and I/O free, like `lib/pure.js`, so
 * `node --test` can drive it with captured payloads. No third-party imports:
 * this package installs as a junction, so Node would resolve them from the
 * workspace instead of the profile.
 */
import { topologicalOrder } from './pure.js';

/**
 * Input keys that hold user-authored prompt text, most specific first.
 *
 * ComfyUI has no single "prompt" field — each encoder names its own:
 *   CLIPTextEncode          text
 *   TextEncodeQwenImageEdit prompt
 *   CLIPTextEncodeSDXL      text_g / text_l   (global / local)
 *   CLIPTextEncodeFlux      t5xxl / clip_l
 * Picking in this order means one encoder node yields one readable string
 * rather than a concatenation of half-overlapping ones.
 *
 * `t5xxl` precedes `clip_l` on purpose: in a Flux graph T5 carries the full
 * descriptive sentence and clip_l usually repeats it in shorthand, so the T5
 * side is the one a person actually recognises.
 */
const TEXT_KEYS = ['text', 'prompt', 'text_g', 't5xxl', 'clip_l'];

/** A sampler is anything that consumes conditioning; the name is only a hint. */
const SAMPLER_RE = /Sampler/;

/** Upstream search limits: a graph is a DAG, but bad data can contain cycles. */
const MAX_UPSTREAM_HOPS = 6;
const MAX_UPSTREAM_NODES = 48;

/** Prompts are user text of unknown length; cap what can reach the browser. */
const MAX_PROMPT_LENGTH = 20000;

/** Queue rows: a runaway pending list must not become an unbounded payload. */
export const MAX_PENDING_ROWS = 50;
export const MAX_HISTORY_ROWS = 50;

/**
 * `<input type=number>` in the Settings page sends strings; stay tolerant.
 *
 * `null` is rejected up front rather than coerced: `Number(null)` is `0`, which
 * would silently mean "show no history" instead of "use the default".
 */
function toInt(value, min, max, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** ComfyUI links are `[nodeId, outputSlot]`; anything else is a literal value. */
function isLink(value) {
  return Array.isArray(value) && typeof value[0] === 'string' && value[0] !== '';
}

function clipText(text) {
  const value = String(text);
  return value.length > MAX_PROMPT_LENGTH ? value.slice(0, MAX_PROMPT_LENGTH) : value;
}

/** The first readable prompt string on a node, or null. */
function readNodeText(node) {
  const inputs = node && node.inputs;
  if (!inputs || typeof inputs !== 'object') return null;
  for (const key of TEXT_KEYS) {
    const value = inputs[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}

/**
 * The node whose `pins` name the prompt and the anti-prompt.
 *
 * Not every class matching /Sampler/ takes `positive`/`negative`
 * (`KSamplerSelect` matches but consumes nothing), and some third-party
 * samplers use different names. So the graph decides: a candidate must
 * actually declare a `positive` input, and a name match only breaks ties.
 */
export function findSamplerId(prompt) {
  if (!prompt || typeof prompt !== 'object') return null;
  let fallback = null;
  for (const id of topologicalOrder(prompt)) {
    const node = prompt[id];
    const inputs = node && node.inputs;
    if (!inputs || typeof inputs !== 'object') continue;
    if (!Object.prototype.hasOwnProperty.call(inputs, 'positive')) continue;
    if (SAMPLER_RE.test(String(node.class_type || ''))) return id;
    if (!fallback) fallback = id;
  }
  return fallback;
}

/**
 * Walk upstream from a conditioning link until a node carries prompt text.
 *
 * A sampler's `positive` usually points straight at a CLIPTextEncode, but it
 * can also point at a chain (ConditioningCombine → ConditioningSetArea →
 * CLIPTextEncode). Breadth-first, so the nearest text wins over a deeper
 * decoy such as the negative branch of a combined conditioning.
 */
export function resolvePromptLink(prompt, link) {
  if (!prompt || typeof prompt !== 'object' || !isLink(link)) return null;
  const startId = link[0];
  const seen = new Set();
  const queue = [{ id: startId, hops: 0 }];
  while (queue.length) {
    const current = queue.shift();
    if (seen.has(current.id) || current.hops > MAX_UPSTREAM_HOPS) continue;
    seen.add(current.id);
    if (seen.size > MAX_UPSTREAM_NODES) break;

    const node = prompt[current.id];
    if (!node || typeof node !== 'object') continue;

    const text = readNodeText(node);
    if (text) {
      return {
        text: clipText(text),
        nodeId: current.id,
        classType: typeof node.class_type === 'string' ? node.class_type : null,
      };
    }

    const inputs = node.inputs;
    if (!inputs || typeof inputs !== 'object') continue;
    for (const key of Object.keys(inputs)) {
      const ref = inputs[key];
      if (isLink(ref)) queue.push({ id: ref[0], hops: current.hops + 1 });
    }
  }
  return null;
}

/**
 * Positive and negative prompt text for one API-format graph.
 *
 * `negativeMissing` is not an error: many workflows — and every workflow built
 * for a distilled model whose negative is a hard-coded empty string — simply
 * have no negative conditioning. The dialog uses this flag to omit the whole
 * section instead of rendering an empty box.
 *
 * `source` records how the text was found, so a surprising result can be
 * explained without opening the graph:
 *   'sampler'  — read from the sampler's own positive/negative inputs
 *   'fallback' — no sampler found; the first text node in run order was used
 *   'none'     — the graph carries no prompt text at all
 */
export function extractPrompts(prompt) {
  const result = {
    positive: null,
    negative: null,
    positiveNode: null,
    negativeNode: null,
    negativeMissing: true,
    source: 'none',
  };
  if (!prompt || typeof prompt !== 'object') return result;

  const samplerId = findSamplerId(prompt);
  if (samplerId) {
    const inputs = prompt[samplerId] && prompt[samplerId].inputs;
    const positive = resolvePromptLink(prompt, inputs && inputs.positive);
    const negative = resolvePromptLink(prompt, inputs && inputs.negative);
    if (positive || negative) {
      result.positive = positive ? positive.text : null;
      result.positiveNode = positive ? positive.nodeId : null;
      result.negative = negative ? negative.text : null;
      result.negativeNode = negative ? negative.nodeId : null;
      result.negativeMissing = !negative;
      result.source = 'sampler';
      return result;
    }
  }

  // No sampler, or its conditioning resolved to nothing: fall back to the first
  // text-bearing node in expected execution order. Only the positive side is
  // filled, because with no sampler there is no way to tell which is which —
  // guessing would be worse than saying "negative: missing".
  for (const id of topologicalOrder(prompt)) {
    const node = prompt[id];
    const text = readNodeText(node);
    if (text) {
      result.positive = clipText(text);
      result.positiveNode = id;
      result.source = 'fallback';
      return result;
    }
  }
  return result;
}

// ---------------------------------------------------------------- queue rows

/** `/queue` items are `[priority, promptId, prompt, extraData, outputs]`. */
function readQueueTuple(item, state) {
  if (!Array.isArray(item)) return null;
  const id = typeof item[1] === 'string' && item[1] ? item[1] : null;
  if (!id) return null;
  const priority = Number(item[0]);
  return {
    id,
    state,
    prompt: item[2] && typeof item[2] === 'object' ? item[2] : null,
    priority: Number.isFinite(priority) ? priority : 0,
    index: null,
  };
}

/**
 * Running and pending rows, in the order ComfyUI will execute them.
 *
 * The queue is a heap ordered by `priority`, and `PromptServer` assigns an
 * increasing counter, so a smaller priority was submitted earlier. A batch of
 * prompts is therefore *not* necessarily in array order — sorting on the
 * priority is what makes "#2" mean "runs second". `front: true` submissions
 * get a negative counter and correctly sort ahead of the batch.
 */
export function normalizeQueueEntries(queue) {
  const runningRaw = Array.isArray(queue && queue.queue_running) ? queue.queue_running : [];
  const pendingRaw = Array.isArray(queue && queue.queue_pending) ? queue.queue_pending : [];

  const running = [];
  for (const item of runningRaw) {
    const row = readQueueTuple(item, 'running');
    if (row) running.push(row);
  }

  const pending = [];
  for (const item of pendingRaw) {
    const row = readQueueTuple(item, 'pending');
    if (row) pending.push(row);
  }
  pending.sort((a, b) => a.priority - b.priority);
  const capped = pending.slice(0, MAX_PENDING_ROWS);
  capped.forEach((row, i) => {
    row.index = i + 1;
  });

  return { running, pending: capped };
}

// -------------------------------------------------------------- job history

/**
 * `/api/jobs` statuses → the four states the panel renders.
 *
 * `in_progress`/`pending` should not appear in a history query, but the
 * endpoint returns whatever matches the filter; mapping them keeps one row
 * shape for every source instead of an "unknown" bucket.
 */
function mapStatus(status) {
  switch (String(status || '')) {
    case 'in_progress':
      return 'running';
    case 'pending':
      return 'pending';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'finished';
  }
}

function readDuration(start, end) {
  const a = Number(start);
  const b = Number(end);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return null;
  return Math.round(b - a);
}

function readTime(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * `GET /api/jobs` — the lightweight path.
 *
 * Each job summary carries id, status, timings and output *counts*, but not the
 * prompt graph, which is why the snapshot stays small. Details are fetched per
 * task only when the dialog opens.
 */
export function normalizeJobsResponse(json) {
  const jobs = json && Array.isArray(json.jobs) ? json.jobs : [];
  const rows = [];
  for (const job of jobs) {
    if (!job || typeof job !== 'object') continue;
    const id = typeof job.id === 'string' && job.id ? job.id : null;
    if (!id) continue;
    const status = typeof job.status === 'string' ? job.status : 'completed';
    const previewable = Number(job.previewable_outputs_count);
    rows.push({
      id,
      state: mapStatus(status),
      status,
      durationMs: readDuration(job.execution_start_time, job.execution_end_time),
      // Execution start, not create_time: a batch of prompts submitted together
      // shares a create_time to within a few hundred milliseconds, but ComfyUI
      // runs them one at a time, so only the start stamp orders them.
      startedAt: readTime(job.execution_start_time),
      finishedAt: readTime(job.execution_end_time),
      createdAt: readTime(job.create_time),
      imageCount: Number.isFinite(previewable) && previewable >= 0 ? previewable : null,
      prompt: null,
    });
  }
  return rows;
}

/** Targets of every history entry, used to decide if a detail fetch is needed. */
function countImages(outputs) {
  if (!outputs || typeof outputs !== 'object') return 0;
  let count = 0;
  for (const nodeId of Object.keys(outputs)) {
    const node = outputs[nodeId];
    const items = node && node.images;
    if (Array.isArray(items)) count += items.length;
  }
  return count;
}

/**
 * `GET /history` — the fallback when `/api/jobs` is unavailable (older builds).
 *
 * The history entry keeps the raw execution messages rather than flattened
 * timings, and its `prompt` value is the five-element queue tuple, so the graph
 * is at index 2. Both are unwrapped here so callers see the same row shape that
 * `normalizeJobsResponse` produces.
 */
export function normalizeHistoryResponse(json) {
  const rows = [];
  if (!json || typeof json !== 'object') return rows;
  for (const key of Object.keys(json)) {
    const entry = json[key];
    if (!entry || typeof entry !== 'object') continue;

    const tuple = entry.prompt;
    const tupleId = Array.isArray(tuple) && typeof tuple[1] === 'string' ? tuple[1] : null;
    const id = tupleId || (typeof key === 'string' && key ? key : null);
    if (!id) continue;

    const graph = Array.isArray(tuple) && tuple[2] && typeof tuple[2] === 'object' ? tuple[2] : null;
    const extra = Array.isArray(tuple) && tuple[3] && typeof tuple[3] === 'object' ? tuple[3] : {};
    const outputs = entry.outputs && typeof entry.outputs === 'object' ? entry.outputs : null;

    const statusInfo = entry.status && typeof entry.status === 'object' ? entry.status : {};
    const messages = Array.isArray(statusInfo.messages) ? statusInfo.messages : [];
    let start = null;
    let end = null;
    let failed = false;
    let interrupted = false;
    for (const message of messages) {
      if (!Array.isArray(message) || message.length < 2) continue;
      const eventName = message[0];
      const data = message[1];
      if (!data || typeof data !== 'object') continue;
      if (eventName === 'execution_start') start = readTime(data.timestamp);
      else if (
        eventName === 'execution_success' ||
        eventName === 'execution_error' ||
        eventName === 'execution_interrupted'
      ) {
        end = readTime(data.timestamp);
        if (eventName === 'execution_error') failed = true;
        if (eventName === 'execution_interrupted') interrupted = true;
      }
    }

    const status = interrupted ? 'cancelled' : failed ? 'failed' : 'completed';
    rows.push({
      id,
      state: mapStatus(status),
      status,
      durationMs: readDuration(start, end),
      startedAt: start,
      finishedAt: end,
      createdAt: readTime(extra.create_time),
      imageCount: outputs ? countImages(outputs) : null,
      prompt: graph,
    });
  }
  return rows;
}

// ------------------------------------------------------------------- images

/** A stable sort that keeps "node 2" before "node 10". */
function compareNodeIds(a, b) {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return String(a).localeCompare(String(b));
}

/**
 * Every image a job produced, as `{ filename, subfolder, type }`.
 *
 * Sorted by node id so the grid order is stable across polls, and saved output
 * files come before `temp` previews: when a workflow has both a PreviewImage and
 * a SaveImage, the saved file is the one worth showing first.
 */
export function extractImages(outputs) {
  const images = [];
  if (!outputs || typeof outputs !== 'object') return images;
  for (const nodeId of Object.keys(outputs).sort(compareNodeIds)) {
    const node = outputs[nodeId];
    if (!node || typeof node !== 'object') continue;
    const items = node.images;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const filename = typeof item.filename === 'string' ? item.filename : null;
      if (!filename) continue;
      images.push({
        filename,
        subfolder: typeof item.subfolder === 'string' ? item.subfolder : '',
        type: typeof item.type === 'string' && item.type ? item.type : 'output',
      });
    }
  }
  images.sort((a, b) => (a.type === 'output' ? 0 : 1) - (b.type === 'output' ? 0 : 1));
  return images;
}

/** Bounds-checked image lookup; the `/api/image` route forwards only this. */
export function imageAt(images, index) {
  if (!Array.isArray(images)) return null;
  // `Number(null)`, `Number('')` and `Number([])` are all 0, so a missing query
  // parameter would otherwise quietly mean "the first image" instead of an
  // error. Only a real number or a numeric string is admitted.
  if (typeof index === 'number') {
    if (!Number.isInteger(index)) return null;
  } else if (typeof index === 'string' && /^\d+$/.test(index.trim())) {
    index = Number(index.trim());
  } else {
    return null;
  }
  if (index < 0 || index >= images.length) return null;
  const item = images[index];
  if (!item || typeof item !== 'object') return null;
  if (typeof item.filename !== 'string' || !item.filename) return null;
  return item;
}

/**
 * Order finished jobs the way they actually ran, and number them.
 *
 * `/api/jobs` sorts by create_time by default, which is useless for a batch:
 * submitting six prompts at once stamps all six within a few hundred
 * milliseconds, while the runs themselves are minutes apart. The execution
 * start stamp is what says "this one ran first", so it is the sort key.
 *
 * The result is ascending — oldest run first — and each row carries `runIndex`,
 * the 1-based position in that order. The panel shows the newest run at the top
 * but keeps the true number, so "which one finished already" and "how many have
 * run" are both answerable at a glance.
 */
export function orderFinished(rows) {
  const list = Array.isArray(rows) ? rows.slice() : [];
  list.sort((a, b) => {
    const ta = a && Number.isFinite(a.startedAt) ? a.startedAt : (a && a.createdAt) || 0;
    const tb = b && Number.isFinite(b.startedAt) ? b.startedAt : (b && b.createdAt) || 0;
    if (ta !== tb) return ta - tb;
    // Stable fallback so two identical stamps still order predictably.
    return String((a && a.id) || '').localeCompare(String((b && b.id) || ''));
  });
  list.forEach((row, i) => {
    if (row) row.runIndex = i + 1;
  });
  return list;
}

/**
 * Normalise one task into everything the dialog renders.
 *
 * Kept as a single function so `/api/task` cannot drift from the shape the
 * Client expects: the tests feed the same inputs and assert the same keys.
 */
export function summarizeTask(input) {
  const source = input && typeof input === 'object' ? input : {};
  const prompt = source.prompt && typeof source.prompt === 'object' ? source.prompt : null;
  const prompts = extractPrompts(prompt);
  const images = extractImages(source.outputs);
  return {
    id: typeof source.id === 'string' ? source.id : '',
    state: typeof source.state === 'string' ? source.state : 'finished',
    status: typeof source.status === 'string' ? source.status : null,
    positive: prompts.positive,
    negative: prompts.negative,
    negativeMissing: prompts.negativeMissing,
    promptSource: prompts.source,
    images,
    imageCount: images.length,
    durationMs: Number.isFinite(Number(source.durationMs)) && source.durationMs !== null
      ? Math.round(Number(source.durationMs))
      : null,
    finishedAt: readTime(source.finishedAt),
    createdAt: readTime(source.createdAt),
  };
}

// ------------------------------------------------------------------ snapshot

/**
 * The queue block of `/comfy-progress/api/snapshot`.
 *
 * Deliberately carries no prompt text and no image URLs: this payload is
 * re-sent every 400 ms, so it holds identifiers and small numbers only. The
 * Client asks for the rest per task, on demand.
 */
export function snapshotQueue(input) {
  const source = input && typeof input === 'object' ? input : {};
  const running = Array.isArray(source.running) ? source.running : [];
  const pending = Array.isArray(source.pending) ? source.pending : [];
  const finished = Array.isArray(source.finished) ? source.finished : [];
  const historyLimit = toInt(source.historyLimit, 0, MAX_HISTORY_ROWS, 10);

  const rows = [];
  // ComfyUI runs one prompt at a time; anything beyond the first is noise.
  if (running.length) rows.push({ id: running[0].id, state: 'running', index: null });
  for (const row of pending) {
    if (rows.length >= MAX_PENDING_ROWS + 1) break;
    rows.push({ id: row.id, state: 'pending', index: row.index });
  }
  for (let i = 0; i < finished.length && i < historyLimit; i += 1) {
    const job = finished[i];
    if (!job || !job.id) continue;
    rows.push({
      id: job.id,
      state: job.state || 'finished',
      index: null,
      durationMs: job.durationMs,
      finishedAt: job.finishedAt,
    });
  }
  return rows;
}
