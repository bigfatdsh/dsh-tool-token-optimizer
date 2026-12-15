# dsh-tool-token-optimizer —— 工具调用联动 token 的极致压缩

> 一句话：**在工具结果落盘之前把它改小**——预算内**逐字节保留原文**，超预算时按预算保留
> 「头 + 尾 + 全部报错行」，并给出一行精确的取回路径。默认不改写原文字节，token 大降。

> **v1.7.0（2026-12-15）—— 整会话（根 + 子代理树）省量**：
> - Host 统计端点按根 `sessionId` 调用可选 `ctx.subagents.listDescendants()`，把根会话与全部后代子代理的计数相加；
>   响应新增 `total`（整棵会话树）与 `subagents`（贡献统计的子代理数 / 降级说明），并保留根会话 legacy 字段；
>   根会话暂无数据但子代理有数据时也会返回 total。子代理服务缺失/个别分支不可读时降级为主会话数据并标记 degraded。
> - TTO 浮层主数字改用 `total`；有子代理贡献时下方显示「含 N 个子代理」，子代理统计不可用时显示降级提示。
>   `conversation.composer.dock` 不加常驻文字。统计仍按会话持久化；`node --test` 当前 **153 项通过（0 跳过）**。

> **v1.6.0（2026-12-15，历史）—— 统计跨重启保留**：
> - 新增 `persistStats`（默认 `false`；随包与当前 desktop profile 已设为 `true`）：
>   按会话计数（calls/optimized/savedChars/savedTokens/elided/lossless/recoveries）与全局计数
>   每 5 秒/卸载时原子写入 `<DSH_HOME>/tto/stats-<profile>.json`（0600，仅计数与会话 id，无消息正文）；
>   Host 重启后 TTO 图标浮层恢复当前会话统计，不再必然显示空态/0。
> - 仍只在当前会话确实优化过结果时显示数字；从未优化过的会话显示一行空态。当时 **152 项通过（0 跳过）**。

> **v1.5.0（2026-12-15，历史）—— 输入栏图标入口 / 跟随系统 UI**：
> - 用户可见面重新设计：移除 `conversation.composer.dock` 文案徽标，改为
>   `conversation.input.right`（输入栏右侧，与 exec 闪电图标同排）的**纯图标入口**；收起时不显示文字，
>   点击打开紧凑浮层，展示当前会话节省字符、估算 token、已优化条数与可恢复份数；无数据时浮层只显示一行空态。
>   不再和 session-cost/内置用量争 composer dock 的文字宽度。数据仍来自 Host `GET /dsh-tool-token-optimizer/stats?sessionId=...`。
> - 样式使用 DSH design tokens；语言走 DSH locale（zh/en）；优先使用 DSH primitives 的 Tooltip/图标，
>   缺失时回退原生 `title` 与内联 SVG；切换会话清空状态，打开浮层时刷新，15s 轮询，Esc/点击外部关闭。
>   Tooltip 使用 `side: top + portal`，浮层经 `createPortal` 到 body 并在视口内 fixed 定位，避免被会话容器裁切。
> - 浏览器半边测试锁定 `input.right` 注册、locale 字典、无文字图标、浮层数据与空态；当时 **151 项通过（0 跳过）**。

> **v1.4.0（2026-12-15，历史）—— 用户可见省量徽标 / 统计口径修正 / 诚实基准**：
> - 新增真实浏览器半边 `client.js`：在 `conversation.composer.dock`（输入框下方，order 12，避开 session-cost/exec 的入口）注册只读小徽标，显示**当前会话**节省的字符/估算 token，title 附带 `optimized/calls` 与落盘恢复次数；无会话数据或未优化时返回 `null`，不常驻占位。数据来自 Host 只读同源端点 `GET /dsh-tool-token-optimizer/stats?sessionId=...`（通过 Cordis `inject(['webServer'])` 取得服务后 `webServer.register` 精确路由，随插件卸载注销），`ctx.provide('toolTokenOptimizerStats', ...)` 服务仍保留给宿主/第三方；`package.json` 声明 `dsh.client` + `./client` 导出。自动 Cordis 探针用真实 Cordis + 带 `register` 的 webServer 服务桩验证注入/路由注册/查询/卸载；另以真实 DSH HostWebServer 手工探针确认装配期不再直读未注入服务（路由进入认证层返回 503，而非 404）。客户端 bundle 用 React 桩验证 ModuleLoader/插槽/空数据/紧凑徽标。
> - 修正 `recoveries` 口径：只统计本插件自有 `[…] omitted …; middle: <path>` 落盘恢复，DSH 原生 `[output truncated; full output: ...]` 不再误计（有负向测试）。会话统计 Map 增加 **LRU 上限 200**，按处理过的工具结果计数（未优化调用也计入 calls）；长期 260 个会话测试确认不无限增长。`format()` 不再依赖 `this`；插件导出 `provide = ['toolTokenOptimizerStats']` 供 Cordis 静态识别。
> - 合成语料扩充到 **6 会话 / 1055 条**（新增 offset read + `(Showing lines A-B of T…)` footer、超预算 grep 分组、超预算富内容邻居）；新增自动运行的 `test/cordis-real.test.js`（从 app.asar 解出真实 Cordis 跑探针，含 webServer 服务桩，**18/18**），当时 **151 项通过（0 跳过）**。
> - 新基准 [`docs/CORPUS-BENCHMARK.md`](docs/CORPUS-BENCHMARK.md)：626 条裁剪，字符 2,010,498 → 755,715（**省 62.4%**），估算 token 507,764 → 193,971（**省 61.8%**）；超预算/计数不自洽/变大/未改动改字节均为 0；恢复路径 638/638 可读；read footer 190/190、编号信封 190/190。
> - **诚实声明**：该语料是合成/脱敏的**形状与回归**基准，不代表真实生产分布；62.4% 只对应 `inlineChars=1200` 的合成样本。当前桌面 profile 实际为 `inlineChars=2000`、`toolBudgets.read=4000`，省量会明显不同且**不可外推**；请用自身真实日志通过 `DSH_OPTIMIZER_CORPUS` 另测。旧实况 25 会话/2596 条/68.5% 不可复现，仅作历史参考。
> - 旧 README 的 25 会话/2596 条/68.5% 数字与 `docs/MEASUREMENTS.md` 保持在历史位置并标注不可复现；`docs/AB-EXPERIMENT.md`、`docs/VERIFY-AFTER-RESTART.md`、`docs/V1.0.16.md` 已加历史横幅/默认值与不可复现说明。

> **v1.2.0（2026-12-15）—— 默认保真 / 硬上界 / spill 安全 / 只根注册**：
> - `lib/text.js` 的改写型规范化改为默认关闭（`losslessNormalize: false`），未超预算的
>   结果逐字节保留原文（CRLF、裸 `\r`、行尾空白都不动）；有界保留是主省量路径。
> - 多文本块裁剪强制实际预算（`toolBudgets[tool] ?? inlineChars`）硬上界；说明行不再被截断，写盘必然给出完整可取回
>   路径（`<recoveryDir>/spill/<16hex>.txt`），放不下路径就不写盘并退回 hint。
> - spill 固定独立 `spill/` 子目录、0700/0600、sentinel 归属校验、只清理 16 位十六进制
>   `.txt`、原子写、拒绝符号链接；`maxBytes=0` 不再写后删仍返回路径；首写与 5 分钟
>   间隔清理（`SWEEP_INTERVAL_MS`）。
> - 生命周期收敛为**只注册根作用域一次**（DSH 0.3.0-rc.2 的 `scopeTarget` 放行无标签
>   根上下文），移除每 agent 的 `agentCtx.inject`；修复行号/空行计数/read 文件行号区间、
>   代理对切分与错误行保底；清理旧 `dsh-exec-optimizer` 特判；`recovery` 增加 enum 校验。
> - 当前测试：**153 项通过（0 跳过）**（使用仓库内合成语料 `test/fixtures/corpus`）。详见 [`CHANGELOG.md`](CHANGELOG.md) 与 [`docs/CORPUS-BENCHMARK.md`](docs/CORPUS-BENCHMARK.md)。

> **v1.1.0（2026-11-23，历史）—— 可恢复性 / 保真 / 性能**：在 `recovery: spill` 下，说明行的中段文件
> （当时路径为 `middle: ~/.dsh/tto/<content-hash>.txt`，v1.2 起移到 `spill/` 子目录）；超长单行不再切成"伪行"、尾段不再退化、行数与区间同源、
> 多块不再越界、1200 预算下的"被丢报错"摘要复活。同一批 13,755 条真实结果：丢报错行 39 → **14**、
> 算术不自洽 2 → **0**、说明行最长 327 → **240**、13,755 条总耗时 −24%。

> **v1.0.16（2026-11-07，历史已修记录；旧数字不可复现）**：修掉省略说明的**行号区间**（原来拿单元下标当行号，320 行的
> 结果会写 `lines 7-315`）、`omitted N lines` 的少报、测试用旧预算（1600）跑的问题；
> 统一了仓内四处互相打架的省量数字。详见 [`docs/V1.0.16.md`](docs/V1.0.16.md)。

> **v1.0.15（2026-11-07）**：预算利用率从 p50 0.38 提到 0.91（补回原本浪费的额度）、
> 单行/minified 结果不再退化成"只剩一个被截断的头"、read 说明行给出**文件行号区间**、
> read 的 `<type>/<content>`/footer 不再被挤掉、词中截断与倒序可疑行修掉。
> 12,861 条真实语料上省量 18.7% → **19.8%**，被裁剪结果中位成品 606 → **1,092** 字符。
> 详见 [`docs/V1.0.15.md`](docs/V1.0.15.md)。

## v1.1.0（历史）：把「可恢复」做成一等公民

在 `recovery: spill` 下，被裁掉的中段不再只写一句「重跑吧」，而是落成文件、给出完整路径：

```text
[…] omitted 6484 chars / 88 lines of 12000; lines 11-41; 3 error lines inside; middle: /Users/you/.dsh/tto/spill/9f2c1d2a3b4c5d6e.txt
```

模型一次 `read`（可带 offset/limit）就能拿到缺的那段；落盘失败、无权限、超配额时自动退回「重跑」提示，
**工具调用本身永远不受影响**。文件按内容寻址（同一段中段永远同一路径，重复处理逐字节一致），
默认 TTL 168 小时、目录上限 200 MB，首次写入及距上次清理满 5 分钟时清理（`SWEEP_INTERVAL_MS`）；
`Config` 默认 `recovery: hint`；随包 `cordis.patch.yml` 模板显式设为 `spill`，
desktop profile 实际配置也为 `spill`。是否需要落盘请以 profile 实际配置为准。

| 上一版的问题 | v1.1.0 的做法 |
| --- | --- |
| 95.5% 的裁剪没有任何取回路径 | 每次裁剪都落盘并给出 `middle: <path>`（可用 `recovery: hint` 关掉） |
| 超长单行被切成"伪行"，片段可能不带标记 | 长行是**一个单元**，要切就带 `⟨…+N⟩` / `⟨+N…⟩` 标记切，开头与结尾都留 |
| 尾段可能退化成"原文中间的 2 个字符" | 尾部从末尾逆序连续取，最后一行必然在内；超长时 `clipBoth` 同时保行首与行尾 |
| 非 `read` 的 `lines a-b` 与 `M lines` 对不上 | 单元自带绝对行号，行数/区间/字符从同一个行集合推导 |
| 多文本块可突破预算（20 块 → 4.7 倍） | 预算按比例分配 + 每块保底 160 字符；块太多时整块换成一行可恢复说明或合并后按总预算裁剪（v1.2 硬上界） |
| 1200 预算下"点名被丢掉的报错"恒为空 | 说明行预算独立结算，`first: …` 稳定出现 |
| 位置反查是 O(n²) | 分段时就记行号，13,755 条总耗时 417 → **317 ms** |
| emoji 会被切出孤立代理对 | 只在码点边界落刀 |
| 同一条结果被重复处理会叠两层说明 | 认自己的说明前缀，幂等跳过 |

同批 13,755 条真实结果、同一份 `inlineChars: 1200` 的对照：

| 指标 | v1.0.16 | v1.1.0 |
| --- | ---: | ---: |
| 压缩后 token（估算） | 1,483,605 | **1,465,772** |
| 省量（原始 2,487,968） | 40.4% | **41.1%** |
| 丢报错行且说明没提 | 39 | **14** |
| 算术不自洽 | 2 | **0** |
| 说明行平均 / 最长 | 123.2 / 327 | 120.7 / **240** |
| 可恢复路径覆盖 | 4.5% | **100%** |
| 总耗时 | 417 ms | **317 ms** |

复现：`TTO_BASELINE=<v1 lib>/policy.js node tools/bench-v2.mjs <语料目录>`（不给基线只跑当前版本）。


## 可复现评测（合成代表性语料，v1.7.0）

> 旧版 README 中的“25 个真实会话 / 2,596 条结果 / 省 68.5% / 96 项测试”数据来自本机
> `~/.dsh/sessions` 解压语料，**当前环境无法复现、与新语料不可比**，仅作为 v1.0.x 历史
> 记录保留在 [`docs/MEASUREMENTS.md`](docs/MEASUREMENTS.md)（已加历史声明）。

本版本用仓库内**合成代表性语料** `test/fixtures/corpus/`（由 `tools/gen-corpus.mjs`
确定性生成，**不含用户数据**；6 个会话文件、1055 条工具结果（bash 580、read 200、grep 97、
web_fetch 44、read_image 36、plugin_manager/cordis_inspect 58、其它 40；其中 38 条 `isError`），
并覆盖 offset read、`(Showing lines A-B of T…)` footer、超预算 grep 分组与超预算富内容邻居）做可复现基准，结果见 [`docs/CORPUS-BENCHMARK.md`](docs/CORPUS-BENCHMARK.md)：

| 指标（inlineChars=1200 / importantBudgetRatio=0.4） | 数值 |
|---|---:|
| 样本 | 1055 条（38 条失败原样放行） |
| 被裁剪 | 626 / 1055（其余逐字节不变） |
| 字符 | 2,010,498 → 755,715（**省 62.4%**） |
| 估算 token | 507,764 → 193,971（**省 61.8%**） |
| 超预算 / 计数不自洽 / 变大 / 未改动改字节 | **0 / 0 / 0 / 0** |
| 头部 / 尾部保留 | 626/626 / 626/626 |
| 恢复路径可读 | 638/638 |
| read footer / 编号信封 | 190/190 / 190/190 |
| 单条开销 | 平均约 0.4–0.5 ms、P95 约 1.2–1.3 ms（合成语料 1017 条处理；随机器波动） |

复现：`node tools/bench-corpus.mjs --out docs/CORPUS-BENCHMARK.md`。

> **合成语料仅验证形状/回归，不代表真实生产分布**：上述 62.4% 对应 `inlineChars=1200` 的合成样本；当前桌面 profile 实际为 `inlineChars=2000`、`toolBudgets.read=4000`，真实省量会不同且不可外推。`docs/MEASUREMENTS.md` 中旧 25 会话/2596 条/68.5% 数据不可复现，只能作历史参考。

> 下面这条"硬约束"清单是这份 README 里最该先看的部分——它们都曾经被违反过：
>
> 1. **实际预算是硬上界**：每个结果的实际预算为 `toolBudgets[tool] ?? inlineChars`；被裁剪结果的
>    每个文本块与多文本块总文本长度都不超过该实际预算（默认 1200；历史 1600 语料实测 0 个超标）；
> 2. **末行（结论、退出状态）永不消失**：末单元即使自己超过整个尾部预算，也退化为
>    「截断 + `⟨…+N⟩` / `⟨+N…⟩` / `⟨…+N…⟩` 标记」，而不是被中段填充物挤掉；
> 3. **真实失败信号不漏检**：`AssertionError`、`npm ERR!`、`Expected:/received:`、`✗`
>    这类此前漏检的形态已全部纳入；
> 4. **说明行的数字可核对**：`omitted chars + 成品长度 == of N` 在最终交付的文本上精确成立；
>    为避免 `chars` 位数影响自身长度，渲染器使用与 `of N` 同宽的**前导零固定宽度**（如
>    `omitted 0999 chars`），不再用尾随空格凑长度；`of N` 是可选规范化之前的原文长度；
>    read 文件行号区间只统计真实编号行并与 `lines` 同源。

省下的是**每一次后续请求都要重发的历史**，因此一条结果被压缩后省量随会话推进不断累加；
而压缩只在结果生成那一刻执行一次，前缀缓存（`cacheReadTokens`）完全不受影响。
历史真实语料记录见 [`docs/MEASUREMENTS.md`](docs/MEASUREMENTS.md)（已声明为 v1.0.14 历史，不可复现）。

---

## 1. 设计的第一原则：为什么只能在这一刻压缩

DSH 的请求前缀完全依赖 provider 侧的前缀复用，真实会话里 `cacheReadTokens` 通常占总输入的
七到九成，且按缓存命中价计费。任何对**已经发出去过**的消息的改写，都会让从改动点往后的
整段前缀作废——省下的那点 token 会以数倍的重新计价还回去。

因此本插件的边界是硬的：

- **只挂在 `tools/post-execute`**，改的是尚未进入请求的那一条结果；
- 绝不触碰历史消息、绝不按轮次增删工具表、绝不改系统提示的静态部分；
- **不做**跨结果的“引用前文”式压缩（前置结果一旦被折叠或剪枝，引用即失效）；
- 挂在 Host 根部并 `prepend: true`，`await next()` 之后才决策，因此看到的是所有下游
  转换器（官方 `spill-policy`、`fs-search` 的溢出替换等）处理完的**最终内容**。

官方 `dsh-compaction-tool-result-pruner` 走的是另一条路（上下文压力触发时替换旧节点）。
两者互补：本插件让“写得进上下文的结果更小”，官方剪枝让“已经堆满的上下文更短”。

---

## 2. 压缩管线

### 2.1 可选规范化（`lib/text.js`，**默认关闭**）

变量名里的“lossless”是历史称呼；它**并不是逐字节无损**。默认 `losslessNormalize: false`：
插件不碰 CRLF、裸 `\r`、行尾空白或空行数量，预算内结果逐字节保留原文（read/CRLF/diff
不会被静默改写）。只有显式设置 `losslessNormalize: true` 才执行下表变换：

| 变换 | 做什么 | 影响 |
|---|---|---|
| `newlines` | `\r\n` → `\n`，删除裸 `\r` | 改写字节；裸 `\r` 被删除后无法恢复原字节序列 |
| `trailing-spaces` | 删除每行行尾空格/制表符 | 改写字节；行尾空白消失 |
| `blank-padding` | 只由空白组成的行清空内容 | 改写空白行的字节，不删换行 |
| `blank-runs` | 4 个以上连续换行折成 3 个 | 改写换行数量 |
| `duplicate-runs` | 连续 N（≥3）行相同 → 首行 + `⟨dup ×N⟩` | 唯一可逐行解码的折叠；其余变换只能还原到“规范形” |

每一步之后仍有**净收益闸门**：只要不比原文小，就整段丢弃这次变换——插件永远不会把结果
改得更贵。默认路径的省量来自 2.2 的有界保留，而不是这一层。

### 2.2 有界保留（`lib/retain.js`）——默认路径的主要省量来源

超过内联预算（默认 1200 字符）时保留：

1. **头部**（预算的 55%）：格式、接口、命令回显、匹配计数头部；
2. **尾部**（35%，预算允许时不少于 300 字符）：结论、报错、退出状态，以及 DSH 自己写的可恢复路径
   （`[output truncated; full output: …]`、`Full formatted result stored at: …`、grep/glob 的
   `Full … result stored at: …`）；
3. **可疑行预算**（`floor(maxChars × importantBudgetRatio)`，默认 0.4，无 400 字符下限/0.3 隐藏帽）：错误/失败/警告/堆栈/`[exit code: N]`，
   按优先级（状态行 > 错误/堆栈 > 警告）占用额度，预算不足时先放弃警告、尽量保底错误行。

中段替换为一行说明：

```
[…] omitted 6484 chars / 88 lines of 12000; lines 11-41; 3 error lines inside; 2 kept;
1 only in full text; first: …; middle: /Users/you/.dsh/tto/spill/9f2c1d2a3b4c5d6e.txt
```

多文本块时预算在块之间分配且所有文本块长度之和严格不超过本次结果的实际预算
（`toolBudgets[tool] ?? inlineChars`）；单块预算小到
装不下最小说明时，会把文本块合并后按总预算裁剪（富内容块原样保留）。只有完整取回路径
能放进预算时才落盘；放不下路径就不写盘并退回 `re-run`/`re-read` 等 hint。`lines` / 行号
区间 / `chars` 从**同一份未完整可见原文行集合**推导，截断末行、空行与 read 文件行号都
计入且自洽。

低预算保护：当本次结果的内容预算很小（例如 `maxChars` 约 ≤400）时，`minTailChars=300`
会把头部压到 0；`pickSections` 仍为头部保留最小份额（约 20%，最少 48、最多 40%，总预算
≥40 时），因此此时实际尾部可能低于 300，但首行与末行（尾部 `clipBoth`）都保留。

说明同时给出**省掉了多少**、**里面有几行报错**、**怎么取回**——三者缺一，模型就会重跑工具，
省下的 token 又花回去。取回方式用的是**这次调用参数里本来就有**的动作：

| 工具 | 取回提示 |
|---|---|
| `bash` / `pwsh` | re-run this command (optionally piped) to see any range |
| `read` | re-read with offset/limit to see any range |
| `grep` | narrow the pattern or path to see any range |
| `web_fetch` | fetch a more specific URL to see any range |
| `cordis_inspect_query` | query the exact Service/Event/entry to see any range |
| … | 其余工具走 `re-run <tool> to see any range` |

### 2.3 结构感知裁剪：按结果自身的边界切，不切进行中间

早期版本按**字符位置**切头尾。真实输出本身是有结构的，按字符切会：

- 把某一行**劈成两半**（模型看到半行，且"丢弃了多少行"无法精确计数）；
- 把 `bash` 的 `[stderr]` 段与 stdout 任意切开（可能看到 `[stderr]` 标题却没有正文）；
- 把 `grep` 的**整个文件分组**丢掉（"某个文件到底匹配了没有"是离散信息，丢了比丢几行更糟）。

现在 `lib/sections.js` 把结果切成**单元**，只在单元边界取舍：

| 结果类型 | 切分方式 |
|---|---|
| `bash` / `pwsh` / `job_*` | 按 `[stderr]` 行与状态标记行（`[exit code: N]`、`[timed out…]`、`[killed by signal…]`）分节 |
| `grep` | `Found N matches` 头部 + 每个文件一组 + 取回提示行，各自成单元 |
| 其它 | 一行一单元 |
| 单行本身超预算 | **唯一**允许硬切的情形（没有行结构可言的机器输出） |

三条保证，全部由测试锁死：

1. **只在行边界断开**：单元可以略超尺寸上限，也绝不把一行劈开
   （`test/sections.test.js` + 语料级用例：623 条被裁剪结果逐条核对，23 条单行块按例外处理）；
2. **`[stderr]` 与状态标记是独立单元且优先级最高**：要么完整保留，要么被精确计数说明；
3. **说明里的数字是真话**：`lines` / `chars` 都按"最终未完整可见的原文行集合"统计，包含被截断的边界行、空行与 read 文件行号，且扣除被补回内联的可疑行。

代价：**省量几乎不变**（62.79% → **62.77%**，连跑三次结果逐字节相同，差异来自行边界吸附多吃的几个字符），
换来的是"模型看到的是完整行与完整分组"。

### 2.4 分工具省量（v1.0.x 历史真实语料，已不可复现）

| 工具 | 条数 | 基线 token | 省下 | 省量 | 被裁剪条数 |
|---|---:|---:|---:|---:|---:|
| `bash` | 1624 | 606,504 | 299,333 | 49.4% | 411 |
| `cordis_inspect_query` | 46 | 196,373 | 179,788 | 91.6% | 38 |
| `read` | 145 | 158,328 | 109,814 | 69.4% | 113 |
| `web_fetch` | 43 | 103,637 | 95,167 | 91.8% | 21 |
| `plugin_manager` | 66 | 91,945 | 75,778 | 82.4% | 23 |
| `cordis_inspect_list` | 8 | 15,736 | 13,016 | 82.7% | 8 |
| `web_search` | 45 | 14,812 | 632 | 4.3% | 5 |
| `job_output` / `job_list` | 21 | 3,496 | 886 | 25.3% | 3 |

### 2.5 针对性审计：被省略的中段到底丢了什么

对全部 623 条被裁剪的真实结果做了一次逐项核对，问的是同一个问题：**“模型要继续做下去所需
的信息，还在不在？”**

| 检查项 | 结果 |
|---|---|
| `read` 的 `<path>` 信封与续读 footer（`Showing lines A-B of N. Use offset=…`） | 0 丢失 |
| `grep` 的 `Found N matches` 头部与文件路径行 | 0 丢失 |
| `[exit code: N]` | 0 丢失 |
| `[output truncated; full output: …]` / `Full … result stored at: …` | 0 丢失 |
| DSH 结构标记行（`[stderr]`、`[timed out…]`、`[killed by signal…]`、`[…]` 提示等） | 118/118 保留 |

审计中唯一一次“看起来丢了”的情况，是某条 `bash` 结果里**引用了另一个工具的 spill 文本**，
其文件名恰好也被本插件的说明行引用——属于假阳性。为了让 `[stderr]` 这类**分节标记**永不落进
中段（丢了它，一段警告会和 stdout 混在一起被误读），已把这类标记行加入“可疑行”集合，
并被 `test/corpus.test.js` 的专门用例锁住。

### 2.6 永不触碰的东西

- **失败结果**（`isError`）：一个字都不动——那是模型自我纠错的唯一依据；
- **富内容块**（图片、文件块）：不参与裁剪判定，也不会被删除；
- **下游已替换成结构化 `value` 的结果**：那不是文本结果，无权改动；
- **下游 `block` 决策**：原样透传，其它决策字段（如 `additionalContexts`）保留。

### 2.7 行为对照实验：裁剪会不会改变模型的结论

「信息守恒」不等于「行为等价」。为此做了一次真实模型的 A/B 对照（`docs/AB-EXPERIMENT.md`）：

**第二轮（正式对照）**：8 个任务（含 2 道"答案只存在于被省略中段"的针任务、2 个含干扰行的陷阱）、
两条件、共 16 次真实运行、`tools/ab-score.mjs` 自动判分：

| | 对照（插件关闭） | 实验（插件启用） |
|---|---|---|
| 正确率 | **8/8（100%）** | **8/8（100%）** |
| 逐题判定 | \multicolumn{2}{c}{**完全一致，含两道中段针任务**} |
| **未命中 / 请求**（插件的作用点） | 322 | **222（−31%）** |
| 按价折算成本 | ￥0.0221 | **￥0.0205（−7.1%）** |
| prompt 合计（错误口径，受请求数影响） | 474,066 | 537,214 |

**第三轮（成本专项，5×2 重复）**：内容规模放大 **12.4 倍**（14.8K → 183K 字符，后者触发裁剪），
各跑 5 次：**未命中/请求 344 → 245（−29%）、按价成本 ￥0.00286 → ￥0.00245（−14%）**，
而**正确率都是 5/5**。即"大 12.4 倍的文件，成本反而更低"。

**第一轮（早期探针）**：真实任务 42/42 对 42/42 逐项一致；强制只读一次的针任务如实回答
`NOT_VISIBLE`；允许取回时用 30 次 offset/limit 续读正确定位，但累计 105k token 比一次读全的 68.9k 更贵——
**这暴露了"取回必然便宜"的假设不成立**，详见 [`docs/AB-EXPERIMENT.md`](docs/AB-EXPERIMENT.md)。

结论：**对不需要中段的任务没有可测量的质量差异；对"中段里正好有唯一答案"的任务会多付一次取回成本**，
而且实测这次取回（105k token）比原本一次读全（68.9k）更贵——**"取回很便宜"这个假设不完全成立**，
已知的改进方向记在实验报告里，但未擅自改默认值。

### 2.8 评估后**放弃**的优化（以及为什么）

| 候选 | 为什么不采用 |
|---|---|
| 对 minified JSON 断行/缩进 | 实测断行让长度 **+5%**（换行本身占字符，空白 token 化后并不省），净收益闸门会整段拒绝 |
| 跨结果重复内容去重（引用前文） | 真实语料里逐字重复只占工具结果字符的 **0.7%**；且前置结果被剪枝后引用即失效，风险远大于收益 |
| 改写已入历史的旧结果 | 直接击穿前缀缓存，省 1 份要赔数份 |
| 删除 `read` 的行号前缀 | 行号是 `edit` 与“第几行有问题”的坐标，删掉会改变模型行为（涉及约 14% 的结果 token），属于**降低质量** |
| 自动把 `ls -la` 转成紧凑格式 | 会丢掉权限位/大小/时间戳；重跑一次 `stat` 的成本高于省下的量 |
| 改写系统提示 / 工具表 | 那是能力面与指令面，改了就改变输出质量，越界 |

---

## 3. 作用域与生命周期：只在根作用域注册一次

`tools/post-execute` 由 `ToolRuntime` 以 **agent 作用域**派发（`scopeTarget(this, exec.agent)`）。
DSH 0.3.0-rc.2 的 `dsh-scope/src/index.ts` 里，`scopeTarget` 的过滤器在
`scopeOf(ctx) === undefined` 时直接返回 `true`（源码约 175–180 行）：**无标签（untagged）
的根上下文监听器会收到 agent 作用域派发的事件**。本插件挂在根上且没有打作用域标签，
因此根注册一份就足够覆盖所有 agent。

早期版本曾假设根监听器收不到事件，于是监听 `agent/created` 再对每个 agent 调用
`agentCtx.inject(['tools'], …)` 注册一份；这会让插件重载/禁用后旧 handler 仍挂在 agent
作用域上。v1.2.0 已移除这套逻辑：

1. `inject` 为空数组，不依赖 `agents` 服务；
2. 只在根 ctx 注册一次 `tools/post-execute`（`prepend: true`），监听器归属插件 root ctx，
   卸载/重载时随 ctx 自动 dispose；
3. 不监听 `agent/created`、不碰 `agent.ctx`，同一结果对象仍用 `WeakSet` 保证幂等。

该策略由 `test/plugin.test.js` 与 `test/v12.test.js` 锁定（断言没有 agent 作用域监听器、
没有 `agentCtx.inject` 调用）。

## 4. 缓存命中率：实测与边界

用户要求「缓存命中率优化到极致、至少 95%」。先把口径说清楚：
`命中率 = cacheReadTokens / (cacheReadTokens + inputTokens)`，两个数都来自 provider 返回的
usage，因此这不是估算。**这个指标不由插件直接决定**，它由「前缀是否稳定」决定，而
前缀 = 系统提示 + 工具表 + 历史消息。

### 4.1 实测（22 个真实会话、2136 次请求；v1.0.x 历史，不可复现）

| 指标 | 数值 |
|---|---|
| 整体命中率 | **99.07%**（cacheRead 4.09 亿 / 未命中输入 386 万） |
| 达到 95% 的会话 | 15 / 22 |
| 未命中构成 | 前缀作废 **37.4%**、每会话首请求 **1.8%**、其余为逐次新增内容的固有未命中 |
| **本会话（插件生效后）** | 335 次请求，命中率 **99.73%**，前缀作废 **0 次** |

### 4.2 前缀稳定性：逐字节验证（v1.0.x 历史记录）

对 2136 次请求重建「实际发出去的表面」，逐字节比较相邻两次请求：

| 相邻请求关系 | 次数 |
|---|---|
| **纯追加**（前一次的表面是新表面的前缀） | **2110** |
| 更早的内容被改写 | 1 |
| 工具表变化 | 3 |

即 **98.8% 的请求是纯追加**——这是缓存命中率能到 99% 的根本原因，也说明插件所在的这一层
（结果落盘）本来就是缓存安全的。剩下 1 次内容改写与 3 次工具表变化，全部对应
`request/header reason=change|resume`（系统提示/工具面变化），属于**刻意改变行为**才会发生的事，
不是噪声。

### 4.3 插件对这一指标的三个保证（`test/cache.test.js` 锁定）

1. **前缀不变性**：只在根上挂 `tools/post-execute`，**不监听 `agent/created`、不注册任何
   system-prompt / request / tool-schema 钩子**，因此已缓存前缀永远有效——测试直接断言
   监听器集合只有这一条。
2. **确定性**：同一内容重复处理 8 次、穿插其它结果后再处理、6 路并发处理，输出逐字节相同。
   前缀复用要求「同一前缀逐字节相同」，任何时间/顺序/并发相关的抖动都会击穿缓存，这里没有。
3. **只减不增**：真发生前缀作废时，需要重新计价的正是**工具结果**——它已经小了
   **68.5%**（1,234,957 → 388,740 token；v1.0.x 历史数据，不可复现）。也就是说插件把「缓存失效的代价」本身也压低了。

### 4.4 剩下 5% 在哪，以及为什么不该由插件去动

- **深会话天然 ≥99%**：每次请求新增内容约 250–800 token，其中约 256 是缓存块粒度造成的
  固有未命中，与插件无关；
- **短会话（≤6 请求）必然 <95%**：首请求 1.3k–8.3k token 全 miss，摊不开。想「优化」它只能砍
  系统提示或工具表——那会改变能力面与输出质量，属于越界，本插件不做；
- **`reason=change` 的作废**是一次性成本，且下一次请求立刻重新缓存（实测紧跟的 ΔcacheRead 为正）。

结论：**在质量不变的前提下，命中率的极致就是「不碰前缀 + 让新增内容尽量小」，插件两点都做到了。**

## 5. 性能（v1.0.x 历史基准；当前合成语料基准见前文与 docs/CORPUS-BENCHMARK.md）

`Config` 默认（`recovery: hint`；随包模板/desktop profile 为 `spill`）的全部运行时成本
只有一处：结果落盘**之前**在内存里跑一遍
纯函数。**没有文件 I/O、没有网络、没有子进程、没有额外的模型请求**，也不会有任何后台
工作。`recovery: spill` 开启时，仅在发生裁剪且完整路径能放进预算时同步写一个受管文件
（0600、临时文件 + rename），首次写入与每 5 分钟最多清理一次目录；任何失败都吞掉并退回
hint。hint 模式（无写盘）实测（`node tools/bench.mjs`）：

| 指标 | 数值 |
|---|---|
| 真实语料单条 **平均** | **0.036 ms** |
| 单条 P50 / P95 / P99 / 最大 | 0.004 / 0.134 / 0.520 / **3.526 ms** |
| 每 KB 耗时（线性） | 约 **0.02 ms/KB**（0–512 字符 0.0127、32k+ 字符 0.0241，未随规模恶化） |
| 极端情况：40k 行 / 1.2 MB 文本 | 17.5 ms |
| 极端情况：10 万行重复行 / 2.5 MB | 6.6 ms（历史 opt-in 规范化基准） |
| 5.2 万次压缩连跑 | 1670 ms，平均 0.032 ms/条，堆内存无累积（历史基准） |

对比 DSH 工具调用基线：一次本地 `bash` 命令（进程启动 + 执行）约 **5–20 ms 起**，
一次 `read` 约 1–5 ms，一次 `web` 请求数百 ms。**插件单条平均开销比最便宜的工具调用还低
一个数量级以上**，而且是异步 waterfall 里的同步计算，不引入额外等待。

> 换句话说：它不会让会话变慢。真正决定延迟的是模型推理与工具本身的执行时间；插件对
> 这两者都没有影响，也不改变模型的输出（它只改“工具已经算完的结果怎么摆”）。

## 6. 安装

本包是一个 **bundle**（`package.json` 里 `dsh.bundle.patch` 指向 `cordis.patch.yml`），
补丁只插入一行 `tool-token-optimizer`，挂在 Host 根部。

```bash
# 方式一：从 tarball 安装（推荐，profile 侧不需要构建）
dsh plugin install file:/绝对路径/dsh-tool-token-optimizer-1.2.0.tgz

# 方式二：从源码目录安装（开发时可改完即生效）
dsh plugin install link:/绝对路径/dsh-tool-token-optimizer
```

或在 GUI 里用 `plugin_manager` 工具的 `install_bundle`，`target` 填同一个 spec。
安装后 `dsh.profile.bundles` 会多出 `dsh-tool-token-optimizer` 一项；重启宿主后生效。

**回滚**：把该 bundle 从 profile 的 `dsh.profile.bundles` 移除，或把补丁里那一行的
`disabled` 设为 `true`。

---

## 7. 配置

`Config` 的默认值（`cordis.patch.yml` 模板显式设了 `recovery: spill` 与
`losslessNormalize: false`；profile 可能按用户配置覆盖 `inlineChars`、`toolBudgets` 等，
运行时以 profile 实际值为准；desktop profile 实际为 `recovery: spill`）：

| 键 | 默认 | 含义 |
|---|---|---|
| `enabled` | `true` | 总开关。`false` 时连监听器都不装，结果与优化前**逐字节一致**（用于 A/B 对照或临时停用） |
| `inlineChars` | `1200` | 单条结果的文本内联预算（字符）。默认值由真实语料扫描确定（`tools/sweep2.mjs`、`tools/bench2.mjs`）；1200 比旧默认 1600 省得更多、每条留得也更多 |
| `triggerRatio` | `1` | 超过 `inlineChars × triggerRatio` 才裁剪；预留安全带会减少改动面但省量下降，实测无收益 |
| `headRatio` / `tailRatio` | `0.55` / `0.35` | 头部 / 尾部占比 |
| `minTailChars` | `300` | 预算允许时尾部最少保留字符数；总内容预算过小时优先给头部保留最小份额（约 20%，最少 48、最多 40%），实际 tail 可低于 300，但末行仍由尾部截断逻辑保留 |
| `importantBudgetRatio` | `0.4` | 可疑行预算占当前预算的比例：有效额度为 `floor(maxChars × ratio)`（无 0.3 硬帽/400 字符下限；超过可用空间时收敛循环优先丢弃低优先级/警告行） |
| `toolBudgets` | `{}` | 工具级预算覆盖，例如 `{ read: 4000 }` |
| `skipTools` | `[]` | 完全跳过的工具（连可选规范化与预算裁剪都不做） |
| `losslessNormalize` | `false` | 是否启用 `lib/text.js` 的改写型规范化（CRLF/行尾空白/空行/重复行）；默认关闭以保留原文字节 |
| `logSavings` | `false` | 把每条省量写进 Host 日志 |
| `persistStats` | `false` | 把按会话/全局计数原子写到 `<DSH_HOME>/tto/stats-<profile>.json`（0600，只存计数与会话 id，无正文）；Host 重启后恢复；随包/desktop profile 为 `true` |
| `recovery` | `hint` | 枚举 `hint \| spill`：`spill` = 把被裁掉的中段落盘并在说明行给出完整路径；`hint` = 只给「重跑」提示。非法值配置校验直接拒绝 |
| `recoveryDir` | `~/.dsh/tto` | 恢复存储根目录（留空用默认）；受管文件写在 `<recoveryDir>/spill/`，文件名 `16位十六进制.txt`（0600），目录内有 sentinel 归属标记；自建目录设为 0700，**已存在目录不修改权限** |
| `recoveryTtlHours` | `168` | 保留时长（小时），超时自动清理 |
| `recoveryMaxMB` | `200` | 目录总量上限（MB），超限按最旧优先清理；`0` 表示不写盘 |

清理频率：首次写入时清理一次，之后距上次清理满 5 分钟（`SWEEP_INTERVAL_MS`）且再次写入时
清理；只在 sentinel 校验通过时进行，且只管理匹配 `^[0-9a-f]{16}\.txt$` 的普通文件，
同时回收本插件命名格式的 `.tmp-*` / `.sentinel-*` 残留；插件释放时 store 会 dispose
并从进程内活跃 store 集合移除。
历史分工具预算测量见 [`docs/MEASUREMENTS.md`](docs/MEASUREMENTS.md)；不要照搬历史表当作
当前 profile 配置——实际预算由 profile 的 `inlineChars` / `toolBudgets` 决定。

**真实 Cordis 统计服务**：插件在装配时 `ctx.provide('toolTokenOptimizerStats', service)`，随插件
fiber 卸载自动注销；真实宿主可从根上下文读取 `ctx.toolTokenOptimizerStats`（或
`ctx.get('toolTokenOptimizerStats')`）。API：
- `snapshot()` → `{ calls, optimized, tokensBefore, tokensAfter, savedTokens, savedChars, elided, lossless, recoveries, sessions }`；
  每个会话（按 `exec.sessionId` / `exec.agent.id` / `exec.agent.session.id` 归并）含
  `{ calls, optimized, tokensBefore, tokensAfter, savedTokens, savedChars, elided, lossless, recoveries }`；
- `session(id)`、`listSessions()`、`format()`（人类可读多行报告，便于日志/界面展示）。
- `logSavings: true` 仍可逐条写 Host 日志；释放时日志包含 total saved tokens/chars/recoveries。
- 无 `provide` 的 mock/旧测试上下文才退回普通 `ctx.toolTokenOptimizerStats` 属性。真实 Cordis
  装配与卸载由 `tools/repro-load.mjs` 验证（含服务注册、会话统计、卸载后服务消失）。

> **用户可见面（v1.7.0）**：`client.js` 注册 `conversation.input.right`（`id: tool-token-optimizer`, `order: 21`, `locale: tool-token-optimizer`）的纯图标入口，点击浮层只读展示**整会话** `total`（根会话 + 全部后代子代理）的 `savedChars / savedTokens / optimized / calls / recoveries`；有子代理贡献时显示「含 N 个子代理」，子代理服务降级时显示提示；不再占用 `conversation.composer.dock`。数据来自 Host `GET /dsh-tool-token-optimizer/stats?sessionId=...`（只读 JSON，`webServer.register` 精确路由，随插件 fiber 卸载注销；handler 经 Cordis `inject(['webServer'])` 获取服务，端点只接受已认证 owner peer——含已配对远程浏览器，非 owner 403 `owner-required`）。启用 `persistStats` 后，计数持久化到 `<DSH_HOME>/tto/stats-<profile>.json`（只含计数与会话 id），Host 重启后恢复。`recoveries` **只统计本插件自有 `middle: <path>` 落盘**，DSH 原生 `full output` 提示不计入；`sessions` 统计 LRU 上限 200，按处理过的结果调用计数（未优化调用也计入 calls）；`format()` 不依赖 `this`；模块导出 `provide = ['toolTokenOptimizerStats']` 供 Cordis 静态识别。
>
> **最大压缩预设（可选）**：`{ inlineChars: 800, triggerRatio: 1, recovery: 'spill',
losslessNormalize: true, importantBudgetRatio: 0.4 }`。默认仍保持 `losslessNormalize: false`
（逐字节保真），需要改写 CRLF/行尾空白/重复行时才显式开启。

**配置校验零依赖**：`Config` 用包内自带的 Standard Schema v1 实现（`lib/schema.js`）。
不用 `zod` 是刻意的——profile 侧插件解析不到 `zod`（本机已核实，官方 `dsh-session-cost`
也因此自带 schema）；未知配置键、越界取值与非法 `recovery` 枚举都会在装配时被拒绝并给出确切字段。

---

## 8. 可复现的测量

```bash
# 0) 早期真实 Cordis 加载复现脚本（手动；需要先从 app.asar 解出 @deepseek-ai/cordis）。
#    当前“只根注册/不碰 agent.ctx”策略由 test/plugin.test.js 与 test/v12.test.js 锁定，
#    根注册可收到作用域事件的依据见 dsh-scope/src/index.ts 的 scopeTarget。
node tools/repro-load.mjs /tmp/repro/node_modules <插件 lib 目录>

# 0.5) 缓存命中率审计：从 provider usage 直接算，并定位每一次前缀作废
# 需要真实会话日志（fixture 不含 assistant usage，cache-audit 在 fixture 上无数据）
node tools/cache-audit.mjs .corpus/raw

# 0.8) 性能基准：单条结果的 CPU 开销、最坏情况、多轮稳定性
node tools/bench.mjs test/fixtures/corpus --runs 3

# 1) 生成仓库内合成代表性语料（或运行 bench-corpus 直接评测）
node tools/gen-corpus.mjs
node tools/bench-corpus.mjs --out docs/CORPUS-BENCHMARK.md

# 可选：从本机会话日志解压旧真实语料（只读，不改任何会话；需要用户会话日志）
# node tools/extract-corpus.mjs .corpus/raw

# 2) 工具结果级省量（含每一步变换的单步归因）
node tools/replay.mjs test/fixtures/corpus --step

# 3) 预算扫描：省量 vs 改动面
node tools/sweep2.mjs test/fixtures/corpus

# 4) 全表面反事实回放：逐请求重建真实请求表面并计价（与会话账单同口径）
node tools/replay-surface.mjs test/fixtures/corpus --inline 1200
```

计价函数与官方 `@deepseek-ai/dsh-token-meter` 逐行同构（`lib/tokens.js`、`lib/message.js`），
口径由 `test/tokens.test.js` 锁定，因此报告里的数字不是另一套算法的自说自话。

---

## 9. 测试

```bash
node --test "test/*.test.js"
```

| 文件 | 覆盖 |
|---|---|
| `test/tokens.test.js` | 计价口径与官方一致 |
| `test/schema.test.js` | 零依赖配置 schema：默认值补全、未知键与越界拒绝、非法值兜底 |
| `test/sections.test.js` | **结构感知切分**：`[stderr]`/状态标记/`grep` 分组成单元、只在行边界断开、省略集合与实际未保留单元一致、端到端不切进行 |
| `test/cache.test.js` | **缓存稳定性**：前缀不变性（无 system-prompt/request 钩子）、确定性（重复/穿插/并发）、失效时代价只减不增 |
| `test/text.test.js` | **可选**规范化（默认关闭）的规范形等价、幂等、属性测试（400 轮随机日志：永不放大、行程编码一致）；默认字节保真见 `test/v12.test.js` |
| `test/retain.test.js` | 头/尾/可疑行/富内容保留、可恢复路径保留、说明行内容 |
| `test/plugin.test.js` | 真实 `tools/post-execute` 交互：只根作用域注册（不向 agent 注入）、幂等（同一结果只压一次）、`prepend` 语义、`block`/`value` 透传、异常吞噬、统计与日志、坏配置兜底 |
| `test/v12.test.js` | v1.2.0 回归：多块恢复路径与严格上界属性测试（1–100 块/多档预算/空块/富内容邻居）、默认字节保真、`losslessNormalize` 开关、spill sentinel/权限/命名过滤/TTL/符号链接/异常、只根注册与生命周期、行号/空行/read 文件行号区间、代理对、错误行保底、配置 enum、幂等 |
| `test/v12-review.test.js` | 第二轮回归：长首行+长末行尾部记账、含空格 recoveryDir 路径与 findRecoveryPath、整块说明计数自洽、真实 read 信封（footer 前空行）、losslessNormalize 极小预算硬上界、replay-core 默认预算与单变换归因、spill 临时文件清理/已有目录权限/store dispose、logger 异常隔离 |
| `test/v12-boundary.test.js` | 第三轮回归：999/1000/99/100 数字位数边界固定点与密集预算属性扫描（2051 字符 4 行默认 1200、单行 2046 字符 1198–1201 等）、findRecoveryPath 防误匹配/Output capped、importantBudgetRatio 生效、低预算头部保留、applyPolicy 覆盖预算同步与 replay CLI 默认 1200 |
| `test/v13.test.js` | v1.3–v1.7 回归：固定宽度 chars、Cordis `ctx.provide` 统计服务/分会话/format、原生恢复不计 recoveries、sessions LRU 200、Host 统计端点、整会话聚合（根 + 子代理/去重/降级）、客户端 `input.right` 注册/locale/纯图标/浮层 total/空态、合成语料加载与策略不变量 |
| `test/cordis-real.test.js` | 自动运行真实 Cordis 探针：从 app.asar 解出 Cordis 到临时目录，验证装配/卸载、统计服务、Cordis inject + webServer 服务桩统计端点、数字边界（缺 app.asar 时跳过） |
| `test/fidelity.test.js` | **端到端保真**：合成代表性语料（1055 条结果）走一遍真实监听器，验证 `read` 信封/续读 footer、`bash` 的 `[stderr]` 与 `[exit code: N]`、`web_fetch` 的不可信声明与 URL 头、大 JSON 头部前缀完整 |
| `test/corpus.test.js` | **合成语料不变量**：默认路径逐字节保真、结果永不放大、块结构与顺序（合并文本块时富内容保序）、富内容逐字节保留、失败结果逐字节不变、DSH 可恢复路径保留、可疑行要么保留要么被精确计数、`grep` 文件头保留、DSH 结构标记零丢失 |
| `test/invariants.test.js` | 合成语料/边界不变量：预算、计数、路径可见与幂等 |
| `test/optimize-v15.test.js` | v1.5 优化回归：头尾/可疑行/行号与恢复路径 |
| `test/v2.test.js` | 早期版本回归：裁剪、代理对、富内容与预算边界 |

语料类测试默认读取仓库内合成代表性语料 `test/fixtures/corpus`（`tools/gen-corpus.mjs` 生成，
覆盖真实形状且脱敏），因此**全部执行、不再 skip**；仍可用 `DSH_OPTIMIZER_CORPUS` 指向旧真实语料做
可选对照。当前结果：**153 项通过，0 项跳过，0 失败**（含 1055 条合成语料不变量/端到端监听器验证、整会话聚合、统计持久化与自动真实 Cordis 探针）。

装配与作用域策略由单元测试与源码证据锁定（`test/plugin.test.js`、`test/v12.test.js`
断言只根注册且不调用 `agent.ctx.inject`；DSH 0.3.0-rc.2 的 scope 过滤器在
`dsh-scope/src/index.ts` 的 `scopeTarget` 中放行无标签根上下文）。仓库里另有一个真实
Cordis 加载复现脚本（手动运行，需先从 `app.asar` 解出 `@deepseek-ai/cordis`；当前 18 项
检查覆盖装配、Cordis 统计服务注册/会话读取/卸载、Host 统计端点 webServer 路由注册/查询/卸载、2051/2046 数字边界、失败/结构化 value 放行、含空格 recoveryDir 落盘与 provide 元数据）：

```bash
node tools/repro-load.mjs <含 @deepseek-ai/cordis 的 node_modules 目录> <插件 lib 目录>
```

重启后的手工核对步骤见
[`docs/VERIFY-AFTER-RESTART.md`](docs/VERIFY-AFTER-RESTART.md)；行为对照实验见
[`docs/AB-EXPERIMENT.md`](docs/AB-EXPERIMENT.md)。

---

## 10. 安全边界

- `Config` 默认 `recovery: hint`（随包模板与 desktop profile 实际为 `spill`）：hint 模式只在内存里
  处理工具结果，不写文件、不发网络请求、不改会话日志；
- `recovery: spill`：只在发生裁剪且完整路径放得进预算时，向 `<recoveryDir>/spill/`
  （自建 0700，已有目录不改权限）同步写一个受管文件（0600、名字 `16位十六进制.txt`、
  临时文件 + rename 原子写）；本插件命名的临时残留会被清理；
  目录有 sentinel 归属校验，sweep 只管理匹配名字的普通文件，拒绝/跳过符号链接，
  不清理用户目录里的其它文件；
- 任何内部异常都被吞掉并记 `warn`，工具调用本身不受影响（有专门用例）；写盘失败/路径
  放不下时退回 hint；
- 全程确定性（同一输入同一输出；spill 路径为内容寻址，实际根目录由 `recoveryDir` 决定），
  不引入与时间/顺序相关的输出抖动。

## 11. 许可

MIT。
