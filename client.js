/**
 * dsh-comfy-progress — Client half.
 *
 * One ambient row under the composer: a brand-blue bar, the stage it belongs to,
 * the per-step rate, the ETA, and the stage chain. It reads one JSON snapshot
 * from this plugin's Host half; it never talks to ComfyUI itself, so several
 * open pages share one poller and one truth.
 */
window.__ModuleLoader__.load({
  // The factory id MUST equal the package name: the loader resolves a boot-graph
  // entry by package name, and a mismatch makes it fetch and execute this bundle
  // a second time ("duplicate factory registration"), which aborts the whole web
  // boot. Verified against @local/dsh-prefill, which uses its package name.
  id: '@local/dsh-comfy-progress',
  factory(require) {
    var React = require('react');
    var h = React.createElement;

    var NS = 'comfyProgress';
    var ENDPOINT = '/comfy-progress/api/snapshot';
    var API_CONFIG = '/comfy-progress/api/config';
    var POLL_MS = 400;

    var ZH = {
      'meta.title': 'ComfyUI 生成进度',
      'meta.description': '在窗口内浮动显示 ComfyUI 出图进度：实时百分比、当前阶段、每步耗时、预计剩余时间与总耗时。可拖动到任意位置，点图钉固定。',
      'status.running': '采样中',
      'status.queued': '排队中',
      'status.idle': 'ComfyUI 空闲',
      'status.offline': 'ComfyUI 未连接',
      'status.finished': '已完成',
      'status.error': '生成失败',
      'status.cancelled': '已中断',
      'stage.sampler': '采样',
      'stage.vae': 'VAE 解码',
      'stage.vaeEncode': 'VAE 编码',
      'stage.upscale': '放大',
      'stage.generic': '处理中',
      'meta.step': '{value}/{max}',
      'meta.perStep': '{sec} 秒/步',
      'meta.remaining': '剩余 {time}',
      'meta.elapsed': '已用 {time}',
      'meta.totalElapsed': '耗时 {time}',
      'meta.total': '总 {percent}%',
      'meta.queue': '队列 {n}',
      'meta.inferred': '阶段推断',
      'meta.lastJob': '上次用时 {duration}',
      'meta.noJob': '等待新的出图任务',
      'meta.pending': '等待第一步进度…',
      'aria.label': 'ComfyUI 生成进度',
      'nav': 'ComfyUI 进度条',
      'settings.intro': '这些设置会保存到本机，改完立即生效，不需要重启。',
      'settings.group.display': '外观',
      'settings.group.behaviour': '行为',
      'settings.group.connection': '连接',
      'settings.hideWhenIdle': '无任务时隐藏进度条',
      'settings.hideWhenIdle.hint': '关闭时无任务也保留一条灰色提示；打开后只在出图时出现。',
      'settings.barHeight': '进度条高度',
      'settings.barHeight.hint': '单位像素，3–16。',
      'settings.showSheen': '运行时的流光动画',
      'settings.showSheen.hint': '关闭后进度条为静态填充。',
      'settings.accentColor': '主色',
      'settings.accentColor.hint': '默认跟随主题（与发送按钮同一个蓝色）。选一个颜色可固定下来。',
      'settings.accentColor.follow': '清除自定义颜色，改为跟随主题',
      'settings.accentColor.followShort': '跟随主题',
      'settings.dockInsetPx': '左边距',
      'settings.dockInsetPx.hint': '默认自动对齐输入框左边框；填数字可手动微调，-1 恢复自动。',
      'settings.dockInsetPx.auto': '按输入框的实际位置自动对齐',
      'settings.auto': '自动',
      'pin.lock': '锁定位置（锁定后不可拖动）',
      'pin.unlock': '解锁位置（可拖动）',
      'settings.resetPosition': '重置进度条位置',
      'settings.position': '位置',
      'settings.position.hint': '直接拖动进度条即可移动；点它右侧的小锁可以固定，防止误碰。位置会记住。',
      'settings.position.free': '未拖动过（默认位置）',
      'settings.position.saved': '已保存拖动位置',
      'settings.showFinishedMs': '完成后保留时长',
      'settings.showFinishedMs.hint': '毫秒，0 表示立即回到空闲状态。',
      'settings.baseUrl': 'ComfyUI 地址',
      'settings.baseUrl.hint': '默认 http://127.0.0.1:8188，换端口时改这里。',
      'settings.saveOk': '已保存',
      'settings.saveFail': '保存失败',
      'settings.reset': '恢复默认',
      'settings.resetOk': '已恢复默认',
      'settings.loading': '读取中…',
      'settings.seconds': '秒',
    };

    var EN = {
      'meta.title': 'ComfyUI generation progress',
      'meta.description': 'A draggable floating chip showing ComfyUI progress in the window: live percentage, current stage, seconds per step, estimated time left, and total elapsed. Pin it to lock the position.',
      'status.running': 'Sampling',
      'status.queued': 'Queued',
      'status.idle': 'ComfyUI idle',
      'status.offline': 'ComfyUI not reachable',
      'status.finished': 'Finished',
      'status.error': 'Generation failed',
      'status.cancelled': 'Interrupted',
      'stage.sampler': 'Sampler',
      'stage.vae': 'VAE decode',
      'stage.vaeEncode': 'VAE encode',
      'stage.upscale': 'Upscale',
      'stage.generic': 'Working',
      'meta.step': '{value}/{max}',
      'meta.perStep': '{sec} s/step',
      'meta.remaining': '{time} left',
      'meta.elapsed': '{time} elapsed',
      'meta.totalElapsed': 'elapsed {time}',
      'meta.total': '{percent}% total',
      'meta.queue': 'queue {n}',
      'meta.inferred': 'inferred stage',
      'meta.lastJob': 'last run {duration}',
      'meta.noJob': 'waiting for the next generation',
      'meta.pending': 'waiting for the first step…',
      'aria.label': 'ComfyUI generation progress',
      'nav': 'ComfyUI progress bar',
      'settings.intro': 'These settings are stored on this machine and apply immediately — no restart needed.',
      'settings.group.display': 'Appearance',
      'settings.group.behaviour': 'Behaviour',
      'settings.group.connection': 'Connection',
      'settings.hideWhenIdle': 'Hide the bar when idle',
      'settings.hideWhenIdle.hint': 'Off keeps a grey bar at all times; on shows it only while generating.',
      'settings.barHeight': 'Bar height',
      'settings.barHeight.hint': 'Pixels, 3–16.',
      'settings.showSheen': 'Animated sheen while running',
      'settings.showSheen.hint': 'Off renders a static fill.',
      'settings.accentColor': 'Accent colour',
      'settings.accentColor.hint': 'Follows the theme by default (the same blue as the send button). Pick a colour to pin one.',
      'settings.accentColor.follow': 'Clear the custom colour and follow the theme',
      'settings.accentColor.followShort': 'Follow theme',
      'settings.dockInsetPx': 'Left inset',
      'settings.dockInsetPx.hint': 'Auto-aligns to the composer’s left border by default; set a number to nudge it, -1 for auto.',
      'settings.dockInsetPx.auto': 'Align to the composer’s measured position',
      'settings.auto': 'Auto',
      'pin.lock': 'Lock position (drag disabled)',
      'pin.unlock': 'Unlock position (drag enabled)',
      'settings.resetPosition': 'Reset the bar position',
      'settings.position': 'Position',
      'settings.position.hint': 'Drag the bar itself to move it; the small lock on its right pins it so it cannot be nudged. The spot is remembered.',
      'settings.position.free': 'Never dragged (default spot)',
      'settings.position.saved': 'Dragged position saved',
      'settings.showFinishedMs': 'Keep the result on screen',
      'settings.showFinishedMs.hint': 'Milliseconds; 0 returns to idle immediately.',
      'settings.baseUrl': 'ComfyUI address',
      'settings.baseUrl.hint': 'Defaults to http://127.0.0.1:8188; change it when the port changes.',
      'settings.saveOk': 'Saved',
      'settings.saveFail': 'Save failed',
      'settings.reset': 'Reset to defaults',
      'settings.resetOk': 'Defaults restored',
      'settings.loading': 'Loading…',
      'settings.seconds': 's',
    };

    function fill(text, values) {
      return String(text).replace(/\{(\w+)\}/g, function (_, key) {
        return values && values[key] !== undefined && values[key] !== null ? String(values[key]) : '';
      });
    }

    /** 59 → "0:59", 3767 → "1:02:47" */
    function formatDuration(ms) {
      if (!Number.isFinite(ms) || ms < 0) return null;
      var total = Math.round(ms / 1000);
      var hours = Math.floor(total / 3600);
      var minutes = Math.floor((total % 3600) / 60);
      var seconds = total % 60;
      var mm = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes);
      var ss = String(seconds).padStart(2, '0');
      return hours > 0 ? hours + ':' + mm + ':' + ss : mm + ':' + ss;
    }

    function stageLabel(classType, t) {
      var type = typeof classType === 'string' ? classType : '';
      if (/Sampler/.test(type)) return t('stage.sampler');
      if (/^VAEDecode/.test(type)) return t('stage.vae');
      if (/^VAEEncode/.test(type)) return t('stage.vaeEncode');
      if (/Upscale/.test(type)) return t('stage.upscale');
      if (type === 'Generic' || !type) return t('stage.generic');
      return type;
    }

    var CSS =
      '@keyframes cfp-sheen{0%{transform:translateX(-100%)}100%{transform:translateX(320%)}}' +
      '@keyframes cfp-pulse{0%,100%{opacity:1}50%{opacity:.35}}' +
      '@keyframes cfp-slide{0%{transform:translateX(-115%)}100%{transform:translateX(370%)}}' +
      // The wrapper exists for the overlay layer: it is click-through so the app
      // underneath stays usable, and it collapses to nothing so it takes no space.
      '.cfp-wrap{display:contents}' +
      // `fixed` is relative to the nearest transformed ancestor. `shell.overlay`
      // has none, so this is the real viewport — which is what the drag maths
      // assumes. Do not move this back under composer.dock / input.dock.
      '.cfp-root{position:fixed;display:inline-flex;flex-direction:row;align-items:center;gap:8px;' +
      'padding:3px 6px 3px 10px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:999px;' +
      'background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);' +
      'font-size:11.5px;line-height:15px;box-sizing:border-box;height:24px;' +
      // Width follows the content. The old fixed 33.333% shrank the row whenever
      // the chip was pushed right, which is what squeezed the text.
      'width:max-content;max-width:min(92vw,640px);pointer-events:auto;' +
      // Above the conversation chrome so the chip is always the thing under the
      // pointer where it is drawn. Combined with the TOP_SAFE_INSET clamp in
      // resolvePosition(), it can no longer be pushed under the title bar.
      'z-index:2147483000;' +
      'user-select:none;transition:opacity .2s ease,background .15s ease,box-shadow .15s ease}' +
      '.cfp-root[data-locked="false"]{cursor:grab}' +
      '.cfp-root[data-locked="false"]:active{cursor:grabbing}' +
      '.cfp-root[data-dragging="true"]{transition:none;box-shadow:0 6px 20px rgba(0,0,0,.22)}' +
      '.cfp-root:hover{background:var(--dsw-alias-bg-layer-2)}' +
      '.cfp-root[data-muted="true"]{opacity:.72}'
      + '.cfp-pin{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;' +
      'width:16px;height:16px;padding:0;margin-left:1px;border:0;border-radius:4px;' +
      'background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;' +
      'opacity:.6;transition:opacity .15s ease,color .15s ease,background .15s ease}' +
      '.cfp-root:hover .cfp-pin,.cfp-pin[data-locked="true"]{opacity:1}' +
      '.cfp-pin:hover{color:var(--cfp-accent,#4d6bfe)}' +
      // Locked keeps the accent so "pinned" reads at a glance even when the
      // pointer is nowhere near the chip.
      '.cfp-pin[data-locked="true"]{color:var(--cfp-accent,#4d6bfe)}' +
      '.cfp-pinIcon{display:block;pointer-events:none}' +
      '.cfp-dot{width:6px;height:6px;border-radius:50%;flex:0 0 auto;' +
      'background:var(--cfp-dot,var(--cfp-accent,#4d6bfe));' +
      'box-shadow:0 0 0 0 transparent;transition:background .25s ease,box-shadow .25s ease}' +
      '.cfp-root[data-live="true"] .cfp-dot{animation:cfp-pulse 1.6s ease-in-out infinite;' +
      'box-shadow:0 0 6px color-mix(in srgb,var(--cfp-dot,var(--cfp-accent,#4d6bfe)) 55%,transparent)}' +
      '.cfp-label{color:var(--dsw-alias-label-primary);font-weight:500;flex:0 0 auto;' +
      'max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      // A fixed basis keeps the bar's own width stable no matter where the chip
      // sits, so relocating it can never re-flow the text beside it.
      '.cfp-track{position:relative;flex:0 0 88px;width:88px;height:5px;border-radius:999px;' +
      'overflow:hidden;background:color-mix(in srgb,var(--cfp-accent,#4d6bfe) 14%,var(--dsw-alias-bg-layer-2))}' +
      // The fill's colour comes from an inline `background` set by the component
      // (a resolved colour literal). These rules only carry geometry and a
      // fallback, never a color-mix() expression: one failed substitution there
      // voids the declaration and the bar renders black.
      '.cfp-fill{position:absolute;inset:0 auto 0 0;border-radius:999px;' +
      'background-color:var(--cfp-accent,#4d6bfe);' +
      'box-shadow:0 0 8px rgba(77,107,254,.32);' +
      'transition:width .32s cubic-bezier(.4,0,.2,1)}' +
      '.cfp-fill::after{content:"";position:absolute;top:0;bottom:0;left:0;width:28%;' +
      'background:linear-gradient(90deg,transparent,rgba(255,255,255,.75),transparent);' +
      'animation:cfp-sheen 1.8s linear infinite}' +
      '.cfp-fill[data-sheen="false"]::after{display:none}' +
      '.cfp-indeterminate{position:absolute;top:0;bottom:0;width:32%;border-radius:999px;' +
      'background-color:var(--cfp-accent,#4d6bfe);' +
      'animation:cfp-slide 1.5s cubic-bezier(.45,0,.55,1) infinite}' +
      '.cfp-percent{flex:0 0 auto;min-width:30px;text-align:right;font-weight:600;' +
      'color:var(--cfp-accent,#4d6bfe);font-variant-numeric:tabular-nums}' +
      '.cfp-meta{display:flex;align-items:center;gap:5px;flex:0 1 auto;min-width:0;' +
      'overflow:hidden;white-space:nowrap;font-variant-numeric:tabular-nums}' +
      '.cfp-meta>span{overflow:hidden;text-overflow:ellipsis}' +
      '.cfp-sep{opacity:.45;flex:0 0 auto}' +
      // Only one pill is rendered now, so it can keep its full text: `84px`
      // was sized for a five-pill row and would clip "3/4 VAE 解码".
      '.cfp-pills{display:flex;align-items:center;gap:4px;flex:0 0 auto;overflow:hidden}' +
      '.cfp-pill{display:inline-flex;align-items:center;gap:4px;padding:0 6px;height:15px;' +
      'border-radius:999px;border:0.5px solid var(--dsw-alias-border-l1);font-size:10.5px;' +
      'max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.cfp-pill[data-state="done"]{border-color:var(--cfp-accent,#4d6bfe);' +
      'color:var(--cfp-accent,#4d6bfe)}' +
      '.cfp-pill[data-state="active"]{border-color:transparent;background:var(--cfp-accent,#4d6bfe);' +
      'color:#fff;font-weight:500}' +
      '.cfp-pill[data-state="todo"]{opacity:.6}' +
      '.cfp-tag{font-size:10px;letter-spacing:.02em;padding:0 5px;height:14px;border-radius:4px;' +
      'border:0.5px dashed var(--dsw-alias-border-l2);display:inline-flex;align-items:center}' +
      '.cfp-error{color:var(--dsw-alias-state-error-primary)}' +
      '@media (max-width:900px){.cfp-label{display:none}.cfp-meta{display:none}}' +
      '@media (prefers-reduced-motion: reduce){.cfp-fill::after,.cfp-indeterminate,.cfp-root[data-live="true"] .cfp-dot{animation:none}' +
      '.cfp-fill{transition:none}}';

    function useSnapshot() {
      var state = React.useState({ snap: null, failed: false });
      var snap = state[0];
      var setState = state[1];

      React.useEffect(function () {
        var disposed = false;
        var inFlight = false;
        var timer = null;

        function tick() {
          if (disposed || inFlight) return;
          if (typeof document !== 'undefined' && document.hidden) {
            timer = setTimeout(tick, POLL_MS);
            return;
          }
          inFlight = true;
          fetch(ENDPOINT, { headers: { accept: 'application/json' }, cache: 'no-store' })
            .then(function (res) {
              if (!res.ok) throw new Error('HTTP ' + res.status);
              return res.json();
            })
            .then(function (data) {
              if (disposed) return;
              setState({ snap: data, failed: false });
            })
            .catch(function () {
              if (disposed) return;
              setState(function (prev) {
                return { snap: prev.snap, failed: true };
              });
            })
            .then(function () {
              inFlight = false;
              if (!disposed) timer = setTimeout(tick, POLL_MS);
            });
        }

        function onVisible() {
          if (typeof document !== 'undefined' && !document.hidden) {
            clearTimeout(timer);
            tick();
          }
        }

        tick();
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
        return function () {
          disposed = true;
          clearTimeout(timer);
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
        };
      }, []);

      return snap;
    }

    // ---------------------------------------------------------------- position

    /**
     * Where the chip sits, in coordinates that survive a window resize.
     *
     * `x`/`y` are absolute pixels, which is what a drag produces, so they are
     * only meaningful together with the viewport they were captured in. Storing
     * `anchor` alongside lets `resolve()` project the same relative spot onto a
     * different window size — otherwise the chip drifts relative to the composer
     * every time the window changes, which is exactly the complaint that led here.
     */
    var POS_KEY = 'dsh-comfy-progress:position';

    function readStoredPosition() {
      try {
        if (typeof localStorage === 'undefined') return null;
        var raw = localStorage.getItem(POS_KEY);
        if (!raw) return null;
        var parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return null;
        var x = Number(parsed.x);
        var y = Number(parsed.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        return {
          x: x,
          y: y,
          locked: parsed.locked === true,
          anchor: parsed.anchor && typeof parsed.anchor === 'object' ? parsed.anchor : null,
        };
      } catch (error) {
        return null;
      }
    }

    function writeStoredPosition(value) {
      try {
        if (typeof localStorage === 'undefined') return;
        if (!value) {
          localStorage.removeItem(POS_KEY);
          return;
        }
        localStorage.setItem(POS_KEY, JSON.stringify(value));
      } catch (error) {
        /* private mode / quota — the chip still works, it just forgets */
      }
    }

    /**
     * Capture the chip's position.
     *
     * Stored as viewport-relative pixels plus the viewport size they were taken
     * in. The earlier column-relative anchor looked tidier in theory but broke in
     * practice: switching to a subagent or a new-session page swaps the whole
     * layout tree, so `measureRefBox()` returned a *different* column and the
     * chip was re-projected to a new spot — reported as "it jumps to the top and
     * stops responding" (it had been pushed under the title bar).
     *
     * A chip the user placed by dragging should stay exactly where they put it.
     * The viewport is the frame it is attached to, so that is what we measure
     * against, and only a genuine resize (not a route change) re-projects it.
     */
    function makeAnchor(x, y) {
      var vw = typeof window !== 'undefined' ? window.innerWidth : 0;
      var vh = typeof window !== 'undefined' ? window.innerHeight : 0;
      if (!vw || !vh) return null;
      return { vw: vw, vh: vh, nx: x / vw, ny: y / vh };
    }

    /**
     * Project a stored anchor onto the current viewport.
     *
     * Only a real resize calls this with a different viewport size; a route
     * change keeps the same size and therefore the same on-screen position.
     *
     * The result is clamped into a safe band, not the raw viewport: the desktop
     * shell draws its own title bar over the top and the chip is `position:
     * fixed` at `z-index: 60`, so anything placed above `TOP_SAFE_INSET` becomes
     * unreachable — clicks land on the title bar instead. That was the "runs to
     * the top and cannot be interacted with" half of the report.
     */
    var TOP_SAFE_INSET = 44;
    var SIDE_MARGIN = 4;

    function resolvePosition(saved, size) {
      var vw = size.width;
      var vh = size.height;
      var width = size.chipWidth || 0;
      var height = size.chipHeight || 24;
      if (!vw || !vh) return { x: SIDE_MARGIN, y: TOP_SAFE_INSET };

      var x;
      var y;
      var anchor = saved && saved.anchor;

      if (anchor && Number.isFinite(anchor.nx) && Number.isFinite(anchor.ny)) {
        // Viewport-ratio anchor (current format).
        var baseW = Number.isFinite(anchor.vw) && anchor.vw > 0 ? anchor.vw : vw;
        var baseH = Number.isFinite(anchor.vh) && anchor.vh > 0 ? anchor.vh : vh;
        x = anchor.nx * baseW;
        y = anchor.ny * baseH;
        // Scale proportionally only when the viewport actually changed.
        if (baseW !== vw || baseH !== vh) {
          x = (x / baseW) * vw;
          y = (y / baseH) * vh;
        }
      } else if (anchor && Number.isFinite(anchor.dx) && Number.isFinite(anchor.dy) && size.refRect) {
        // Legacy column-relative anchor: honour it once, then it is rewritten.
        x = size.refRect.left + anchor.dx;
        y = size.refRect.top + anchor.dy;
      } else if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
        x = saved.x;
        y = saved.y;
      } else {
        // First run, nothing stored: sit near the bottom-left of the window, where
        // the composer normally is. No dock measurement any more — the chip lives
        // in `shell.overlay`, which has no relationship to the composer.
        x = SIDE_MARGIN + 24;
        y = vh - 120;
      }

      var minY = TOP_SAFE_INSET;
      var maxY = Math.max(minY, vh - height - SIDE_MARGIN);
      return {
        x: Math.max(SIDE_MARGIN, Math.min(x, Math.max(SIDE_MARGIN, vw - width - SIDE_MARGIN))),
        y: Math.max(minY, Math.min(y, maxY)),
      };
    }

    /**
     * Drag + lock state. The chip is `position:fixed`, so a drag writes absolute
     * coordinates; on resize the stored anchor is re-projected so the chip keeps
     * the same relative place in the window.
     */
    function useChipPosition(wrapRef, chipRef) {
      var storedState = React.useState(function () { return readStoredPosition(); });
      var stored = storedState[0];
      var setStored = storedState[1];

      var posState = React.useState(null);
      var pos = posState[0];
      var setPos = posState[1];

      var sizeState = React.useState(function () {
        return typeof window !== 'undefined'
          ? { width: window.innerWidth, height: window.innerHeight }
          : { width: 1280, height: 800 };
      });
      var size = sizeState[0];
      var setSize = sizeState[1];

      var dragState = React.useState(false);
      var dragging = dragState[0];
      var setDragging = dragState[1];

      // Keep the viewport size in state so a resize re-runs the layout effect.
      React.useEffect(function () {
        if (typeof window === 'undefined' || !window.addEventListener) return undefined;
        function onResize() {
          // Capture the anchor from where the chip ACTUALLY is right now, in the
          // pre-resize layout. Without this a chip that was never dragged has no
          // anchor at all, so every resize would fall back to the default seat —
          // which is the "it jumps after resizing" bug.
          try {
            var chip = chipRef.current;
            if (chip && chip.getBoundingClientRect) {
              var r = chip.getBoundingClientRect();
              setStored(function (prev) {
                var next = {
                  x: r.left,
                  y: r.top,
                  locked: !!(prev && prev.locked),
                  anchor: makeAnchor(r.left, r.top),
                };
                writeStoredPosition(next);
                return next;
              });
            }
          } catch (error) { /* measurement is best-effort */ }
          setSize({ width: window.innerWidth, height: window.innerHeight });
        }
        window.addEventListener('resize', onResize);
        return function () { window.removeEventListener('resize', onResize); };
      }, []);

      // A `resize` event can fire while the layout is still the OLD one, so we
      // re-project once the viewport size has settled.
      //
      // NOTE: this listens to the viewport only. It used to observe the dock
      // element too, which meant every route change (subagent page, new session)
      // re-projected the chip through a different column box and moved it. A
      // chip the user positioned must not move unless the window itself did.
      React.useEffect(function () {
        if (typeof window === 'undefined') return undefined;
        var pending = null;
        var onViewportResize = function () {
          if (pending) cancelAnimationFrame(pending);
          pending = requestAnimationFrame(function () {
            pending = null;
            setPos(function (current) {
              var chip = chipRef.current;
              var rect = chip && chip.getBoundingClientRect ? chip.getBoundingClientRect() : null;
              var base = current || { x: SIDE_MARGIN, y: TOP_SAFE_INSET };
              return resolvePosition(
                { x: base.x, y: base.y, anchor: makeAnchor(base.x, base.y) },
                {
                  width: window.innerWidth,
                  height: window.innerHeight,
                  chipWidth: rect ? rect.width : 0,
                  chipHeight: rect ? rect.height : 24,
                }
              );
            });
          });
        };
        window.addEventListener('resize', onViewportResize);
        return function () {
          if (pending) cancelAnimationFrame(pending);
          window.removeEventListener('resize', onViewportResize);
        };
      }, []);

      // Place the chip: once on mount, and again on every resize.
      React.useLayoutEffect(function () {
        if (typeof window === 'undefined') return;
        var chip = chipRef.current;
        var rect = chip && chip.getBoundingClientRect ? chip.getBoundingClientRect() : null;
        var next = resolvePosition(stored, {
          width: size.width,
          height: size.height,
          chipWidth: rect ? rect.width : 0,
          chipHeight: rect ? rect.height : 24,
        });
        setPos(next);
      }, [size.width, size.height, stored]);

      var locked = !!(stored && stored.locked);

      function persist(next) {
        setStored(next);
        writeStoredPosition(next);
      }

      function onPointerDown(event) {
        if (locked) return;
        // Never start a drag from the lock button.
        if (event.target && event.target.closest && event.target.closest('.cfp-pin')) return;
        if (event.button !== undefined && event.button !== 0) return;

        var chip = chipRef.current;
        if (!chip) return;
        var rect = chip.getBoundingClientRect();
        var startX = event.clientX;
        var startY = event.clientY;
        var originX = rect.left;
        var originY = rect.top;

        setDragging(true);
        if (chip.setPointerCapture && event.pointerId !== undefined) {
          try { chip.setPointerCapture(event.pointerId); } catch (error) { /* ignore */ }
        }

        function move(e) {
          var vw = window.innerWidth;
          var vh = window.innerHeight;
          var margin = 4;
          var nx = originX + (e.clientX - startX);
          var ny = originY + (e.clientY - startY);
          nx = Math.max(margin, Math.min(nx, Math.max(margin, vw - rect.width - margin)));
          ny = Math.max(margin, Math.min(ny, Math.max(margin, vh - rect.height - margin)));
          setPos({ x: nx, y: ny });
        }

        function up() {
          setDragging(false);
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', up);
          setPos(function (current) {
            if (current) {
              persist({
                x: current.x,
                y: current.y,
                locked: locked,
                anchor: makeAnchor(current.x, current.y),
              });
            }
            return current;
          });
        }

        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
      }

      function toggleLock() {
        setPos(function (current) {
          var base = current || { x: 8, y: 8 };
          persist({
            x: base.x,
            y: base.y,
            locked: !locked,
            anchor: makeAnchor(base.x, base.y),
          });
          return current;
        });
      }

      /** Back to the default seat (just above the composer). */
      function resetPosition() {
        writeStoredPosition(null);
        setStored(null);
      }

      return {
        pos: pos,
        locked: locked,
        dragging: dragging,
        onPointerDown: onPointerDown,
        toggleLock: toggleLock,
        resetPosition: resetPosition,
      };
    }

    function ProgressRow(props) {
      var t = props.t;
      var state = useSnapshot();
      var snap = state.snap;
      var failed = state.failed;

      var status = failed && !snap ? 'offline' : snap && snap.status ? snap.status : 'offline';
      if (snap && snap.status === 'offline' && failed) status = 'offline';

      var hideWhenIdle = !!(snap && snap.hideWhenIdle);
      if (hideWhenIdle && (status === 'idle' || status === 'offline')) return null;

      var stages = snap && Array.isArray(snap.stages) ? snap.stages : [];
      var stageIndex = snap && Number.isFinite(snap.stageIndex) ? snap.stageIndex : 0;
      var active = stages[stageIndex] || null;
      // A failed poll means this page cannot see the Host any more: stop the
      // "live" animation rather than implying progress is still arriving.
      var live = status === 'running' && !failed;
      var muted = status === 'idle' || status === 'offline' || (failed && status === 'running');

      // `--cfp-accent` must hold a CONCRETE colour, never another `var(...)`.
      // Assigning `var(--dsw-alias-brand-primary,#4d6bfe)` here used to mean the
      // stylesheet expanded into `color-mix(in srgb, var(--cfp-accent, …) …)` →
      // `color-mix(in srgb, var(--dsw-alias-brand-primary,#4d6bfe) …)`. Nested
      // var() inside a colour function is the least portable form there is: when
      // any layer fails the whole `background` declaration is dropped, and a
      // dropped background paints black — which is the reported symptom.
      //
      // Reading the computed value off the document gives us a literal colour, so
      // every downstream rule stays a single, flat substitution.
      var THEME_FALLBACK = '#4d6bfe';
      var themeProbe = null;

      function cssVar(name, fallback) {
        try {
          if (!themeProbe) {
            if (typeof document === 'undefined' || !document.body) return fallback;
            themeProbe = getComputedStyle(document.body);
          }
          var value = themeProbe.getPropertyValue(name);
          value = value ? String(value).trim() : '';
          // A resolved token is a colour literal; anything with a paren or the
          // word `var` is not usable as a nested value.
          if (!value || /var\(|calc\(/i.test(value)) return fallback;
          return value;
        } catch (error) {
          return fallback;
        }
      }

      // HARD-CODED literal colours. No theme lookup, no var(), no color-mix().
      //
      // Three previous attempts kept the value inside the CSS-variable chain and
      // each shipped without a way to observe the result, so each one "passed"
      // its tests and the bar stayed black. A literal string in an inline style
      // has no substitution step that can fail, so this cannot paint black.
      // The theme is still honoured where it is reliable (dot, text, border).
      var ACCENT_RUN = '#4d6bfe';   // brand blue
      var ACCENT_ERR = '#e5484d';   // red
      var ACCENT_IDLE = '#9aa3af';  // grey

      var accent = status === 'error'
        ? ACCENT_ERR
        : status === 'offline' || status === 'idle'
          ? ACCENT_IDLE
          : (snap && snap.accentColor) || ACCENT_RUN;

      /**
       * The status dot answers "is anything happening?" at a glance, so it uses
       * the traffic-light tokens rather than the bar's own accent:
       *   green  = a job is actually sampling
       *   yellow = ComfyUI is up but idle / queued
       *   red    = the last job failed
       *   grey   = cannot reach ComfyUI at all
       * #cfp-accent drives the bar and is deliberately left alone; the dot gets
       * its own variable so the two can disagree (an idle bar is muted while the
       * dot still needs to read as "connected").
       */
      var dotColor;
      if (status === 'error' || status === 'cancelled') dotColor = cssVar('--dsw-alias-state-error-primary', '#e5484d');
      else if (live) dotColor = cssVar('--dsw-alias-state-success-primary', '#22c55e');
      else if (status === 'running') {
        // Status says running but the poll is failing, so the page cannot confirm
        // progress is arriving: warn instead of claiming green.
        dotColor = cssVar('--dsw-alias-state-warn-primary', '#eab308');
      } else if (status === 'finished' || status === 'queued' || status === 'idle') {
        dotColor = cssVar('--dsw-alias-state-warn-primary', '#eab308');
      } else dotColor = cssVar('--dsw-alias-state-idle-primary', '#9aa3af');

      var barHeight = snap && Number.isFinite(Number(snap.barHeight)) && Number(snap.barHeight) >= 3
        ? Math.min(16, Math.max(3, Number(snap.barHeight)))
        : 6;
      var showSheen = !snap || snap.showSheen !== false;

      var wrapRef = React.useRef(null);
      var chipRef = React.useRef(null);
      var place = useChipPosition(wrapRef, chipRef);

      var percent = 0;
      if (live) percent = clampPercent(snap.stagePercent);
      else if (status === 'finished') percent = 100;
      else if (status === 'error' || status === 'cancelled') percent = clampPercent(snap.overallPercent);
      else percent = 0;

      // A single-unit stage (VAE decode) reports 0/1 until it finishes, so a
      // determinate bar would sit at 0% and then snap to 100%. Show the sliding
      // bar for it instead: "working, length unknown" is the honest reading.
      var stageAtStart = !snap || !(Number(snap.stepMax) > 1) || Number(snap.stepValue) === 0;
      var indeterminate = live && stageAtStart && percent <= 0;

      var label;
      if (live && active) label = stageLabel(active.classType, t);
      else if (status === 'queued') label = t('status.queued');
      else if (status === 'finished') label = t('status.finished');
      else if (status === 'error') label = t('status.error');
      else if (status === 'cancelled') label = t('status.cancelled');
      else if (status === 'idle') label = t('status.idle');
      else label = t('status.offline');

      var metaParts = [];
      // Elapsed time is always shown first: it is the only figure that cannot be
      // wrong, and it replaces the stage counter that used to sit on the right.
      if (live) {
        var elapsedNow = formatDuration(snap.elapsedMs);
        if (elapsedNow) metaParts.push(fill(t('meta.totalElapsed'), { time: elapsedNow }));
        if (snap.stepMax > 0) metaParts.push(fill(t('meta.step'), { value: snap.stepValue, max: snap.stepMax }));
        if (Number.isFinite(snap.secPerStep) && snap.secPerStep > 0) {
          metaParts.push(fill(t('meta.perStep'), { sec: snap.secPerStep.toFixed(2) }));
        }
        var remaining = formatDuration(snap.stageRemainingMs);
        if (remaining) metaParts.push(fill(t('meta.remaining'), { time: remaining }));
        if (snap.queueDepth > 0) metaParts.push(fill(t('meta.queue'), { n: snap.queueDepth }));
      } else if (status === 'queued') {
        metaParts.push(fill(t('meta.queue'), { n: snap && snap.queueDepth ? snap.queueDepth : 1 }));
      } else if (status === 'offline') {
        metaParts.push(snap && snap.baseUrl ? snap.baseUrl.replace(/^https?:\/\//, '') : '');
      } else if (status === 'finished' || status === 'error' || status === 'cancelled') {
        // A completed job reports one number: how long it took.
        var durationText = snap && snap.lastJob ? formatDuration(snap.lastJob.durationMs) : null;
        if (durationText) metaParts.push(fill(t('meta.lastJob'), { duration: durationText }));
      } else if (status === 'idle') {
        var last = snap && snap.lastJob;
        var lastText = last ? formatDuration(last.durationMs) : null;
        metaParts.push(lastText ? fill(t('meta.lastJob'), { duration: lastText }) : t('meta.noJob'));
      }
      if (live && snap && snap.inferred) metaParts.push(t('meta.inferred'));
      if (live && snap && snap.overallPercent > 0) metaParts.push(fill(t('meta.total'), { percent: Math.round(snap.overallPercent) }));

      // The stage pill is gone on purpose.
      //
      // A stage count was never trustworthy: ComfyUI's bridge reports a node for
      // every step it executes, and a MOSS graph grows during a run (loaders,
      // encodes, guidance, decode, save), so the total climbed from 4 to 5 mid-
      // job. Any "n/m" built on that number is a lie. The elapsed time is the one
      // figure that is always true, so it takes the pill's place.
      var pills = null;

      var metaNodes = [];
      for (var mi = 0; mi < metaParts.length; mi += 1) {
        if (mi > 0) metaNodes.push(h('span', { key: 'sep' + mi, className: 'cfp-sep' }, '·'));
        metaNodes.push(h('span', { key: 'meta' + mi }, metaParts[mi]));
      }

      // Report what was actually painted, once per second at most.
      //
      // This exists because three colour fixes shipped blind: each one changed
      // the stylesheet, each one passed its unit tests, and the bar stayed black
      // because nothing could observe the rendered result. Reading back
      // getComputedStyle turns "I think this is blue" into a fact.
      React.useEffect(function () {
        if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
        var disposed = false;
        var timer = null;

        function report() {
          if (disposed) return;
          try {
            var root = chipRef.current;
            if (root && root.querySelectorAll) {
              var fill = root.querySelector('.cfp-fill');
              var track = root.querySelector('.cfp-track');
              var percentEl = root.querySelector('.cfp-percent');
              var computedRoot = getComputedStyle(root);
              var payload = {
                accentVar: computedRoot.getPropertyValue('--cfp-accent').trim(),
                accentInline: accent,
                dotVar: computedRoot.getPropertyValue('--cfp-dot').trim(),
                fillStyleAttr: fill ? (fill.getAttribute('style') || '') : null,
                fillBg: fill ? getComputedStyle(fill).backgroundColor : null,
                fillBgImage: fill ? getComputedStyle(fill).backgroundImage : null,
                trackBg: track ? getComputedStyle(track).backgroundColor : null,
                percentColor: percentEl ? getComputedStyle(percentEl).color : null,
                status: status,
                stageCount: stages.length,
                stageIndex: stageIndex,
                // The actual stage list, so a wrong count can be diagnosed from
                // the data instead of reconstructing the graph by hand.
                stages: stages.map(function (s) {
                  return { nodeId: s.nodeId, classType: s.classType, state: s.state, value: s.value, max: s.max };
                }),
                promptId: snap && snap.promptId ? snap.promptId : null,
                userAgent: String(navigator.userAgent || '').slice(0, 120),
              };
              fetch('/comfy-progress/api/diag?report=' + encodeURIComponent(JSON.stringify(payload)), {
                cache: 'no-store',
              }).catch(function () {});
            }
          } catch (error) {
            /* diagnostics must never break the row */
          }
          if (!disposed) timer = setTimeout(report, 3000);
        }

        timer = setTimeout(report, 800);
        return function () {
          disposed = true;
          clearTimeout(timer);
        };
      }, [accent, dotColor, status, stages.length, stageIndex]);

      // The dock only reserves a little vertical space; the chip itself is
      // position:fixed so it can be dragged anywhere in the window.
      var chipStyle = { '--cfp-accent': accent, '--cfp-dot': dotColor };
      if (place.pos) {
        chipStyle.left = Math.round(place.pos.x) + 'px';
        chipStyle.top = Math.round(place.pos.y) + 'px';
      } else {
        // First paint, before the layout effect has measured: keep it out of
        // sight rather than flashing at the origin.
        chipStyle.visibility = 'hidden';
      }

      return h('div', { className: 'cfp-wrap', ref: wrapRef },
        h('div', {
          className: 'cfp-root',
          ref: chipRef,
          'data-live': live ? 'true' : 'false',
          'data-muted': muted ? 'true' : 'false',
          'data-status': status,
          'data-locked': place.locked ? 'true' : 'false',
          'data-dragging': place.dragging ? 'true' : 'false',
          style: chipStyle,
          role: 'progressbar',
          title: active ? active.classType : label,
          'aria-label': t('aria.label'),
          'aria-valuemin': 0,
          'aria-valuemax': 100,
          'aria-valuenow': Math.round(percent),
          onPointerDown: place.onPointerDown,
        },
          h('span', { className: 'cfp-dot' }),
          h('span', { className: 'cfp-label' }, label),
          h('div', { className: 'cfp-track', style: { height: barHeight + 'px' } },
            indeterminate
              ? h('div', { className: 'cfp-indeterminate', style: { background: accent } })
              : h('div', {
                  className: 'cfp-fill',
                  'data-sheen': showSheen && live ? 'true' : 'false',
                  // Colour is set inline as a plain background-color, and the
                  // gradient is layered on top through the ::after sheen only.
                  // CSS variables plus color-mix() proved too fragile here: a
                  // single failed substitution voids the whole declaration and
                  // the bar paints black. A literal inline colour cannot fail.
                  style: {
                    width: Math.max(percent, percent > 0 ? 2 : 0) + '%',
                    background: accent,
                  },
                })
          ),
          h('span', { className: 'cfp-percent', style: { color: accent } }, Math.round(percent) + '%'),
          metaNodes.length ? h('span', { className: 'cfp-meta' }, metaNodes) : null,
          pills,
          h('button', {
            className: 'cfp-pin',
            type: 'button',
            'data-locked': place.locked ? 'true' : 'false',
            title: place.locked ? t('pin.unlock') : t('pin.lock'),
            'aria-label': place.locked ? t('pin.unlock') : t('pin.lock'),
            'aria-pressed': place.locked ? 'true' : 'false',
            onClick: function (event) {
              event.stopPropagation();
              place.toggleLock();
            },
          }, h('svg', {
            className: 'cfp-pinIcon',
            viewBox: '0 0 24 24',
            width: 13,
            height: 13,
            'aria-hidden': 'true',
            focusable: 'false',
          },
            // Same silhouette as the sidebar's pin, tilted ~45° so the needle
            // runs to the lower left. Locked = solid body; unlocked = outline
            // only, with `fill:none` so the row's hover background shows
            // through — the grey inside the reference glyph is the background,
            // not part of the icon.
            h('g', { transform: 'rotate(45 12 12)' },
              h('path', {
                d: 'M12 17v5',
                fill: 'none',
                stroke: 'currentColor',
                'stroke-width': 2,
                'stroke-linecap': 'round',
              }),
              h('path', {
                d: 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
                fill: place.locked ? 'currentColor' : 'none',
                stroke: 'currentColor',
                'stroke-width': 2,
                'stroke-linejoin': 'round',
              })
            )
          ))
        )
      );
    }

    function clampPercent(value) {
      var n = Number(value);
      if (!Number.isFinite(n)) return 0;
      return Math.min(100, Math.max(0, n));
    }

    // Settings-page styles. Deliberately mirrors the shipped settings look
    // (same tokens, same row geometry) so the page does not read as foreign.
    var SETTINGS_CSS =
      '.cfps-wrap{width:100%;max-width:720px;display:flex;flex-direction:column;gap:14px;' +
      'color:var(--dsw-alias-label-primary)}' +
      '.cfps-blurb{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}' +
      '.cfps-card{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);' +
      'border-radius:10px;overflow:hidden}' +
      '.cfps-groupTitle{font-size:12px;font-weight:600;letter-spacing:.02em;' +
      'color:var(--dsw-alias-label-tertiary);margin:0 0 -6px 2px}' +
      '.cfps-row{display:flex;align-items:center;justify-content:space-between;gap:16px;' +
      'padding:10px 14px;min-height:46px;box-sizing:border-box}' +
      '.cfps-row+.cfps-row{border-top:1px solid var(--dsw-alias-border-l2)}' +
      '.cfps-rowText{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}' +
      '.cfps-rowLabel{font-size:13px;font-weight:600;line-height:20px;' +
      'color:var(--dsw-alias-label-primary)}' +
      '.cfps-rowHint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}' +
      '.cfps-switch{flex:none;position:relative;width:34px;height:20px;border-radius:999px;' +
      'border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);' +
      'cursor:pointer;padding:0;transition:background .15s ease}' +
      '.cfps-switch.on{background:var(--cfp-accent,#4d6bfe);border-color:transparent}' +
      '.cfps-knob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;' +
      'background:#fff;transition:left .15s ease}' +
      '.cfps-switch.on .cfps-knob{left:16px}' +
      '.cfps-range{width:150px;accent-color:var(--cfp-accent,#4d6bfe)}' +
      '.cfps-number{width:84px;border:1px solid var(--dsw-alias-border-l2);' +
      'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);' +
      'border-radius:8px;padding:5px 8px;font-size:13px;font-family:inherit;text-align:right}' +
      '.cfps-text{width:220px;border:1px solid var(--dsw-alias-border-l2);' +
      'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);' +
      'border-radius:8px;padding:5px 8px;font-size:13px;font-family:inherit}' +
      '.cfps-color{width:44px;height:28px;padding:2px;border-radius:8px;cursor:pointer;' +
      'border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}' +
      '.cfps-btn{border:1px solid var(--dsw-alias-border-l2);background:transparent;' +
      'color:var(--dsw-alias-label-primary);border-radius:8px;padding:5px 12px;font-size:13px;' +
      'cursor:pointer;font-family:inherit}' +
      '.cfps-btn:hover{background:var(--dsw-alias-bg-layer-2)}' +
      '.cfps-btn[disabled]{opacity:.45;cursor:default}' +
      '.cfps-foot{display:flex;align-items:center;gap:10px;flex-wrap:wrap}' +
      '.cfps-feedback{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);' +
      'min-height:18px}' +
      '.cfps-feedback[data-error="true"]{color:var(--dsw-alias-state-error-primary)}';

    function cfpCard(children) {
      return h('div', { className: 'cfps-card' }, children);
    }

    /** Whether the chip has a saved spot (used by the Settings summary line). */
    function positionSummary() {
      try {
        if (typeof localStorage === 'undefined') return null;
        return readStoredPosition();
      } catch (error) {
        return null;
      }
    }

    function cfpSwitchRow(id, label, hint, checked, onChange) {
      return h('div', { className: 'cfps-row', key: id },
        h('div', { className: 'cfps-rowText' },
          h('div', { className: 'cfps-rowLabel' }, label),
          hint ? h('div', { className: 'cfps-rowHint' }, hint) : null
        ),
        h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': checked ? 'true' : 'false',
          'aria-label': label,
          className: 'cfps-switch' + (checked ? ' on' : ''),
          onClick: function () { onChange(!checked); },
        }, h('span', { className: 'cfps-knob' }))
      );
    }

    function cfpControlRow(id, label, hint, control) {
      return h('div', { className: 'cfps-row', key: id },
        h('div', { className: 'cfps-rowText' },
          h('div', { className: 'cfps-rowLabel' }, label),
          hint ? h('div', { className: 'cfps-rowHint' }, hint) : null
        ),
        control
      );
    }

    /**
     * Settings page. Reads the effective config from the Host, writes changes
     * back over GET (this shell answers non-GET on unclaimed paths with 405, so
     * the payload rides in the query string). Every field applies immediately —
     * the Host re-derives its config on save and the dock row picks it up on its
     * next 400 ms poll.
     */
    function SettingsView(props) {
      var t = props.t;

      var state = React.useState({ loading: true, effective: null, defaults: null, error: '' });
      var view = state[0];
      var setView = state[1];

      var note = React.useState('');
      var feedback = note[0];
      var setFeedback = note[1];

      var busy = React.useState(false);
      var saving = busy[0];
      var setSaving = busy[1];

      var timerRef = React.useRef(null);

      function call(query) {
        return fetch(API_CONFIG + (query || ''), {
          headers: { accept: 'application/json' },
          cache: 'no-store',
        }).then(function (res) {
          return res.json().then(function (body) {
            if (!res.ok || !body || body.ok === false) {
              throw new Error((body && body.error) || ('HTTP ' + res.status));
            }
            return body;
          });
        });
      }

      React.useEffect(function () {
        var disposed = false;
        call('')
          .then(function (body) {
            if (disposed) return;
            setView({ loading: false, effective: body.effective, defaults: body.defaults, error: '' });
          })
          .catch(function (error) {
            if (disposed) return;
            setView({ loading: false, effective: null, defaults: null, error: String(error.message || error) });
          });
        return function () {
          disposed = true;
          if (timerRef.current) clearTimeout(timerRef.current);
        };
      }, []);

      function commit(patch) {
        if (!view.effective) return;
        // Optimistic: the control must move under the finger, the round trip
        // only confirms it.
        var next = Object.assign({}, view.effective, patch);
        setView({ loading: false, effective: next, defaults: view.defaults, error: '' });
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(function () {
          setSaving(true);
          call('?set=' + encodeURIComponent(JSON.stringify(patch)))
            .then(function (body) {
              setView({ loading: false, effective: body.effective, defaults: body.defaults, error: '' });
              setFeedback(t('settings.saveOk'));
            })
            .catch(function (error) {
              setFeedback(t('settings.saveFail') + ': ' + String(error.message || error));
              // Drop the optimistic value so the page never shows a lie.
              return call('').then(function (body) {
                setView({ loading: false, effective: body.effective, defaults: body.defaults, error: '' });
              }).catch(function () {});
            })
            .then(function () { setSaving(false); });
        }, 220);
      }

      function reset() {
        setSaving(true);
        call('?reset=1')
          .then(function (body) {
            setView({ loading: false, effective: body.effective, defaults: body.defaults, error: '' });
            setFeedback(t('settings.resetOk'));
          })
          .catch(function (error) {
            setFeedback(t('settings.saveFail') + ': ' + String(error.message || error));
          })
          .then(function () { setSaving(false); });
      }

      if (view.loading) {
        return h('div', { className: 'cfps-wrap' }, h('p', { className: 'cfps-blurb' }, t('settings.loading')));
      }
      if (view.error) {
        return h('div', { className: 'cfps-wrap' },
          h('p', { className: 'cfps-blurb', 'data-error': 'true' }, t('settings.saveFail') + ': ' + view.error));
      }

      var eff = view.effective;
      var accent = eff.accentColor || '';
      // The picker always needs a legal #rrggbb: an empty value would be
      // normalised to black by the browser. Falling back to the theme's blue
      // keeps the swatch honest without implying the user picked it.
      var accentValue = accent || '#2f6bff';

      return h('div', { className: 'cfps-wrap', style: { '--cfp-accent': accent || undefined } },
        h('style', { 'data-plugin-css': 'dsh-comfy-progress/settings' }, SETTINGS_CSS),
        h('p', { className: 'cfps-blurb' }, t('settings.intro')),

        h('div', { className: 'cfps-groupTitle' }, t('settings.group.display')),
        cfpCard([
          cfpSwitchRow('hideWhenIdle', t('settings.hideWhenIdle'), t('settings.hideWhenIdle.hint'),
            eff.hideWhenIdle === true, function (v) { commit({ hideWhenIdle: v }); }),
          cfpControlRow('barHeight', t('settings.barHeight'), t('settings.barHeight.hint'),
            h('input', {
              type: 'range', className: 'cfps-range', min: 3, max: 16, step: 1,
              value: eff.barHeight, 'aria-label': t('settings.barHeight'),
              onChange: function (e) { commit({ barHeight: Number(e.target.value) }); },
            })),
          cfpControlRow('accentColor', t('settings.accentColor'), t('settings.accentColor.hint'),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
              // `<input type="color">` requires a valid #rrggbb value: given ''
              // it normalises internally to #000000 and hands that back on the
              // next interaction, which is how the bar once turned black. The
              // picker therefore always shows a real colour, while "follow the
              // theme" stays represented by the empty stored value.
              h('input', {
                type: 'color', className: 'cfps-color', value: accentValue,
                'aria-label': t('settings.accentColor'),
                onChange: function (e) {
                  var picked = String(e.target.value || '');
                  commit({ accentColor: /^#[0-9a-fA-F]{6}$/.test(picked) ? picked : '' });
                },
              }),
              h('button', {
                type: 'button', className: 'cfps-btn',
                title: t('settings.accentColor.follow'),
                onClick: function () { commit({ accentColor: '' }); },
              }, t('settings.accentColor.followShort'))
            )),
          cfpSwitchRow('showSheen', t('settings.showSheen'), t('settings.showSheen.hint'),
            eff.showSheen !== false, function (v) { commit({ showSheen: v }); }),
          cfpControlRow('position', t('settings.position'), t('settings.position.hint'),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
              h('span', { className: 'cfps-rowHint' },
                positionSummary() ? t('settings.position.saved') : t('settings.position.free')),
              h('button', {
                type: 'button', className: 'cfps-btn',
                onClick: function () {
                  try { localStorage.removeItem('dsh-comfy-progress:position'); } catch (error) { /* ignore */ }
                  if (typeof window !== 'undefined') window.location.reload();
                },
              }, t('settings.resetPosition'))
            ))
        ]),

        h('div', { className: 'cfps-groupTitle' }, t('settings.group.behaviour')),
        cfpCard([
          cfpControlRow('showFinishedMs', t('settings.showFinishedMs'), t('settings.showFinishedMs.hint'),
            h('input', {
              type: 'number', className: 'cfps-number', min: 0, max: 300000, step: 500,
              value: eff.showFinishedMs, 'aria-label': t('settings.showFinishedMs'),
              onChange: function (e) { commit({ showFinishedMs: Number(e.target.value) }); },
            }))
        ]),

        h('div', { className: 'cfps-groupTitle' }, t('settings.group.connection')),
        cfpCard([
          cfpControlRow('baseUrl', t('settings.baseUrl'), t('settings.baseUrl.hint'),
            h('input', {
              type: 'text', className: 'cfps-text', value: eff.baseUrl,
              'aria-label': t('settings.baseUrl'), spellCheck: false,
              onChange: function (e) { commit({ baseUrl: e.target.value }); },
            }))
        ]),

        h('div', { className: 'cfps-foot' },
          h('button', {
            type: 'button', className: 'cfps-btn', disabled: saving ? true : undefined,
            onClick: reset,
          }, t('settings.reset')),
          h('span', { className: 'cfps-feedback' }, feedback)
        )
      );
    }

    function apply(ctx) {
      // Any throw from here is fatal to the whole web boot ("web boot: N entry
      // did not activate"), so the row is a best-effort extra: when the slot or
      // its owner is missing, stay silent instead of taking the app down.
      try {
        applyInner(ctx);
      } catch (error) {
        try { console.error('[dsh-comfy-progress] row not registered', error); } catch (ignored) {}
      }
      return function () {
        /* ctx.effect owns both registrations; nothing else to release here. */
      };
    }

    function applyInner(ctx) {
      if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function') return;

      var t = function (key) { return key; };
      // `locale` MUST be a declared inject: the restricted client context only
      // resolves declared services, so reading it through `ctx.get('locale')`
      // returns undefined and the dictionary never registers — every label then
      // renders as its raw key ("status.offline"). dsh-notify-me and
      // chicheng-peak both declare it for the same reason.
      var locale = null;
      try {
        locale = ctx.locale || (typeof ctx.get === 'function' ? ctx.get('locale') : null);
      } catch (error) {
        locale = null;
      }
      try {
        if (locale && typeof locale.register === 'function') {
          ctx.effect(function () {
            return locale.register(NS, { zh: ZH, en: EN });
          }, 'comfy-progress: dictionaries');
          if (typeof locale.bind === 'function') t = locale.bind(NS);
        }
      } catch (error) {
        t = function (key) { return key; };
      }

      // `shell.overlay` — the frame-wide floating layer, above every column and
      // OUTSIDE their scroll and transform containers.
      //
      // This used to be `conversation.input.dock`. That was fine while the dock was
      // a plain block, but DSH 0.2.2 made the composer a draggable, dockable
      // container, and the slot's own documentation now says it plainly: "fixed
      // overlays must portal to the document body because the docked composer
      // contains them". A `position: fixed` child of a transformed ancestor is
      // positioned against that ancestor, not the viewport — so the chip moved
      // with the composer and could no longer be dragged to the top.
      //
      // `shell.overlay` has no such ancestor: it is the layer designed for
      // frame-wide surfaces, it is click-through, and occupants opt back into
      // pointer events (which this chip already does).
      ctx.effect(function () {
        return ctx.slots.inject('shell.overlay', function () {
          return ctx.slots.register({
            name: 'shell.overlay',
            id: 'comfy-progress',
            order: 0,
          }, function () {
            return h(React.Fragment, null,
              h('style', { key: 'style', 'data-plugin-css': 'dsh-comfy-progress' }, CSS),
              h(ProgressRow, { t: t })
            );
          });
        });
      }, 'comfy-progress: overlay chip');

      // Settings page, in the same list as the other third-party plugins.
      ctx.effect(function () {
        return ctx.slots.inject('settings.section', function () {
          return ctx.slots.register({
            name: 'settings.section',
            id: 'comfy-progress',
            order: 60,
            label: function () { return t('nav'); },
            locale: NS,
            inject: function () { return { t: t }; },
          }, SettingsView);
        });
      }, 'comfy-progress: settings section');
    }

    return { inject: ['slots', 'locale'], apply: apply };
  },
});
