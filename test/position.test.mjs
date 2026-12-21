/**
 * Position persistence for the draggable chip.
 *
 * The bug these tests pin: switching to a subagent page or a new session made
 * the chip "run to the top and stop responding". Two causes, both fixed here:
 *
 *   1. the anchor was measured against the conversation *column*, and a route
 *      change swaps the whole layout tree, so the reference box was a different
 *      element and the chip got re-projected somewhere else;
 *   2. the resulting y could land above the desktop shell's title bar, where
 *      `position: fixed; z-index: 60` is still under the chrome — the chip was
 *      painted but no longer clickable.
 *
 * The contract now: a viewport-ratio anchor, re-projected only on a real
 * viewport resize, clamped below a top safe inset.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, '..', 'client.js'), 'utf8');

const TOP_SAFE_INSET = 44;
const SIDE_MARGIN = 4;

// Mirrors resolvePosition() in client.js.
function resolvePosition(saved, size) {
  const vw = size.width;
  const vh = size.height;
  const width = size.chipWidth || 0;
  const height = size.chipHeight || 24;
  if (!vw || !vh) return { x: SIDE_MARGIN, y: TOP_SAFE_INSET };

  let x;
  let y;
  const anchor = saved && saved.anchor;

  if (anchor && Number.isFinite(anchor.nx) && Number.isFinite(anchor.ny)) {
    const baseW = Number.isFinite(anchor.vw) && anchor.vw > 0 ? anchor.vw : vw;
    const baseH = Number.isFinite(anchor.vh) && anchor.vh > 0 ? anchor.vh : vh;
    x = anchor.nx * baseW;
    y = anchor.ny * baseH;
    if (baseW !== vw || baseH !== vh) {
      x = (x / baseW) * vw;
      y = (y / baseH) * vh;
    }
  } else if (anchor && Number.isFinite(anchor.dx) && Number.isFinite(anchor.dy) && size.refRect) {
    x = size.refRect.left + anchor.dx;
    y = size.refRect.top + anchor.dy;
  } else if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    x = saved.x;
    y = saved.y;
  } else {
    const dock = size.dockRect;
    x = dock ? dock.left + SIDE_MARGIN : SIDE_MARGIN;
    y = dock ? dock.top - height - 2 : vh - 120;
  }

  const minY = TOP_SAFE_INSET;
  const maxY = Math.max(minY, vh - height - SIDE_MARGIN);
  return {
    x: Math.max(SIDE_MARGIN, Math.min(x, Math.max(SIDE_MARGIN, vw - width - SIDE_MARGIN))),
    y: Math.max(minY, Math.min(y, maxY)),
  };
}

const makeAnchor = (x, y, vw = 1600, vh = 900) => ({ vw, vh, nx: x / vw, ny: y / vh });

test('a route change does not move the chip (same viewport, same position)', () => {
  const saved = { x: 300, y: 600, locked: false, anchor: makeAnchor(300, 600) };
  // A subagent page has a different layout tree but the SAME viewport. The old
  // column-relative anchor moved the chip here; the viewport anchor must not.
  const a = resolvePosition(saved, { width: 1600, height: 900, chipWidth: 300, chipHeight: 24 });
  const b = resolvePosition(saved, { width: 1600, height: 900, chipWidth: 300, chipHeight: 24 });
  assert.deepEqual(a, b);
  assert.equal(a.x, 300);
  assert.equal(a.y, 600);
});

test('the chip is never placed above the title bar (unreachable zone)', () => {
  // A stored anchor from a much taller window, scaled down, would compute y≈15.
  const saved = { x: 100, y: 30, anchor: makeAnchor(100, 30, 1600, 1800) };
  const pos = resolvePosition(saved, { width: 1600, height: 900, chipWidth: 300, chipHeight: 24 });
  assert.ok(pos.y >= TOP_SAFE_INSET, `y ${pos.y} must stay below the shell chrome`);
});

test('a negative or absurd stored y is clamped into the band', () => {
  for (const y of [-500, -1, 0, 5, 20, 43]) {
    const saved = { x: 200, y, anchor: makeAnchor(200, y) };
    const pos = resolvePosition(saved, { width: 1600, height: 900, chipWidth: 300, chipHeight: 24 });
    assert.ok(pos.y >= TOP_SAFE_INSET, `stored y=${y} produced ${pos.y}`);
  }
});

test('a real resize keeps the chip at the same relative spot', () => {
  const saved = { x: 800, y: 450, anchor: makeAnchor(800, 450, 1600, 900) };
  const pos = resolvePosition(saved, { width: 800, height: 450, chipWidth: 300, chipHeight: 24 });
  assert.equal(Math.round(pos.x), 400, 'half width -> half x');
  assert.equal(Math.round(pos.y), 225, 'half height -> half y');
});

test('resolution never leaves the chip outside the viewport', () => {
  const saved = { x: 99999, y: 99999, anchor: makeAnchor(99999, 99999) };
  const pos = resolvePosition(saved, { width: 800, height: 600, chipWidth: 300, chipHeight: 24 });
  assert.ok(pos.x <= 800 - 300 - SIDE_MARGIN);
  assert.ok(pos.y <= 600 - 24 - SIDE_MARGIN);
  assert.ok(pos.x >= SIDE_MARGIN && pos.y >= TOP_SAFE_INSET);
});

test('a legacy column-relative anchor still restores once', () => {
  const saved = { x: 0, y: 0, anchor: { dx: 40, dy: 500, refW: 600, refH: 700 } };
  const pos = resolvePosition(saved, {
    width: 1200, height: 900, chipWidth: 300, chipHeight: 24,
    refRect: { left: 300, top: 100, width: 600, height: 700 },
  });
  assert.equal(pos.x, 340);
  assert.equal(pos.y, 600);
});

test('an absolute-only save restores in place', () => {
  const saved = { x: 120, y: 190, locked: true };
  const pos = resolvePosition(saved, { width: 1600, height: 900, chipWidth: 300, chipHeight: 24 });
  assert.equal(pos.x, 120);
  assert.equal(pos.y, 190);
});

test('a corrupt record falls back to the default seat', () => {
  const pos = resolvePosition(null, { width: 1200, height: 800, chipWidth: 300, chipHeight: 24 });
  assert.ok(Number.isFinite(pos.x) && Number.isFinite(pos.y));
  assert.ok(pos.y >= TOP_SAFE_INSET);
});

// --- source-shape assertions, so the fix cannot be reverted silently ---------

test('the chip no longer depends on the conversation column for placement', () => {
  assert.ok(!/function measureRefBox/.test(SRC), 'the column measurement helper must be gone');
  assert.ok(!/ResizeObserver/.test(SRC), 'a dock ResizeObserver re-projected on every route change');
});

test('the top safe inset exists and is applied', () => {
  assert.ok(/TOP_SAFE_INSET\s*=\s*\d+/.test(SRC), 'a top inset constant is defined');
  assert.ok(/Math\.max\(minY/.test(SRC), 'the clamp is applied to y');
});

test('the chip paints above the composer but is still clickable', () => {
  assert.ok(/z-index:\s*\d+/.test(SRC), 'chip has a z-index');
  assert.ok(/pointer-events:\s*auto/.test(SRC), 'chip accepts pointer events');
});

// --- the queue toggle's interaction with dragging ---------------------------

test('pressing the queue toggle cannot start a drag', () => {
  // The chip is dragged from its own `onPointerDown`, so a button inside it
  // would drag the chip instead of activating. Both controls mark themselves
  // and the handler skips them; this asserts the two halves stay in sync.
  const guard = /closest\(([^)]*)\)/.exec(SRC);
  assert.ok(guard, 'the drag handler has an exclusion guard');
  assert.ok(/\.cfp-pin/.test(guard[1]), 'the pin is excluded from dragging');
  assert.ok(/\[data-cfp-nodrag="true"\]/.test(guard[1]), 'nodrag elements are excluded from dragging');

  // The toggle must actually carry the attribute the guard looks for.
  const toggleBlock = SRC.slice(SRC.indexOf("className: 'cfp-toggle'"), SRC.indexOf("className: 'cfp-toggle'") + 400);
  assert.ok(/data-cfp-nodrag/.test(toggleBlock), 'the toggle is marked as non-draggable');
  // And it stops the pointer event so the chip's handler never sees it.
  assert.ok(/onPointerDown/.test(toggleBlock), 'the toggle stops pointerdown propagation');
});

test('only a real resize re-anchors the panel', () => {
  // The chip's own rule: a route change swaps the layout tree but keeps the
  // viewport, and the panel is anchored to the chip's rect. Listening for
  // anything else would move it on navigation.
  const block = SRC.slice(SRC.indexOf('function useQueuePanel'), SRC.indexOf('function QueueRow'));
  assert.ok(/addEventListener\('resize'/.test(block), 'the panel re-anchors on resize');
  assert.ok(!/ResizeObserver/.test(block), 'no observer that would fire on unrelated layout changes');
});

test('the panel flips above the chip when there is no room below', () => {
  // The chip's default seat is near the bottom of the window, so a panel that
  // only ever opens downward would hang off-screen on first run.
  const block = SRC.slice(SRC.indexOf('function panelPosition'), SRC.indexOf('function useQueuePanel'));
  assert.ok(/fitsBelow/.test(block), 'the position helper measures the room below');
  assert.ok(/above/.test(block), 'it computes an above-the-chip position');
  assert.ok(/Math\.max\(4, Math\.min\(left/.test(block), 'the panel is clamped inside the window horizontally');
});

test('closing a task dialog returns to the open panel', () => {
  // Inspecting several tasks in a row is the common case: compare two finished
  // runs, then a queued one. If closing a dialog collapsed the panel, every
  // close would cost another click to get back in.
  const block = SRC.slice(SRC.indexOf('function useQueuePanel'), SRC.indexOf('function QueueRow'));
  assert.ok(/reopenAfterDialog/.test(block), 'the hook exposes a reopen action');
  assert.ok(
    /function reopenAfterDialog\(\)[^{]*\{[^}]*setOpen\(true\)/.test(block),
    'reopening actually opens the panel',
  );

  // And the dialog's close path must call it, not just clear the active task.
  const closePath = SRC.slice(SRC.indexOf("key: 'dialog'"), SRC.indexOf("key: 'dialog'") + 900);
  assert.ok(/onClose/.test(closePath), 'the dialog has a close handler');
  assert.ok(/setActive\(null\)/.test(closePath), 'it clears the active task');
  assert.ok(/reopenAfterDialog\(\)/.test(closePath), 'and it restores the panel');
});

// --- hook ordering -----------------------------------------------------------
//
// React identifies hooks by call order. A component that returns before running
// all of its hooks makes the count depend on state, and React then tears the
// component down. This component owns a `position: fixed` element, so the
// visible symptom is the chip disappearing until the page is reloaded — exactly
// what "it vanishes after dragging a few times" turned out to be.

test('no early return runs before the last hook', () => {
  const rowStart = SRC.indexOf('function ProgressRow(');
  assert.ok(rowStart > 0, 'ProgressRow exists');
  const rowEnd = SRC.indexOf('function clampPercent(');
  const row = SRC.slice(rowStart, rowEnd > rowStart ? rowEnd : rowStart + 12000);

  // Every `return` that bails out of the component, and the position of the
  // last hook call. A bail-out before the last hook is the bug.
  const lastHook = Math.max(
    row.lastIndexOf('React.useState('),
    row.lastIndexOf('React.useEffect('),
    row.lastIndexOf('React.useLayoutEffect('),
    row.lastIndexOf('React.useRef('),
  );
  assert.ok(lastHook > 0, 'the row calls hooks');

  const bail = /if\s*\([^)]*\)\s*return null;/g;
  let m;
  while ((m = bail.exec(row)) !== null) {
    assert.ok(
      m.index > lastHook,
      `an early "return null" at offset ${m.index} runs before the last hook at ${lastHook}. ` +
      'Move the decision below every hook, or the hook count changes between renders.',
    );
  }
});

test('a drag cannot leave its listeners behind', () => {
  // Listeners were added per pointerdown and removed only by that drag's own
  // pointerup. A pointerup that never arrived (released outside the window,
  // lost capture) left a stale `pointermove` writing its old origin forever, and
  // each new drag added another — several then fought over the position.
  const hook = SRC.slice(SRC.indexOf('function useChipPosition'), SRC.indexOf('function ProgressRow'));
  assert.ok(/dragCleanup/.test(hook), 'the in-flight drag is tracked');
  assert.ok(/function stopDrag\(\)/.test(hook), 'there is one cleanup path');
  assert.ok(
    /dragCleanup\.current = cleanup/.test(hook),
    'starting a drag records its cleanup',
  );

  const pointer = hook.slice(hook.indexOf('function onPointerDown'), hook.indexOf('function toggleLock'));
  assert.ok(/stopDrag\(\)/.test(pointer), 'a new drag supersedes an unfinished one');
  assert.ok(
    /lostpointercapture/.test(pointer),
    'losing pointer capture counts as release',
  );

  // And the drag must not outlive the component.
  assert.ok(
    /return function \(\) \{ stopDrag\(\); \}/.test(hook),
    'unmounting cancels an in-progress drag',
  );
});

test('no side effect runs inside a state updater', () => {
  // `setPos(function (current) { ... persist(...) ... })` wrote localStorage
  // from inside an updater. React may call an updater more than once per update,
  // and it must stay pure.
  const between = SRC.slice(
    SRC.indexOf('function useChipPosition'),
    SRC.indexOf('function ProgressRow'),
  );
  const updaters = [...between.matchAll(/set(?:Pos|Stored)\(function\s*\(([^)]*)\)\s*\{/g)];
  for (const u of updaters) {
    // Grab a rough extent of the updater body: up to the matching `});`
    const start = u.index + u[0].length;
    const end = between.indexOf('});', start);
    const body = between.slice(start, end > start ? end : start + 500);
    assert.ok(
      !/writeStoredPosition\(|persist\(/.test(body),
      `updater at offset ${u.index} writes storage; move the side effect out`,
    );
  }
});

test('resetting the position does not reload the page', () => {
  // The reset button used to call window.location.reload(), which rebuilt the
  // whole DSH UI to move one element.
  //
  // Match a real call, not the word appearing in a comment explaining the bug —
  // strip whole-line `//` comments first.
  const code = SRC.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
  assert.ok(
    !/window\.location\.reload\(\)/.test(code),
    'resetting must not reload the page',
  );
  // It clears storage and tells the chip through an event instead.
  assert.ok(/dsh-comfy-progress:reset-position/.test(code), 'a reset event exists');
  assert.ok(
    /dispatchEvent\(new CustomEvent\('dsh-comfy-progress:reset-position'\)\)/.test(code),
    'the settings page dispatches it',
  );
  assert.ok(
    /addEventListener\(RESET_EVENT, onReset\)/.test(code),
    'the chip listens for it',
  );
});

test('an unlocked chip owns touch gestures so a finger can drag it', () => {
  // Reported on a phone: the chip could not be moved by touch. Without
  // `touch-action:none` the browser claims a finger drag on the chip as a
  // page scroll and fires pointercancel the moment the finger moves, so the
  // drag handler never sees pointermove. It lives on the unlocked state only:
  // a locked chip is not draggable and must not block scrolling over itself.
  //
  // Strip whole-line `//` comments first: the comment above the declaration
  // names touch-action too, and a regex over raw source would match it and
  // report the base rule as disabling scroll when it does not.
  const code = SRC.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
  assert.ok(
    /\.cfp-root\[data-locked="false"\]\{[^}]*touch-action:none/.test(code),
    'only an unlocked chip turns off touch panning',
  );
  assert.ok(
    !/\.cfp-root\{[^}]*touch-action:none/.test(code),
    'the base rule must not disable scrolling for a locked chip or its buttons',
  );

  // And the pointerdown handler prevents the browser's own text-selection /
  // image-drag gesture for touch, belt-and-braces for engines that ignore the
  // CSS. Mouse presses are left alone so a button click is not swallowed.
  const pointer = code.slice(code.indexOf('function onPointerDown'), code.indexOf('function toggleLock'));
  assert.ok(
    /if \(event\.pointerType === 'touch' && event\.cancelable\) \{\s*try \{ event\.preventDefault\(\); \}/.test(pointer),
    'the touch-only preventDefault exists on pointerdown',
  );
});
