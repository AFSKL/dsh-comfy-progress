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

function readTime(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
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
 * How far apart two submissions must be to count as different rounds.
 *
 * Measured on live data: prompts in one batch are submitted 300-500 ms apart,
 * while separate batches sit minutes apart (a real sample showed 20 minutes).
 * 90 seconds separates those by three orders of magnitude, so this is not a
 * finely tuned threshold — anything from a few seconds to a few minutes works.
 */
export const BATCH_GAP_MS = 90_000;

/**
 * Group finished jobs into "rounds" — batches submitted together.
 *
 * A round is what a user means by "I ran six images, then I ran four more".
 * ComfyUI has no round id, so it is inferred from submission times.
 *
 * `create_time` is the right key rather than execution start: a round is about
 * when the user submitted, and a batch shares its create_time to within a second
 * while its members execute minutes apart.
 *
 * Mutates and returns the same rows, each carrying:
 *   roundIndex  1-based round number, oldest first
 *   roundPos    1-based position within the round, in execution order
 *   runIndex    same as roundPos, kept so older callers still work
 */
export function groupIntoRounds(rows) {
  const list = Array.isArray(rows) ? rows.slice() : [];

  /** Submission time, falling back to execution start for a row without one. */
  function submittedAt(row) {
    const created = readTime(row && row.createdAt);
    if (created !== null) return created;
    return readTime(row && row.startedAt) || 0;
  }

  /** Whether a row carries any usable timing at all. */
  function hasTiming(row) {
    return readTime(row && row.createdAt) !== null || readTime(row && row.startedAt) !== null;
  }

  // Sort by submission time so adjacency is meaningful. A row with no timing at
  // all sorts last rather than first: it is going to become its own round
  // anyway, and putting it at the front would make the *first real* round look
  // like round 2.
  list.sort((a, b) => {
    const ha = hasTiming(a);
    const hb = hasTiming(b);
    if (ha !== hb) return ha ? -1 : 1;
    const ta = submittedAt(a);
    const tb = submittedAt(b);
    if (ta !== tb) return ta - tb;
    return String((a && a.id) || '').localeCompare(String((b && b.id) || ''));
  });

  let roundIndex = 0;
  let previous = null;

  for (const row of list) {
    if (!row) continue;
    const at = submittedAt(row);
    const hasTime = hasTiming(row);

    // A gap larger than BATCH_GAP_MS means the user started a new batch. Rows
    // with no timestamp at all get a round of their own rather than being
    // silently folded into the previous one.
    const startsNewRound = previous === null || !hasTime || at - previous > BATCH_GAP_MS;

    if (startsNewRound) {
      roundIndex += 1;
    }

    row.roundIndex = roundIndex;
    if (!hasTime) previous = null; // the next row must not chain off this one
    else previous = at;
  }

  // Within a round the display order is execution order, so `#2.1` provably ran
  // before `#2.2`. Both the flat `runIndex` and the dotted `roundPos` come from
  // this pass: numbering them at submission time would claim a task ran before
  // one that actually preceded it, because ComfyUI executes a batch in priority
  // order, which is not necessarily submission order.
  const byRound = new Map();
  for (const row of list) {
    if (!row) continue;
    if (!byRound.has(row.roundIndex)) byRound.set(row.roundIndex, []);
    byRound.get(row.roundIndex).push(row);
  }
  for (const members of byRound.values()) {
    members.sort((a, b) => {
      const sa = readTime(a.startedAt) || 0;
      const sb = readTime(b.startedAt) || 0;
      if (sa !== sb) return sa - sb;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
    members.forEach((row, i) => {
      row.roundPos = i + 1;
      row.runIndex = i + 1;
    });
  }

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
