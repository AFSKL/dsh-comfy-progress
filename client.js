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
      'settings.resetPositionOk': '已重置位置',
      'settings.position': '位置',
      'settings.position.hint': '直接拖动进度条即可移动；点它右侧的小锁可以固定，防止误碰。位置会记住。',
      'settings.position.free': '未拖动过（默认位置）',
      'settings.position.saved': '已保存拖动位置',
      'settings.showFinishedMs': '完成后保留时长',
      'settings.showFinishedMs.hint': '毫秒，0 表示立即回到空闲状态。',
      'settings.baseUrl': 'ComfyUI 地址',
      'settings.baseUrl.hint': '默认 http://127.0.0.1:8188，换端口时改这里。',
      'settings.historyCount': '历史任务条数',
      'settings.historyCount.hint': '队列下拉框里「已完成」最多显示几条，0 表示不显示历史。',
      'settings.imageCacheTasks': '图片缓存任务数',
      'settings.imageCacheTasks.hint': '最多保留几个任务的成品图在内存里，超出按最久没用淘汰。调小可省内存；0 表示不缓存（ComfyUI 关掉后就看不到图了）。',
      'settings.saveOk': '已保存',
      'settings.saveFail': '保存失败',
      'settings.reset': '恢复默认',
      'settings.resetOk': '已恢复默认',
      'settings.loading': '读取中…',
      'settings.seconds': '秒',

      // Task queue panel
      'queue.toggle': '任务队列',
      'queue.group.running': '正在运行',
      'queue.group.pending': '排队中',
      'queue.group.finished': '已完成',
      'queue.empty': '暂无任务',
      'queue.unavailable': '历史暂不可用',
      'queue.readonly': '只读 · 删除任务请回 ComfyUI · 历史记录重启或刷新后清空',
      'queue.view': '查看',
      'queue.pendingLabel': '排队中',
      'queue.elapsedMeta': '已用 {time}',
      'queue.runningMeta': '{percent}% · 已用 {time}',
      'queue.pendingIndex': '#{n}',
      'queue.runIndex': '#{n}',
      'queue.durationMeta': '耗时 {time}',

      // Task detail dialog
      'task.title': '任务详情',
      'task.state.running': '正在运行',
      'task.state.pending': '排队中',
      'task.state.finished': '已完成',
      'task.state.failed': '失败',
      'task.state.cancelled': '已中断',
      'task.duration': '耗时 {time}',
      'task.positive': '正向提示词',
      'task.negative': '负向提示词',
      'task.seed': '种子',
      'task.seedCopy': '复制种子',
      'task.images': '成品图 · {n} 张',
      'task.imagesOne': '成品图',
      'task.noImages': '这个任务没有成品图',
      'task.imageUnavailable': '图片暂不可用',
      'task.noPrompt': '读不到这个任务的提示词',
      'task.copy': '复制',
      'task.copied': '已复制',
      'task.copyFail': '复制失败',
      'task.close': '关闭',
      'task.loading': '读取中…',
      'task.loadFail': '读取失败',
      'task.lightbox': '图片预览',
      'task.lightboxOpen': '查看第 {index} 张（共 {count} 张）',
      'task.lightboxOpenOne': '查看原图',
      'task.lightboxClose': '关闭图片预览',
      'task.lightboxFail': '这张图打不开了',
      'task.lightboxHint': 'Esc、点图片或点空白处都能关闭',
      'task.copyImage': '复制原图',
      'task.copyImageHint': '复制到剪贴板，可直接粘贴到聊天或文档',
      // ComfyUI is down, so only the webp already in the cache can be copied.
      // The label changes rather than lying: "copy the original" is a promise
      // this path cannot keep.
      'task.copyImageLossy': '复制压缩图',
      'task.copyImageLossyHint': 'ComfyUI 未连接，只能复制压缩过的图。想要无损原图，请先打开 ComfyUI',
      'task.copyImageBusy': '复制中…',
      'task.copyImageOk': '已复制原图 · {size}',
      'task.copyImageLossyOk': '已复制压缩图 · {size}',
      'task.copyImageFail': '复制失败',
      'task.copyImageGone': '原图已被删除或移动',
      'task.copyImageNoSupport': '这个界面不支持复制图片',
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
      'settings.resetPositionOk': 'Position reset',
      'settings.position': 'Position',
      'settings.position.hint': 'Drag the bar itself to move it; the small lock on its right pins it so it cannot be nudged. The spot is remembered.',
      'settings.position.free': 'Never dragged (default spot)',
      'settings.position.saved': 'Dragged position saved',
      'settings.showFinishedMs': 'Keep the result on screen',
      'settings.showFinishedMs.hint': 'Milliseconds; 0 returns to idle immediately.',
      'settings.baseUrl': 'ComfyUI address',
      'settings.baseUrl.hint': 'Defaults to http://127.0.0.1:8188; change it when the port changes.',
      'settings.historyCount': 'Finished tasks to keep',
      'settings.historyCount.hint': 'How many completed tasks the queue panel lists; 0 hides the history entirely.',
      'settings.imageCacheTasks': 'Tasks to keep images for',
      'settings.imageCacheTasks.hint': 'How many finished tasks keep their images in memory, least-recently-used evicted first. Lower it to save memory; 0 disables the cache, so images stop loading once ComfyUI is gone.',
      'settings.saveOk': 'Saved',
      'settings.saveFail': 'Save failed',
      'settings.reset': 'Reset to defaults',
      'settings.resetOk': 'Defaults restored',
      'settings.loading': 'Loading…',
      'settings.seconds': 's',

      // Task queue panel
      'queue.toggle': 'Task queue',
      'queue.group.running': 'Running',
      'queue.group.pending': 'Queued',
      'queue.group.finished': 'Finished',
      'queue.empty': 'No tasks',
      'queue.unavailable': 'History unavailable',
      'queue.readonly': 'Read-only · remove tasks in ComfyUI · history clears on restart or refresh',
      'queue.view': 'View',
      'queue.pendingLabel': 'Queued',
      'queue.elapsedMeta': '{time} elapsed',
      'queue.runningMeta': '{percent}% · {time} elapsed',
      'queue.pendingIndex': '#{n}',
      'queue.runIndex': '#{n}',
      'queue.durationMeta': 'took {time}',

      // Task detail dialog
      'task.title': 'Task details',
      'task.state.running': 'Running',
      'task.state.pending': 'Queued',
      'task.state.finished': 'Finished',
      'task.state.failed': 'Failed',
      'task.state.cancelled': 'Interrupted',
      'task.duration': 'took {time}',
      'task.positive': 'Positive prompt',
      'task.negative': 'Negative prompt',
      'task.seed': 'Seed',
      'task.seedCopy': 'Copy seed',
      'task.images': 'Images · {n}',
      'task.imagesOne': 'Image',
      'task.noImages': 'This task produced no images',
      'task.imageUnavailable': 'Image unavailable',
      'task.noPrompt': 'This task\'s prompt could not be read',
      'task.copy': 'Copy',
      'task.copied': 'Copied',
      'task.copyFail': 'Copy failed',
      'task.close': 'Close',
      'task.loading': 'Loading…',
      'task.loadFail': 'Could not load',
      'task.lightbox': 'Image preview',
      'task.lightboxOpen': 'View image {index} of {count}',
      'task.lightboxOpenOne': 'View the original',
      'task.lightboxClose': 'Close image preview',
      'task.lightboxFail': 'This image could not be opened',
      'task.lightboxHint': 'Press Escape, click the image, or click the backdrop',
      'task.copyImage': 'Copy image',
      'task.copyImageHint': 'Copy to the clipboard, ready to paste into a chat or a document',
      'task.copyImageLossy': 'Copy compressed',
      'task.copyImageLossyHint': 'ComfyUI is not reachable, so only the compressed copy can be copied. Open ComfyUI to copy the lossless original.',
      'task.copyImageBusy': 'Copying…',
      'task.copyImageOk': 'Copied the original · {size}',
      'task.copyImageLossyOk': 'Copied compressed · {size}',
      'task.copyImageFail': 'Copy failed',
      'task.copyImageGone': 'The original has been deleted or moved',
      'task.copyImageNoSupport': 'This surface cannot copy images',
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

    /**
     * An epoch millisecond stamp → "14:05" (HH:MM, local time).
     *
     * Used to tell finished tasks apart: several runs of a batch can have the
     * same duration, and only the wall clock (plus the run number) says which
     * came first.
     */
    function formatClock(ms) {
      var n = Number(ms);
      if (!Number.isFinite(n) || n <= 0) return null;
      try {
        var d = new Date(n);
        var hh = String(d.getHours()).padStart(2, '0');
        var mm = String(d.getMinutes()).padStart(2, '0');
        return hh + ':' + mm;
      } catch (error) {
        return null;
      }
    }

    /**
     * "6.5 MB" from a byte count.
     *
     * Used in the copy confirmation: the original and the re-encode differ by
     * about 10x, so the size is the only visible evidence of which one the
     * user actually got — nothing about the pasted picture itself shows it.
     */
    function formatBytes(bytes) {
      var n = Number(bytes);
      if (!Number.isFinite(n) || n <= 0) return '';
      if (n < 1024) return n + ' B';
      if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
      return (n / 1024 / 1024).toFixed(1) + ' MB';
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
      // Touch: without this the browser treats a finger drag on the chip as a
      // page scroll and fires pointercancel as soon as the finger moves — the
      // chip never gets a pointermove. `touch-action:none` hands the gesture
      // to the pointer handlers instead. It is on the unlocked state only:
      // a locked chip has nothing to drag, so scrolling over it keeps working.
      'z-index:2147483000;' +
      'user-select:none;transition:opacity .2s ease,background .15s ease,box-shadow .15s ease}' +
      '.cfp-root[data-locked="false"]{cursor:grab;touch-action:none}' +
      '.cfp-root[data-locked="false"]:active{cursor:grabbing}' +
      '.cfp-root[data-dragging="true"]{transition:none;box-shadow:0 6px 20px rgba(0,0,0,.22)}' +
      // bg-layer-2 resolves to the SAME colour as layer-1 in light mode, so a
      // hover built on it is invisible there; the dedicated hover tint is not.
      '.cfp-root:hover{background:var(--dsw-alias-button-floating-hover,#f1f3f5)}' +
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
      // --- queue toggle ---------------------------------------------------
      // The divider is a plain 1x12 rule, NOT a border on the toggle: a border
      // would sit flush against the button and read as part of it, while the
      // four-pixel margins are what make it a separator between two controls.
      '.cfp-divider{flex:0 0 auto;align-self:center;width:1px;height:12px;margin:0 4px;' +
      'background:var(--dsw-alias-border-l1)}' +
      // Same geometry and hover as .cfp-pin, so the two buttons read as a pair.
      '.cfp-toggle{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;' +
      'width:16px;height:16px;padding:0;margin:0;border:0;border-radius:4px;' +
      'background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;' +
      'opacity:.6;transition:opacity .15s ease,color .15s ease,background .15s ease}' +
      '.cfp-root:hover .cfp-toggle,.cfp-toggle[data-open="true"]{opacity:1}' +
      '.cfp-toggle:hover,.cfp-toggle[data-open="true"]{color:var(--cfp-accent,#4d6bfe)}' +
      '.cfp-toggleIcon{display:block;pointer-events:none;transition:transform .15s ease}' +
      '.cfp-toggle[data-open="true"] .cfp-toggleIcon{transform:rotate(180deg)}' +
      // --- queue panel ----------------------------------------------------
      // Theme-token notes, verified against this DSH build's stylesheet rather
      // than assumed:
      //   bg-layer-1          #fff     / bluish-875   — a raised surface
      //   bg-layer-2          #fff     / bluish-850   — SAME as layer-1 in light
      //   bg-overlay          #e9ecf2  / bluish-700   — a deep grey, not white
      //   bg-skeleton         black 4% / white 8%     — a translucent wash
      //   button-floating-hover #f1f3f5 / bluish-800  — the hover tint
      // The first cut used bg-overlay for the panel and bg-layer-2 for the row
      // hover, which inverted the pair: the panel came out grey and rows turned
      // WHITE on hover. Worse, layer-2 equals layer-1 in light mode, so that
      // hover had no effect at all — it only looked like a flash because it
      // differed from the grey behind it.
      //
      // bg-overlay then turned out to be too dark for the recessed fills: it is
      // a high-contrast popover grey (#e9ecf2 against a white card), while the
      // design wanted the faint wash a code block or a thumbnail bed carries.
      // bg-skeleton is that wash and is translucent, so it composites correctly
      // on any surface in either theme instead of being one fixed colour.
      //
      // Fixed surface = layer-1 (a floating panel reads as the same material as
      // the chip it hangs from), hover = button-floating-hover, recessed
      // fills = bg-skeleton.
      //
      // Every rule below carries `box-sizing:border-box`. The design draft sets
      // it globally with `*{box-sizing:border-box}`, and this stylesheet cannot:
      // it is injected into a live app, so a universal selector would re-layout
      // the whole DSH UI. Without it, `padding:6px 8px` is ADDED to the declared
      // sizes instead of being absorbed, which made each row 42px tall where the
      // design has 30px — the panel looked wider than the draft even though both
      // were 340px, because the extra height changed its proportions.
      '.cfp-panel{position:fixed;z-index:2147483001;width:340px;max-height:min(60vh,420px);' +
      'display:flex;flex-direction:column;border:0.5px solid var(--dsw-alias-border-l1);' +
      'box-sizing:border-box;' +
      'border-radius:10px;background:var(--dsw-alias-bg-layer-1);' +
      'box-shadow:0 10px 32px rgba(0,0,0,.18);overflow:hidden;font-size:12px;' +
      'pointer-events:auto;user-select:text}' +
      '.cfp-panel *,.cfp-panel *::before,.cfp-panel *::after,' +
      '.cfp-mask *,.cfp-mask *::before,.cfp-mask *::after{box-sizing:border-box}' +
      '.cfp-panelScroll{overflow-y:auto;padding:4px 0 2px;overscroll-behavior:contain}' +
      '.cfp-group+.cfp-group{border-top:1px solid var(--dsw-alias-border-l1)}' +
      '.cfp-groupHead{display:flex;align-items:center;gap:6px;padding:7px 12px 5px;' +
      'font-size:10.5px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;' +
      'color:var(--dsw-alias-label-tertiary)}' +
      '.cfp-groupCount{margin-left:auto;font-weight:500;font-variant-numeric:tabular-nums}' +
      '.cfp-qrow{display:flex;align-items:center;gap:8px;padding:6px 8px 6px 12px;min-height:30px}' +
      '.cfp-qrow:hover{background:var(--dsw-alias-button-floating-hover,#f1f3f5)}' +
      '.cfp-qdot{width:6px;height:6px;border-radius:50%;flex:0 0 auto;' +
      'background:var(--dsw-alias-state-idle-primary,#9aa3af)}' +
      '.cfp-qdot[data-tone="running"]{background:var(--dsw-alias-state-success-primary,#22c55e)}' +
      '.cfp-qdot[data-tone="pending"]{background:var(--dsw-alias-state-warn-primary,#eab308)}' +
      '.cfp-qdot[data-tone="failed"]{background:var(--dsw-alias-state-error-primary,#e5484d)}' +
      '.cfp-qtext{display:flex;align-items:baseline;gap:6px;min-width:0;flex:1;' +
      'overflow:hidden;white-space:nowrap}' +
      '.cfp-qname{color:var(--dsw-alias-label-primary);font-weight:500;flex:0 0 auto}' +
      '.cfp-qmeta{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;' +
      'overflow:hidden;text-overflow:ellipsis}' +
      '.cfp-qbtn{flex:0 0 auto;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;' +
      'background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;' +
      'font-size:11px;line-height:1;padding:4px 8px;cursor:pointer;opacity:.75;' +
      'transition:opacity .15s ease,color .15s ease,border-color .15s ease}' +
      '.cfp-qbtn:hover{opacity:1;color:var(--cfp-accent,#4d6bfe);border-color:var(--cfp-accent,#4d6bfe)}' +
      '.cfp-qempty{padding:22px 12px;text-align:center;' +
      'color:var(--dsw-alias-label-tertiary);font-size:12px}' +
      '.cfp-panelFoot{padding:6px 12px;border-top:1px solid var(--dsw-alias-border-l1);' +
      'background:var(--dsw-alias-bg-skeleton,rgba(0,0,0,.04));color:var(--dsw-alias-label-tertiary);' +
      'font-size:10.5px;line-height:15px}' +
      // --- task dialog ----------------------------------------------------
      '.cfp-mask{position:fixed;inset:0;z-index:2147483002;display:flex;align-items:center;' +
      'justify-content:center;background:rgba(0,0,0,.42);pointer-events:auto}' +
      '.cfp-modal{width:min(92vw,520px);max-height:min(84vh,620px);display:flex;flex-direction:column;' +
      'border:0.5px solid var(--dsw-alias-border-l1);border-radius:12px;' +
      'background:var(--dsw-alias-bg-layer-1);box-shadow:0 18px 48px rgba(0,0,0,.32);' +
      'overflow:hidden;font-size:12px}' +
      '.cfp-modalHead{display:flex;align-items:center;gap:8px;padding:12px 14px;' +
      'border-bottom:1px solid var(--dsw-alias-border-l1)}' +
      '.cfp-modalTitle{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}' +
      '.cfp-modalState{font-size:11px;color:var(--dsw-alias-label-tertiary);' +
      'font-variant-numeric:tabular-nums}' +
      '.cfp-modalClose{margin-left:auto;width:22px;height:22px;display:inline-flex;' +
      'align-items:center;justify-content:center;border:0;border-radius:6px;background:transparent;' +
      'color:var(--dsw-alias-label-tertiary);cursor:pointer;font-size:15px;line-height:1;' +
      'font-family:inherit;padding:0}' +
      '.cfp-modalClose:hover{background:var(--dsw-alias-button-floating-hover,#f1f3f5);color:var(--dsw-alias-label-primary)}' +
      '.cfp-modalBody{overflow-y:auto;padding:12px 14px 16px;display:flex;' +
      'flex-direction:column;gap:14px;overscroll-behavior:contain}' +
      '.cfp-sec{display:flex;flex-direction:column;gap:6px}' +
      '.cfp-secHead{display:flex;align-items:center;gap:8px}' +
      '.cfp-secTitle{font-size:11px;font-weight:600;letter-spacing:.03em;' +
      'color:var(--dsw-alias-label-tertiary)}' +
      '.cfp-copy{margin-left:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;' +
      'background:transparent;color:var(--dsw-alias-label-tertiary);font-family:inherit;' +
      'font-size:10.5px;padding:2px 7px;cursor:pointer}' +
      '.cfp-copy:hover{color:var(--cfp-accent,#4d6bfe);border-color:var(--cfp-accent,#4d6bfe)}' +
      // Recessed fill: a faint wash that reads as "this is a well, not a card".
      // `bg-skeleton` is translucent (black 4% / white 8%), so it composites on
      // whatever it sits on instead of pinning one colour that has to be right
      // in both themes. The earlier bg-overlay was a popover grey and read far
      // too dark here.
      '.cfp-prompt{margin:0;padding:10px 11px;border:1px solid var(--dsw-alias-border-l1);' +
      'border-radius:8px;background:var(--dsw-alias-bg-skeleton,rgba(0,0,0,.04));' +
      'color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px;line-height:1.6;' +
      'white-space:pre-wrap;word-break:break-word;max-height:240px;overflow-y:auto;' +
      'overscroll-behavior:contain}' +
      '.cfp-grid{display:grid;gap:6px;align-items:start;max-height:420px;overflow-y:auto;' +
      'overscroll-behavior:contain;padding-right:2px}' +
      '.cfp-grid[data-cols="2"]{grid-template-columns:repeat(2,1fr)}' +
      '.cfp-grid[data-cols="3"]{grid-template-columns:repeat(3,1fr)}' +
      // One image gets its own rule rather than a one-column grid: it should be
      // as wide as the card and keep its own proportions.
      '.cfp-imgSingle{display:block;width:100%;max-height:420px;padding:0;' +
      'border:1px solid var(--dsw-alias-border-l1);border-radius:10px;' +
      'background:var(--dsw-alias-bg-skeleton,rgba(0,0,0,.04));overflow:hidden;cursor:zoom-in;line-height:0}' +
      '.cfp-imgSingle img{display:block;width:100%;height:auto;max-height:420px;object-fit:contain}' +
      // Cell proportions come from the image, not from the stylesheet: no
      // aspect-ratio here, and `height:auto` on the <img>. A 2:3 image fills a
      // 2:3 cell, a 16:9 image fills a 16:9 cell, and neither gets letterboxed.
      // `align-items:start` on the grid keeps mismatched ratios top-aligned
      // instead of stretching the short ones.
      '.cfp-thumb{position:relative;display:block;width:100%;padding:0;' +
      'border:1px solid var(--dsw-alias-border-l1);border-radius:10px;' +
      'background:var(--dsw-alias-bg-skeleton,rgba(0,0,0,.04));overflow:hidden;' +
      'cursor:zoom-in;line-height:0}' +
      '.cfp-thumb img{display:block;width:100%;height:auto}' +
      '.cfp-thumbBadge{position:absolute;left:5px;bottom:5px;padding:1px 5px;border-radius:4px;' +
      'background:rgba(0,0,0,.55);color:#fff;font-size:9.5px;line-height:14px;' +
      'font-variant-numeric:tabular-nums}' +
      // --- lightbox ------------------------------------------------------
      // Modelled on DSH's own ImageLightbox (ui-primitives): a document-level
      // modal that renders the original at fit-to-viewport size, closes on
      // Escape, a mask press, or its close control, and gives focus back to
      // whatever opened it.
      //
      // It MUST be its own layer above the dialog, not a child of it. The
      // dialog is `width:min(92vw,520px)` with `overflow:hidden`, so a nested
      // lightbox would be clipped to a 520px column and could never show an
      // image larger than the card that already shows it.
      //
      // `padding-top` is not symmetric on purpose. The desktop shell draws its
      // own title bar OVER the top of the page — the same band that
      // TOP_SAFE_INSET (44px) keeps the dragging chip out of — and the window
      // controls (minimise / maximise / close) sit in its top-right corner.
      // A close button at `top:16px` therefore landed underneath them and was
      // mostly unclickable. 92px puts the picture clear of that band, and the
      // button at 52px sits just below it, above the picture's top edge.
      '.cfp-lightbox{position:fixed;inset:0;z-index:2147483003;display:flex;' +
      'align-items:center;justify-content:center;background:rgba(0,0,0,.78);' +
      'pointer-events:auto;padding:92px 24px 28px;box-sizing:border-box}' +
      '.cfp-lightbox *{box-sizing:border-box}' +
      // `object-fit:contain` + `max-*` is what keeps the whole picture visible
      // and undistorted at any window size.
      '.cfp-lightboxImg{display:block;max-width:100%;max-height:100%;' +
      'width:auto;height:auto;object-fit:contain;border-radius:6px;' +
      'box-shadow:0 18px 48px rgba(0,0,0,.5);cursor:zoom-out}' +
      '.cfp-lightboxClose{position:absolute;top:52px;right:20px;width:32px;height:32px;' +
      'display:inline-flex;align-items:center;justify-content:center;padding:0;' +
      'border:0;border-radius:8px;background:rgba(255,255,255,.14);color:#fff;' +
      'font-family:inherit;font-size:17px;line-height:1;cursor:pointer;' +
      'transition:background .15s ease}' +
      '.cfp-lightboxClose:hover{background:rgba(255,255,255,.26)}' +
      '.cfp-lightboxMsg{color:rgba(255,255,255,.82);font-size:13px}' +
      '.cfp-noImages{padding:14px;border:1px dashed var(--dsw-alias-border-l2);border-radius:8px;' +
      'text-align:center;color:var(--dsw-alias-label-tertiary);font-size:11.5px}' +
      // A failed image load replaces the picture with a sentence, so the cell
      // must centre text the same way the empty-state box does.
      '.cfp-thumb[data-unavailable="true"],.cfp-imgSingle[data-unavailable="true"]{' +
      'display:flex;align-items:center;justify-content:center;cursor:default;' +
      'color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1.5;' +
      'text-align:center;padding:8px;min-height:72px}' +
      // The seed sits on its own line right under the image, where it reads as
      // part of "what produced this" rather than as one more paragraph of prompt.
      //
      // The box hugs its contents (`width:fit-content` + `max-width:100%`): a
      // full-width grey bar for a five-digit number looked like a form field and
      // drew attention away from the image above it. The copy button stays
      // inside, pinned right.
      '.cfp-seedRow{display:flex;align-items:center;gap:8px;padding:5px 6px 5px 10px;' +
      'width:fit-content;max-width:100%;box-sizing:border-box;' +
      'border:1px solid var(--dsw-alias-border-l1);border-radius:8px;' +
      'background:var(--dsw-alias-bg-skeleton,rgba(0,0,0,.04))}' +
      '.cfp-seedLabel{font-size:11px;letter-spacing:.03em;' +
      'color:var(--dsw-alias-label-tertiary);flex:0 0 auto}' +
      // Same face as the prompt text below, not a monospace one: the seed is read
      // as part of the same block, and mixing a code font into a prose dialog
      // made the row look like a different kind of field.
      '.cfp-seedValue{font-family:inherit;font-size:12px;' +
      'color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;' +
      'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;user-select:all;' +
      'flex:0 1 auto;min-width:0}' +
      // `margin-left:auto` would collapse to 0 here: the row is fit-content, so
      // there is no free space for auto to distribute. A small fixed gap keeps
      // the button beside the number instead of jammed against it.
      '.cfp-seedCopy{margin-left:4px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;' +
      'background:transparent;color:var(--dsw-alias-label-tertiary);font-family:inherit;' +
      'font-size:10.5px;padding:2px 7px;cursor:pointer;flex:0 0 auto}' +
      '.cfp-seedCopy:hover{color:var(--cfp-accent,#4d6bfe);border-color:var(--cfp-accent,#4d6bfe)}' +
      // --- copy the image ------------------------------------------------
      // A button under each picture. It reuses the seed row's look so the two
      // "copy" affordances in this dialog read as the same kind of control.
      '.cfp-imgActions{display:flex;align-items:center;gap:8px;margin-top:6px}' +
      // A grid cell now holds a picture AND its copy button, so the grid's
      // `align-items:start` applies to the wrapper rather than to each button.
      //
      // `align-items:flex-start` on the column is load-bearing: a flex column
      // stretches its children across the full width by default, which turned
      // the copy button into a full-width bar instead of a small control that
      // hugs its label.
      '.cfp-cell{display:flex;flex-direction:column;align-items:flex-start;min-width:0}' +
      '.cfp-imgCopy{border:1px solid var(--dsw-alias-border-l1);border-radius:6px;' +
      'background:transparent;color:var(--dsw-alias-label-tertiary);font-family:inherit;' +
      'font-size:10.5px;padding:3px 8px;cursor:pointer;' +
      'transition:color .15s ease,border-color .15s ease}' +
      '.cfp-imgCopy:hover{color:var(--cfp-accent,#4d6bfe);border-color:var(--cfp-accent,#4d6bfe)}' +
      '.cfp-imgCopy[data-state="busy"]{cursor:default;opacity:.6}' +
      '.cfp-imgCopy[data-state="done"]{color:var(--dsw-alias-state-success-primary,#22c55e);' +
      'border-color:var(--dsw-alias-state-success-primary,#22c55e)}' +
      '.cfp-imgCopy[data-state="fail"]{color:var(--dsw-alias-state-error-primary,#ec1313);' +
      'border-color:var(--dsw-alias-state-error-primary,#ec1313)}' +
      // Offline: the button stays usable but is labelled "复制压缩图". A dashed
      // border says "this is the lesser option" without the weight of a warning
      // colour, which would suggest something is broken.
      '.cfp-imgCopy[data-lossy="true"]{border-style:dashed}' +
      '.cfp-imgNote{font-size:10.5px;color:var(--dsw-alias-label-tertiary);line-height:15px}' +
      '.cfp-modalNote{padding:10px 0 0;color:var(--dsw-alias-label-tertiary);' +
      'font-size:11px;line-height:16px}' +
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
              // Build the record and persist it outside the updater. An updater
              // must be pure; React can run it more than once per update, and a
              // storage write inside one fires on every speculative pass.
              var next = {
                x: r.left,
                y: r.top,
                locked: locked,
                anchor: makeAnchor(r.left, r.top),
              };
              writeStoredPosition(next);
              setStored(next);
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

      // Cleanup for the drag currently in progress.
      //
      // Listeners used to be added on every pointerdown and removed only by that
      // drag's own `pointerup`. If a pointerup never arrived — released over the
      // window edge, over the desktop, or after `setPointerCapture` was refused —
      // that drag's `pointermove` listener stayed attached forever, and the next
      // drag added another. Each stale listener kept writing its own stale
      // origin, so after a few drags several of them fought over the position
      // and the chip could be pushed somewhere unclamped. Keeping one cleanup
      // makes a new drag supersede any unfinished one.
      var dragCleanup = React.useRef(null);

      function stopDrag() {
        var cleanup = dragCleanup.current;
        dragCleanup.current = null;
        if (typeof cleanup === 'function') {
          try { cleanup(); } catch (error) { /* ignore */ }
        }
      }

      // A drag must not outlive the component.
      React.useEffect(function () {
        return function () { stopDrag(); };
      }, []);

      function onPointerDown(event) {
        if (locked) return;
        // Never start a drag from a control. The pin and the queue toggle both
        // mark themselves; without this, pressing either one dragged the chip
        // instead of activating the button.
        if (event.target && event.target.closest &&
            event.target.closest('.cfp-pin, [data-cfp-nodrag="true"]')) return;
        if (event.button !== undefined && event.button !== 0) return;

        var chip = chipRef.current;
        if (!chip) return;
        var rect = chip.getBoundingClientRect();
        var startX = event.clientX;
        var startY = event.clientY;
        var originX = rect.left;
        var originY = rect.top;

        // Drop any drag that never finished before starting this one.
        stopDrag();

        // Touch: keep the browser from starting a text selection or an
        // image drag on a finger press, both of which steal the pointer and
        // fire pointercancel before a move ever reaches us. Not on mouse: a
        // mousedown preventDefault would also swallow the click on buttons
        // inside the chip (the pin is reachable, the queue toggle handles its
        // own press). `touch-action:none` on the unlocked chip does the same
        // job for touch at the CSS layer; this is the belt for browsers that
        // ignore it.
        if (event.pointerType === 'touch' && event.cancelable) {
          try { event.preventDefault(); } catch (error) { /* ignore */ }
        }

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
          stopDrag();
          setDragging(false);
          // Read the final position from the element rather than inside a state
          // updater: an updater must be pure, and these used to call persist()
          // (which writes localStorage) from inside one. React may invoke an
          // updater more than once, so that wrote on every speculative pass.
          var chipNow = chipRef.current;
          var rectNow = chipNow && chipNow.getBoundingClientRect ? chipNow.getBoundingClientRect() : null;
          if (rectNow) {
            setPos({ x: rectNow.left, y: rectNow.top });
            persist({
              x: rectNow.left,
              y: rectNow.top,
              locked: locked,
              anchor: makeAnchor(rectNow.left, rectNow.top),
            });
          }
        }

        function cleanup() {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', up);
          window.removeEventListener('lostpointercapture', up);
          setDragging(false);
        }

        dragCleanup.current = cleanup;
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
        // Capture can be lost without a pointerup (the element is removed, the
        // pointer leaves the browser). Treat that as release too.
        window.addEventListener('lostpointercapture', up);
      }

      function toggleLock() {
        // Same rule as `up()`: read current state outside the updater, then
        // persist once. A side effect inside an updater runs on every
        // speculative render React performs.
        var base = pos || { x: SIDE_MARGIN, y: TOP_SAFE_INSET };
        persist({
          x: base.x,
          y: base.y,
          locked: !locked,
          anchor: makeAnchor(base.x, base.y),
        });
      }

      /** Back to the default seat (just above the composer). */
      function resetPosition() {
        writeStoredPosition(null);
        setStored(null);
      }

      // The Settings page lives in a different slot and cannot call this hook, so
      // it signals through a window event instead of reloading the page. Listen
      // only while mounted; the listener is cheap and must not outlive the chip.
      React.useEffect(function () {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
        var RESET_EVENT = 'dsh-comfy-progress:reset-position';
        function onReset() {
          resetPosition();
        }
        window.addEventListener(RESET_EVENT, onReset);
        return function () { window.removeEventListener(RESET_EVENT, onReset); };
      }, []);

      return {
        pos: pos,
        locked: locked,
        dragging: dragging,
        onPointerDown: onPointerDown,
        toggleLock: toggleLock,
        resetPosition: resetPosition,
      };
    }

    // ------------------------------------------------------------ task queue
    //
    // Two surfaces, both managed by one hook so they cannot disagree:
    //   - a panel listing running / queued / finished tasks
    //   - a dialog showing one task's prompts and images
    //
    // The panel's rows come from the snapshot (`queue`, ids and small numbers
    // only); the dialog's content is fetched per task when it opens, because a
    // prompt can be thousands of characters and the snapshot is re-sent every
    // 400 ms.

    var API_TASK = '/comfy-progress/api/task';
    var API_IMAGE = '/comfy-progress/api/image';
    var PANEL_WIDTH = 340;
    var PANEL_GAP = 8;

    /**
     * Where to draw the panel, in viewport coordinates.
     *
     * Anchored to the chip's left edge, below it — and flipped above when there
     * is not enough room, which is the common case once the chip has been
     * dragged near the bottom of the window (its default seat).
     */
    function panelPosition(chipRect, panelHeight) {
      var vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
      var vh = typeof window !== 'undefined' ? window.innerHeight : 800;
      var height = panelHeight || 0;
      if (!chipRect) return { left: 8, top: 64, maxHeight: Math.min(vh - 80, 420) };

      var left = chipRect.left;
      // Keep the panel inside the window even when the chip is at an edge.
      left = Math.max(4, Math.min(left, Math.max(4, vw - PANEL_WIDTH - 4)));

      var below = chipRect.bottom + PANEL_GAP;
      var above = chipRect.top - PANEL_GAP - height;
      var fitsBelow = below + height <= vh - 4;
      var top = fitsBelow || above < 4 ? below : above;

      // An estimate before the panel has rendered: leave room for the chip and
      // the window margins on whichever side we chose.
      var room = top === below ? vh - top - 4 : chipRect.top - PANEL_GAP - 4;
      return { left: left, top: Math.max(4, top), maxHeight: Math.max(120, Math.min(room, 420)) };
    }

    function useQueuePanel(t, snap) {
      var openState = React.useState(false);
      var open = openState[0];
      var setOpen = openState[1];

      var activeState = React.useState(null);
      var active = activeState[0];
      var setActive = activeState[1];

      var chipState = React.useState(null);
      var chipRect = chipState[0];
      var setChipRect = chipState[1];

      var rows = snap && Array.isArray(snap.queue) ? snap.queue : [];
      var historyOk = !snap || snap.historyOk !== false;

      // Split the flat snapshot list into the three sections the panel shows.
      // `index` is the 1-based queue position ComfyUI's own heap assigned.
      var running = [];
      var pending = [];
      var finished = [];
      for (var i = 0; i < rows.length; i += 1) {
        var row = rows[i];
        if (!row || !row.id) continue;
        if (row.state === 'running') running.push(row);
        else if (row.state === 'pending') pending.push(row);
        else finished.push(row);
      }

      // Re-anchor on every open, and on resize while open: the chip can be
      // dragged while the panel is up, so the rect must be re-read rather than
      // captured once.
      React.useEffect(function () {
        if (!open) return undefined;
        function measure() {
          try {
            var chip = document.querySelector('.cfp-root');
            if (chip && chip.getBoundingClientRect) {
              var r = chip.getBoundingClientRect();
              setChipRect({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
            }
          } catch (error) { /* measurement is best-effort */ }
        }
        measure();
        window.addEventListener('resize', measure);
        return function () { window.removeEventListener('resize', measure); };
      }, [open]);

      // Outside click and Escape. Listeners live only while the panel is open,
      // so a closed panel costs nothing.
      React.useEffect(function () {
        if (!open) return undefined;
        function onPointerDown(event) {
          var target = event.target;
          if (!target || !target.closest) return;
          // The toggle handles its own click; ignoring it here avoids a
          // close-then-reopen flicker on every toggle press.
          if (target.closest('.cfp-toggle')) return;
          if (target.closest('.cfp-panel')) return;
          setOpen(false);
        }
        function onKeyDown(event) {
          if (event.key === 'Escape') setOpen(false);
        }
        // `mousedown`, not `click`: the chip's drag starts on pointerdown, so a
        // drag that begins outside should dismiss the panel immediately.
        document.addEventListener('mousedown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        return function () {
          document.removeEventListener('mousedown', onPointerDown);
          document.removeEventListener('keydown', onKeyDown);
        };
      }, [open]);

      function toggle() {
        setOpen(function (value) { return !value; });
      }

      function close() {
        setOpen(false);
      }

      // Whether the panel was open when the current dialog was opened. A ref
      // rather than state: it is read once, on close, and changing it must not
      // re-render anything.
      var panelWasOpen = React.useRef(false);

      function rememberPanelState(wasOpen) {
        panelWasOpen.current = wasOpen;
      }

      /**
       * Put the panel back after a dialog closes.
       *
       * The panel always opens when a row's "view" button is pressed, so this is
       * normally a no-op; it exists for the path where the panel was already
       * collapsed for some other reason and the dialog was opened directly.
       */
      function reopenAfterDialog() {
        if (panelWasOpen.current !== false) setOpen(true);
      }

      return {
        open: open,
        toggle: toggle,
        close: close,
        rememberPanelState: rememberPanelState,
        reopenAfterDialog: reopenAfterDialog,
        rows: rows,
        running: running,
        pending: pending,
        finished: finished,
        historyOk: historyOk,
        chipRect: chipRect,
        active: active,
        setActive: setActive,
      };
    }

    /** One row of the queue panel. */
    function QueueRow(props) {
      var t = props.t;
      var row = props.row;
      var onOpen = props.onOpen;

      var state = row.state;
      var tone = state === 'running' ? 'running' : state === 'pending' ? 'pending' : state === 'failed' ? 'failed' : 'finished';

      var name;
      var meta;
      if (state === 'running') {
        // The running row is the one live thing in the panel, so it carries the
        // job's own numbers instead of repeating the group heading. Without this
        // it said "正在运行" under a heading that already says "正在运行" — the
        // heading tells you which section you are in, this row tells you what is
        // happening right now.
        var liveStage = props.liveStage || null;
        var livePercent = props.livePercent;
        var liveElapsed = props.liveElapsed;
        name = liveStage || t('queue.group.running');
        var runningParts = [];
        if (Number.isFinite(livePercent) && livePercent > 0) runningParts.push(Math.round(livePercent) + '%');
        var elapsedText = formatDuration(liveElapsed);
        if (elapsedText) runningParts.push(fill(t('queue.elapsedMeta'), { time: elapsedText }));
        meta = runningParts.join(' · ');
      } else if (state === 'pending') {
        // The queue position is the only identifying information a pending task
        // has — prompts are deliberately not in the snapshot.
        name = Number.isFinite(row.index) ? fill(t('queue.pendingIndex'), { n: row.index }) : '';
        meta = t('queue.pendingLabel');
      } else {
        // Finished rows need two separate things: which run this was, and how it
        // ended. The number is the row's identity (a batch submitted together
        // shares its create_time to within milliseconds, so only the execution
        // order tells them apart), and the state word says whether it produced
        // images — "完成" and "失败" otherwise look identical in a list.
        var duration = formatDuration(row.durationMs);
        var clock = formatClock(row.finishedAt);
        var stateWord = state === 'failed'
          ? t('task.state.failed')
          : state === 'cancelled'
            ? t('task.state.cancelled')
            : t('task.state.finished');

        name = Number.isFinite(row.roundIndex) && Number.isFinite(row.roundPos)
          ? fill(t('queue.runIndex'), { n: row.roundIndex + '.' + row.roundPos })
          : stateWord;

        var metaParts = [stateWord];
        if (duration) metaParts.push(fill(t('queue.durationMeta'), { time: duration }));
        if (clock) metaParts.push(clock);
        meta = metaParts.join(' · ');
      }

      return h('div', { className: 'cfp-qrow' },
        h('span', { className: 'cfp-qdot', 'data-tone': tone }),
        h('span', { className: 'cfp-qtext' },
          name ? h('span', { className: 'cfp-qname' }, name) : null,
          meta ? h('span', { className: 'cfp-qmeta' }, meta) : null
        ),
        h('button', {
          className: 'cfp-qbtn',
          type: 'button',
          onClick: function (event) {
            event.stopPropagation();
            onOpen(row.id, state);
          },
        }, t('queue.view'))
      );
    }

    /** The dropdown panel: three sections, or an empty state. */
    function QueuePanel(props) {
      var t = props.t;
      var queue = props.queue;

      var position = panelPosition(queue.chipRect, 0);

      var sections = [];
      var groups = [
        { key: 'running', label: t('queue.group.running'), rows: queue.running },
        { key: 'pending', label: t('queue.group.pending'), rows: queue.pending },
        { key: 'finished', label: t('queue.group.finished'), rows: queue.finished },
      ];
      for (var g = 0; g < groups.length; g += 1) {
        var group = groups[g];
        if (!group.rows.length) continue;
        var childRows = [];
        for (var i = 0; i < group.rows.length; i += 1) {
          var isRunning = group.key === 'running';
          childRows.push(h(QueueRow, {
            key: group.key + ':' + group.rows[i].id,
            t: t,
            row: group.rows[i],
            onOpen: props.onOpenTask,
            // The running row shows the job's own live numbers. There is only
            // ever one running prompt, so the snapshot's top-level fields
            // (stage, percent, elapsed) belong to exactly this row.
            liveStage: isRunning ? props.liveStage : null,
            livePercent: isRunning ? props.livePercent : null,
            liveElapsed: isRunning ? props.liveElapsed : null,
          }));
        }
        sections.push(h('div', { className: 'cfp-group', key: group.key },
          h('div', { className: 'cfp-groupHead' },
            group.label,
            h('span', { className: 'cfp-groupCount' }, String(group.rows.length))
          ),
          childRows
        ));
      }

      var body;
      if (sections.length) {
        body = h('div', { className: 'cfp-panelScroll' }, sections);
      } else {
        body = h('div', { className: 'cfp-qempty' },
          queue.historyOk ? t('queue.empty') : t('queue.unavailable'));
      }

      return h('div', {
        className: 'cfp-panel',
        style: {
          left: Math.round(position.left) + 'px',
          top: Math.round(position.top) + 'px',
          maxHeight: Math.round(position.maxHeight) + 'px',
        },
        role: 'dialog',
        'aria-label': t('queue.toggle'),
      },
        body,
        h('div', { className: 'cfp-panelFoot' }, t('queue.readonly'))
      );
    }

    /** Copy text without a visible temp input; falls back to execCommand. */
    function copyText(text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return false; });
        }
      } catch (error) { /* fall through */ }
      return Promise.resolve(false);
    }

    /**
     * Full-window image preview.
     *
     * Follows DSH's own lightbox (ui-primitives `ImageLightbox`): the original
     * is rendered at fit-to-viewport size, and it closes on Escape, a press on
     * the mask, or the close control — restoring focus to whoever opened it.
     *
     * Rendered as a sibling of the dialog, never inside it: the dialog is
     * `width:min(92vw,520px)` with `overflow:hidden`, so a nested lightbox
     * would be clipped to that column and be no larger than the thumbnail.
     *
     * There is no zoom level, matching DSH. Only clicks on the backdrop close
     * the lightbox — clicking the picture itself does nothing, so a user
     * zooming in with the browser's own zoom cannot dismiss it by accident.
     */
    function ImageLightbox(props) {
      var t = props.t;
      var src = props.src;
      var alt = props.alt;
      var onClose = props.onClose;

      var closeRef = React.useRef(null);
      var failedState = React.useState(false);
      var failed = failedState[0];
      var setFailed = failedState[1];

      // `onClose` is an inline arrow at the call site, so its identity changes
      // on every render. Holding it in a ref keeps the Escape listener mounted
      // once instead of being torn down and re-added on every parent render.
      var onCloseRef = React.useRef(onClose);
      onCloseRef.current = onClose;

      // Escape closes. `capture` + `stopPropagation` matters here: the dialog
      // underneath has its own Escape handler that would otherwise also fire
      // and close the whole dialog in the same keypress.
      React.useEffect(function () {
        function onKeyDown(event) {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          if (onCloseRef.current) onCloseRef.current();
        }
        document.addEventListener('keydown', onKeyDown, true);
        return function () { document.removeEventListener('keydown', onKeyDown, true); };
      }, []);

      // Move focus to the close button and give it back on unmount, so the
      // keyboard user lands where they left off instead of at the page top.
      React.useEffect(function () {
        var previous = null;
        try { previous = document.activeElement; } catch (error) { /* ignore */ }
        var timer = setTimeout(function () {
          try { if (closeRef.current && closeRef.current.focus) closeRef.current.focus(); } catch (error) { /* ignore */ }
        }, 0);
        return function () {
          clearTimeout(timer);
          try {
            if (previous && previous.focus && document.contains(previous)) previous.focus();
          } catch (error) { /* ignore */ }
        };
      }, []);

      return h('div', {
        className: 'cfp-lightbox',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': t('task.lightbox'),
        onMouseDown: function (event) {
          // Backdrop only. A press that starts on the image and ends here must
          // not dismiss it, which is why this tests the target identity.
          if (event.target === event.currentTarget) onClose();
        },
      },
        failed
          ? h('div', { className: 'cfp-lightboxMsg' }, t('task.lightboxFail'))
          : h('img', {
              className: 'cfp-lightboxImg',
              src: src,
              alt: alt || t('task.lightbox'),
              onError: function () { setFailed(true); },
              // Clicking the picture closes it too. Requested explicitly: the
              // picture is what fills the screen, so it is the thing a user
              // aims at, and hunting for a small ✕ or empty margin first is
              // more work than the action is worth.
              onClick: function () { onClose(); },
            }),
        h('button', {
          className: 'cfp-lightboxClose',
          type: 'button',
          ref: closeRef,
          title: t('task.lightboxClose') + ' · ' + t('task.lightboxHint'),
          'aria-label': t('task.lightboxClose'),
          onClick: function (event) {
            event.stopPropagation();
            onClose();
          },
        }, '\u2715')
      );
    }

    /**
     * Put an image on the clipboard, re-encoding to PNG if needed.
     *
     * `navigator.clipboard.write()` accepts only image/png in Chromium — a webp
     * Blob is rejected outright — and the proxy serves webp (that is what keeps
     * a 4K PNG from being carried at full weight for a thumbnail). So the blob
     * is decoded and repainted through a canvas, which also loses nothing the
     * user can see: PNG is lossless.
     *
     * Returns true when the clipboard actually holds the picture.
     */
    function copyImageBlob(blob) {
      function writeAsPng(canvasBlob) {
        try {
          if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function') {
            return Promise.resolve(false);
          }
          // `ClipboardItem` itself can be missing even when clipboard.write is
          // there, so it is checked separately rather than assumed.
          if (typeof ClipboardItem === 'undefined') return Promise.resolve(false);
          return navigator.clipboard
            .write([new ClipboardItem({ 'image/png': canvasBlob })])
            .then(function () { return true; })
            .catch(function () { return false; });
        } catch (error) {
          return Promise.resolve(false);
        }
      }

      // Already PNG: no re-encode, straight to the clipboard.
      if (blob && blob.type === 'image/png') return writeAsPng(blob);

      return new Promise(function (resolve) {
        var url = null;
        var img = null;
        try {
          url = URL.createObjectURL(blob);
          img = new Image();
        } catch (error) {
          resolve(false);
          return;
        }

        img.onload = function () {
          try {
            var canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth || img.width;
            canvas.height = img.naturalHeight || img.height;
            if (!canvas.width || !canvas.height) {
              resolve(false);
              return;
            }
            var ctx = canvas.getContext('2d');
            if (!ctx) {
              resolve(false);
              return;
            }
            // A transparent PNG pasted into a dark app is unreadable, so give
            // it white underneath rather than letting the app show through.
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0);
            canvas.toBlob(function (png) {
              if (!png) {
                resolve(false);
                return;
              }
              writeAsPng(png).then(resolve);
            }, 'image/png');
          } catch (error) {
            resolve(false);
          } finally {
            try { URL.revokeObjectURL(url); } catch (error) { /* ignore */ }
          }
        };

        img.onerror = function () {
          try { URL.revokeObjectURL(url); } catch (error) { /* ignore */ }
          resolve(false);
        };

        try {
          img.src = url;
        } catch (error) {
          resolve(false);
        }
      });
    }

    /**
     * One task's details: prompts, timing, and images.
     *
     * Fetched when mounted, because the snapshot deliberately carries none of
     * this. A pending or running task returns prompts but no images, and a
     * workflow with no negative conditioning returns `negativeMissing`, which
     * hides the whole section rather than rendering an empty box.
     */
    function TaskDialog(props) {
      var t = props.t;
      var taskId = props.taskId;
      var initialState = props.initialState;
      var onClose = props.onClose;
      // Whether ComfyUI is reachable right now, from the snapshot the chip is
      // already polling (POLL_MS). No extra request, no extra timer: the dialog
      // simply reads a value its parent already has, and re-renders when it
      // changes, so a ComfyUI that comes back flips the copy buttons over
      // without the user reopening the dialog.
      var online = props.online !== false;

      var state = React.useState({ loading: true, error: '', task: null });
      var view = state[0];
      var setView = state[1];

      // Which image the lightbox is showing: an index into `task.images`, or
      // null when it is closed. Held here rather than inside the gallery so
      // re-opening the same task keeps the dialog mounted and the lightbox
      // simply reappears.
      var lightState = React.useState(null);
      var lightboxIndex = lightState[0];
      var setLightboxIndex = lightState[1];

      var copyState = React.useState('');
      var copyNote = copyState[0];
      var setCopyNote = copyState[1];

      // Per-image copy state: `{ [index]: { state, label } }`. Keyed by index
      // because the dialog can show several pictures, and pressing one copy
      // button must not relabel another.
      var imageCopyState = React.useState({});
      var imageCopied = imageCopyState[0];
      var setImageCopied = imageCopyState[1];

      var closeRef = React.useRef(null);

      React.useEffect(function () {
        var disposed = false;
        setView({ loading: true, error: '', task: null });
        fetch(API_TASK + '?id=' + encodeURIComponent(taskId), {
          headers: { accept: 'application/json' },
          cache: 'no-store',
        })
          .then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json();
          })
          .then(function (data) {
            if (disposed) return;
            if (!data || !data.ok || !data.task) throw new Error((data && data.error) || 'bad payload');
            setView({ loading: false, error: '', task: data.task });
          })
          .catch(function () {
            if (disposed) return;
            setView({ loading: false, error: t('task.loadFail'), task: null });
          });
        return function () { disposed = true; };
      }, [taskId]);

      // Focus the close button on open so Escape and Enter both work from the
      // keyboard without hunting for a target, and lock the page behind it.
      React.useEffect(function () {
        var previous = null;
        try {
          previous = document.body.style.overflow;
          document.body.style.overflow = 'hidden';
        } catch (error) { /* not fatal */ }
        var timer = setTimeout(function () {
          try { if (closeRef.current && closeRef.current.focus) closeRef.current.focus(); } catch (error) { /* ignore */ }
        }, 0);
        return function () {
          clearTimeout(timer);
          try { document.body.style.overflow = previous || ''; } catch (error) { /* ignore */ }
        };
      }, []);

      function onCopy(text) {
        copyText(text).then(function (ok) {
          setCopyNote(ok ? t('task.copied') : t('task.copyFail'));
          setTimeout(function () { setCopyNote(''); }, 1600);
        });
      }

      /**
       * Fetch one image and put it on the clipboard.
       *
       * The bytes come from this plugin's own proxy rather than from the
       * <img> already on screen: an <img> cannot be read back into a Blob
       * without a canvas round-trip that would taint or re-encode it, and the
       * proxy is same-origin so `fetch` just works.
       *
       * Two sources, chosen by whether ComfyUI is reachable:
       *   online  → `&raw=1`, the stored original (a real PNG, lossless)
       *   offline → the cached webp re-encode, repainted to PNG by the canvas
       *
       * Offline is still offered because the picture everyone can already see
       * is worth copying; it is just labelled as compressed rather than passed
       * off as the original.
       *
       * `state` is per image index so pressing one button cannot put another
       * into "copying…" — the dialog can show three pictures at once.
       */
      function onCopyImage(index) {
        var raw = !!online;

        function mark(state, label) {
          setImageCopied(function (previous) {
            var next = {};
            for (var key in previous) {
              if (Object.prototype.hasOwnProperty.call(previous, key)) next[key] = previous[key];
            }
            next[index] = { state: state, label: label };
            return next;
          });
          if (state !== 'busy') {
            setTimeout(function () {
              setImageCopied(function (previous) {
                var next = {};
                for (var key in previous) {
                  if (Object.prototype.hasOwnProperty.call(previous, key)) next[key] = previous[key];
                }
                delete next[index];
                return next;
              });
            }, 2000);
          }
        }

        mark('busy', t('task.copyImageBusy'));
        var sourceBytes = 0;
        fetch(
          API_IMAGE + '?id=' + encodeURIComponent(taskId) + '&i=' + index + (raw ? '&raw=1' : ''),
          { cache: 'no-store' }
        )
          .then(function (res) {
            if (res.status === 404) {
              // The job is recorded but the file is gone from the ComfyUI host.
              // That is a different sentence from "copy failed".
              var gone = new Error('gone');
              gone.gone = true;
              throw gone;
            }
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.blob();
          })
          .then(function (blob) {
            sourceBytes = blob.size || 0;
            return copyImageBlob(blob);
          })
          .then(function (ok) {
            if (!ok) {
              mark('fail', t('task.copyImageFail'));
              return;
            }
            // Say how big the bytes were. Without this there is no way to tell
            // a real original from a re-encode after pasting into another app —
            // and those two differ by roughly 10x, so the number is the proof.
            mark('done', fill(raw ? t('task.copyImageOk') : t('task.copyImageLossyOk'), { size: formatBytes(sourceBytes) }));
          })
          .catch(function (error) {
            mark('fail', error && error.gone ? t('task.copyImageGone') : t('task.copyImageFail'));
          });
      }

      function onKeyDown(event) {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }

      var task = view.task;
      var stateName = t('task.state.' + (initialState === 'running' ? 'running' : initialState === 'pending' ? 'pending' : initialState === 'failed' ? 'failed' : initialState === 'cancelled' ? 'cancelled' : 'finished'));
      var duration = task ? formatDuration(task.durationMs) : null;
      var headMeta = duration ? fill(t('task.duration'), { time: duration }) : '';

      var body = [];
      if (view.loading) {
        body.push(h('div', { className: 'cfp-noImages', key: 'loading' }, t('task.loading')));
      } else if (view.error) {
        body.push(h('div', { className: 'cfp-noImages', key: 'error' }, view.error));
      } else if (task) {
        // Images lead. Once a job has succeeded the result is what the dialog is
        // for, and the prompts are reference material underneath it. A queued or
        // failed job has no images, so the prompts keep the top spot by default.
        var hasImages = initialState !== 'pending' && initialState !== 'running';

        if (hasImages) {
          if (task.images && task.images.length) {
            var count = task.images.length;

            /**
             * The copy control under one picture.
             *
             * While copying it says so and stops accepting presses; afterwards
             * it reports the outcome for a moment and returns to its label. The
             * state lives per index so three buttons never share one label.
             */
            /**
             * The copy control under one picture.
             *
             * While copying it says so and stops accepting presses; afterwards
             * it reports the outcome for a moment and returns to its label. The
             * state lives per index so three buttons never share one label.
             *
             * When ComfyUI is unreachable the label itself changes to
             * "复制压缩图" and the tooltip explains why. Renaming it is the
             * honest option: the button says "复制原图", and offline it cannot
             * deliver an original — only the cached webp re-encode.
             */
            function copyControl(index) {
              var entry = imageCopied[index] || null;
              var idleLabel = online ? t('task.copyImage') : t('task.copyImageLossy');
              var label = entry && entry.label ? entry.label : idleLabel;
              var hint = online
                ? t('task.copyImage') + ' · ' + t('task.copyImageHint')
                : t('task.copyImageLossy') + ' · ' + t('task.copyImageLossyHint');
              return h('button', {
                className: 'cfp-imgCopy',
                type: 'button',
                key: 'copy' + index,
                'data-state': entry ? entry.state : 'idle',
                'data-lossy': online ? 'false' : 'true',
                title: hint,
                'aria-label': hint,
                disabled: !!(entry && entry.state === 'busy'),
                onClick: function (event) {
                  event.stopPropagation();
                  onCopyImage(index);
                },
              }, label);
            }

            var cells = [];
            for (var i = 0; i < count; i += 1) {
              cells.push(h('div', { className: 'cfp-cell', key: 'cell' + i },
                h('button', {
                  className: 'cfp-thumb',
                  type: 'button',
                  // The accessible name says what pressing it does and where
                  // this image sits in the set — a bare filename would not tell
                  // a screen-reader user that this control opens a viewer.
                  'aria-label': fill(t('task.lightboxOpen'), { index: i + 1, count: count }),
                  title: task.images[i].filename,
                  // A click opens the lightbox at this index. It used to call
                  // window.open() on the proxy URL, which handed the image to a
                  // new browser tab: on the desktop shell that is a whole new
                  // window, and the user lost their place in the conversation.
                  onClick: function (index) {
                    return function () { setLightboxIndex(index); };
                  }(i),
                },
                  // The proxy is same-origin, so this load is not affected by how
                  // ComfyUI was launched or by a page-level CSP.
                  h('img', {
                    src: API_IMAGE + '?id=' + encodeURIComponent(taskId) + '&i=' + i,
                    alt: fill(t('task.images'), { n: i + 1 }),
                    loading: 'lazy',
                    onError: function (event) {
                      // Either the file was deleted, or ComfyUI is no longer
                      // running and this image was never cached. Hiding the cell
                      // silently would leave an empty gap with no explanation, so
                      // it is replaced by a short note.
                      try {
                        var img = event.target;
                        var cell = img && img.closest ? img.closest('.cfp-thumb') : null;
                        if (!cell) return;
                        cell.style.display = '';
                        cell.setAttribute('data-unavailable', 'true');
                        while (cell.firstChild) cell.removeChild(cell.firstChild);
                        cell.appendChild(document.createTextNode(t('task.imageUnavailable')));
                      } catch (error) { /* ignore */ }
                    },
                  }),
                  h('span', { className: 'cfp-thumbBadge' }, String(i + 1))
                ),
                copyControl(i)
              ));
            }

            // One image is the common case, so it gets its own element: a
            // one-column grid would cap it at a third of the width.
            var imageBody;
            if (count === 1) {
              imageBody = h('div', { className: 'cfp-cell' },
                h('button', {
                  className: 'cfp-imgSingle',
                  type: 'button',
                  title: task.images[0].filename,
                  'aria-label': t('task.lightboxOpenOne'),
                  onClick: function () { setLightboxIndex(0); },
                }, h('img', {
                  src: API_IMAGE + '?id=' + encodeURIComponent(taskId) + '&i=0',
                  alt: t('task.images').replace('{n}', '1'),
                  onError: function (event) {
                    // Same reason as the grid cells: a missing image is worth
                    // naming, not hiding.
                    try {
                      var img = event.target;
                      var cell = img && img.closest ? img.closest('.cfp-imgSingle') : null;
                      if (!cell) return;
                      cell.style.display = '';
                      cell.setAttribute('data-unavailable', 'true');
                      while (cell.firstChild) cell.removeChild(cell.firstChild);
                      cell.appendChild(document.createTextNode(t('task.imageUnavailable')));
                    } catch (error) { /* ignore */ }
                  },
                })),
                copyControl(0)
              );
            } else {
              imageBody = h('div', { className: 'cfp-grid', 'data-cols': count === 2 ? '2' : '3' }, cells);
            }

            body.push(h('div', { className: 'cfp-sec', key: 'images' },
              h('div', { className: 'cfp-secHead' },
                h('span', { className: 'cfp-secTitle' },
                  count === 1 ? t('task.imagesOne') : fill(t('task.images'), { n: count }))
              ),
              imageBody
            ));
          } else {
            body.push(h('div', { className: 'cfp-sec', key: 'noimages' },
              h('div', { className: 'cfp-noImages' }, t('task.noImages'))
            ));
          }
        }

        // The seed, when the graph names one. Placed here — under the image and
        // above the prompt — because it belongs with "what produced this": it is
        // the one value needed to reproduce the render.
        //
        // A graph with no seed input reports null, and the row is omitted rather
        // than showing "0", which is a real seed and would be a lie.
        if (task.seed !== null && task.seed !== undefined) {
          body.push(h('div', { className: 'cfp-sec', key: 'seed' },
            h('div', { className: 'cfp-seedRow' },
              h('span', { className: 'cfp-seedLabel' }, t('task.seed')),
              h('span', { className: 'cfp-seedValue', title: String(task.seed) }, String(task.seed)),
              h('button', {
                className: 'cfp-seedCopy', type: 'button',
                onClick: function () { onCopy(String(task.seed)); },
              }, copyNote || t('task.seedCopy'))
            )
          ));
        }

        if (task.positive) {
          body.push(h('div', { className: 'cfp-sec', key: 'positive' },
            h('div', { className: 'cfp-secHead' },
              h('span', { className: 'cfp-secTitle' }, t('task.positive')),
              h('button', {
                className: 'cfp-copy', type: 'button',
                onClick: function () { onCopy(task.positive); },
              }, copyNote || t('task.copy'))
            ),
            h('pre', { className: 'cfp-prompt' }, task.positive)
          ));
        } else {
          body.push(h('div', { className: 'cfp-noImages', key: 'noprompt' }, t('task.noPrompt')));
        }

        // A workflow with no negative conditioning hides this section entirely.
        // Rendering an empty labelled box would suggest the feature is broken.
        if (!task.negativeMissing && task.negative) {
          body.push(h('div', { className: 'cfp-sec', key: 'negative' },
            h('div', { className: 'cfp-secHead' },
              h('span', { className: 'cfp-secTitle' }, t('task.negative')),
              h('button', {
                className: 'cfp-copy', type: 'button',
                onClick: function () { onCopy(task.negative); },
              }, copyNote || t('task.copy'))
            ),
            h('pre', { className: 'cfp-prompt' }, task.negative)
          ));
        }
      }

      // The dialog and the lightbox are siblings sharing one fragment: the
      // lightbox needs its own stacking layer above the dialog, so it cannot be
      // nested inside the card that clips its own overflow.
      var dialogNode = h('div', {
        className: 'cfp-mask',
        onMouseDown: function (event) {
          // Only the backdrop itself closes: a drag that starts inside the card
          // and ends on the mask must not dismiss it.
          if (event.target === event.currentTarget) onClose();
        },
        onKeyDown: onKeyDown,
      },
        h('div', {
          className: 'cfp-modal',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('task.title'),
        },
          h('div', { className: 'cfp-modalHead' },
            h('span', { className: 'cfp-modalTitle' }, t('task.title')),
            h('span', { className: 'cfp-modalState' }, headMeta ? stateName + ' · ' + headMeta : stateName),
            h('button', {
              className: 'cfp-modalClose',
              type: 'button',
              ref: closeRef,
              title: t('task.close'),
              'aria-label': t('task.close'),
              onClick: onClose,
            }, '\u2715')
          ),
          h('div', { className: 'cfp-modalBody' }, body)
        )
      );

      var lightboxNode = null;
      if (lightboxIndex !== null && task && task.images && task.images[lightboxIndex]) {
        var lightImage = task.images[lightboxIndex];
        lightboxNode = h(ImageLightbox, {
          key: 'lightbox',
          t: t,
          src: API_IMAGE + '?id=' + encodeURIComponent(taskId) + '&i=' + lightboxIndex,
          alt: lightImage.filename || t('task.lightbox'),
          onClose: function () { setLightboxIndex(null); },
        });
      }

      return h(React.Fragment, null, dialogNode, lightboxNode);
    }

    function ProgressRow(props) {
      var t = props.t;
      var state = useSnapshot();
      var snap = state.snap;
      var failed = state.failed;

      // Queue panel + task dialog state. Owned here rather than in a separate
      // slot: the panel is anchored to the chip's own rect, and both surfaces
      // must disappear together when the chip does (hide-when-idle).
      var queue = useQueuePanel(t, snap);

      var status = failed && !snap ? 'offline' : snap && snap.status ? snap.status : 'offline';
      if (snap && snap.status === 'offline' && failed) status = 'offline';

      var hideWhenIdle = !!(snap && snap.hideWhenIdle);
      // NOTE: this decision is applied at the RETURN, not here. Returning early
      // from this point would skip the hooks below (`useChipPosition`, the refs,
      // the diagnostics effect) and change how many hooks run between renders.
      // React tears the component down when that happens, and because this
      // component owns a `position: fixed` element that only a remount can
      // re-place, the symptom is the chip vanishing until the page is reloaded.
      var idleHidden = hideWhenIdle && (status === 'idle' || status === 'offline');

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

      // Hidden-when-idle is applied here, after every hook has run, so the hook
      // count is identical on every render. The panel and dialog are siblings
      // and must disappear with the chip.
      if (idleHidden) return null;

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
          // A one-pixel rule, then the queue toggle, then the pin. The divider
          // is its own element rather than a border so it keeps equal air on
          // both sides; `data-cfp-nodrag` keeps a press on either control from
          // starting a drag of the whole chip.
          h('span', { className: 'cfp-divider', 'aria-hidden': 'true' }),
          h('button', {
            className: 'cfp-toggle',
            type: 'button',
            'data-cfp-nodrag': 'true',
            'data-open': queue.open ? 'true' : 'false',
            title: t('queue.toggle'),
            'aria-label': t('queue.toggle'),
            'aria-expanded': queue.open ? 'true' : 'false',
            onPointerDown: function (event) { event.stopPropagation(); },
            onClick: function (event) {
              event.stopPropagation();
              queue.toggle();
            },
          }, h('svg', {
            className: 'cfp-toggleIcon',
            viewBox: '0 0 24 24',
            width: 13,
            height: 13,
            'aria-hidden': 'true',
            focusable: 'false',
          }, h('path', {
            d: 'M6 9.5 12 15.5 18 9.5',
            fill: 'none',
            stroke: 'currentColor',
            'stroke-width': 2,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
          }))),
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
        ),
        // The panel and the dialog are siblings of the chip, not children of it:
        // the chip is `overflow`-sized to a 24px pill and sits at z-index
        // 2147483000, so a nested popover would be clipped and would inherit the
        // chip's stacking context. Both are `position: fixed` and positioned in
        // viewport coordinates, exactly like the chip itself.
        queue.open
          ? h(QueuePanel, {
              key: 'panel',
              t: t,
              queue: queue,
              // Live figures for the single running row. They come straight from
              // the snapshot the chip already renders, so nothing extra is
              // requested and the two cannot disagree.
              liveStage: live && active ? stageLabel(active.classType, t) : null,
              livePercent: live ? percent : null,
              liveElapsed: snap ? snap.elapsedMs : null,
              onOpenTask: function (id, taskState) {
                queue.setActive({ id: id, state: taskState });
                // Remember that the panel was open when the dialog was opened,
                // so closing the dialog can put the user back where they were.
                queue.rememberPanelState(queue.open);
                queue.close();
              },
            })
          : null,
        queue.active
          ? h(TaskDialog, {
              key: 'dialog',
              t: t,
              taskId: queue.active.id,
              initialState: queue.active.state,
              // Read from the snapshot the chip already polls every 400 ms.
              // Passing it down costs nothing extra and lets the copy buttons
              // react to ComfyUI coming back while the dialog is open.
              online: status !== 'offline',
              // Reopening the panel here is what makes inspecting several tasks
              // in a row cheap: without it every close drops the user back to a
              // collapsed chip and costs another click to get back in.
              onClose: function () {
                queue.setActive(null);
                queue.reopenAfterDialog();
              },
            })
          : null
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
                  // Reset only the chip's position. This used to call
                  // window.location.reload(), which tore down and rebuilt the
                  // entire DSH UI just to move one element — the user described
                  // it as "the whole thing refreshes like the unlag plugin".
                  //
                  // The Settings page cannot reach the chip's state directly, so
                  // it drops the stored position and signals through a window
                  // event; the chip listens and re-seats itself.
                  try {
                    if (typeof localStorage !== 'undefined') localStorage.removeItem(POS_KEY);
                  } catch (error) { /* private mode: nothing to clear */ }
                  try {
                    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                      window.dispatchEvent(new CustomEvent('dsh-comfy-progress:reset-position'));
                    }
                  } catch (error) { /* the position is still cleared on next load */ }
                  setFeedback(t('settings.resetPositionOk'));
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
            })),
          cfpControlRow('historyCount', t('settings.historyCount'), t('settings.historyCount.hint'),
            h('input', {
              type: 'number', className: 'cfps-number', min: 0, max: 50, step: 1,
              value: eff.historyCount, 'aria-label': t('settings.historyCount'),
              onChange: function (e) { commit({ historyCount: Number(e.target.value) }); },
            })),
          cfpControlRow('imageCacheTasks', t('settings.imageCacheTasks'), t('settings.imageCacheTasks.hint'),
            h('input', {
              // 500 is the Host's own ceiling; offering more here would let the
              // page promise a number the Host silently clamps back.
              type: 'number', className: 'cfps-number', min: 0, max: 500, step: 1,
              value: eff.imageCacheTasks, 'aria-label': t('settings.imageCacheTasks'),
              onChange: function (e) { commit({ imageCacheTasks: Number(e.target.value) }); },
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
