/**
 * dsh-comfy-progress — dependency-free core.
 *
 * Everything here is deterministic and I/O free, so `node --test` can drive it
 * with fake clocks and fake ComfyUI payloads. The Host half does the fetching
 * and hands the results to `ComfyProgressTracker.update()`.
 *
 * Why this package has no third-party imports: it is installed as a junction,
 * so Node resolves its imports from the real directory under the workspace,
 * not from the profile's node_modules. Only `node:` builtins are safe here.
 */

/**
 * Node classes that definitely report progress, in ComfyUI's vocabulary.
 *
 * Only a *prediction*: it seeds the stage list before a run emits anything. It
 * is deliberately narrow. Widening it to "anything that might progress" once
 * inflated a real job to eleven stages, because names like `FaceDetailer`,
 * `ImageSharpen` and `ColorMatch` match any generous keyword set while
 * finishing in milliseconds.
 *
 * Completeness comes from observation instead: `computeRunning` appends any node
 * the bridge reports with real units, whatever its class is called.
 */
const STAGE_RE = /^KSampler|^KSamplerAdvanced|^SamplerCustom|^VAEDecode|^ImageUpscaleWithModel$/;

/** Class types that match STAGE_RE but never report progress. */
const NOT_STAGE_RE = /(?:Loader|Select|LatentUpscale|ImageScale|VAEEncode)/;

/**
 * Stage types that decode one latent, i.e. a single "unit".
 *
 * `VAEEncode` is deliberately absent: ComfyUI's `VAEEncode.encode()` is a bare
 * `vae.encode(pixels)` with no ProgressBar call, so counting it as a stage put a
 * phantom fourth step in front of the sampler and made the bar read "1/4".
 */
const SINGLE_UNIT_RE = /^VAEDecode/;

export function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  if (n <= 0) return 0;
  if (n >= 1) return 1;
  return n;
}

export function median(values) {
  const arr = (values || []).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return null;
  const mid = arr.length >> 1;
  return arr.length % 2 === 1 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

/**
 * True when a node class is worth showing as a stage on the shared bar.
 * Loaders and sampler *selectors* are excluded: they appear in the graph but
 * finish in milliseconds and carry no progress of their own.
 */
export function isProgressStage(classType) {
  if (typeof classType !== 'string' || !classType) return false;
  if (NOT_STAGE_RE.test(classType)) return false;
  return STAGE_RE.test(classType);
}

/**
 * Order the prompt's nodes the way ComfyUI's ExecutionList will run them:
 * a node is ready once every node it reads from is done.
 *
 * `prompt` is the API-format graph: { nodeId: { class_type, inputs } } where a
 * link is the two-element array [upstreamNodeId, outputSlot].
 */
export function topologicalOrder(prompt) {
  if (!prompt || typeof prompt !== 'object') return [];
  const ids = Object.keys(prompt);
  const deps = new Map();
  const consumers = new Map();
  for (const id of ids) {
    deps.set(id, []);
    consumers.set(id, []);
  }
  for (const id of ids) {
    const inputs = prompt[id] && prompt[id].inputs;
    if (!inputs || typeof inputs !== 'object') continue;
    for (const key of Object.keys(inputs)) {
      const ref = inputs[key];
      if (!Array.isArray(ref) || typeof ref[0] !== 'string' || ref[0] === id) continue;
      if (!prompt[ref[0]]) continue;
      const list = deps.get(id);
      if (!list.includes(ref[0])) {
        list.push(ref[0]);
        consumers.get(ref[0]).push(id);
      }
    }
  }
  const indegree = new Map();
  for (const id of ids) indegree.set(id, deps.get(id).length);
  const ready = ids.filter((id) => indegree.get(id) === 0).sort();
  const order = [];
  while (ready.length) {
    const id = ready.shift();
    order.push(id);
    for (const next of consumers.get(id)) {
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) ready.push(next);
    }
  }
  // A malformed graph can contain a cycle; keep every node visible rather than
  // silently dropping the tail.
  for (const id of ids) if (!order.includes(id)) order.push(id);
  return order;
}

/** The progress-bearing stages of a prompt, in expected execution order. */
export function planStages(prompt) {
  const stages = [];
  for (const nodeId of topologicalOrder(prompt)) {
    const classType = prompt[nodeId] && prompt[nodeId].class_type;
    if (!isProgressStage(classType)) continue;
    stages.push({ nodeId, classType });
  }
  return stages;
}

/** Steps of work a node will report, when the graph states it up front. */
export function expectedUnits(prompt, nodeId) {
  if (SINGLE_UNIT_RE.test(String(prompt && prompt[nodeId] && prompt[nodeId].class_type))) return 1;
  const node = prompt && prompt[nodeId];
  const steps = node && node.inputs && node.inputs.steps;
  const n = Number(steps);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Which planned stage a bare tqdm counter belongs to, when the bridge is not
 * available. Matching `total` against the node's `steps` input is the strongest
 * signal; otherwise fall back to the first sampler.
 */
export function pickStageIndex(stageRows, total, prompt) {
  if (!Array.isArray(stageRows) || stageRows.length === 0) return -1;
  const n = Number(total);
  if (Number.isFinite(n) && n > 0) {
    for (let i = 0; i < stageRows.length; i += 1) {
      if (expectedUnits(prompt, stageRows[i].nodeId) === n) return i;
    }
  }
  for (let i = 0; i < stageRows.length; i += 1) {
    if (/Sampler/.test(stageRows[i].classType || '')) return i;
  }
  return 0;
}

// ───────────────────────────── tqdm parsing ─────────────────────────────

const TQDM_RE = /(\d{1,3})%\|[^|\r\n]*\|\s*(\d+)\/(\d+)(?:\s*\[([0-9:?]+)<([0-9:?]+),\s*([0-9.]+|\?)\s*([A-Za-z/]+)\])?/;
const CLOCK_RE = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/;

/** `02:47` → 167, `1:02:47` → 3767, anything else → null. */
export function parseClock(text) {
  const m = CLOCK_RE.exec(String(text || '').trim());
  if (!m) return null;
  const hours = m[1] ? Number(m[1]) : 0;
  const minutes = Number(m[2]);
  const seconds = Number(m[3]);
  if (minutes > 59 || seconds > 59) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * One tqdm line (ComfyUI's `trange`, and the tiled VAE helper) →
 * { percent, value, total, elapsedSec, remainingSec, rate, unit, secPerStep }.
 */
export function parseTqdmLine(line) {
  if (typeof line !== 'string' || !line) return null;
  const clean = line.replace(/\x1b\[[0-9;]*m/g, '');
  const m = TQDM_RE.exec(clean);
  if (!m) return null;
  const value = Number(m[2]);
  const total = Number(m[3]);
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return null;
  if (value < 0 || value > total) return null;
  const rate = m[6] && m[6] !== '?' ? Number(m[6]) : null;
  const unit = m[7] || null;
  let secPerStep = null;
  if (Number.isFinite(rate) && rate > 0) {
    if (unit === 's/it' || unit === 's/step') secPerStep = rate;
    else if (unit && unit.indexOf('/s') >= 0) secPerStep = 1 / rate;
  }
  return {
    percent: Math.round((value / total) * 100),
    value,
    total,
    elapsedSec: parseClock(m[4]),
    remainingSec: parseClock(m[5]),
    rate: Number.isFinite(rate) ? rate : null,
    unit,
    secPerStep,
  };
}

/** Newest tqdm line inside a `/internal/logs/raw` payload (or a bare string). */
export function parseTqdmDump(dump) {
  let text = '';
  if (typeof dump === 'string') {
    text = dump;
  } else if (dump && Array.isArray(dump.entries)) {
    text = dump.entries.map((e) => (e && typeof e.m === 'string' ? e.m : '')).join('');
  } else if (dump && Array.isArray(dump.logs)) {
    text = dump.logs.map((e) => (e && typeof e.m === 'string' ? e.m : '')).join('');
  }
  if (!text) return null;
  const clean = text.replace(/\x1b\[[0-9;]*m/g, '');
  const lines = clean.split(/[\r\n]+/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const hit = parseTqdmLine(lines[i]);
    if (hit) return hit;
  }
  return null;
}

// ───────────────────────────── speed window ─────────────────────────────

/**
 * Median seconds-per-step over the last N *changes*, not the last N polls:
 * ComfyUI throttles updates to one per ~100ms and >=0.5%, and a 50-step image
 * produces exactly 51 samples, so change-based sampling keeps the rate honest.
 */
export class SpeedWindow {
  constructor(size = 8, capacity = 256) {
    this.size = size;
    this.capacity = capacity;
    this.samples = [];
  }

  reset() {
    this.samples = [];
  }

  push(nowMs, value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    const last = this.samples[this.samples.length - 1];
    if (last && last.value === n) return;
    this.samples.push({ t: Number(nowMs), value: n });
    if (this.samples.length > this.capacity) this.samples.splice(0, this.samples.length - this.capacity);
  }

  secPerStep() {
    const deltas = [];
    for (let i = 1; i < this.samples.length; i += 1) {
      const a = this.samples[i - 1];
      const b = this.samples[i];
      const dv = b.value - a.value;
      const dt = (b.t - a.t) / 1000;
      if (dv > 0 && dt > 0) deltas.push(dt / dv);
    }
    if (!deltas.length) return null;
    return median(deltas.slice(-this.size));
  }
}

// ───────────────────────────── the tracker ─────────────────────────────

const FINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);
const GRACE_MS = 4000;

function emptySnapshot() {
  return {
    ok: true,
    status: 'idle',
    source: 'none',
    promptId: null,
    queueDepth: 0,
    stages: [],
    stageIndex: 0,
    stagePercent: 0,
    overallPercent: 0,
    stepValue: 0,
    stepMax: 0,
    secPerStep: null,
    stageRemainingMs: null,
    overallRemainingMs: null,
    inferred: false,
    elapsedMs: null,
    lastJob: null,
  };
}

/**
 * Folds a stream of ComfyUI observations into the one snapshot the page polls.
 *
 * Inputs per update:
 *   now         monotonic milliseconds (performance.now())
 *   running     { promptId, prompt } | null — queue_running[0]
 *   queueDepth  number of queued prompts
 *   bridge      { prompt_id, nodes } | null — the /dsh/progress payload
 *   logs        parseTqdmDump() result | null — fallback when the bridge is absent
 *   job         /api/jobs/{id} payload | null — only fetched after the run ends
 */
export class ComfyProgressTracker {
  constructor(options = {}) {
    const showFinishedMs = Number(options.showFinishedMs);
    this.showFinishedMs = Number.isFinite(showFinishedMs) && showFinishedMs >= 0 ? showFinishedMs : 8000;
    this.promptId = null;
    this.promptGraph = null;
    this.stages = [];
    this.startedAt = null;
    this.lastSeenRunningAt = null;
    this.finishedAt = null;
    this.finishStatus = null;
    this.finalStages = [];
    this.lastOverall = 0;
    /**
     * Batch progress, monotonic. Distinct from `lastOverall`, which measures one
     * prompt's stages: this one spans every prompt the user queued, so the bar's
     * "total" only reaches 100% when the whole batch is through.
     */
    this.lastBatchPercent = 0;
    /**
     * How many prompts of the current batch have already finished.
     *
     * Without it the batch figure can only ever be "current job ÷ queue", which
     * throws away everything already done: on the second of four images that
     * reads 0/3 = 0% instead of 1/4 = 25%, and the monotonic lock then pins it
     * while the numbers disagree.
     *
     * Reset when the queue goes empty, which is what starts a new batch.
     */
    this.batchDone = 0;
    /**
     * Set by `complete()` when the job that just finished had nothing queued
     * behind it — meaning its batch ended with it. The next prompt to start
     * reads this to decide whether to continue the batch count or start fresh.
     */
    this.batchClosed = false;
    this.lastJob = null;
    this.queueDepth = 0;
    this.source = 'none';
    this.speed = new SpeedWindow(8);
    this.speedKey = '';
    this.seenLogProgress = false;
    this.last = emptySnapshot();
  }

  snapshot(extra) {
    const base = {
      ...emptySnapshot(),
      source: this.source,
      promptId: this.promptId,
      queueDepth: this.queueDepth,
      lastJob: this.lastJob,
    };
    this.last = extra ? { ...base, ...extra } : base;
    return this.last;
  }

  /** ComfyUI (or the route to it) is unreachable; keep the last finished job. */
  markOffline() {
    this.source = 'none';
    return this.snapshot({ status: 'offline', promptId: null, stages: [], overallPercent: 0 });
  }

  update(input) {
    const now = Number(input && input.now) || 0;
    const running = input && input.running;
    const queueDepth = Math.max(0, Number(input && input.queueDepth) || 0);

    if (running && typeof running.promptId === 'string' && running.promptId) {
      const depthBefore = this.queueDepth;
      this.queueDepth = queueDepth;
      if (running.promptId !== this.promptId) {
        // A different prompt is running than the one we were tracking, which
        // means the previous one finished. This is the ONLY reliable completion
        // signal: ComfyUI runs prompts back to back, so the running list goes
        // straight from one id to the next without ever passing through empty.
        // Waiting for `running` to become null (as `complete()` does) never
        // fires on a real queue, which is why the finished count stayed at zero
        // and "total" measured only the current job.
        const previousFinished = this.promptId !== null && !this.finishedAt;
        if (previousFinished) {
          this.batchDone += 1;
          this.finishStatus = 'finished';
          this.finishedAt = now;
          this.lastJob = {
            promptId: this.promptId,
            status: 'finished',
            durationMs: this.startedAt === null ? null : Math.round(now - this.startedAt),
            stageCount: this.stages.length,
            finishedAt: Date.now(),
          };
          // `depthBefore` is what the queue held on the *previous* poll, while
          // the job that just ended was still the running one. Zero there means
          // that job was the last of its batch, so this new prompt starts a
          // fresh one. Using the depth observed now would be wrong: it counts
          // the new prompt's own backlog.
          this.batchClosed = depthBefore === 0;
        }

        const continuesBatch = previousFinished ? !this.batchClosed : this.batchDone > 0;

        // `complete()` already ran for the previous prompt on the idle path, so
        // the counters were advanced there and `batchClosed` was set. The switch
        // below resets per-prompt state; the batch counters must be cleared here
        // too when that earlier completion closed the batch, otherwise the new
        // batch inherits "1 of 1 done" and reads 100% from its first poll.
        const closedByComplete = !previousFinished && this.batchClosed;

        this.promptId = running.promptId;
        this.promptGraph = running.prompt && typeof running.prompt === 'object' ? running.prompt : null;
        this.stages = planStages(this.promptGraph);
        this.startedAt = now;
        this.finishedAt = null;
        this.finishStatus = null;
        this.finalStages = [];
        this.lastOverall = 0;
        // The monotonic lock must not survive into a new batch, or the previous
        // batch's 100% wins forever and the bar never leaves "已完成".
        if (!continuesBatch || closedByComplete) {
          this.batchDone = 0;
          this.lastBatchPercent = 0;
        }
        this.speed.reset();
        this.speedKey = '';
        this.seenLogProgress = false;
      }
      this.lastSeenRunningAt = now;
      const bridge = input.bridge && input.bridge.nodes ? input.bridge : null;
      const logs = input.logs || null;
      this.source = bridge ? 'bridge' : logs ? 'logs' : 'none';
      return this.computeRunning({ now, bridge, logs });
    }

    this.queueDepth = queueDepth;
    const job = input && input.job;

    if (this.promptId && !this.finishedAt) {
      if (job && FINAL_STATUSES.has(job.status)) return this.complete({ now, job });
      const quietFor = this.lastSeenRunningAt ? now - this.lastSeenRunningAt : Infinity;
      if (quietFor > GRACE_MS) {
        return this.complete({
          now,
          job: job && FINAL_STATUSES.has(job.status) ? job : null,
        });
      }
    }

    return this.idleSnapshot(now);
  }

  computeRunning({ now, bridge, logs }) {
    const nodes = bridge && bridge.nodes && typeof bridge.nodes === 'object' ? bridge.nodes : null;

    /**
     * A node only joins the stage list when it shows REAL progress.
     *
     * ComfyUI's `start_progress()` seeds every node in the graph with
     * `{state, value: 1, max: 1}` before execution — a `1/1` bar is the default
     * placeholder, not evidence of work. Two earlier attempts accepted it
     * (`state === 'finished'`, then `finished && value > 0`) and each appended
     * every loader/encoder/save node as a stage: a real 2-stage job rendered as
     * "1/12".
     *
     * So the test is now about *reporting*, not about state:
     *   - running: it is executing right now
     *   - max > 1: it declared a unit count, meaning it drives a real bar
     *
     * `1/1` satisfies neither, which is exactly the placeholder we must drop.
     * A genuine single-unit stage (VAEDecode) still gets in, because it is
     * planned up front or is `running` at the time.
     */
    if (nodes) {
      for (const nodeId of Object.keys(nodes)) {
        const entry = nodes[nodeId] || {};
        if (this.stages.some((s) => s.nodeId === nodeId)) continue;
        const classType = entry.class_type;
        const max = Number(entry.max);
        const reports = entry.state === 'running' || (Number.isFinite(max) && max > 1);
        if (!reports) continue;
        this.stages.push({ nodeId, classType });
      }
    }

    let stageRows = [];
    let stageIndex = -1;
    let stagePercent = 0;
    let stepValue = 0;
    let stepMax = 0;
    let overall = 0;
    let inferred = false;

    // A finished tqdm bar sits in ComfyUI's log ring after the run ends, and the
    // next prompt starts reading it before its own first sample lands. Ignore a
    // log sample that is already at 100% until this run has shown real progress,
    // otherwise a fresh job flashes as complete.
    let usableLogs = logs;
    if (logs && Number.isFinite(logs.total) && logs.total > 0) {
      if (logs.value >= logs.total && !this.seenLogProgress) usableLogs = null;
      else if (logs.value < logs.total) this.seenLogProgress = true;
    }

    if (nodes) {
      stageRows = this.stages.map((stage) => {
        const node = nodes[stage.nodeId];
        const state = node && typeof node.state === 'string' ? node.state : 'pending';
        const rawValue = Number(node && node.value);
        const rawMax = Number(node && node.max);
        const value = Number.isFinite(rawValue) && rawValue > 0 ? rawValue : 0;
        const max = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 0;
        return { ...stage, state, value, max };
      });
      // ComfyUI's `start_progress` seeds every node with value 0 / max 1 until
      // the sampler's first hook lands (about two seconds on a cold model). Use
      // the graph's declared `steps` as the denominator instead, so the bar does
      // not sit at "0/1" and then jump when the real total arrives.
      for (const row of stageRows) {
        const declared = expectedUnits(this.promptGraph, row.nodeId);
        if (row.max <= 1 && declared > 1) row.max = declared;
        if (!row.max) row.max = declared || 1;
      }
      // Stages are equal shares of the job, which is what makes the bar read
      // "half way" when the sampler is done and the VAE has not started.
      //
      // The trap: ComfyUI's `start_progress` seeds every node in the graph with a
      // state before the run begins, so a predicted stage can be marked
      // `finished` while the sampler is still at step 9 — which reported 83% at
      // 18% of the first real stage. A stage therefore only counts if it actually
      // produced units; predicted-but-silent stages are left out of the
      // denominator entirely, so they neither inflate nor dilute the total.
      // Equal shares across ALL planned stages. The denominator must be the full
      // stage list, not just the ones that have started speaking: with only the
      // sampler reporting, "1 of 1 done" would read 100% and then be permanently
      // pinned there by the monotonic guard.
      let done = 0;
      for (const row of stageRows) {
        if (row.state === 'finished') done += 1;
        else if (row.state === 'running') done += clamp01(row.value / row.max);
      }
      overall = stageRows.length ? done / stageRows.length : 0;
      stageIndex = stageRows.findIndex((r) => r.state === 'running');
      if (stageIndex < 0) stageIndex = stageRows.findIndex((r) => r.state === 'pending');
      if (stageIndex < 0 && stageRows.length) stageIndex = stageRows.length - 1;
      if (stageIndex >= 0) {
        const row = stageRows[stageIndex];
        stepValue = row.value;
        stepMax = row.max;
        stagePercent = row.state === 'finished' ? 100 : clamp01(row.value / Math.max(1, row.max)) * 100;
      }
    } else if (usableLogs && Number.isFinite(usableLogs.value) && Number.isFinite(usableLogs.total) && usableLogs.total > 0) {
      inferred = true;
      const logs2 = usableLogs;
      stageRows = this.stages.map((stage) => ({
        ...stage,
        state: 'pending',
        value: 0,
        max: expectedUnits(this.promptGraph, stage.nodeId) || 0,
      }));
      stageIndex = pickStageIndex(stageRows, logs2.total, this.promptGraph);
      if (stageIndex < 0) {
        stageRows = [{ nodeId: 'tqdm', classType: 'Generic', state: 'running', value: logs2.value, max: logs2.total }];
        stageIndex = 0;
      } else {
        for (let i = 0; i < stageIndex; i += 1) stageRows[i].state = 'finished';
        stageRows[stageIndex].state = 'running';
        stageRows[stageIndex].value = logs2.value;
        stageRows[stageIndex].max = logs2.total;
      }
      const row = stageRows[stageIndex];
      stepValue = row.value;
      stepMax = row.max;
      stagePercent = clamp01(row.value / Math.max(1, row.max)) * 100;
      // Equal shares, same as the bridge path: stages before the current one are
      // done, the current one contributes its fraction.
      overall = stageRows.length
        ? (stageIndex + clamp01(row.value / Math.max(1, row.max))) / stageRows.length
        : 0;
    }

    // Speed sampling: reset whenever the stage changes so a new stage never
    // inherits the previous one's rate.
    const speedKey = `${this.promptId}#${stageIndex}`;
    if (speedKey !== this.speedKey) {
      this.speedKey = speedKey;
      this.speed.reset();
    }
    const activeRow = stageRows[stageIndex];
    if (activeRow && activeRow.state === 'running') this.speed.push(now, stepValue);
    let secPerStep = this.speed.secPerStep();
    if (!secPerStep && usableLogs && Number.isFinite(usableLogs.secPerStep)) secPerStep = usableLogs.secPerStep;

    overall = clamp01(overall);
    if (overall >= this.lastOverall) this.lastOverall = overall;
    else overall = this.lastOverall;

    // "Total" is the batch, not this job. The stages above measure one prompt;
    // `batchDone` prompts have already finished and `queueDepth` more are still
    // waiting, so the batch is
    //
    //   (finished + this job's fraction) / (finished + 1 + waiting)
    //
    // Four images with one done and the second half-way: (1 + 0.5) / 4 = 37.5%.
    // Dropping `batchDone` from the numerator — as an earlier version did — made
    // the figure fall back to 0% at the start of every job, then get pinned by
    // the monotonic lock while the real numbers disagreed.
    //
    // `let`, not `const`: the monotonic lock below reassigns it. Declaring it
    // const and then assigning in the else branch threw a TypeError on every
    // poll once a new job started after a finished one, which froze the snapshot
    // at the previous "finished" state — the chip showed 已完成 forever.
    const batchTotal = this.batchDone + 1 + this.queueDepth;
    let batchPercent = clamp01((this.batchDone + overall) / Math.max(1, batchTotal)) * 100;
    if (batchPercent >= this.lastBatchPercent) this.lastBatchPercent = batchPercent;
    else batchPercent = this.lastBatchPercent;

    const remainSteps = stepMax > 0 ? Math.max(0, stepMax - stepValue) : 0;
    const stageRemainingMs = secPerStep && stepMax > 0 ? Math.round(remainSteps * secPerStep * 1000) : null;
    let unitsAhead = remainSteps;
    for (let i = stageIndex + 1; i < stageRows.length; i += 1) unitsAhead += stageRows[i].max || 1;
    const overallRemainingMs = secPerStep && stageRows.length > 0 ? Math.round(unitsAhead * secPerStep * 1000) : null;

    return this.snapshot({
      status: 'running',
      stages: stageRows.map((row) => ({
        nodeId: row.nodeId,
        classType: row.classType,
        state: row.state,
        value: row.value,
        max: row.max,
      })),
      stageIndex: Math.max(0, stageIndex),
      stagePercent,
      overallPercent: batchPercent,
      stepValue,
      stepMax,
      secPerStep,
      stageRemainingMs,
      overallRemainingMs,
      inferred,
      elapsedMs: this.startedAt === null ? null : Math.round(now - this.startedAt),
    });
  }

  complete({ now, job }) {
    const raw = job && typeof job.status === 'string' ? job.status : 'completed';
    this.finishStatus = raw === 'failed' ? 'error' : raw === 'cancelled' ? 'cancelled' : 'finished';
    this.finishedAt = now;
    const start = job ? Number(job.execution_start_time) : NaN;
    const end = job ? Number(job.execution_end_time) : NaN;
    let durationMs = null;
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) durationMs = end - start;
    else if (this.startedAt !== null) durationMs = Math.round(now - this.startedAt);
    this.lastJob = {
      promptId: this.promptId,
      status: this.finishStatus,
      durationMs,
      stageCount: this.stages.length,
      finishedAt: Date.now(),
    };
    this.finalStages = this.stages.map((stage) => ({
      nodeId: stage.nodeId,
      classType: stage.classType,
      state: 'finished',
      value: 1,
      max: 1,
    }));
    this.speed.reset();
    this.speedKey = '';

    // "Total" answers "how much of what I queued is done", not "is this job
    // done". A finished job in a queue of six has only started the sixth — it
    // must not read 100%.
    //
    //   total = (finished + current) / (finished + 1 + waiting)
    //
    // Four images, one just finished, two still queued: 2 / 4 = 50%.
    this.batchDone += 1;
    const batchTotal = this.batchDone + this.queueDepth;
    const batchPercent = clamp01(this.batchDone / Math.max(1, batchTotal)) * 100;
    this.lastBatchPercent = batchPercent;

    // Nothing queued behind this job means the batch ended with it. Record that
    // so the next prompt to start knows to begin a fresh batch instead of
    // carrying this one's count — the value is still shown for the
    // showFinishedMs window, but it must not leak into the next submission.
    this.batchClosed = this.queueDepth === 0;

    return this.snapshot({
      status: this.finishStatus,
      stages: this.finalStages,
      stageIndex: Math.max(0, this.finalStages.length - 1),
      stagePercent: 100,
      // The bar itself shows this job's own completion, so it stays at 100 for a
      // success. "Total" is the batch figure and is what this fix is about.
      overallPercent: batchPercent,
      stepValue: 0,
      stepMax: 0,
      secPerStep: null,
      stageRemainingMs: null,
      overallRemainingMs: null,
      inferred: false,
      elapsedMs: this.startedAt === null ? null : Math.round(now - this.startedAt),
      queueDepth: this.queueDepth,
    });
  }

  idleSnapshot(now) {
    if (
      this.finishedAt !== null &&
      this.showFinishedMs > 0 &&
      now - this.finishedAt < this.showFinishedMs &&
      this.finishStatus
    ) {
      return this.snapshot({
        status: this.finishStatus,
        stages: this.finalStages,
        stageIndex: Math.max(0, this.finalStages.length - 1),
        stagePercent: 100,
        // Same batch figure as `complete()`. This is the state the chip sits in
        // for showFinishedMs after a job ends, which is exactly when the queue
        // behind it is still draining — hard-coding 100 here would leave "total"
        // pinned at 100 for that whole window, which is the reported symptom.
        overallPercent: this.lastBatchPercent,
      });
    }

    // The batch is over: nothing running and nothing queued. Clear the counters
    // so the next submission starts its own batch at 0%. `lastBatchPercent` is
    // left alone on purpose — the chip's own bar is already back to its idle
    // state, and the finished window above has already served its value.
    if (this.queueDepth === 0 && this.batchDone > 0) {
      this.batchDone = 0;
      this.lastBatchPercent = 0;
      this.batchClosed = false;
    }

    if (this.queueDepth > 0) return this.snapshot({ status: 'queued', overallPercent: this.lastBatchPercent });
    return this.snapshot({ status: 'idle' });
  }
}
