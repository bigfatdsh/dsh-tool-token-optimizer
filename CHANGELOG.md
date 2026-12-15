# Changelog

## 1.7.0（2026-12-15）

- **整会话统计口径**：新增 `lib/session-tree.js`；Host `/dsh-tool-token-optimizer/stats` 以根 `sessionId`
  调用可选 `ctx.subagents.listDescendants()`，把根会话与全部后代子代理的 calls/optimized/savedChars/
  savedTokens/recoveries 等相加到 `total`，并返回 `subagents`（贡献统计的子代理数、列出数、诊断数与
  degraded/error）。根会话没有记录而子代理有时仍返回 total；子代理服务缺失或读取失败降级为根数据。
  原有根会话顶层字段与 `session` 字段保留兼容。
- **TTO 浮层**：主数字使用整棵会话树的 `total`；有子代理贡献时显示「含 N 个子代理」，不可用时显示降级提示；
  不在 composer dock 增加常驻文字。测试新增会话树聚合（根+子代理、去重、缺失服务、诊断/异常降级）与客户端
  total/子代理提示断言，**153 项通过**；文档/版本同步。

## 1.6.0（2026-12-15）

- **统计跨重启保留**：新增 `persistStats` 配置（默认 `false`，随包与当前 desktop profile 为 `true`）。
  TTO 的全局与按会话计数在变化后每 5 秒/卸载时原子写入
  `<DSH_HOME>/tto/stats-<profile>.json`（0600；只保存数字计数与会话 id，不保存任何消息正文/工具结果），
  Host 重启后自动载入并在 TTO 图标浮层继续显示。从未优化过的会话仍显示空态。
- 新增 `lib/stats-store.js`（读/写失败静默不影响优化；`DSH_HOME`/`DSH_PROFILE` 解析）与持久化回归测试；
  测试 **152 项通过**（0 跳过）。配置表/README 同步。

## 1.5.0（2026-12-15）

- **用户可见面重新设计**：移除 `conversation.composer.dock` 文本徽标，改为
  `conversation.input.right`（输入栏右侧、exec 闪电图标同排）的纯图标入口。收起时无文字，
  点击打开紧凑浮层显示当前会话 `savedChars / savedTokens / optimized / calls / recoveries`；
  无数据时仅一行空态。不再与 session-cost/内置用量争 composer dock 文字宽度。
- **跟随系统 UI**：样式改用 DSH design tokens（无硬编码主色/字号），接入 DSH locale
  （zh/en），优先使用 `@deepseek-ai/dsh-client-ui-primitives/client` 的 Tooltip/图标，
  缺失时回退原生 `title` 与内联 SVG；切换 `sessionId` 清空旧数据、打开浮层时刷新、
  15s 轮询、Esc/点击外部关闭。
- **浮层不被裁切**：Tooltip 使用 `side: top` + `portal`；通过 `react-dom.createPortal` 把浮层挂到
  body，用视口 fixed 坐标定位（空间不足时自动翻到下方），并监听 resize/scroll 重算。
- 主机端点、owner 校验、统计服务与数据口径不变；浏览器半边测试改为验证
  `input.right` 注册、locale 字典、无文字图标、浮层数据与空态；151 项测试通过。
- 版本升至 **1.5.0**。

## 1.4.0（2026-12-15）

- **用户可见节省徽标**：新增浏览器半边 `client.js` + `package.json` `dsh.client`（`platform: web`，inject
  `@deepseek-ai/dsh-client-ui-conversation`）与 `exports["./client"]`。注册
  `conversation.composer.dock`（id `tool-token-optimizer`，order 12）只读小徽标，显示当前会话
  `savedChars / savedTokens`，title 显示 optimized/calls/recoveries；无会话数据或未优化返回 `null`。
  Host 新增只读端点 `GET /dsh-tool-token-optimizer/stats?sessionId=...`（通过
  `webServer.register` 精确路由，卸载注销；由 `ctx.inject(['webServer'])` 可选挂载），并新增
  Cordis 注入 + webServer 服务桩路由探针与客户端 ModuleLoader/React 桩测试。
- **端点授权修正**：统计端点只允许已认证 owner peer（`peer.principal.kind === 'owner'`，
  含已配对远程浏览器），其它
  peer 返回 403 `owner-required`；不再使用在普通 HTTP handler 中恒为 true 的
  `remoteAccess.allows` 检查。补非 owner 403 测试。
- **修复真实 Cordis 下路由不挂载**：删除未声明注入时的 `ctx.get('webServer')` 直读分支，
  统一通过 `ctx.inject(['webServer'])` 作用域注册；补“根 ctx 直读会抛错”的 mock 防回归
  测试。per-session `calls` 改计入未优化结果（徽标 optimized/calls 不再虚高）；更新文档中
  “本机 owner”为“已认证 owner（含已配对远程浏览器）”。
- **统计口径修正**：`recoveries` 仅统计本插件自有 `[…] omitted …; middle: <path>` 落盘恢复，
  DSH 原生 `[output truncated; full output: ...]` 不再误计；`sessions` 统计加 LRU 上限 200 且
  按处理结果计数（未优化调用也计入 calls，260 会话长期测试不增长）；`format()` 不依赖 `this`；导出
  `provide = ['toolTokenOptimizerStats']`。
- **合成语料扩充与诚实基准**：语料扩为 6 会话 / **1055 条**，新增 offset read、
  `(Showing lines A-B of T…)` footer、超预算 grep 分组（pin 文件分组头）、超预算富内容邻居。
  新基准：626 条裁剪，字符 2,010,498 → 755,715（**62.4%**），估算 token 507,764 → 193,971
  （**61.8%**）；恢复路径 638/638；read footer/编号信封 190/190；不变量全 0。
  README/CHANGELOG 明确声明：**合成语料仅验证形状/回归，不代表真实生产分布**；当前桌面
  profile 实际 `inlineChars=2000` / `toolBudgets.read=4000`，62.4% 来自 1200 合成样本不可外推；
  旧 25 会话/2596 条/68.5% 不可复现，仅历史参考。
- **测试缺口修复与统一**：`test/corpus.test.js` 的默认路径 byte-preserving 检查改为对全部未裁剪
  结果断言 `changed === false` 且 `deepEqual` 原文（覆盖约 391 条）；fidelity/invariants/cache/sections
  等测试预算统一为 1200 + `importantBudgetRatio: 0.4`；新增 `test/cordis-real.test.js` 自动解出并
  运行真实 Cordis 探针（当前 **18/18**），`node --test` 当前 **151 项通过 / 0 跳过**。
- **文档诚实**：`docs/AB-EXPERIMENT.md`、`docs/VERIFY-AFTER-RESTART.md`、`docs/V1.0.16.md` 加历史横幅，
  1600 → 当前 1200/实际 profile 说明，旧 68.5% 标不可复现；README §8 `cache-audit` 命令改需真实
  会话日志（fixture 不含 assistant usage 并注明），并更新 `docs/CORPUS-BENCHMARK.md`。
- 版本升至 **1.4.0**。

## 1.3.0（2026-12-15）

产品级可复现评测、真实统计服务与计数格式去自引用。

- **仓库内可复现语料**：新增 `tools/gen-corpus.mjs` 生成 6 个会话文件 / 1031 条
  **合成代表性语料** `test/fixtures/corpus/`（脱敏、无用户数据；覆盖 read 真实信封+
  编号正文+footer 前空行、grep、bash 编译/错误/堆栈/diff/JSON、web_fetch、
  plugin_manager/cordis_inspect 大 JSON、read_image 混合富内容、isError 失败结果）。
  `test/corpus.test.js`、`fidelity.test.js`、`cache.test.js`、`invariants.test.js`
  默认使用该 fixture，**全部执行不再 skip**（仍支持 `DSH_OPTIMIZER_CORPUS` 指向旧真实日志）。
- **可复现基准**：新增 `tools/bench-corpus.mjs`，输出字符/估算 token 省量、各工具分布、
  头尾/可疑行保留、read 信封/footer、恢复路径可读、不变量与性能；结果写入
  `docs/CORPUS-BENCHMARK.md`（1031 条，602 条裁剪，字符 1,930,695 → 729,999，省 62.2%；
  估算 token 487,450 → 187,169，省 61.6%；超预算/计数不自洽/变大/未改动改字节均为 0；
  恢复路径 602/602 可读；read footer 190/190、编号信封 190/190）。
- **真实 Cordis 统计服务**：插件通过 `ctx.provide('toolTokenOptimizerStats', service)`
  注册真实 Cordis 服务，随 fiber 卸载自动注销；提供 `snapshot()`（全局 +
  `sessions` 分会话 `calls/optimized/savedChars/savedTokens/elided/lossless/recoveries`）、
  `session(id)`、`listSessions()`、`format()`；释放日志含 chars/tokens/recoveries。
  真实 Cordis 探针覆盖装配、会话统计读取与卸载后服务消失（14/14 通过）。
- **计数格式去自引用**：说明行 `chars` 使用与 `of N` 同宽的固定宽度前导零（如
  `omitted 0999 chars`），移除“补尾随空格凑计数”方案；`finish`/单行/整块说明统一
  使用 `renderConsistentNotice`，位数边界（99/100、999/1000）无尾随空格且严格自洽。
  `findRecoveryPath` 严格行首锚定 `^\[…\] omitted …; middle: …$`，拒绝伪说明行。
- **测量脚本与文档统一**：`tools/replay.mjs`/`replay-surface.mjs`/`bench.mjs`/`bench2.mjs`/
  `cache-audit.mjs` 默认统一为 `inlineChars 1200` + `importantBudgetRatio 0.4`（`sweep2`
  扫描含 1200 档）；README §8 命令改用 `test/fixtures/corpus` 与 `--inline 1200`；
  旧 README 25 会话/2596 条/68.5% 数据与 `docs/MEASUREMENTS.md` 标为不可复现历史，
  `docs/MEASUREMENTS.md` 顶部声明旧 agents/双注册/86 项结论已废弃。
- 版本升至 **1.3.0**；新增 `test/v13.test.js` 覆盖固定宽度计数、统计服务/分会话、
  合成语料加载与默认策略不变量。

## 1.2.0（2026-12-15）

重大行为修正：默认真实保真、多块硬上界、spill 安全与生命周期收敛。

### 默认行为与配置

- **默认不再改写原文字节**：`lib/text.js` 的换行/行尾空白/空行/重复行规范化改为
  显式配置项 `losslessNormalize`（默认 `false`）。默认路径下未超预算的结果逐字节
  保留原文（含 CRLF、裸 `\r`、行尾空白），只有明确标注的截断/省略说明会改变输出；
  有界保留仍是主省量路径。
- 新增 `losslessNormalize: false` 配置；`recovery` 增加 enum 校验，只接受
  `hint | spill`；未知键/越界值继续拒绝。
- 版本升到 `1.2.0`，新增 `engines.dsh: ">=0.3.0-rc.2 <0.4.0"`，打包清单补
  `CHANGELOG.md` 与 `LICENSE`。

### 多文本块与硬上界

- 修复多文本块裁剪：每块预算不足或单行 `retainMiddle` 原样返回时不再留下超预算
  原文；所有文本块长度之和严格不超过 `inlineChars` 硬上界。
- 修复说明行被 `slice` 到预算导致取回路径截断的问题：说明行永不截断；只有完整
  路径能放进预算时才写盘，放不下就不写盘并退回可用的 hint。
- 块数过多/单块预算装不下最小说明时，合并文本块后按总预算裁剪，富内容块原样
  保留；有 `pathFor` 预检能力的存储会延迟落盘，避免合并不成时留下无主文件。
- 新增 1–100 块、多档预算、单行超长、空块、富内容块邻居等不变量测试。

### spill 存储安全

- 落盘固定到 `<recoveryDir>/spill/` 独立子目录；目录 0700、文件 0600、原子写
  （临时文件 + rename），拒绝跟随符号链接与非普通文件。
- 目录内写归属 sentinel（`.dsh-tto-spill`）；sentinel 缺失/被篡改或目录非空却
  无 sentinel 时拒绝接管，sweep 不删除任何文件。
- 清理只管理 16 位十六进制 `.txt` 普通文件；`maxBytes === 0` 时直接拒绝写入，
  不再写后删仍返回路径；落实 `SWEEP_INTERVAL_MS`（首写 + 5 分钟间隔清理）与总量
  上限的最旧优先淘汰。

### 生命周期

- 移除每个 agent 的 `agentCtx.inject(['tools'], …)` 与注册；只保留根作用域注册。
  DSH 0.3.0-rc.2 的 scope 过滤器放行无标签根上下文
  （`dsh-scope/src/index.ts` 的 `scopeTarget`：`tag === undefined` 时返回 `true`），
  根注册足以接收 agent 作用域派发的 `tools/post-execute`，插件重载/禁用后由 root
  ctx 统一 dispose，不再残留旧 handler。`inject` 改为空数组。
- 清理 `policy.js` 中对旧 `dsh-exec-optimizer` 输出格式的 `foreignElided` 特判。

### 行号、计数与代理对

- 行数/行号区间统一从最终未完整可见的原文行集合推导：被截断的末行、被裁单元
  里的部分行、空行/末尾空行、grep 分组间空行都计入正确行号；`chars + 成品长度
  == of N` 在最终文本上成立。
- read 的文件行号区间只使用真实文件行号；省略行不全是编号行时不伪造绝对行号区间。
- 可疑行预算不足时按优先级先放弃警告、尽量保底错误行；摘要截断与 clip 三函数都
  在代理对边界落刀，输出不产生孤立代理项。

### 测试

- 新增 `test/v12.test.js`：多块恢复路径与硬上界属性测试、默认字节保真、配置
  enum、spill sentinel/权限/命名过滤/TTL/符号链接/异常、只根注册/生命周期、行号
  与空行计数、read 文件行号区间、代理对、错误行保底与幂等。
- 更新插件/缓存/schema/语料测试以匹配“只根注册 + 默认不改写原文”；真实语料测试
  在缺少 `.corpus` 时继续按原规则跳过。
- 第二轮评审修复（仍为 1.2.0）：补齐 `sections.js` 两处尾部 `tailChars` 记账
  （长首行+长末行不再退化整块说明）；`retain.js` 改为显式跟踪实际采用路径
  （支持含空格 `recoveryDir`，不会再误删刚写文件），`findRecoveryPath` 兼容空格
  路径与整块说明计数按最终长度收敛；真实 read 信封（footer 前空行）恢复
  `file lines` 区间且行数同源；`policy.js` 增加 changed ⇒ 最终 ≤ budget 硬闸门
  （含 losslessNormalize 极小预算）；修正 `replay-core.js` 默认预算 1200/480 与
  单变换归因；spill 清理过期 `.tmp-*`/`.sentinel-*`、store `dispose` 释放活跃集合、
  已存在目录不再 chmod；index 日志改为 safeLog 吞错；更新 README/MEASUREMENTS
  标记与统计说明；新增 `test/v12-review.test.js`。
- 第三轮评审修复（仍为 1.2.0）：`retain.js` 新增 `renderConsistentNotice` 统一处理
  `omitted chars` 位数切换（99/100、999/1000）的固定点振荡（环检测 + 尾随空格补齐），
  多行 `finish`、单行 `retainSingleLine` 与整块 `fitBlockNotice` 共用，不再因计数边界
  回退整块说明；`findRecoveryPath` 的 `middle:` 只接受带 `[…] omitted` 的说明行，
  避免普通代码/日志误匹配，并覆盖 Output capped footer 不伪造路径；`importantBudgetRatio`
  改为直接按 `maxChars × ratio` 生效（移除 0.3 硬帽与 400 下限）；`pickSections` 低预算
  为头部保留最小份额避免首行饥饿（文档同步）；replay CLI 默认 `--inline 1200`、
  `applyPolicy` 用比例同步 important 预算；README/MEASUREMENTS 更新历史声明、默认
  recovery 表述、硬上界与低预算/minTailChars 说明、stats 仅 mock 限制；清理
  `hasElisionMark`/`priceText`/`visibleIndexes` 等死代码；新增 `test/v12-boundary.test.js`。
