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
 *   PrimitiveStringMultiline value           (a bare string source)
 * Picking in this order means one encoder node yields one readable string
 * rather than a concatenation of half-overlapping ones.
 *
 * `t5xxl` precedes `clip_l` on purpose: in a Flux graph T5 carries the full
 * descriptive sentence and clip_l usually repeats it in shorthand, so the T5
 * side is the one a person actually recognises.
 *
 * `value` is listed last because it is the most generic name in ComfyUI — any
 * primitive carries it, numeric and boolean ones included. It only wins when
 * nothing more specific is present, and `readNodeText` additionally requires the
 * value to be a non-empty string.
 */
const TEXT_KEYS = ['text', 'prompt', 'text_g', 't5xxl', 'clip_l', 'value'];

/**
 * Nodes that JOIN their string inputs rather than choose between them.
 *
 * Third-party workflows routinely split one prompt into several editable pieces
 * and concatenate them back (a "fixed quality" block, an artist block, a scene
 * block). Returning only the first branch would show a fragment as if it were
 * the whole prompt, so these are evaluated in full and joined with the node's
 * own `delimiter`.
 *
 * Matched by class name, because the API format carries no type information.
 */
const CONCAT_RE = /^(?:StringConcatenate|StringJoin|TextConcatenate|StringConcat)$/;

/**
 * Nodes that PASS THROUGH one string, optionally transformed.
 *
 * A trim/replace/regex node sits between the text and the encoder in the same
 * third-party graphs. The transformation is irrelevant to reading the prompt, so
 * the input is followed through and its result returned unchanged — except for
 * `StringTrim`, whose effect (dropping leading/trailing whitespace) is applied so
 * the text reads the way the encoder will see it.
 */
const PASSTHROUGH_RE = /^(?:StringTrim|StringReplace|StringRegex|StringFormat|StringSubstring)$/;

/**
 * Text encoders, whose own text input may itself be a chain.
 *
 * These matter because the chain is usually anchored at an encoder rather than
 * at the primitive: `CLIPTextEncode.text` may point at a StringTrim, which points
 * at a concatenation. The encoder also has a `clip` link, so the generic
 * "exactly one upstream link" relay rule does not apply to it — without this
 * list the whole chain resolves to nothing and the reader silently falls back to
 * grabbing a single fragment.
 */
const ENCODER_RE = /^(?:CLIPTextEncode|TextEncodeQwenImageEdit|TextEncode|CLIPTextEncodeSDXL|CLIPTextEncodeFlux)/;

/** A sampler is anything that consumes conditioning; the name is only a hint. */
const SAMPLER_RE = /Sampler/;

/** Upstream search limits: a graph is a DAG, but bad data can contain cycles. */
const MAX_UPSTREAM_HOPS = 6;
const MAX_UPSTREAM_NODES = 48;

/** String-chain evaluation limits, separate from the BFS ones above. */
const MAX_CHAIN_DEPTH = 24;
const MAX_CHAIN_NODES = 128;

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
 * Resolve one input to the text it will produce, following string chains.
 *
 * Returns `{ text, nodeId, classType }` or null. This is the part that used to
 * be missing: a graph may put its prompt behind
 *
 *     CLIPTextEncode.text -> StringTrim -> StringConcatenate -> PrimitiveString…
 *
 * where no single node in the path holds the whole string. Walking the chain
 * breadth-first and stopping at "the first node that has text" found nothing at
 * all, because none of those intermediate nodes has a literal — they only have
 * links.
 *
 * The walk is depth-first and joins branches, so a concatenation of three
 * editable prompt blocks comes back as one string in the order the graph joins
 * them.
 */
function evaluateString(prompt, link, state, depth) {
  if (!prompt || typeof prompt !== 'object') return null;
  if (!isLink(link)) {
    // A literal string in the input slot is already the answer.
    return typeof link === 'string' && link.trim()
      ? { text: link, nodeId: null, classType: null }
      : null;
  }
  if (depth > MAX_CHAIN_DEPTH) return null;
  if (state.nodes > MAX_CHAIN_NODES) return null;

  const nodeId = link[0];
  if (state.visiting.has(nodeId)) return null; // cycle
  const node = prompt[nodeId];
  if (!node || typeof node !== 'object') return null;

  state.nodes += 1;
  state.visiting.add(nodeId);
  try {
    const classType = typeof node.class_type === 'string' ? node.class_type : '';
    const inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : {};

    // A node that joins several strings: evaluate every branch and join them
    // with its own delimiter, so the result matches what the encoder receives.
    if (CONCAT_RE.test(classType)) {
      const delimiter = typeof inputs.delimiter === 'string' ? inputs.delimiter : '';
      // Branch inputs are conventionally named string_a/string_b, but the order
      // that matters is the node's own; Object.keys preserves it from the JSON.
      const branches = Object.keys(inputs)
        .filter((key) => key !== 'delimiter')
        .map((key) => evaluateString(prompt, inputs[key], state, depth + 1))
        .filter(Boolean);
      if (!branches.length) return null;
      // Empty pieces must not leave stray delimiters behind: the fixture has an
      // intentionally blank "extra negative" input.
      const parts = branches.map((b) => b.text).filter((t) => t && t.trim());
      if (!parts.length) return null;
      return {
        text: parts.join(delimiter),
        nodeId,
        classType,
      };
    }

    // A node that transforms one string: follow it through. Trimming is applied
    // because that is what the encoder will see.
    if (PASSTHROUGH_RE.test(classType)) {
      const source = inputs.string !== undefined ? inputs.string
        : inputs.text !== undefined ? inputs.text
          : Object.values(inputs).find((v) => isLink(v));
      const inner = evaluateString(prompt, source, state, depth + 1);
      if (!inner) return null;
      const text = /^StringTrim$/.test(classType) ? inner.text.trim() : inner.text;
      return { text, nodeId, classType };
    }

    // An encoder: its own literal text wins, otherwise its text input may itself
    // be a chain that has to be evaluated. `clip` is deliberately not followed —
    // that is the model, not the prompt.
    if (ENCODER_RE.test(classType)) {
      const own = readNodeText(node);
      if (own) return { text: own, nodeId, classType };
      if (isLink(inputs.text)) {
        const inner = evaluateString(prompt, inputs.text, state, depth + 1);
        if (inner) return { text: inner.text, nodeId, classType };
      }
      return null;
    }

    // Anything else: its own literal text wins, otherwise follow a single
    // upstream link if there is exactly one (a plain relay node).
    const own = readNodeText(node);
    if (own) return { text: own, nodeId, classType };

    const links = Object.values(inputs).filter((v) => isLink(v));
    if (links.length === 1) {
      const inner = evaluateString(prompt, links[0], state, depth + 1);
      if (inner) return { text: inner.text, nodeId, classType };
    }
    return null;
  } finally {
    state.visiting.delete(nodeId);
  }
}

/**
 * Text reachable from one input slot, following concatenation and passthrough
 * chains.
 */
export function resolveStringLink(prompt, link) {
  const state = { visiting: new Set(), nodes: 0 };
  const found = evaluateString(prompt, link, state, 0);
  if (!found || !found.text || !found.text.trim()) return null;
  return {
    text: clipText(found.text),
    nodeId: found.nodeId,
    classType: found.classType,
  };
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

  // First try the string evaluator: it resolves concatenation and passthrough
  // chains in full, which is the only way to read a graph that assembles its
  // prompt from several pieces.
  const viaChain = resolveStringLink(prompt, link);
  if (viaChain) return viaChain;

  // Then fall back to the breadth-first walk. This exists for conditioning
  // chains, which carry *conditioning* rather than text (ConditioningCombine,
  // ConditioningSetArea) and therefore need "the nearest node that has text"
  // rather than "evaluate this whole expression". The nearest text also wins
  // over a deeper decoy such as the negative branch of a combined conditioning,
  // which is the right reading for those nodes.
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
 * Fallback gap for when the queue never empties.
 *
 * The primary signal is "the queue was empty, then new tasks arrived" — that is
 * an observation, not an estimate, and no amount of GPU speed changes it. This
 * constant only covers the other case: a user keeps queueing so the queue never
 * drains, and two batches therefore cannot be told apart by emptiness.
 *
 * 10 seconds is deliberately short. Submitting two genuinely different batches
 * by hand takes longer than that; anything faster is either one batch or a
 * script, and in both of those cases grouping them together is the reasonable
 * answer.
 */
export const ARRIVAL_GAP_MS = 10_000;

/**
 * Number finished jobs by round and position.
 *
 * This function does NOT decide where a round starts — the Host does, from
 * observation (see `roundOf` in index.js). It only turns the arriving rows into
 * display-ready ones:
 *
 *   roundIndex  1-based round number, oldest first
 *   roundPos    1-based position within the round, in execution order
 *   runIndex    same as roundPos, kept so older callers still work
 *
 * Position is execution order, not submission order: ComfyUI drains the queue by
 * priority, so a batch does not necessarily run in the order it was submitted.
 */
export function numberRounds(rows) {
  const list = Array.isArray(rows) ? rows.slice() : [];

  const byRound = new Map();
  for (const row of list) {
    if (!row) continue;
    const round = Number.isFinite(row.roundIndex) ? row.roundIndex : 1;
    row.roundIndex = round;
    if (!byRound.has(round)) byRound.set(round, []);
    byRound.get(round).push(row);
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
 * Input keys that carry the noise seed, most common first.
 *
 * ComfyUI has no single name for it:
 *   KSampler            seed        (nodes.py)
 *   KSamplerAdvanced    noise_seed  (nodes.py)
 *   RandomNoise         noise_seed
 * Third-party samplers reuse one of these or add their own, so the value is
 * looked for on the sampler first and following the named keys second.
 */
const SEED_KEYS = ['seed', 'noise_seed'];

/**
 * Readings that are never a meaningful seed: -1 asks ComfyUI to randomise.
 *
 * `null`, `''` and `[]` are rejected before conversion because `Number(null)`
 * and `Number([])` are both 0 — a perfectly valid seed — so coercing first would
 * turn "no value" into "seed 0".
 */
function readSeedValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return null;
  if (typeof value === 'object') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  // 64-bit seeds lose precision as JS numbers; anything beyond the safe range
  // is reported as a string so what is shown matches what ComfyUI stored.
  if (!Number.isSafeInteger(n)) return String(value);
  return n;
}

/**
 * The seed a prompt was rendered with, or null when the graph has none.
 *
 * Searched in execution order so the first sampler that actually names a seed
 * wins: a graph can hold several (a hi-res-fix pass has two), and the first one
 * is the seed the image is usually identified by.
 *
 * Returns `{ value, nodeId, classType, key }` so the dialog can explain where
 * the number came from when a graph has more than one.
 */
export function findSeed(prompt) {
  if (!prompt || typeof prompt !== 'object') return null;
  for (const nodeId of topologicalOrder(prompt)) {
    const node = prompt[nodeId];
    const inputs = node && node.inputs;
    if (!inputs || typeof inputs !== 'object') continue;
    for (const key of SEED_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(inputs, key)) continue;
      const value = readSeedValue(inputs[key]);
      if (value === null) continue;
      return {
        value,
        nodeId,
        classType: typeof node.class_type === 'string' ? node.class_type : null,
        key,
      };
    }
  }
  return null;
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
  const seed = findSeed(prompt);
  return {
    id: typeof source.id === 'string' ? source.id : '',
    state: typeof source.state === 'string' ? source.state : 'finished',
    status: typeof source.status === 'string' ? source.status : null,
    positive: prompts.positive,
    negative: prompts.negative,
    negativeMissing: prompts.negativeMissing,
    promptSource: prompts.source,
    // The number a render can be reproduced from. `null` is the honest answer
    // for a graph whose sampler has no seed input — not 0, which is a real seed.
    seed: seed ? seed.value : null,
    seedNode: seed ? seed.nodeId : null,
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
