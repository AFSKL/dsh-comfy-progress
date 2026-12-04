# dsh-comfy-progress

在 Harness Web UI 的输入框上方常驻一条 ComfyUI 出图进度：蓝色进度条 + 阶段名 + 百分比 + 每步秒数 + 预计剩余 + 总进度。阶段结束后在同一条进度条上接着显示下一阶段（例如 `VAE 解码` → `采样`）。没有任务时进度条保留并显示空闲状态。

---

## 一、版本要求（重要，先读）

本插件是在 **DSH Desktop 0.2.1-rc.2** 上开发和验证的。它用到的客户端槽位和桌面壳行为与你安装的版本强相关，所以先核对版本。

### 支持的版本

| 组件 | 要求 | 说明 |
|---|---|---|
| DSH Desktop | **0.2.2-rc.5** 及以上 | 当前开发验证版本；进度条挂在 `shell.overlay` 槽位 |
| DSH Desktop（旧） | 0.2.1-rc.2 | 可用，但用的是旧槽位 `conversation.input.dock` |

> **0.2.2 有一个破坏性变化**：composer 变成了**可拖动、可停靠的容器**。挂在它内部的 `position: fixed` 元素会相对该容器定位，而不是相对视口 —— 结果是进度条跟着输入框跑，且无法拖到窗口上方。0.2.2 起本插件改用 `shell.overlay`（帧级浮层，位于所有列之外，没有变换祖先），这个问题不再出现。
>
> 如果你在 0.2.2+ 上装的是旧版本插件，就是这个症状；更新插件即可。

### 怎么查自己的版本

在 DSH 里问 AI，或看安装目录 `resources/app.asar` 下 `@deepseek-ai/dsh` 的 `package.json` 里的 `version`；也可以看设置 → 关于。

### 版本不一致会怎样

| 情况 | 后果 |
|---|---|
| 低于 `0.2.1-rc.2` | 槽位结构不同，进度条**可能不显示**（Host 接口仍可用） |
| `0.2.1` 附近 | 需用旧版插件（`conversation.input.dock`） |
| `0.2.2` 及以上 | 用当前版本（`shell.overlay`） |

> 插件本身不会破坏 DSH —— `apply()` 整体包了 try/catch，注册失败时静默跳过，最坏情况只是不显示，不会导致启动失败。

---

## 二、安装

### 方式一：命令行安装

```bash
# 1. 克隆到任意位置（建议与其他本地插件放一起）
git clone https://github.com/AFSKL/dsh-comfy-progress

# 2. 安装（profile 名按你的实际情况改，桌面版一般是 desktop）
dsh plugin --profile desktop add ./dsh-comfy-progress
```

也可以在 DSH 对话里直接说：

```
plugin_manager install_bundle  target = <克隆下来的目录绝对路径>
```

### 方式二：下载 zip 手动装

从 [Releases](https://github.com/AFSKL/dsh-comfy-progress/releases) 下载 `dsh-comfy-progress.zip`，解压后把整个目录放到任意位置，然后按方式一的第 2 步安装。

> **为什么不能用 `dsh plugin add dsh-comfy-progress`？**
> 本包没有发布到 npm（`"private": true`），所以无法按包名从 registry 拉取。必须提供本地路径或 git 仓库地址。

---

## 三、装完还要做两件事

### 第 1 步：装 ComfyUI 侧的桥接节点（可选，但强烈建议）

不装也能用（会降级到解析日志，精度较差）；装了才能拿到**每个节点的精确进度**。

把仓库里 `comfyui-node/dsh_progress_bridge/` 整个目录复制到：

```
<你的ComfyUI>/custom_nodes/dsh_progress_bridge/
```

注意保留目录层级：最终应该是 `custom_nodes/dsh_progress_bridge/__init__.py`。

然后重启 ComfyUI。

它是只读的 `GET /dsh/progress` 路由，不注册任何节点、不加前端资源；删掉目录即完全卸载。

### 第 2 步：刷新页面

Client 半边是在**页面加载时**组装的。装好后已打开的页面不会自动出现进度条，**按一次 F5** 即可。之后每次打开都会自动带上。

---

## 四、装完怎么验证

### 1. 进度条出现

输入框上方应该出现一条进度条（空闲时是灰色）。

### 2. Host 接口通了

浏览器或命令行访问：

```
http://127.0.0.1:<你的DSH端口>/comfy-progress/api/snapshot
```

返回 JSON，`status` 为 `idle` / `running` / `offline` 之一即正常。

### 3. 设置页在

设置 → 找「ComfyUI 进度条」页。

### 4. 桥接生效（如果装了第 2 步）

启动 ComfyUI 后访问：

```
http://127.0.0.1:8188/dsh/progress
```

返回 `{"prompt_id": ..., "nodes": {...}}` 即正常。出图时 `snapshot` 里的 `source` 应该是 `bridge`；如果是 `logs` 说明桥接没生效。

---

## 五、常见问题

**进度条不显示**

1. 确认刷新过页面（F5）
2. 确认版本符合上面的要求
3. 打开 DSH 的开发者工具控制台，看有没有 `[dsh-comfy-progress]` 开头的报错
4. 访问 `/comfy-progress/api/snapshot`，能返回 JSON 说明 Host 半边正常，问题在 Client 半边

**一直显示「ComfyUI 未连接」**

ComfyUI 没启动，或端口不是 `8188`。改端口：设置 → ComfyUI 进度条 → 连接 → ComfyUI 地址。

**有进度但没有每步秒数 / 剩余时间**

说明走的是日志降级路径，或刚出图还没到第一步。装了桥接节点会准很多。

**阶段名显示不对**

进度条左侧只显示**当前正在执行的阶段**（采样 / VAE 解码）。ComfyUI 在任务开始前会给图中每个节点写入 `value:1, max:1` 的占位值，插件会排除这些占位符，只保留真正驱动进度条的节点。

这里没有「第几阶段 / 共几阶段」的计数，因为那个分母不可信（见下方「为什么没有阶段计数」）。如果阶段名本身不对，访问 `/comfy-progress/api/diag` 可以看到当前渲染的完整节点列表。

**设置页保存不了**

本插件用 GET 携带参数保存（因为这个桌面壳会把非 GET 请求拦成 405）。如果你的版本连 GET 也拦，设置页会显示保存失败——此时只能改 `cordis.patch.yml` 里的 `config`。

**颜色 / 尺寸想调**

设置 → ComfyUI 进度条。位置可以直接**拖动**进度条本身，右侧图钉按钮固定/解锁，位置自动记住。

---

## 六、这个插件做了什么（技术说明）

### 为什么不是直接连 ComfyUI 的 WebSocket

ComfyUI 0.42.1 的进度事件是**定向**的：

- `server.py` 的 `send_json(event, data, sid)` 在 `sid` 非空时只发给那一个 socket；
- `execution.py` 把 `server.client_id` 设成提交任务时 `extra_data["client_id"]`；
- `main.py` 的 `progress` 与 `comfy_execution/progress.py` 的 `progress_state` 都按这个 id 发送。

所以任何"另开一个 WebSocket 收进度"的做法都只能收到**自己提交的**任务。这正是"换个对话就失灵"的根因。本插件改为**服务端轮询**，与谁提交任务无关。

### 两个数据来源

| 优先级 | 来源 | 需要什么 | 精度 |
|---|---|---|---|
| 1 | `GET /dsh/progress` | ComfyUI 侧安装 `dsh_progress_bridge` | 每个节点的 `state/value/max`，精确 |
| 2 | `GET /internal/logs/raw` | 无（ComfyUI 自带路由） | 从 tqdm 行解析 `n/total` 与 `s/it`，阶段标签为推断 |

两条路径互不影响：bridge 缺失或升级后失配时自动降级到日志，出图本身完全不受影响。

### 阶段是怎么判定的

**ComfyUI 的 `ProgressBar` 是通用 hook**：`comfy_execution/progress.py` 按 `node_id` 记录，任何节点都能驱动它。但**不能无脑信任**，因为 `start_progress()` 在任务开始前会给图中每个节点写入占位状态。

判定分两层：

**① 预测（运行前）**：严格白名单

```
^KSampler | ^KSamplerAdvanced | ^SamplerCustom | ^VAEDecode | ^ImageUpscaleWithModel$
排除：Loader | Select | LatentUpscale | ImageScale | VAEEncode
```

**② 观测（运行中）**：节点必须真的在驱动进度

```js
reports = state === 'running' || max > 1
```

**`value:1 / max:1` 是占位符，不是进度**——这是关键。ComfyUI 给每个未执行节点都写这个值，如果把它当成"已完成且有产出"，一个只有 2 个真实阶段的任务会显示成 `1/12`。

`VAEEncode` 也被明确排除：ComfyUI 的 `VAEEncode.encode()` 就是一句 `vae.encode(pixels)`，没有任何 ProgressBar 调用。

**为什么 `VAEDecode` 常常只有 0→100**：普通 `VAEDecode` 同样不调用 ProgressBar，只有 `VAEDecodeTiled` 才通过 `tiled_scale` 上报分块进度。插件如实反映，不编造中间值。

### 总进度怎么算

右侧那个「总 N%」回答的是**「我排的这一批跑完多少了」**，不是「当前这张跑完没有」。

```
总进度 = (已完成数 + 当前任务完成度) ÷ (已完成数 + 1 + 队列中还在排队的任务数)
```

跑四张图，跑完一张：`1 ÷ 4 = 25%`。第三张跑到一半：`2.5 ÷ 4 = 62.5%`。

- 分母必须是**完整阶段表**，不能是「已经开始上报的阶段」——否则采样器独自运行时会是 `1/1 = 100%`，然后被单调锁永久钉死。
- 采样器跑 18%（两阶段任务）→ 单任务进度约 **9%**。
- 采样器跑完、VAE 尚未开始 → 单任务进度正好 **50%**。
- 队列空了、最后一个跑完 → **100%**。

> **踩过三次**：
> ① 最早只按单个任务算，第一张跑完就 100%，而队列里还有 3 个任务；
> ② 加队列深度时漏掉了「已完成数」这一项，第二张开始时分子归零、分母缩小，数字往回跳再被单调锁压住，出现 11% 这种值；
> ③ 修了公式但仍不准（五张跑完两张显示 21% 而非 40%），因为**完成事件根本没被观测到**——见下。

#### 为什么要靠「任务切换」判断完成

ComfyUI 执行队列是**连续的**：上一个任务的最后一个节点一结束，下一个立刻进入 `running`，中间没有空档。插件每 500ms 轮询一次，几乎永远抓不到「`running` 变成 null」的那一瞬。

最初的完成判定就挂在那个空档上，于是在真实队列里**从未触发过**，已完成数始终是 0，总进度退化成「当前任务进度 ÷ 5」。

现在改用**任务 id 变化**作为完成信号：`running.promptId` 和上一次不同，就说明上一个跑完了。这是一个必然发生的事件，与轮询频率无关。

「新任务属于同一批还是新一批」用**切换前那次轮询的队列深度**判断：切换前队列为空，说明上一个任务是这批的最后一个，新任务开启新批次。

### 诊断接口

```
GET /comfy-progress/api/diag               → 最近一次客户端上报
GET /comfy-progress/api/diag?report=<json> → 客户端主动上报
```

客户端每 3 秒把**实际绘制结果**回传：`getComputedStyle` 读到的 `fillBg`、`percentColor`、`trackBg`，以及当时渲染的完整 `stages` 列表。

这个接口是为了解决「改了样式但看不到效果」的问题——颜色问题曾连续三轮因为只能靠读代码推断而修错。有了它，颜色和阶段数量都能直接从运行时读事实。

---

## 七、开发与测试

```powershell
node test/pure.test.mjs           # 34 条：拓扑排序、阶段筛选（含占位符排除）、tqdm 解析、总进度等权、速度、单调性、状态机
node test/tasks.test.mjs          # 35 条：正/负向提示词提取、负向缺失、上游链查找、队列归一化与排序、历史两种格式一致性、图片索引越界
node test/queue-routes.test.mjs   # 12 条：/api/task 与 /api/image 端到端（假 ComfyUI 服务器、缓存、越权防护）
node test/client.smoke.mjs        # 5 条：模块体、双槽位注册、离线文案、文案键 zh/en 对齐、状态文案组合
node test/settings.test.mjs       # 2 条：配置路由端到端
node test/position.test.mjs       # 14 条：位置锚点、缩放不漂移、越界夹取、拖动守卫、面板锚定与翻转
node test/accent.test.mjs         # 5 条：主色校验
node test/accent-value.test.mjs   # 6 条：交给 CSS 的值必须是具体颜色
node test/color-pipeline.test.mjs # 13 条：静态扫描颜色管线、分隔线与图钉几何、图层 z-index、提示词换行
node test/verify_boot.mjs         # 启动图一致性（需本地 profile）
node test/verify_profile.mjs      # 全 profile factory id 检查（需本地 profile）
```

**共 126 条断言，9 个可跑文件**（后两个依赖本地 profile，CI 里跳过）。

全部零外部依赖，只用 Node 内置模块（`node:fs/promises`、`node:os`、`node:path`、`node:http`）。

> 判断测试是否通过**只看退出码**。用 `Select-String` 过滤输出判断过一次，把失败读成了通过——那次 `dockInsetPx` 字段已被删除但测试没跟着改。

---

## 配置

### 图形界面（推荐）

**设置 → ComfyUI 进度条**，和 `预填装`、`通知提醒`、`峰谷` 等插件页并列。

页面上可改：无任务时隐藏、进度条高度、主色（含"跟随主题"）、流光动画、完成后保留时长、ComfyUI 地址。**改完立即生效**，不需要重启，也不需要刷新页面。

保存位置：`%USERPROFILE%\.dsh\comfy-progress\config.json`（仅保存你改过的字段）。页面底部「恢复默认」会清空该文件并回到 patch 里的值。

### 文件配置（启动默认值）

`cordis.patch.yml` 里的 `config` 全部可选，是**启动默认值**；界面里改过的字段会覆盖它。由 `index.js` 自行校验并夹取：

| 字段 | 默认 | 说明 |
|---|---|---|
| `baseUrl` | `http://127.0.0.1:8188` | ComfyUI 地址；端口变了改这里 |
| `pollMs` | `500` | 运行中的轮询间隔（200–10000） |
| `idlePollMs` | `2000` | 空闲时的轮询间隔（500–60000） |
| `offlineMaxMs` | `3000` | 离线退避上限 |
| `requestTimeoutMs` | `1500` | 单次请求超时 |
| `hideWhenIdle` | `false` | 空闲/离线时是否隐藏整条进度条 |
| `showFinishedMs` | `8000` | 完成后保留结果的毫秒数，`0` = 立即回空闲 |
| `accentColor` | `''` | 留空 = 跟随主题（发送按钮同一个蓝）；填 `#RRGGBB` 可钉死 |
| `barHeight` | `6` | 进度条高度（3–16 px） |
| `showSheen` | `true` | 运行中是否显示流光 |

> 位置**不在配置里**：进度条可直接拖动，见下方「位置：拖动」。

本包**故意不导出 `Config`**：它以 junction 方式安装，Node 会从工作区真实路径解析 import，profile 的 `node_modules` 里没有 `@deepseek-ai/schemastery`。因此配置校验写在 `index.js` 里，行为等价。

### 设置接口

```
GET /comfy-progress/api/config                  → { ok, effective, defaults, saved }
GET /comfy-progress/api/config?set=<json>       → 校验、落盘、立即生效
GET /comfy-progress/api/config?reset=1          → 清空界面改过的字段
```

**三个都是 GET，这是被迫的**：这个桌面壳会在请求到达路由之前，把所有非 GET/HEAD 交给未占用路径的请求直接回 405（实测向 `/comfy-progress/api/snapshot` 发 POST 得到 405）。所以参数走 query string。`chicheng-peak` 的源码里记了同一条约束。

---

## 视觉与位置

> 这一节讲进度条本身的样子。任务队列下拉框见下一节。

位置：**帧级浮层**（`shell.overlay`），固定定位、可拖动，不属于任何列。

> 0.2.1 及更早用的是 `conversation.input.dock`（输入框上方条带）。0.2.2 把 composer 改成可拖动容器后，那里的 `position: fixed` 会相对容器定位，导致进度条跟着输入框跑且拖不到窗口上方。改用 `shell.overlay` 后正常。

形态：**单行常显**，所有字段都摆在明面上。

```
● 采样  ▮▮▮▮▮▮░░░  48%   耗时 1:12 · 24/50 · 2.31 秒/步 · 剩余 0:59 · 总 41%
```

**为什么没有阶段计数（`3/4` 这种）**：曾经做过，但那个分母不可信。桥接层会为**每个执行过的节点**上报，而 MOSS 任务的图在运行中会变化（加载器、编码、guidance、解码、保存陆续出现），所以总数会从 4 跳到 5。任何基于它的 `n/m` 都是错的。

现在左侧只显示**当前阶段名**（采样 / VAE 解码），右侧显示**总耗时**——这是唯一不会错的信息。

- 主色 = `--dsw-alias-brand-primary` 的解析值（发送按钮同一个 token），浅色/深色主题自动跟随。
- 条高 5px、全圆角、渐变填充 + 斜向流光（仅运行中）+ 品牌色光晕；宽度过渡 320ms。
- 阶段无总量时切成不确定态滑动条，不编造百分比。
- 数字用 `tabular-nums`，跳动不抖。
- `prefers-reduced-motion: reduce` 时关闭流光与过渡。

### 状态圆点

左侧小圆点用交通灯语义，与进度条本体颜色**故意分离**：

| 状态 | 颜色 | token |
|---|---|---|
| 正在跑图（轮询正常） | 绿 | `--dsw-alias-state-success-primary` |
| 已连接但空闲 / 排队 / 刚完成 | 黄 | `--dsw-alias-state-warn-primary` |
| 连不上 ComfyUI | 灰 | `--dsw-alias-state-idle-primary` |
| 失败 / 中断 | 红 | `--dsw-alias-state-error-primary` |

**状态还是 `running` 但轮询失败**时显示黄而不是绿——此时页面已无法确认进度真的在推进，报绿等于撒谎。

### 黑色进度条事故（已修）
**现象**：进度条填充是黑的，只有流光经过的地方才发白；百分比数字也是黑的。但左侧圆点颜色正常。

**根因**：`--cfp-accent` 这个变量的值是另一个 `var()` 字符串，展开后变成三层嵌套：

```css
color-mix(in srgb, var(--cfp-accent, #…) …, #fff)
→ color-mix(in srgb, var(--dsw-alias-brand-primary, #…) …, #fff)
```

只要任意一层解析不到，整条 `background` 声明作废，浏览器把「无背景」画成黑色——只留下独立的白色扫光可见。圆点用的是另一个变量，所以没坏。

**修法**：颜色改为**内联字面量**，不读主题、不用 `var()`、不用 `color-mix()`。内联样式没有"替换失败"这个环节。

| 位置 | 改动 |
|---|---|
| `client.js` 填充/百分比 | 改为内联 `background` / `color`，值是 `#4d6bfe` 等字面量 |
| `client.js` CSS（14 处） | 兜底从嵌套 `var()` 改为字面量十六进制 |
| `index.js` `normalizeAccent()` | 只接受合法 `#rrggbb`，纯 `#000000` 一律拒绝 |

> 教训：CSS 变量的 fallback 不要用另一个 `var()`。兜底必须是一个**一定解析得出**的值。

### 位置：拖动

进度条是 `position: fixed` 的浮动元素，**直接拖着走**即可。

- **锁定**：右侧有一个图钉按钮。锁定后拖不动，也不会误碰。
- **记住位置**：存 `localStorage` 的 `dsh-comfy-progress:position`，下次打开 DSH 回到原处。
- **切页面不动**：切到子智能体页 / 新会话页时，进度条**保持原位**。只有窗口真正改变大小时才按比例重算。
- **不会被顶栏挡住**：纵向有安全边界（`TOP_SAFE_INSET = 44px`），永远不会跑到标题栏下面而变得点不到。
- **不越界**：位置被夹在视口内（留 4px 边距）。
- **重置**：设置 → ComfyUI 进度条 → 位置 → 「重置进度条位置」。

#### 曾经的两个 bug（已修）

**① 切页面时跑到最顶上、无法交互**

旧版把位置锚定在**对话列容器**上：

```js
anchor = { dx: chipX - columnLeft, dy: chipY - columnTop, refW, refH }
```

切到子智能体页或新会话页时，整个布局树被替换，量到的「列」不是同一个盒子，于是按新参考框重新投影，位置就跑掉了。同时又有一个 `ResizeObserver` 盯着 dock 容器——**任何路由切换都会触发它**，把芯片再次重投影。

更遭的是算出来的 `y` 可能落到标题栏下面。芯片是 `position: fixed`，虽然画出来了，但点击会被标题栏接走，所以表现为「看得到、点不动」。

**修法**：

| 改动 | 说明 |
|---|---|
| 锚点改为**视口比例** `{vw, vh, nx, ny}` | 用户拖放的位置本来就属于窗口这个坐标系 |
| 删掉 `measureRefBox()` 和 dock 的 `ResizeObserver` | 不再随路由切换重新投影 |
| 只在 `window.resize` 时按比例换算 | 窗口真变了才移动 |
| 新增 `TOP_SAFE_INSET = 44px` 下边界 | 永远不进入标题栏遮挡区 |
| `z-index` 提到 `2147483000` | 保证在自己绘制的位置上就是最上层 |

**② 缩放窗口后位置漂移**

输入框是居中 + 固定最大宽度的，所以用「列相对」锚点在纯窗口缩放时也会算错。改为视口比例后，缩放时按同一比例投影，相对位置保持一致。

---

## 任务队列与提示词

进度条最右侧、图钉左边有一个「∨」箭头，两者之间有一条 1px 的短竖线分隔。点开后展开一个面板：

```
● 采样  ▮▮▮▮░  48%   耗时 1:12 · 24/50 · 2.31 秒/步  ∨ │ 📌
                                                       ↑新 ↑新
```

面板分三组，内容全部来自 ComfyUI 的真实队列，**不需要 agent 配合**——手动在 ComfyUI 里挂任务一样能看到：

| 分组 | 行内容 |
|---|---|
| 正在运行 | 绿点 + 阶段名 + 百分比 + 已用时间 |
| 排队中 | 黄点 + `#1` `#2`… 队列序号 + 「排队中」 |
| 已完成 | 灰点 + 耗时（失败/中断用不同颜色） |

> 排队序号按 ComfyUI 内部的 `priority` 排序，不是按接口返回的数组顺序。批量提交时数组顺序可能是乱的，直接用会把 `#2` 标错。

面板在下方空间不够时会**翻到进度条上方**——进度条默认停在窗口底部附近，只向下展开会直接挂到屏幕外。

每行右侧有「查看」按钮，点开弹窗：

- **成品图**：网格缩略图，按图片自身比例排布，点击在新标签页打开原图
- **种子**：成品图下方单独一行，等宽字体 + 可一键复制，是复现这张图的唯一必要数字
- **正向提示词**：完整文本，可选中、可一键复制
- **负向提示词**：如果工作流没有负向条件（蒸馏模型、纯 img2img 等），**这一整块不显示**——不是显示一个空框
- **排队中的任务只有提示词**，没有图片区，因为还没跑出东西

弹窗按 Esc、点蒙层或点右上角 ✕ 关闭。

### 种子是怎么取到的

ComfyUI 没有统一的种子字段名，核心节点就有两种写法：

| 节点 | 字段 |
|---|---|
| `KSampler` | `seed` |
| `KSamplerAdvanced` | `noise_seed` |

按执行顺序找，**第一个带种子的采样器**胜出——高清修复的工作流有两个采样器，用第一个才是这张图的标识。

两个边界情况：

- **`0` 是合法种子**，会正常显示，不会被当成「没有」
- **超过 `2^53` 的种子**（ComfyUI 允许到 `2^64-1`）以字符串原样显示，因为 JS 数字会把它四舍五入成另一个值，那样复制出来的种子复现不出原图

工作流的采样器没有种子字段时，这一行**整块不显示**，而不是显示 `0`。

### 提示词是怎么提取的

ComfyUI 没有统一的「提示词」字段，每个编码节点自己起名。插件的做法：

1. 找采样节点：必须有 `positive` 输入（只按名字匹配 `/Sampler/` 会误中 `KSamplerSelect` 这种不编码的节点）
2. 从采样器的 `positive` / `negative` 链接出发，**递归求值**这条链
3. 依次识别这些输入名：`text`（`CLIPTextEncode`）、`prompt`（`TextEncodeQwenImageEdit`）、`text_g`（`CLIPTextEncodeSDXL`）、`t5xxl` / `clip_l`（`CLIPTextEncodeFlux`）、`value`（`PrimitiveStringMultiline`）

用「有没有 `positive` 输入」这个实际证据来判定采样器，是因为图里什么节点都可能出现，名字靠不住。

#### 为什么要「递归求值」而不是「找第一个有文本的节点」

别人的工作流经常把提示词拆成几段方便编辑，再用字符串节点拼回去。实际遇到的一个 Flux 工作流长这样：

```
KSampler.positive → CLIPTextEncode.text → StringTrim → StringConcatenate
                                                       ├── StringConcatenate
                                                       │   ├── PrimitiveStringMultiline  (质量标签)
                                                       │   └── PrimitiveStringMultiline  (画师串)
                                                       └── PrimitiveStringMultiline      (场景描述)
```

链路上**没有任何一个节点持有完整提示词**——中间的 `StringTrim` / `StringConcatenate` 只有链接。早期版本用「广度优先找第一个带文本的节点」，结果只捞到最后那段场景描述（945 字），把质量标签和画师串整个丢了。

现在按节点类型分三种处理：

| 类型 | 例子 | 处理 |
|---|---|---|
| **拼接** | `StringConcatenate` | 所有分支递归求值，用节点自己的 `delimiter` 连接 |
| **透传** | `StringTrim` / `StringReplace` | 跟随上游；`StringTrim` 额外做一次 trim |
| **编码** | `CLIPTextEncode` | 自身的字面文本优先，否则跟随它的 `text` 输入（不跟 `clip`，那是模型） |

空分支会被跳过，不会留下多余的分隔符——上面那个工作流的负向就是「真实内容 + 空串」拼起来的。

**读不到就明说。** 如果整条链都解析不出文本，详情页显示「读不到这个任务的提示词」，而不是猜一个可能错误的字符串。不准确的信息比没有信息更坑。

这个工作流的脱敏结构保存在 `test/fixtures/string-chain-graph.json`，作为回归测试的数据——它代表的是一整类「字符串拼装型工作流」。

### 隐私

提示词和图片**只在本机内存和浏览器之间流转**：

- 不落盘（除了 ComfyUI 自己保存的图片文件本身）
- 不发往任何外部服务
- 不进入 DSH 的会话日志
- 快照接口（每 400ms 一次）里**不含任何提示词文本**，只有任务 id、状态和小数字；完整提示词只在该条任务被点开时拉取一次

### 图片为什么要经过插件转发

图片由 Host 半边的 `/comfy-progress/api/image` 转发，而不是让浏览器直接 `<img src="http://127.0.0.1:8188/view?…">`：

| 直接连 | 经代理 |
|---|---|
| DSH 若以 HTTPS 提供服务，会被浏览器当作混合内容拦掉 | 同源，不受协议影响 |
| 依赖 ComfyUI 的 CORS 配置 | 不依赖 |
| 需要把文件路径交给前端 | 前端只传 `id` + 序号，文件名由 Host 从该任务的 `outputs` 里查，**不接受任意路径** |

代理内部用 `/view?preview=webp;90` 让 ComfyUI 自己重编码（只压不改尺寸），缩略图更省流量。

### 图片缓存（ComfyUI 关掉也能看）

成品图在**任务跑完时**就被拉进 Host 内存，之后从内存直接返回。所以关掉 ComfyUI 后，已完成任务的图片**仍然能看**。

- **缓存 50 个任务**，超出按最久未用淘汰，占用封顶在几十 MB
- **只缓存已完成任务的图**；运行中的预览不缓存
- **ComfyUI 一下子就关了没来得及拉** 的图，会显示「图片暂不可用」，而不是空白格子或一张裂图

> 为什么只在内存、不落盘：已完成列表本身是会话级的，重启 DSH 就清空。图片留在磁盘上会变成没人引用的孤儿文件，还要自己做清理。

**边界**：DSH 进程重启后缓存随之清空。此时若 ComfyUI 也关着，就看不到那些图了——图片文件本身仍在 ComfyUI 的输出目录里。

### 历史条数

设置页「行为 → 历史任务条数」可调，范围 0–50，默认 10。设成 0 就完全不显示已完成列表。

### 「已完成」只列本次运行的任务

已完成列表**不读 ComfyUI 自己的历史**，而是记录插件在本进程里**亲眼看着**跑完的任务——具体说，是「上一次轮询还在队列里、这一次不在了」这个转变。

这么做的原因：ComfyUI 的全局历史混着所有时期跑过的任务，只能平铺成 `#1..#10`；跑完一轮再跑一轮，两轮的任务在那份列表里无从区分。

代价，先说清楚：

| 操作 | 已完成列表 |
|---|---|
| 刷新页面 | **保留**（数据在 Host 半边，不在浏览器里） |
| 按 unlag 的刷新按钮 | **清空**（它重载插件，插件内存状态随之重建） |
| 重启 DSH | **清空** |

图片文件本身还在 ComfyUI 的输出目录里，清空的是插件的列表。

### 编号：`#2.1` 表示「第二轮第一个」

一轮 = 一次批量提交的任务。

**轮次不是靠计时判断的。** 计时不可靠：电脑快的人几秒内就能提交下一轮，而一边跑一边排下一轮时，两批任务在时间上首尾相接——任何时间阈值都能被反例推翻。

插件用的是轮询能**直接观测到的事实**：

| 判据 | 性质 | 覆盖 |
|---|---|---|
| **队列曾经空过** | 观测，与显卡快慢无关 | 主要场景 |
| 距离上次有新任务到达 > 10 秒 | 兜底推测 | 队列一直没空的场景 |

例如：队列空了 → 出现 3 个新 id → 这是第 1 轮，3 个任务同属一轮。跑完后队列又空了 → 再来 2 个 → 第 2 轮。这是事实，不是估计。

兜底那条只在「队列一直没空」时启用（您一边跑一边排下一轮）。剩下一个边界：如果您**10 秒内**连续提交两批且队列一直没空，它们会被当成同一轮——这种情况脚本容易做到、人手很难，而且那时两批本来就难以区分。

小数点后是该轮内的**执行顺序**，不是提交顺序：ComfyUI 按 `priority` 从队列取任务，提交顺序不必然等于执行顺序。

---

## 为什么需要后两个检查

2026-11-26 的一次重启崩机，根因是 `client.js` 里写成了：

```js
window.__ModuleLoader__.load({ id: 'dsh-comfy-progress', ... })  // 错
```

包名是 `@local/dsh-comfy-progress`。加载器按**包名**查工厂表，查不到就重新执行 bundle，第二次撞上重复注册 → `web boot: 1 entry did not activate` → 整个 Web UI 拒绝启动。

两个脚本把这类错误变成自动化检查：

- `verify_boot.mjs`：模拟 Loader，验证每个 entry 都能按包名解析、无重复工厂；
- `verify_profile.mjs`：扫描整个 profile，验证每个 client bundle 的 `factory id === package name`。

改 `client.js` 前先跑这两个。

---

## 已知边界

- 只读取进度和队列，**不控制** ComfyUI（不提交、不取消、不删除任务）。
- 阶段判定依赖 ComfyUI 的进度上报行为；跨大版本可能需要调整白名单。
- 日志降级路径的"每步秒数"来自 tqdm 输出，精度低于桥接。
- 位置存在浏览器 `localStorage`，换浏览器/清缓存会重置。
- 队列面板读的是 ComfyUI 自己的队列；**已完成列表只包含本次运行观察到的任务**，刷新（unlag 按钮）或重启后清空。
- 图片缩略图只做重新编码（webp），**不做缩放**；超大图片在网格里仍要下载完整尺寸。

---

## 许可

MIT，见 [LICENSE](LICENSE)。

## 贡献

1. Fork → 建分支 → 改动
2. **改 `client.js` 前先跑** `node test/verify_boot.mjs` 和 `node test/verify_profile.mjs`
3. 提交 PR 前跑完整测试套件（见「开发与测试」）
4. 说明改动动机；如果是修 bug，附上复现步骤
