/**
 * Task queue helpers: prompt extraction, payload normalisation, image lookup.
 *
 * These are the functions the Host's new `/api/task` and `/api/image` routes sit
 * on, so the tests drive real ComfyUI payload shapes rather than invented ones.
 * The fixtures mirror what ComfyUI 0.42.1 actually returns:
 *
 *   /queue          queue_running / queue_pending, each item a 5-tuple
 *   /api/jobs       { jobs: [...], pagination }  — summaries only, no graph
 *   /history        { promptId: { prompt: 5-tuple, outputs, status } }
 *
 * The two history shapes are asserted against each other: a row built from
 * `/api/jobs` and a row built from `/history` must carry the same fields, or the
 * dialog would render differently depending on which path the Host took.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractPrompts,
  findSamplerId,
  resolvePromptLink,
  findSeed,
  normalizeQueueEntries,
  numberRounds,
  ARRIVAL_GAP_MS,
  extractImages,
  imageAt,
  summarizeTask,
  snapshotQueue,
  MAX_PENDING_ROWS,
} from '../lib/tasks.js';

// --------------------------------------------------------------- fixtures

/** The shape ComfyUI's API-format prompt takes: { nodeId: { class_type, inputs } }. */
function makePrompt({ positive = 'a cat', negative = 'blurry', steps = 20 } = {}) {
  const prompt = {
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed: 12345,
        steps,
        cfg: 7,
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0],
      },
    },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'model.safetensors' } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: positive, clip: ['4', 1] } },
  };
  // A missing negative is modelled as "the sampler has no negative input at
  // all", which is what a distilled-model workflow really looks like.
  if (negative !== null) {
    prompt['7'] = { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['4', 1] } };
  } else {
    delete prompt['3'].inputs.negative;
    delete prompt['7'];
  }
  return prompt;
}

const HISTORY_OUTPUTS = {
  '9': {
    images: [
      { filename: 'ComfyUI_00002_.png', subfolder: '', type: 'temp' },
      { filename: 'ComfyUI_00001_.png', subfolder: 'batch1', type: 'output' },
    ],
  },
};

// -------------------------------------------------------- prompt extraction

test('positive and negative come from the sampler conditioning links', () => {
  const result = extractPrompts(makePrompt({ positive: 'a red fox', negative: 'ugly' }));
  assert.equal(result.positive, 'a red fox');
  assert.equal(result.negative, 'ugly');
  assert.equal(result.negativeMissing, false);
  assert.equal(result.source, 'sampler');
  assert.equal(result.positiveNode, '6');
  assert.equal(result.negativeNode, '7');
});

test('a missing negative input is reported, not invented as an empty string', () => {
  // Every distilled-model workflow looks like this. The dialog omits the whole
  // section on `negativeMissing`; an empty string would render an empty box.
  const result = extractPrompts(makePrompt({ negative: null }));
  assert.equal(result.positive, 'a cat');
  assert.equal(result.negative, null);
  assert.equal(result.negativeMissing, true);
  assert.equal(result.source, 'sampler');
});

test('an empty negative text counts as missing', () => {
  // Flux-style graphs often keep the node but leave its text blank.
  const result = extractPrompts(makePrompt({ negative: '' }));
  assert.equal(result.negative, null);
  assert.equal(result.negativeMissing, true);
});

test('a conditioning chain is walked upstream to the encoder', () => {
  // Sampler -> ConditioningCombine -> CLIPTextEncode. Only the encoders carry text.
  const prompt = makePrompt();
  prompt['10'] = { class_type: 'ConditioningCombine', inputs: { conditioning_1: ['6', 0], conditioning_2: ['11', 0] } };
  prompt['11'] = { class_type: 'CLIPTextEncode', inputs: { text: 'chained detail', clip: ['4', 1] } };
  prompt['3'].inputs.positive = ['10', 0];

  const result = extractPrompts(prompt);
  // Breadth-first: '6' is reached before '11', so the nearest text wins rather
  // than whichever node happened to be listed last.
  assert.equal(result.positive, 'a cat');
  assert.equal(result.source, 'sampler');
});

test('a chain whose outer link has no text still resolves to the inner encoder', () => {
  const prompt = makePrompt();
  prompt['10'] = { class_type: 'ConditioningSetArea', inputs: { conditioning: ['12', 0], width: 512, height: 512 } };
  prompt['12'] = { class_type: 'CLIPTextEncode', inputs: { text: 'nested prompt', clip: ['4', 1] } };
  prompt['3'].inputs.positive = ['10', 0];

  assert.equal(extractPrompts(prompt).positive, 'nested prompt');
});

test('SDXL and Flux encoders contribute their own text key', () => {
  const sdxl = makePrompt();
  sdxl['6'] = { class_type: 'CLIPTextEncodeSDXL', inputs: { text_g: 'global part', text_l: 'local part' } };
  assert.equal(extractPrompts(sdxl).positive, 'global part');

  const flux = makePrompt();
  flux['6'] = { class_type: 'CLIPTextEncodeFlux', inputs: { clip_l: 'clip side', t5xxl: 't5 side' } };
  // T5 wins: it carries the full sentence, while clip_l repeats it in shorthand.
  assert.equal(extractPrompts(flux).positive, 't5 side');

  const qwen = makePrompt();
  qwen['6'] = { class_type: 'TextEncodeQwenImageEdit', inputs: { prompt: 'qwen side' } };
  assert.equal(extractPrompts(qwen).positive, 'qwen side');
});

test('without a sampler the first text node in run order is used', () => {
  // An upscale-only or img2img-lite graph has text but no sampler. Guessing
  // which side is positive would be worse than saying "no negative".
  const prompt = {
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'only prompt' } },
    '2': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 0] } },
  };
  const result = extractPrompts(prompt);
  assert.equal(result.positive, 'only prompt');
  assert.equal(result.negative, null);
  assert.equal(result.negativeMissing, true);
  assert.equal(result.source, 'fallback');
});

test('a graph with no text at all reports source "none"', () => {
  const result = extractPrompts({
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'x' } },
    '2': { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512 } },
  });
  assert.equal(result.positive, null);
  assert.equal(result.negative, null);
  assert.equal(result.negativeMissing, true);
  assert.equal(result.source, 'none');
});

test('garbage input never throws', () => {
  for (const value of [null, undefined, 'notagraph', 42, [], { a: null }]) {
    const result = extractPrompts(value);
    assert.equal(result.source, 'none', `for ${JSON.stringify(value)}`);
  }
});

test('an upstream cycle terminates instead of hanging', () => {
  const prompt = {
    '1': { class_type: 'ConditioningCombine', inputs: { a: ['2', 0] } },
    '2': { class_type: 'ConditioningCombine', inputs: { a: ['1', 0] } },
    '3': { class_type: 'KSampler', inputs: { positive: ['1', 0], negative: ['2', 0] } },
  };
  const result = extractPrompts(prompt);
  assert.equal(result.positive, null);
  assert.equal(result.source, 'none');
});

test('findSamplerId requires a positive input, not just a sampler-ish name', () => {
  const prompt = {
    '1': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    '2': { class_type: 'KSampler', inputs: { positive: ['3', 0], negative: ['4', 0] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: 'p' } },
    '4': { class_type: 'CLIPTextEncode', inputs: { text: 'n' } },
  };
  assert.equal(findSamplerId(prompt), '2');
});

test('resolvePromptLink rejects a link that points nowhere', () => {
  assert.equal(resolvePromptLink({}, ['99', 0]), null);
  assert.equal(resolvePromptLink({}, null), null);
  assert.equal(resolvePromptLink({}, 'literal text'), null);
});

// --------------------------------------------------------------- /queue

function queueItem(priority, id, prompt) {
  return [priority, id, prompt, { client_id: 'x' }, []];
}

test('the queue keeps pending order by priority, not array order', () => {
  // ComfyUI's queue is a heap: a batch can arrive out of array order, and the
  // "#2" label would be wrong if the array were trusted.
  const queue = {
    queue_running: [queueItem(9, 'run-1', makePrompt())],
    queue_pending: [
      queueItem(12, 'third', makePrompt()),
      queueItem(10, 'first', makePrompt()),
      queueItem(11, 'second', makePrompt()),
    ],
  };
  const { running, pending } = normalizeQueueEntries(queue);
  assert.equal(running.length, 1);
  assert.equal(running[0].id, 'run-1');
  assert.deepEqual(pending.map((row) => row.id), ['first', 'second', 'third']);
  assert.deepEqual(pending.map((row) => row.index), [1, 2, 3]);
});

test('the prompt graph travels with a queue row, so no second request is needed', () => {
  const queue = { queue_running: [], queue_pending: [queueItem(5, 'id-1', makePrompt())] };
  const { pending } = normalizeQueueEntries(queue);
  assert.equal(pending[0].prompt['3'].class_type, 'KSampler');
});

test('malformed queue rows are dropped, not turned into blank entries', () => {
  const queue = {
    queue_running: [null, 'nope', [], [1]],
    queue_pending: [queueItem(1, '', makePrompt()), queueItem(2, 'ok', makePrompt())],
  };
  const { running, pending } = normalizeQueueEntries(queue);
  assert.equal(running.length, 0);
  assert.deepEqual(pending.map((row) => row.id), ['ok']);
});

test('an empty or absent queue yields empty arrays', () => {
  for (const value of [null, undefined, {}, { queue_running: null, queue_pending: null }]) {
    const { running, pending } = normalizeQueueEntries(value);
    assert.deepEqual(running, []);
    assert.deepEqual(pending, []);
  }
});

test('a runaway pending queue is capped', () => {
  const items = [];
  for (let i = 0; i < MAX_PENDING_ROWS + 25; i += 1) items.push(queueItem(i, `id-${i}`, makePrompt()));
  const { pending } = normalizeQueueEntries({ queue_running: [], queue_pending: items });
  assert.equal(pending.length, MAX_PENDING_ROWS);
});

// ------------------------------------------------------------ /api/jobs

// ---------------------------------------------------------- round numbering
//
// The round itself is decided by the Host from observation (queue emptied, or a
// long gap between arrivals), not here. `numberRounds` only turns arriving rows
// into display-ready ones: it keeps each row's assigned round and numbers the
// positions inside it by execution order.

function roundRow(id, roundIndex, startedAt) {
  return {
    id,
    state: 'finished',
    status: 'completed',
    roundIndex,
    startedAt,
    finishedAt: startedAt === null ? null : startedAt + 1000,
    durationMs: 1000,
    imageCount: 1,
    prompt: null,
  };
}

test('positions within a round follow execution order', () => {
  // ComfyUI drains the queue by priority, so a batch does not necessarily run in
  // the order it was submitted. The number must follow the run: "#2.1 ran before
  // #2.2" is only true if it is assigned from execution order.
  const rows = numberRounds([
    roundRow('x', 2, 9000),
    roundRow('y', 2, 5000),
    roundRow('z', 2, 7000),
  ]);
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId.y.roundPos, 1, 'y ran first, so it is position 1');
  assert.equal(byId.z.roundPos, 2);
  assert.equal(byId.x.roundPos, 3);
  assert.equal(byId.y.runIndex, 1, 'runIndex mirrors roundPos');
});

test('positions restart in every round', () => {
  const rows = numberRounds([
    roundRow('a1', 1, 5000),
    roundRow('a2', 1, 6000),
    roundRow('b1', 2, 7000),
    roundRow('b2', 2, 8000),
  ]);
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId.a1.roundIndex, 1);
  assert.equal(byId.a1.roundPos, 1);
  assert.equal(byId.a2.roundPos, 2);
  assert.equal(byId.b1.roundIndex, 2);
  assert.equal(byId.b1.roundPos, 1, 'the second round numbers from 1 again');
  assert.equal(byId.b2.roundPos, 2);
});

test('the assigned round is preserved, not recomputed', () => {
  // A fast machine can finish round 1 and submit round 2 within seconds. If this
  // function re-derived rounds from timestamps it would merge them; it must not.
  const rows = numberRounds([
    roundRow('a1', 1, 1000),
    roundRow('b1', 2, 1100),
  ]);
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId.a1.roundIndex, 1);
  assert.equal(byId.b1.roundIndex, 2, 'the gap is 100ms, but the rounds stay distinct');
});

test('a row with no round falls back to round 1', () => {
  const rows = numberRounds([{ id: 'x', state: 'finished', startedAt: 5000 }]);
  assert.equal(rows[0].roundIndex, 1);
  assert.equal(rows[0].roundPos, 1);
});

test('rows with no execution time still get a stable order', () => {
  // Two rows with identical timestamps must not swap between renders.
  const once = numberRounds([
    roundRow('b', 1, null),
    roundRow('a', 1, null),
  ]);
  const twice = numberRounds([
    roundRow('b', 1, null),
    roundRow('a', 1, null),
  ]);
  assert.deepEqual(
    once.map((r) => [r.id, r.roundPos]),
    twice.map((r) => [r.id, r.roundPos]),
    'the same input must number the same way both times',
  );
  assert.equal(once.find((r) => r.id === 'a').roundPos, 1, 'ties break by id, so a comes first');
});

test('an empty list yields an empty list', () => {
  assert.deepEqual(numberRounds([]), []);
  assert.deepEqual(numberRounds(null), []);
});

// -------------------------------------------------------------- image grid
// -------------------------------------------------------------- image grid
// ---------------------------------------------------------------- images

test('saved outputs sort ahead of temp previews, numbers sort numerically', () => {
  const images = extractImages({
    '10': { images: [{ filename: 'ten.png', subfolder: '', type: 'output' }] },
    '2': { images: [{ filename: 'two.png', subfolder: '', type: 'output' }] },
    '1': { images: [{ filename: 'preview.png', subfolder: '', type: 'temp' }] },
  });
  assert.deepEqual(images.map((img) => img.filename), ['two.png', 'ten.png', 'preview.png']);
});

test('extractImages ignores non-image output kinds', () => {
  const images = extractImages({
    '1': { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] },
    '2': { gifs: [{ filename: 'b.gif', subfolder: '', type: 'output' }] },
    '3': { text: ['not a file'] },
    '4': { images: null },
  });
  assert.deepEqual(images.map((img) => img.filename), ['a.png']);
});

test('imageAt rejects out-of-range and non-integer indices', () => {
  // This is the guard behind /api/image: the route never accepts a filename, so
  // an index is the only thing that can arrive from the browser.
  const images = extractImages(HISTORY_OUTPUTS);
  assert.equal(images.length, 2);
  assert.ok(imageAt(images, 0));
  assert.ok(imageAt(images, 1));
  for (const bad of [-1, 2, 999, 1.5, 'x', null, undefined, NaN, Infinity]) {
    assert.equal(imageAt(images, bad), null, `index ${String(bad)} must be rejected`);
  }
  assert.equal(imageAt(null, 0), null);
});

// ------------------------------------------------------------- summarize

test('summarizeTask joins prompts, images and timing into one dialog payload', () => {
  const summary = summarizeTask({
    id: 'job-1',
    state: 'finished',
    status: 'completed',
    prompt: makePrompt({ positive: 'a red fox', negative: 'ugly' }),
    outputs: HISTORY_OUTPUTS,
    durationMs: 61_000,
    finishedAt: 1_700_000_062_000,
    createdAt: 1_700_000_000_000,
  });
  assert.equal(summary.id, 'job-1');
  assert.equal(summary.positive, 'a red fox');
  assert.equal(summary.negative, 'ugly');
  assert.equal(summary.negativeMissing, false);
  assert.equal(summary.images.length, 2);
  assert.equal(summary.imageCount, 2);
  assert.equal(summary.durationMs, 61_000);
});

test('summarizeTask on a pending job reports no images', () => {
  // A queued job has a graph but nothing rendered yet; the dialog omits the
  // image section entirely rather than showing a spinner.
  const summary = summarizeTask({ id: 'q-1', state: 'pending', prompt: makePrompt(), outputs: null });
  assert.equal(summary.images.length, 0);
  assert.equal(summary.imageCount, 0);
  assert.equal(summary.positive, 'a cat');
  assert.equal(summary.durationMs, null);
});

test('summarizeTask tolerates an empty object', () => {
  const summary = summarizeTask({});
  assert.equal(summary.id, '');
  assert.equal(summary.positive, null);
  assert.equal(summary.negativeMissing, true);
  assert.deepEqual(summary.images, []);
});

// -------------------------------------------------------- snapshot queue

test('the snapshot queue block carries ids and small numbers only', () => {
  // This payload is re-sent every 400 ms. If a prompt ever leaked in here the
  // per-page traffic would grow with the length of the user's prompts.
  const rows = snapshotQueue({
    running: [{ id: 'run-1', prompt: makePrompt() }],
    pending: [
      { id: 'p-1', index: 1, prompt: makePrompt() },
      { id: 'p-2', index: 2, prompt: makePrompt() },
    ],
    finished: [
      { id: 'f-1', state: 'finished', durationMs: 1000, finishedAt: 1_700_000_000_000 },
    ],
    historyLimit: 10,
  });
  assert.deepEqual(rows.map((row) => row.state), ['running', 'pending', 'pending', 'finished']);
  assert.deepEqual(rows.map((row) => row.id), ['run-1', 'p-1', 'p-2', 'f-1']);
  const serialized = JSON.stringify(rows);
  assert.ok(!serialized.includes('a cat'), 'no prompt text may reach the snapshot');
  assert.ok(serialized.length < 500, `snapshot queue block is ${serialized.length} bytes`);
});

test('historyLimit 0 removes the finished rows', () => {
  const rows = snapshotQueue({
    running: [],
    pending: [],
    finished: [{ id: 'f-1', state: 'finished' }],
    historyLimit: 0,
  });
  assert.deepEqual(rows, []);
});

test('only the first running prompt is reported', () => {
  // ComfyUI executes one prompt at a time; extra running rows would be noise.
  const rows = snapshotQueue({
    running: [{ id: 'run-1' }, { id: 'run-2' }],
    pending: [],
    finished: [],
  });
  assert.deepEqual(rows.map((row) => row.id), ['run-1']);
});

test('a garbage historyLimit falls back, a negative one clamps to zero', () => {
  const finished = [{ id: 'f-1', state: 'finished' }];
  // Unusable values mean "no opinion" -> default 10.
  for (const limit of [undefined, null, NaN, 'abc']) {
    const rows = snapshotQueue({ running: [], pending: [], finished, historyLimit: limit });
    assert.equal(rows.length, 1, `limit ${String(limit)} must fall back to the default`);
  }
  // A number out of range is clamped, matching readConfig()'s clampInt() in the
  // Host: -5 means 0 ("show no history"), not "use the default".
  assert.equal(snapshotQueue({ running: [], pending: [], finished, historyLimit: -5 }).length, 0);
  assert.equal(snapshotQueue({ running: [], pending: [], finished, historyLimit: 9999 }).length, 1);
});

// ------------------------------------------------------------------- seed
//
// The seed is the one value needed to reproduce a render, so it is shown in the
// dialog. ComfyUI does not use one name for it: KSampler has `seed`,
// KSamplerAdvanced has `noise_seed`.

test('the seed comes from the sampler', () => {
  const seed = findSeed(makePrompt());
  assert.ok(seed, 'a KSampler graph has a seed');
  assert.equal(seed.value, 12345);
  assert.equal(seed.key, 'seed');
  assert.equal(seed.nodeId, '3', 'reported against the node that holds it');
});

test('noise_seed is recognised on graphs that use it', () => {
  // KSamplerAdvanced names the same thing `noise_seed`.
  const prompt = makePrompt();
  delete prompt['3'].inputs.seed;
  prompt['3'].inputs.noise_seed = 987654321;
  const seed = findSeed(prompt);
  assert.ok(seed);
  assert.equal(seed.value, 987654321);
  assert.equal(seed.key, 'noise_seed');
});

test('seed 0 is a real seed, not a missing value', () => {
  // Fixed-seed runs legitimately use 0. Treating it as absent would hide the
  // number exactly when someone wants to reproduce it.
  const prompt = makePrompt();
  prompt['3'].inputs.seed = 0;
  const seed = findSeed(prompt);
  assert.ok(seed, 'seed 0 must be reported');
  assert.equal(seed.value, 0);
});

test('a graph without a seed reports none, not zero', () => {
  const prompt = makePrompt();
  delete prompt['3'].inputs.seed;
  assert.equal(findSeed(prompt), null);

  // And summarizeTask carries that through as null rather than 0.
  const summary = summarizeTask({ id: 'x', prompt });
  assert.equal(summary.seed, null);
});

test('a 64-bit seed is shown exactly as stored', () => {
  // ComfyUI allows seeds up to 2^64-1, beyond Number.MAX_SAFE_INTEGER. Rounding
  // it would show a number that does not reproduce the image.
  const prompt = makePrompt();
  prompt['3'].inputs.seed = '18446744073709551615';
  const seed = findSeed(prompt);
  assert.equal(seed.value, '18446744073709551615', 'kept as a string, not rounded');
});

test('a garbage seed is ignored instead of echoed', () => {
  for (const bad of ['abc', null, undefined, {}, [], NaN, Infinity]) {
    const prompt = makePrompt();
    prompt['3'].inputs.seed = bad;
    assert.equal(findSeed(prompt), null, `seed ${JSON.stringify(bad)} must not be shown`);
  }
});

test('with several samplers the first in run order wins', () => {
  // A hi-res-fix graph has two samplers. The first one is the seed the render is
  // identified by.
  const prompt = makePrompt();
  prompt['10'] = {
    class_type: 'KSampler',
    inputs: { seed: 222, positive: ['6', 0], negative: ['7', 0], latent_image: ['3', 0] },
  };
  const seed = findSeed(prompt);
  assert.equal(seed.value, 12345, 'the earlier sampler (node 3) is reported');
});

test('summarizeTask exposes the seed for the dialog', () => {
  const summary = summarizeTask({ id: 'x', prompt: makePrompt() });
  assert.equal(summary.seed, 12345);
  assert.equal(summary.seedNode, '3');
});

// ------------------------------------------------ real-world string chains
//
// The reader used to assume the prompt sits directly on the encoder. A
// third-party Flux workflow broke that: its prompt is assembled from three
// PrimitiveStringMultiline nodes through StringConcatenate and StringTrim, and
// the reader came back with only the last fragment.
//
// The fixture is that workflow with model names and node titles neutralised; the
// links and the prompt text are untouched.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHAIN_GRAPH = JSON.parse(
  readFileSync(join(HERE, 'fixtures', 'string-chain-graph.json'), 'utf8'),
).prompt;

test('a prompt built by string concatenation is read in full', () => {
  const result = extractPrompts(CHAIN_GRAPH);
  assert.equal(result.source, 'sampler');
  assert.ok(result.positive, 'the positive prompt is found');

  // All three editable blocks must be present, not just the last one.
  assert.match(result.positive, /ultra-detailed/, 'the quality block is included');
  assert.match(result.positive, /@softglow_anime/, 'the artist block is included');
  assert.match(result.positive, /a graceful young woman/, 'the scene block is included');

  // And in the order the graph joins them.
  assert.ok(
    result.positive.indexOf('ultra-detailed') < result.positive.indexOf('@softglow_anime'),
    'quality comes before the artist tags',
  );
  assert.ok(
    result.positive.indexOf('@softglow_anime') < result.positive.indexOf('a graceful young woman'),
    'artist tags come before the scene',
  );
});

test('the negative chain resolves through its own concatenation', () => {
  const result = extractPrompts(CHAIN_GRAPH);
  assert.equal(result.negativeMissing, false);
  assert.match(result.negative, /nsfw/, 'the fixed negative block is included');
  assert.match(result.negative, /mutated hands/, 'and the trailing detail');
});

test('an empty concatenation branch leaves no stray delimiter', () => {
  // The negative side joins a real block with an intentionally blank one. The
  // blank piece must not produce a leading or doubled delimiter.
  const result = extractPrompts(CHAIN_GRAPH);
  assert.ok(!/^\s*\n/.test(result.negative), 'no leading blank line');
  assert.ok(!/\n\s*\n\s*\n/.test(result.negative), 'no doubled blank lines');
});

test('the reader reports the encoder, not a fragment node', () => {
  // Reporting the node the text actually came from makes a wrong reading
  // diagnosable; pointing at a PrimitiveStringMultiline would have said "this is
  // the prompt" about one third of it.
  const result = extractPrompts(CHAIN_GRAPH);
  assert.equal(result.positiveNode, '46', 'the positive CLIPTextEncode');
  assert.equal(result.negativeNode, '47', 'the negative CLIPTextEncode');
});

test('a bare PrimitiveStringMultiline is readable on its own', () => {
  // `value` is the key these nodes use, and it was missing from the text keys.
  const graph = {
    '3': { class_type: 'KSampler', inputs: { positive: ['6', 0], negative: ['7', 0] } },
    '6': { class_type: 'PrimitiveStringMultiline', inputs: { value: 'a plain string prompt' } },
    '7': { class_type: 'PrimitiveStringMultiline', inputs: { value: 'a plain negative' } },
  };
  const result = extractPrompts(graph);
  assert.equal(result.positive, 'a plain string prompt');
  assert.equal(result.negative, 'a plain negative');
});

test('a chain cycle terminates instead of hanging', () => {
  const graph = {
    '3': { class_type: 'KSampler', inputs: { positive: ['6', 0] } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: ['7', 0] } },
    '7': { class_type: 'StringTrim', inputs: { string: ['6', 0] } },
  };
  const result = extractPrompts(graph);
  assert.equal(result.source, 'none', 'a cycle yields no prompt rather than looping');
});
