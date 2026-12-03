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
  normalizeQueueEntries,
  normalizeJobsResponse,
  normalizeHistoryResponse,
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

function jobSummary(overrides) {
  return {
    id: 'job-1',
    status: 'completed',
    priority: 10,
    create_time: 1_700_000_000_000,
    execution_start_time: 1_700_000_001_000,
    execution_end_time: 1_700_000_062_000,
    outputs_count: 2,
    previewable_outputs_count: 1,
    ...overrides,
  };
}

test('/api/jobs rows carry timing and image counts', () => {
  const rows = normalizeJobsResponse({ jobs: [jobSummary({})], pagination: {} });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'job-1');
  assert.equal(rows[0].state, 'finished');
  assert.equal(rows[0].durationMs, 61_000);
  assert.equal(rows[0].imageCount, 1);
  assert.equal(rows[0].finishedAt, 1_700_000_062_000);
  // The summary never carries the graph; that is the whole point of using it.
  assert.equal(rows[0].prompt, null);
});

test('/api/jobs statuses map onto the four panel states', () => {
  const rows = normalizeJobsResponse({
    jobs: [
      jobSummary({ id: 'a', status: 'completed' }),
      jobSummary({ id: 'b', status: 'failed' }),
      jobSummary({ id: 'c', status: 'cancelled' }),
      jobSummary({ id: 'd', status: 'in_progress' }),
      jobSummary({ id: 'e', status: 'pending' }),
      jobSummary({ id: 'f', status: 'something-new' }),
    ],
  });
  const byId = Object.fromEntries(rows.map((row) => [row.id, row.state]));
  assert.equal(byId.a, 'finished');
  assert.equal(byId.b, 'failed');
  assert.equal(byId.c, 'cancelled');
  assert.equal(byId.d, 'running');
  assert.equal(byId.e, 'pending');
  // An unknown future status must not break the row.
  assert.equal(byId.f, 'finished');
});

test('/api/jobs rows without timing still render', () => {
  const rows = normalizeJobsResponse({
    jobs: [jobSummary({ execution_start_time: undefined, execution_end_time: undefined })],
  });
  assert.equal(rows[0].durationMs, null);
  assert.equal(rows[0].finishedAt, null);
});

test('/api/jobs garbage yields no rows instead of throwing', () => {
  for (const value of [null, undefined, {}, { jobs: null }, { jobs: [null, 42, {}, { id: '' }] }]) {
    assert.deepEqual(normalizeJobsResponse(value), []);
  }
});

// -------------------------------------------------------------- /history

function historyEntry(prompt, { started = 1_700_000_001_000, ended = 1_700_000_062_000, error = false } = {}) {
  const messages = [['execution_start', { prompt_id: 'job-1', timestamp: started }]];
  messages.push([error ? 'execution_error' : 'execution_success', { prompt_id: 'job-1', timestamp: ended }]);
  return {
    prompt: [10, 'job-1', prompt, { create_time: 1_700_000_000_000 }, []],
    outputs: HISTORY_OUTPUTS,
    status: { status_str: error ? 'error' : 'success', completed: !error, messages },
  };
}

test('/history rows match the /api/jobs row shape', () => {
  // The Host falls back to /history when /api/jobs is unavailable. If the two
  // produced different fields the dialog would render differently depending on
  // which path ran, which is exactly the kind of bug that only shows up on
  // someone else's ComfyUI version.
  const fromJobs = normalizeJobsResponse({ jobs: [jobSummary({ previewable_outputs_count: 1 })] })[0];
  const fromHistory = normalizeHistoryResponse({ 'job-1': historyEntry(makePrompt()) })[0];
  assert.deepEqual(Object.keys(fromJobs).sort(), Object.keys(fromHistory).sort());
  assert.equal(fromHistory.id, 'job-1');
  assert.equal(fromHistory.state, 'finished');
  assert.equal(fromHistory.durationMs, 61_000);
  assert.equal(fromHistory.imageCount, 2);
  // Unlike the summary, history carries the graph — used to skip a detail fetch.
  assert.equal(fromHistory.prompt['3'].class_type, 'KSampler');
});

test('/history marks interrupted jobs as cancelled', () => {
  const entry = historyEntry(makePrompt());
  entry.status.messages = [
    ['execution_start', { timestamp: 1_700_000_001_000 }],
    ['execution_interrupted', { timestamp: 1_700_000_002_000 }],
  ];
  const row = normalizeHistoryResponse({ 'job-1': entry })[0];
  assert.equal(row.state, 'cancelled');
});

test('/history without a prompt tuple key still yields the id', () => {
  const row = normalizeHistoryResponse({ 'lonely-id': { outputs: {}, status: {} } })[0];
  assert.equal(row.id, 'lonely-id');
  assert.equal(row.durationMs, null);
});

test('/history garbage yields no rows', () => {
  for (const value of [null, undefined, 'x', {}, { a: null }]) {
    assert.deepEqual(normalizeHistoryResponse(value), []);
  }
});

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
