import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ComfyProgressTracker,
  SpeedWindow,
  clamp01,
  median,
  parseClock,
  parseTqdmDump,
  parseTqdmLine,
  pickStageIndex,
  planStages,
  topologicalOrder,
} from '../lib/pure.js';

/** A minimal MOSS/Flux-style graph: CLIP encode -> sampler -> VAE decode -> save. */
function graph(steps = 50) {
  return {
    1: { class_type: 'UNETLoader', inputs: { unet_name: 'moss.safetensors' } },
    3: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen.safetensors' } },
    20: {
      class_type: 'LoraLoader',
      inputs: { model: ['1', 0], clip: ['3', 0], lora_name: 'a.safetensors', strength_model: 0.8 },
    },
    5: { class_type: 'CLIPTextEncode', inputs: { clip: ['20', 1], text: 'positive' } },
    6: { class_type: 'CLIPTextEncode', inputs: { clip: ['20', 1], text: 'negative' } },
    7: { class_type: 'EmptyFlux2LatentImage', inputs: { width: 1024, height: 1536 } },
    8: {
      class_type: 'KSampler',
      inputs: {
        model: ['20', 0],
        positive: ['5', 0],
        negative: ['6', 0],
        latent_image: ['7', 0],
        steps,
      },
    },
    9: { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['4', 0] } },
    4: { class_type: 'VAELoader', inputs: { vae_name: 'flux2-vae.safetensors' } },
    10: { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: 'x' } },
  };
}

test('clamp01 and median handle junk input', () => {
  assert.equal(clamp01(-3), 0);
  assert.equal(clamp01(0.42), 0.42);
  assert.equal(clamp01(9), 1);
  assert.equal(clamp01('nope'), 0);
  assert.equal(median([]), null);
  assert.equal(median([5]), 5);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([1, NaN, 3]), 2);
});

test('topological order puts producers before consumers', () => {
  const order = topologicalOrder(graph());
  assert.equal(order.length, 10);
  const at = (id) => order.indexOf(id);
  assert.ok(at('1') < at('20'), 'UNETLoader feeds the LoRA');
  assert.ok(at('20') < at('8'), 'LoRA feeds the sampler');
  assert.ok(at('5') < at('8'), 'positive conditioning precedes sampling');
  assert.ok(at('6') < at('8'), 'negative conditioning precedes sampling');
  assert.ok(at('8') < at('9'), 'sampler precedes VAE decode');
  assert.ok(at('9') < at('10'), 'decode precedes save');
});

test('planStages keeps sampler and VAE decode, drops loaders and encoders', () => {
  const stages = planStages(graph());
  assert.deepEqual(stages.map((s) => s.classType), ['KSampler', 'VAEDecode']);
  assert.deepEqual(stages.map((s) => s.nodeId), ['8', '9']);
});

test('a second sampler (hires fix) is its own stage, in run order', () => {
  const g = graph();
  g['11'] = { class_type: 'LatentUpscale', inputs: { samples: ['8', 0] } };
  g['12'] = {
    class_type: 'KSampler',
    inputs: { model: ['20', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['11', 0], steps: 20 },
  };
  g['9'].inputs.samples = ['12', 0];
  const stages = planStages(g);
  assert.deepEqual(stages.map((s) => s.nodeId), ['8', '12', '9']);
});

test('a tiled upscaler counts as a stage, a plain latent resize does not', () => {
  const g = graph();
  g['13'] = { class_type: 'ImageUpscaleWithModel', inputs: { upscale_model: ['21', 0], image: ['9', 0] } };
  g['14'] = { class_type: 'LatentUpscale', inputs: { samples: ['8', 0] } };
  g['15'] = { class_type: 'ImageScale', inputs: { image: ['9', 0] } };
  const got = planStages(g).map((s) => s.classType);
  assert.ok(got.includes('ImageUpscaleWithModel'), 'tiled upscale reports progress, keep it');
  assert.ok(!got.includes('LatentUpscale'), 'a latent resize is instant');
  assert.ok(!got.includes('ImageScale'), 'a plain resize is instant');
});

// ComfyUI's ProgressBar is a generic per-node hook: any node can drive it, and
// no class whitelist can enumerate them. Observed activity must win over the
// prediction, or third-party/tiled nodes silently vanish from the bar.
// The exact payload this ComfyUI build returns: every loader/encoder/save node
// reports `value: 1, max: 1`, which is `start_progress()`'s placeholder rather
// than progress. Accepting it turned a 2-stage job into "1/12" — the reported
// bug. This test uses the real captured payload instead of an idealised one.
test('the real bridge payload does not inflate a 2-stage job into 12', () => {
  const g = {
    '8': { class_type: 'KSampler', inputs: { steps: 50 } },
    '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0] } },
  };
  const tracker = new ComfyProgressTracker();
  const snap = tracker.update({
    now: 1000,
    running: { promptId: 'p1', prompt: g },
    queueDepth: 0,
    bridge: {
      nodes: {
        '1': { state: 'finished', value: 1, max: 1, class_type: 'UNETLoader' },
        '2': { state: 'finished', value: 1, max: 1, class_type: 'SkipLayerGuidanceDiTSimple' },
        '3': { state: 'finished', value: 1, max: 1, class_type: 'CLIPLoader' },
        '4': { state: 'finished', value: 1, max: 1, class_type: 'VAELoader' },
        '5': { state: 'finished', value: 1, max: 1, class_type: 'CLIPTextEncode' },
        '6': { state: 'finished', value: 1, max: 1, class_type: 'CLIPTextEncode' },
        '7': { state: 'finished', value: 1, max: 1, class_type: 'EmptyFlux2LatentImage' },
        '8': { state: 'running', value: 29, max: 50, class_type: 'KSampler' },
        '9': { state: 'pending', value: 0, max: 1, class_type: 'VAEDecode' },
        '10': { state: 'finished', value: 1, max: 1, class_type: 'SaveImage' },
        '20': { state: 'finished', value: 1, max: 1, class_type: 'LoraLoader' },
        '21': { state: 'finished', value: 1, max: 1, class_type: 'LoraLoader' },
      },
    },
    logs: null,
    job: null,
  });

  assert.equal(snap.stages.length, 2, `expected 2 stages, got ${snap.stages.length}`);
  assert.deepEqual(snap.stages.map((s) => s.classType), ['KSampler', 'VAEDecode']);
  assert.equal(Math.round(snap.stagePercent), 58);
  assert.equal(Math.round(snap.overallPercent), 29, 'overall is the sampler share of 2 stages');
});

test('a node the plan missed is still shown once the bridge reports activity', () => {
  const g = graph();
  const tracker = new ComfyProgressTracker();

  const bridge = {
    nodes: {
      '8': { state: 'finished', value: 20, max: 20, class_type: 'KSampler' },
      // A custom node class the regex cannot know about, mid-run with real units.
      '77': { state: 'running', value: 3, max: 9, class_type: 'SomeThirdPartyEnhancer' },
    },
  };

  tracker.update({
    now: 1000,
    running: { promptId: 'p1', prompt: g },
    queueDepth: 0,
    bridge,
    logs: null,
    job: null,
  });
  const classes = (tracker.last.stages || []).map((s) => s.classType);
  assert.ok(
    classes.includes('SomeThirdPartyEnhancer'),
    `observed node must be listed, got ${JSON.stringify(classes)}`,
  );
});

// A seeded-but-unexecuted node must not become a stage. ComfyUI writes a state
// for every node in the graph before the run begins, so `finished` on its own is
// not evidence that anything ran — accepting it produced phantom stages and made
// a two-stage job render as "1/4".
test('nodes that were only seeded by ComfyUI are not counted as stages', () => {
  const g = graph(50);
  const tracker = new ComfyProgressTracker();

  tracker.update({
    now: 1000,
    running: { promptId: 'p1', prompt: g },
    queueDepth: 0,
    bridge: {
      nodes: {
        // The only node actually working.
        '8': { state: 'running', value: 5, max: 50, class_type: 'KSampler' },
        // Seeded by start_progress, never executed: no units, no progress.
        '9': { state: 'pending', value: 0, max: 1, class_type: 'VAEDecode' },
        '31': { state: 'finished', value: 0, max: 1, class_type: 'VAEEncode' },
        '40': { state: 'finished', value: 0, max: 1, class_type: 'SomeLoader' },
      },
    },
    logs: null,
    job: null,
  });

  const classes = (tracker.last.stages || []).map((s) => s.classType);
  assert.ok(!classes.includes('VAEEncode'), `VAEEncode never reports progress: ${JSON.stringify(classes)}`);
  assert.ok(!classes.includes('SomeLoader'), `a loader is never a stage: ${JSON.stringify(classes)}`);
});

test('VAEEncode is not planned as a stage', () => {
  const g = {
    '1': { class_type: 'VAEEncode', inputs: {} },
    '2': { class_type: 'KSampler', inputs: { steps: 50 } },
    '3': { class_type: 'VAEDecode', inputs: { samples: ['2', 0] } },
  };
  const got = planStages(g).map((s) => s.classType);
  assert.deepEqual(got, ['KSampler', 'VAEDecode'], 'encode is a silent conversion, decode is a stage');
});

test('a cyclic graph still returns every node exactly once', () => {
  const cyc = {
    a: { class_type: 'KSampler', inputs: { model: ['b', 0] } },
    b: { class_type: 'VAEDecode', inputs: { samples: ['a', 0] } },
  };
  const order = topologicalOrder(cyc);
  assert.equal(order.length, 2);
  assert.equal(new Set(order).size, 2);
});

test('parseTqdmLine reads ComfyUI trange output', () => {
  const line = '  2%|▏         | 1/50 [00:03<02:47,  3.34s/it]';
  const hit = parseTqdmLine(line);
  assert.equal(hit.value, 1);
  assert.equal(hit.total, 50);
  assert.equal(hit.percent, 2);
  assert.equal(hit.elapsedSec, 3);
  assert.equal(hit.remainingSec, 167);
  assert.ok(Math.abs(hit.secPerStep - 3.34) < 1e-9);
});

test('parseTqdmLine accepts it/s and derives seconds per step', () => {
  const hit = parseTqdmLine('100%|██████| 6/6 [00:02<00:00,  2.51it/s]');
  assert.equal(hit.value, 6);
  assert.equal(hit.total, 6);
  assert.ok(Math.abs(hit.secPerStep - 1 / 2.51) < 1e-9);
});

test('parseTqdmLine tolerates ANSI colour and unknown ETA', () => {
  const hit = parseTqdmLine('\u001b[32m  0%|\u001b[0m          | 0/6 [00:00<?, ?it/s]');
  assert.equal(hit.value, 0);
  assert.equal(hit.total, 6);
  assert.equal(hit.remainingSec, null);
  assert.equal(hit.secPerStep, null);
});

test('parseTqdmLine rejects non-progress lines', () => {
  assert.equal(parseTqdmLine('Prompt executed in 178.42 seconds'), null);
  assert.equal(parseTqdmLine(''), null);
  assert.equal(parseTqdmLine('120%|██| 60/50 [00:01<00:00, 60.0it/s]'), null);
  // An impossible clock is dropped field-wise; the counts still drive the bar.
  const oddClock = parseTqdmLine('50%|██| 5/10 [00:99<00:00, 1.0it/s]');
  assert.equal(oddClock.value, 5);
  assert.equal(oddClock.total, 10);
  assert.equal(oddClock.elapsedSec, null);
});

test('parseTqdmDump takes the newest tqdm line from the log ring', () => {
  const dump = {
    entries: [
      { t: '2026-11-26T07:00:00', m: 'got prompt\n' },
      { t: '2026-11-26T07:00:01', m: '  2%|▏  | 1/50 [00:03<02:47, 3.34s/it]\r' },
      { t: '2026-11-26T07:00:04', m: '  4%|▎  | 2/50 [00:06<02:24, 3.12s/it]\r' },
      { t: '2026-11-26T07:00:05', m: 'executing node 9\n' },
    ],
  };
  const hit = parseTqdmDump(dump);
  assert.equal(hit.value, 2);
  assert.equal(hit.total, 50);
  assert.equal(hit.secPerStep, 3.12);
});

test('parseTqdmDump returns null when nothing looks like progress', () => {
  assert.equal(parseTqdmDump({ entries: [{ m: 'hello\n' }] }), null);
  assert.equal(parseTqdmDump(null), null);
  assert.equal(parseTqdmDump({}), null);
});

test('pickStageIndex matches the tqdm total against the graph steps', () => {
  const g = graph(50);
  g['12'] = { class_type: 'KSampler', inputs: { steps: 20 } };
  const rows = [
    { nodeId: '8', classType: 'KSampler' },
    { nodeId: '12', classType: 'KSampler' },
    { nodeId: '9', classType: 'VAEDecode' },
  ];
  assert.equal(pickStageIndex(rows, 50, g), 0);
  assert.equal(pickStageIndex(rows, 20, g), 1);
  assert.equal(pickStageIndex(rows, 999, g), 0);
  assert.equal(pickStageIndex([], 10, g), -1);
});

test('SpeedWindow uses the median of per-step deltas and ignores repeats', () => {
  const w = new SpeedWindow(8);
  w.push(0, 0);
  w.push(2000, 1);
  w.push(4050, 2);
  w.push(4050, 2); // duplicate poll, no new information
  w.push(6100, 3);
  const rate = w.secPerStep();
  assert.ok(rate > 1.99 && rate < 2.06, `expected ~2.03, got ${rate}`);
  w.reset();
  assert.equal(w.secPerStep(), null);
});

test('tracker: bridge progress produces percent, rate and ETA', () => {
  const t = new ComfyProgressTracker({ showFinishedMs: 8000 });
  const g = graph(50);
  const base = {
    running: { promptId: 'p1', prompt: g },
    queueDepth: 0,
    bridge: {
      prompt_id: 'p1',
      nodes: {
        8: { state: 'running', value: 0, max: 50, class_type: 'KSampler' },
        9: { state: 'pending', value: 0, max: 1, class_type: 'VAEDecode' },
      },
    },
  };
  t.update({ ...base, now: 0 });
  let snap = t.update({
    ...base,
    now: 10000,
    bridge: {
      prompt_id: 'p1',
      nodes: {
        8: { state: 'running', value: 5, max: 50, class_type: 'KSampler' },
        9: { state: 'pending', value: 0, max: 1, class_type: 'VAEDecode' },
      },
    },
  });
  assert.equal(snap.status, 'running');
  assert.equal(snap.source, 'bridge');
  assert.equal(snap.stageIndex, 0);
  assert.equal(snap.stepValue, 5);
  assert.equal(snap.stepMax, 50);
  assert.equal(snap.stagePercent, 10);
  assert.ok(snap.secPerStep > 1.9 && snap.secPerStep < 2.1);
  assert.ok(snap.stageRemainingMs >= 89000 && snap.stageRemainingMs <= 91000);
  assert.equal(snap.stages.length, 2);
  assert.equal(snap.stages[0].state, 'running');
});

test('a sampler at 18% of a 2-stage job reports ~9% total, never 83%', () => {
  // The reported bug: the first sampling step already showed 83% overall. Root
  // cause was a stage list inflated by an over-broad class regex, so unexecuted
  // nodes were counted. With a correct 2-stage plan the total is the stage's own
  // share of the job.
  const t = new ComfyProgressTracker();
  const g = {
    '8': { class_type: 'KSampler', inputs: { steps: 50 } },
    '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0] } },
  };
  const snap = t.update({
    now: 1000,
    running: { promptId: 'p1', prompt: g },
    bridge: {
      nodes: {
        '8': { state: 'running', value: 9, max: 50 },
        // ComfyUI seeds every node before execution; this one has not run yet.
        '9': { state: 'pending', value: 0, max: 1 },
      },
    },
  });
  assert.equal(snap.stages.length, 2, 'only sampler + VAE, nothing invented');
  assert.equal(Math.round(snap.stagePercent), 18);
  assert.equal(Math.round(snap.overallPercent), 9, 'overall is the stage share, not 83');
  assert.ok(snap.overallPercent < 50, 'a first stage can never exceed half a 2-stage job');
});

test('a finished sampler plus a fresh VAE reports exactly 50%', () => {
  const t = new ComfyProgressTracker();
  const g = {
    '8': { class_type: 'KSampler', inputs: { steps: 50 } },
    '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0] } },
  };
  t.update({
    now: 0,
    running: { promptId: 'p1', prompt: g },
    bridge: { nodes: { '8': { state: 'running', value: 25, max: 50 } } },
  });
  const snap = t.update({
    now: 1000,
    running: { promptId: 'p1', prompt: g },
    bridge: {
      nodes: {
        '8': { state: 'finished', value: 50, max: 50 },
        '9': { state: 'running', value: 0, max: 1 },
      },
    },
  });
  assert.equal(Math.round(snap.overallPercent), 50, 'half the stages are done');
});

test('tracker: the bar continues into the next stage on the same line', () => {
  const t = new ComfyProgressTracker();
  const g = graph(50);
  t.update({
    now: 0,
    running: { promptId: 'p1', prompt: g },
    bridge: { prompt_id: 'p1', nodes: { 8: { state: 'running', value: 50, max: 50 } } },
  });
  const snap = t.update({
    now: 1000,
    running: { promptId: 'p1', prompt: g },
    bridge: {
      prompt_id: 'p1',
      nodes: {
        8: { state: 'finished', value: 50, max: 50 },
        9: { state: 'running', value: 0, max: 1 },
      },
    },
  });
  assert.equal(snap.stageIndex, 1);
  assert.equal(snap.stages[0].state, 'finished');
  assert.equal(snap.stages[1].state, 'running');
  assert.equal(snap.overallPercent, 50);
});

test('tracker: overall percent never goes backwards across stages', () => {
  const t = new ComfyProgressTracker();
  const g = graph(50);
  const push = (now, nodes) =>
    t.update({ now, running: { promptId: 'p1', prompt: g }, bridge: { prompt_id: 'p1', nodes } });
  push(0, { 8: { state: 'running', value: 0, max: 50 }, 9: { state: 'pending', value: 0, max: 1 } });
  const mid = push(500, { 8: { state: 'running', value: 40, max: 50 }, 9: { state: 'pending', value: 0, max: 1 } });
  const late = push(1000, { 8: { state: 'running', value: 10, max: 50 }, 9: { state: 'pending', value: 0, max: 1 } });
  assert.ok(late.overallPercent >= mid.overallPercent, 'stale sample must not rewind the bar');
  assert.equal(late.stepValue, 10, 'the raw step count still reflects reality');
});

test('tracker: log fallback infers the stage and still reports an ETA', () => {
  const t = new ComfyProgressTracker();
  const g = graph(50);
  t.update({ now: 0, running: { promptId: 'p2', prompt: g }, logs: { value: 0, total: 50, secPerStep: 2 } });
  const snap = t.update({
    now: 6000,
    running: { promptId: 'p2', prompt: g },
    logs: { value: 3, total: 50, secPerStep: 2 },
  });
  assert.equal(snap.source, 'logs');
  assert.equal(snap.inferred, true);
  assert.equal(snap.stageIndex, 0);
  assert.equal(snap.stagePercent, 6);
  assert.equal(snap.secPerStep, 2);
  assert.ok(snap.stageRemainingMs > 0);
});

test('tracker: no progress source still reports running, without inventing numbers', () => {
  const t = new ComfyProgressTracker();
  const snap = t.update({ now: 0, running: { promptId: 'p3', prompt: graph(50) } });
  assert.equal(snap.status, 'running');
  assert.equal(snap.stepMax, 0);
  assert.equal(snap.stepPercent === undefined, true);
  assert.equal(snap.stagePercent, 0);
  assert.equal(snap.secPerStep, null);
});

test('tracker: still running but no source is not treated as finished', () => {
  const t = new ComfyProgressTracker();
  t.update({ now: 0, running: { promptId: 'p4', prompt: graph(50) } });
  const snap = t.update({ now: 30000, running: { promptId: 'p4', prompt: graph(50) } });
  assert.equal(snap.status, 'running');
});

test('tracker: a vanished prompt finishes, then falls back to idle', () => {
  const t = new ComfyProgressTracker({ showFinishedMs: 8000 });
  t.update({ now: 0, running: { promptId: 'p5', prompt: graph(50) } });
  const done = t.update({
    now: 5000,
    running: null,
    job: { status: 'completed', execution_start_time: 1000, execution_end_time: 4000 },
  });
  assert.equal(done.status, 'finished');
  assert.equal(done.lastJob.durationMs, 3000);
  const idle = t.update({ now: 5000 + 9000, running: null });
  assert.equal(idle.status, 'idle');
});

test('tracker: an error job surfaces as error, not success', () => {
  const t = new ComfyProgressTracker();
  t.update({ now: 0, running: { promptId: 'p6', prompt: graph(50) } });
  const snap = t.update({ now: 1000, running: null, job: { status: 'failed' } });
  assert.equal(snap.status, 'error');
});

test('tracker: an interrupted job is reported as cancelled', () => {
  const t = new ComfyProgressTracker();
  t.update({ now: 0, running: { promptId: 'p7', prompt: graph(50) } });
  const snap = t.update({ now: 1000, running: null, job: { status: 'cancelled' } });
  assert.equal(snap.status, 'cancelled');
});

test('tracker: a queued prompt with nothing running reports queued', () => {
  const t = new ComfyProgressTracker();
  const snap = t.update({ now: 0, running: null, queueDepth: 2 });
  assert.equal(snap.status, 'queued');
  assert.equal(snap.queueDepth, 2);
});

test('tracker: offline keeps the previous job summary', () => {
  const t = new ComfyProgressTracker();
  t.update({ now: 0, running: { promptId: 'p8', prompt: graph(50) } });
  t.update({ now: 1000, running: null, job: { status: 'completed' } });
  const snap = t.markOffline();
  assert.equal(snap.status, 'offline');
  assert.equal(snap.lastJob.promptId, 'p8');
});

test('tracker: a pre-first-hook node (0/1) uses the graph step count', () => {
  const t = new ComfyProgressTracker();
  const snap = t.update({
    now: 0,
    running: { promptId: 'p9', prompt: graph(50) },
    bridge: { prompt_id: 'p9', nodes: { 8: { state: 'running', value: 0, max: 1, class_type: 'KSampler' } } },
  });
  assert.equal(snap.stepMax, 50, 'declared steps replace the placeholder 1');
  assert.equal(snap.stepValue, 0);
  assert.equal(snap.stagePercent, 0);
});

test('tracker: VAE stage keeps its single unit instead of borrowing steps', () => {
  const t = new ComfyProgressTracker();
  const snap = t.update({
    now: 0,
    running: { promptId: 'p10', prompt: graph(50) },
    bridge: {
      prompt_id: 'p10',
      nodes: {
        8: { state: 'finished', value: 50, max: 50 },
        9: { state: 'running', value: 0, max: 1 },
      },
    },
  });
  assert.equal(snap.stageIndex, 1);
  assert.equal(snap.stepMax, 1);
});

test('tracker: a new prompt id resets stages instead of inheriting them', () => {
  const t = new ComfyProgressTracker();
  t.update({ now: 0, running: { promptId: 'a', prompt: graph(50) } });
  t.update({ now: 100, running: { promptId: 'a', prompt: graph(50) } });
  const snap = t.update({
    now: 200,
    running: { promptId: 'b', prompt: graph(20) },
    bridge: { prompt_id: 'b', nodes: { 8: { state: 'running', value: 2, max: 20 } } },
  });
  assert.equal(snap.promptId, 'b');
  assert.equal(snap.stepMax, 20);
  assert.equal(snap.elapsedMs, 0);
});

// --- batch progress ----------------------------------------------------------
//
// "Total" answers "how much of what I queued is done". It used to answer "is
// this job done", so a finished job read 100% while three prompts were still
// waiting behind it — the reported bug.

test('total stays below 100 while other prompts are still queued', () => {
  const t = new ComfyProgressTracker();
  const g = graph(50);
  // One job running with three still queued behind it: the batch is four jobs.
  const running = t.update({
    now: 1000,
    running: { promptId: 'p1', prompt: g },
    queueDepth: 3,
    bridge: { prompt_id: 'p1', nodes: { 8: { state: 'running', value: 25, max: 50 } } },
  });
  assert.ok(running.overallPercent > 0, 'some of the batch is done');
  assert.ok(
    running.overallPercent < 25,
    `one job half-done out of four must stay under 25%, got ${running.overallPercent}`,
  );
});

test('a finished job is not 100% of the batch while others are queued', () => {
  const t = new ComfyProgressTracker();
  const g = graph(50);
  t.update({
    now: 0,
    running: { promptId: 'p1', prompt: g },
    queueDepth: 2,
    bridge: { prompt_id: 'p1', nodes: { 8: { state: 'running', value: 50, max: 50 } } },
  });
  const done = t.update({
    now: 1000,
    running: null,
    queueDepth: 2,
    job: { status: 'completed', execution_start_time: 0, execution_end_time: 1000 },
  });
  assert.equal(done.status, 'finished');
  // The job finished, but two prompts are still waiting: the batch is 1 of 3.
  assert.ok(
    done.overallPercent < 100,
    `a finished job with two queued must not read 100%, got ${done.overallPercent}`,
  );
  assert.equal(Math.round(done.overallPercent), 33, 'one of three jobs done');
});

test('the finished chip does not pin total at 100 either', () => {
  // After a job ends the chip stays in the "finished" state for showFinishedMs.
  // That window is exactly when the queue behind it is still draining, so the
  // held state must use the batch figure too.
  const t = new ComfyProgressTracker({ showFinishedMs: 8000 });
  const g = graph(50);
  t.update({
    now: 0,
    running: { promptId: 'p1', prompt: g },
    queueDepth: 1,
    bridge: { prompt_id: 'p1', nodes: { 8: { state: 'running', value: 50, max: 50 } } },
  });
  t.update({
    now: 1000,
    running: null,
    queueDepth: 1,
    job: { status: 'completed', execution_start_time: 0, execution_end_time: 1000 },
  });
  // Still inside the showFinishedMs window, with one prompt queued.
  const held = t.update({ now: 1500, running: null, queueDepth: 1 });
  assert.equal(held.status, 'finished');
  assert.equal(Math.round(held.overallPercent), 50, 'one of two jobs done');
});

test('a single job with nothing queued still reaches 100', () => {
  // The counter must not break the normal case: one prompt, nothing behind it.
  const t = new ComfyProgressTracker();
  const g = graph(50);
  t.update({
    now: 0,
    running: { promptId: 'p1', prompt: g },
    queueDepth: 0,
    bridge: { prompt_id: 'p1', nodes: { 8: { state: 'running', value: 50, max: 50 } } },
  });
  const done = t.update({
    now: 1000,
    running: null,
    queueDepth: 0,
    job: { status: 'completed', execution_start_time: 0, execution_end_time: 1000 },
  });
  assert.equal(done.overallPercent, 100);
});

test('batch progress never rewinds as jobs are picked up', () => {
  // queueDepth shrinks each time a prompt starts, which would otherwise make the
  // divisor smaller and the ratio jump around. The monotonic lock keeps it sane.
  const t = new ComfyProgressTracker();
  const g = graph(50);
  let prev = 0;
  const depths = [5, 4, 3, 2, 1, 0];
  for (let i = 0; i < depths.length; i += 1) {
    const snap = t.update({
      now: 1000 * (i + 1),
      running: { promptId: 'p' + i, prompt: g },
      queueDepth: depths[i],
      bridge: { prompt_id: 'p' + i, nodes: { 8: { state: 'running', value: 25, max: 50 } } },
    });
    assert.ok(
      snap.overallPercent >= prev - 1e-9,
      `total went backwards at step ${i}: ${prev} -> ${snap.overallPercent}`,
    );
    prev = snap.overallPercent;
  }
});

test('a second job starts running, not stuck on the previous "finished"', () => {
  // The reported bug: after the first image finished, the chip stayed on
  // 已完成 100% while the next job was already sampling. Two separate causes,
  // both here:
  //   1. `const batchPercent` was reassigned by the monotonic lock, throwing a
  //      TypeError on every poll and freezing the snapshot at the last good
  //      state;
  //   2. even without the throw, the previous batch's 100% won the monotonic
  //      lock, so the new job's figure could never show.
  const t = new ComfyProgressTracker({ showFinishedMs: 8000 });
  const g = graph(50);

  // First job runs and completes with nothing queued.
  t.update({
    now: 0,
    running: { promptId: 'A', prompt: g },
    queueDepth: 0,
    bridge: { prompt_id: 'A', nodes: { 8: { state: 'running', value: 50, max: 50 } } },
  });
  const first = t.update({
    now: 1000,
    running: null,
    queueDepth: 0,
    job: { status: 'completed', execution_start_time: 0, execution_end_time: 1000 },
  });
  assert.equal(first.status, 'finished');
  assert.equal(first.overallPercent, 100, 'a single job with nothing queued is 100%');

  // Immediately after, the next job starts with two more behind it.
  const second = t.update({
    now: 2000,
    running: { promptId: 'B', prompt: g },
    queueDepth: 2,
    bridge: { prompt_id: 'B', nodes: { 8: { state: 'running', value: 5, max: 50 } } },
  });
  assert.equal(second.status, 'running', 'the chip must switch back to running');
  assert.equal(second.promptId, 'B', 'and track the new job');
  assert.ok(
    second.overallPercent < 20,
    `the new batch must not inherit the previous 100%, got ${second.overallPercent}`,
  );
});

test('the batch figure keeps climbing across consecutive jobs', () => {
  // Three jobs queued: each completion must advance the total, and only the
  // last one may read 100.
  const t = new ComfyProgressTracker({ showFinishedMs: 8000 });
  const g = graph(50);
  const seen = [];

  // Job 1 of 3.
  t.update({ now: 0, running: { promptId: 'j1', prompt: g }, queueDepth: 2,
    bridge: { prompt_id: 'j1', nodes: { 8: { state: 'running', value: 50, max: 50 } } } });
  seen.push(t.update({ now: 1000, running: null, queueDepth: 2,
    job: { status: 'completed', execution_start_time: 0, execution_end_time: 1000 } }).overallPercent);

  // Job 2 of 3.
  t.update({ now: 2000, running: { promptId: 'j2', prompt: g }, queueDepth: 1,
    bridge: { prompt_id: 'j2', nodes: { 8: { state: 'running', value: 50, max: 50 } } } });
  seen.push(t.update({ now: 3000, running: null, queueDepth: 1,
    job: { status: 'completed', execution_start_time: 2000, execution_end_time: 3000 } }).overallPercent);

  // Job 3 of 3 — the last one, nothing queued behind it.
  t.update({ now: 4000, running: { promptId: 'j3', prompt: g }, queueDepth: 0,
    bridge: { prompt_id: 'j3', nodes: { 8: { state: 'running', value: 50, max: 50 } } } });
  seen.push(t.update({ now: 5000, running: null, queueDepth: 0,
    job: { status: 'completed', execution_start_time: 4000, execution_end_time: 5000 } }).overallPercent);

  for (let i = 1; i < seen.length; i += 1) {
    assert.ok(seen[i] >= seen[i - 1], `total went backwards: ${seen.join(' -> ')}`);
  }
  assert.equal(Math.round(seen[seen.length - 1]), 100, 'the last job completes the batch');
});

test('four images, one done, the next just starting: total is 25%', () => {
  // The reported expectation, checked against the real call sequence rather than
  // the formula on paper. An earlier version dropped the finished count from the
  // numerator, so the second job started at 0% and then stuck around 11% once
  // the monotonic lock caught up with the shrinking denominator.
  const t = new ComfyProgressTracker({ showFinishedMs: 8000 });
  const g = graph(50);

  t.update({ now: 0, running: { promptId: 'A', prompt: g }, queueDepth: 3,
    bridge: { prompt_id: 'A', nodes: { 8: { state: 'running', value: 50, max: 50 } } } });
  const firstDone = t.update({ now: 1000, running: null, queueDepth: 3,
    job: { status: 'completed', execution_start_time: 0, execution_end_time: 1000 } });
  assert.equal(Math.round(firstDone.overallPercent), 25, 'one of four done');

  const secondStart = t.update({ now: 2000, running: { promptId: 'B', prompt: g }, queueDepth: 2,
    bridge: { prompt_id: 'B', nodes: { 8: { state: 'running', value: 0, max: 50 } } } });
  assert.equal(Math.round(secondStart.overallPercent), 25, 'starting the next keeps 25%, it does not fall back');
});

test('three images run through to exactly 100%', () => {
  const t = new ComfyProgressTracker({ showFinishedMs: 8000 });
  const g = graph(50);
  const completed = [];
  const depth = [2, 1, 0];

  for (let i = 0; i < 3; i += 1) {
    const id = 'j' + i;
    t.update({ now: i * 100000, running: { promptId: id, prompt: g }, queueDepth: depth[i],
      bridge: { prompt_id: id, nodes: { 8: { state: 'running', value: 25, max: 50 } } } });
    const snap = t.update({ now: i * 100000 + 50000, running: null, queueDepth: depth[i],
      job: { status: 'completed', execution_start_time: i * 100000, execution_end_time: i * 100000 + 50000 } });
    completed.push(snap.overallPercent);
  }

  assert.equal(Math.round(completed[0]), 33, 'first of three');
  assert.equal(Math.round(completed[1]), 67, 'second of three');
  assert.equal(Math.round(completed[2]), 100, 'third of three');
});

test('a new batch starts from zero after the previous one ended', () => {
  // Submit one image, let it finish, then submit two more. The second batch must
  // not inherit the first batch's finished count.
  const t = new ComfyProgressTracker({ showFinishedMs: 8000 });
  const g = graph(50);

  t.update({ now: 0, running: { promptId: 'A', prompt: g }, queueDepth: 0,
    bridge: { prompt_id: 'A', nodes: { 8: { state: 'running', value: 50, max: 50 } } } });
  const solo = t.update({ now: 1000, running: null, queueDepth: 0,
    job: { status: 'completed', execution_start_time: 0, execution_end_time: 1000 } });
  assert.equal(solo.overallPercent, 100, 'a lone job is the whole batch');

  const fresh = t.update({ now: 2000, running: { promptId: 'B', prompt: g }, queueDepth: 1,
    bridge: { prompt_id: 'B', nodes: { 8: { state: 'running', value: 0, max: 50 } } } });
  assert.ok(
    fresh.overallPercent < 5,
    `the new batch must start near zero, got ${fresh.overallPercent}`,
  );
});

test('five images run back to back: total tracks the finished count', () => {
  // The reported bug. ComfyUI executes queued prompts with no gap, so the
  // running list goes straight from one id to the next and never passes through
  // empty. Completion was only detected when `running` became null, which on a
  // real queue never happens — so `batchDone` stayed 0 and "total" measured the
  // current job only: after the second of five images it read 21% instead of 40%.
  //
  // The reliable signal is the prompt id CHANGING. Each job here starts at 0%
  // of its own stages, so the published total at that instant is exactly
  // (finished jobs) / 5.
  const t = new ComfyProgressTracker({ showFinishedMs: 8000 });
  const g = graph(50);
  const ids = ['A', 'B', 'C', 'D', 'E'];
  const atStart = [];

  for (let i = 0; i < ids.length; i += 1) {
    const queueDepth = ids.length - i - 1;
    // The job starts; the previous one handed over without an idle poll.
    const snap = t.update({
      now: i * 100000,
      running: { promptId: ids[i], prompt: g },
      queueDepth,
      bridge: { prompt_id: ids[i], nodes: { 8: { state: 'running', value: 0, max: 50 } } },
    });
    atStart.push(snap.overallPercent);
  }

  // At the moment each job starts, N-1 of the five are done.
  assert.equal(Math.round(atStart[0]), 0, 'first job: nothing finished yet');
  assert.equal(Math.round(atStart[1]), 20, 'second job: 1 of 5 done');
  assert.equal(Math.round(atStart[2]), 40, 'third job: 2 of 5 done');
  assert.equal(Math.round(atStart[3]), 60, 'fourth job: 3 of 5 done');
  assert.equal(Math.round(atStart[4]), 80, 'fifth job: 4 of 5 done');
});

test('a handover advances the count even though the queue never empties', () => {
  // Directly states the invariant the bug violated: changing the running prompt
  // is a completion, and the finished count must move.
  const t = new ComfyProgressTracker({ showFinishedMs: 8000 });
  const g = graph(50);

  t.update({ now: 0, running: { promptId: 'A', prompt: g }, queueDepth: 1,
    bridge: { prompt_id: 'A', nodes: { 8: { state: 'running', value: 50, max: 50 } } } });
  assert.equal(t.batchDone, 0, 'the first job is not finished');

  t.update({ now: 1000, running: { promptId: 'B', prompt: g }, queueDepth: 0,
    bridge: { prompt_id: 'B', nodes: { 8: { state: 'running', value: 0, max: 50 } } } });
  assert.equal(t.batchDone, 1, 'switching prompts counted the previous one as done');
});

test('the last job of a batch reaches 100% without an idle poll', () => {
  // Same gap, other end: the queue drains with no pause, so the final 100% must
  // come from the handover or from the idle path — never be skipped.
  const t = new ComfyProgressTracker({ showFinishedMs: 8000 });
  const g = graph(50);

  t.update({ now: 0, running: { promptId: 'A', prompt: g }, queueDepth: 1,
    bridge: { prompt_id: 'A', nodes: { 8: { state: 'running', value: 50, max: 50 } } } });
  t.update({ now: 1000, running: { promptId: 'B', prompt: g }, queueDepth: 0,
    bridge: { prompt_id: 'B', nodes: { 8: { state: 'running', value: 50, max: 50 } } } });
  const done = t.update({ now: 2000, running: null, queueDepth: 0,
    job: { status: 'completed', execution_start_time: 1000, execution_end_time: 2000 } });

  assert.equal(Math.round(done.overallPercent), 100, 'two of two done');
});
