# 重启后如何确认插件真的生效

> **历史/当前说明**：本文早期步骤写于默认 `inlineChars: 1600` 时期；当前插件默认是 `inlineChars: 1200`，而当前桌面 profile 实际为 `inlineChars: 2000`、`toolBudgets.read=4000`（以 profile 配置为准）。旧 25 会话/2596 条/68.5% 数据不可复现，仅作历史参考。

插件在**结果落盘那一刻**压缩，所以证据就在工具结果本身。任选一条：

## 1. 一条大输出（最直接）

让我跑 `seq 1 3000`（或任何超过当前预算的命令；profile 为 2000 时需超过 2000 字符）。生效时你会看到：

```
1
2
…
[… ]  ← 说明行，形如：
[…] omitted 13894 chars / 2712 lines of 14995; re-run this command (optionally piped) to see any range
…
2998
2999
3000
```

**没生效**时输出是完整 3000 行、且没有这行说明。

## 2. 一条报错的大输出（验证“报错行必定保留”）

```bash
seq 1 3000 > /tmp/big.txt; cat /tmp/big.txt; echo "ERROR: something failed" >&2; exit 1
```

生效时中段被省略，但 `[stderr]` 段、`ERROR: something failed` 与 `[exit code: 1]`
都会在结果里（它们分别属于尾部与“可疑行”预算）。

## 3. 一次 `read`（验证结构完整）

让我读一个几千行的文件。生效时 `<path>/<type>file</type>/<content>` 信封、
开头若干行、结尾若干行与 `(Showing lines A-B of N. Use offset=…)` footer 都在，
中间有一段说明行。

## 3.5 输入栏右侧的工具结果优化图标（v1.7.0）

插件加载并重启应用后，输入栏右侧工具栏（与执行优化的闪电图标同排）会出现一个**纯图标入口**，
不再占用输入框下方 `conversation.composer.dock` 那一行文字。鼠标悬停只显示 DSH 风格短 Tooltip；
点击图标打开紧凑浮层，显示**整会话**（当前根会话 + 全部后代子代理）的节省字符、估算 token、
已优化条数与可恢复份数；有子代理贡献时显示「含 N 个子代理」，无数据时只显示一行空态。
浏览器 DevTools 可核对同源请求 `GET /dsh-tool-token-optimizer/stats?sessionId=<当前会话 id>` 返回 JSON；
若端点或服务不可用，入口仍显示但静默，不影响工具调用。
启用 `persistStats`（仓库模板与当前 desktop profile 为 true）时，统计会写到
`<DSH_HOME>/tto/stats-<profile>.json`（只含计数与会话 id，0600）；重启后浮层继续显示已累计值。
首次部署该版本前尚未落盘的历史不会自动回溯。

## 4. 从会话日志里核对（可量化；需要真实会话日志）

```bash
cd /Users/yangletian/Documents/deepseek-harness/default-workspace/dsh-tool-token-optimizer
node tools/extract-corpus.mjs .corpus/raw          # 重新解压（含重启后的新会话）
node tools/replay.mjs .corpus/raw --inline 1200    # 当前默认口径；真实日志由 extract-corpus 得到
```

`[…] omitted` 这个标记只由本插件产生；在 `tool/result` 事件里 `grep` 一下它的
出现次数，就等于“被压缩的结果条数”。
