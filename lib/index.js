/**
 * dsh-tool-token-optimizer —— Host 半边。
 *
 * ## 这个插件只做一件事
 *
 * 在工具结果**落盘之前**把它改小：预算内逐字节保留原文，超预算时按预算保留
 * 「头 + 尾 + 全部报错行」，中段给一行精确说明与取回路径。
 *
 * ## 为什么必须在这一刻做（而不是事后清理历史）
 *
 * DSH 的请求前缀完全依赖 provider 侧的前缀复用：`cacheReadTokens` 通常占总输入的
 * 七八成，且按缓存命中价计费。任何对**已经发出去过**的消息的改写，都会让从改动点
 * 往后的整段前缀作废——省下的那点 token 会以数十倍的重新计价还回去。所以：
 *
 * - 本插件只挂在 `tools/post-execute`，改的是尚未进入请求的那一条结果；
 * - 绝不触碰历史消息、绝不按轮次增删工具表、绝不改系统提示的静态部分；
 * - 不做跨结果的“引用前文”式压缩（前置结果被压缩或折叠后引用会失效）。
 *
 * ## 生命周期：只在根作用域注册一次
 *
 * `tools/post-execute` 由 `ToolRuntime` 用 agent 作用域派发
 * （`scopeTarget(this, exec.agent)`），但 DSH 0.3.0-rc.2 的 scope 过滤器会放行
 * **无标签（untagged）**的根上下文（`dsh-scope/src/index.ts` 的 `scopeTarget`：
 * `const tag = scopeOf(ctx); if (tag === undefined) return true`）。本插件挂在根上、
 * 未打作用域标签，因此根注册就能收到所有 agent 作用域的事件。
 *
 * 早期版本为了绕开“agent 作用域完全隔离”的旧假设，对每个 agent 再
 * `agentCtx.inject(['tools'], …)` 注册一份；那会在插件重载/禁用后把旧 handler
 * 留在 agent 上。现在只保留根注册：监听器归属插件 root ctx，插件卸载/重载时由
 * Cordis 随 ctx 一起 dispose；不再监听 `agent/created`，也不碰 `agent.ctx`。
 *
 * ## 质量边界
 *
 * - `isError` 的结果一个字都不动；
 * - 富内容（图片/文件块）不参与裁剪，也不会被删除；
 * - 结果永远不会变大（净收益闸门）；
 * - 中段被省略时，说明里给出**这次调用参数里已经存在**的取回动作；
 * - 默认不启用 `text.js` 的改写型规范化，未超预算的文本逐字节保留原文；
 * - 原文自带的可恢复路径（DSH 的 `[output truncated; full output: …]` /
 *   `Full formatted result stored at: …`）原样保留；
 * - 装配阶段永不抛错：失败只记一条 warn，宿主继续工作。
 *
 * @module dsh-tool-token-optimizer
 */

import { optimizeResult } from './policy.js';
import { aggregateSessionStats } from './session-tree.js';
import { createRecoveryStore } from './spill.js';
import { array, boolean, number, object, record, string } from './schema.js';
import { count, dshHome, loadStatsFile, profileTag, saveStatsFile } from './stats-store.js';
import { join } from 'node:path';

/** 日志调用绝不能影响工具调用：logger 自身抛错也在这里吞掉。 */
function safeLog(ctx, level, message) {
  try {
    const logger = ctx?.logger;
    const fn = logger?.[level];
    if (typeof fn === 'function') fn.call(logger, message);
  } catch {
    // 日志不可用时静默。
  }
}

/** 统计 endpoint 路径：客户端同源 fetch（只读 JSON）。 */
export const STATS_ENDPOINT = '/dsh-tool-token-optimizer/stats';

/** 写 JSON 响应（与 DSH webServer 的 Node http handler 兼容）。 */
function sendJson(res, status, body, headOnly = false) {
  const payload = JSON.stringify(body);
  if (res === null || res === undefined) return;
  try {
    res.statusCode = status;
  } catch {
    // 忽略只读响应桩。
  }
  if (typeof res.setHeader === 'function') {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('content-length', String(Buffer.byteLength(payload)));
  }
  if (typeof res.end === 'function') res.end(headOnly ? undefined : payload);
}

/**
 * 创建只读统计 endpoint handler（GET/HEAD）。
 *
 * @param statsService - 统计服务（session(id) / snapshot()）。
 * @returns Node HTTP handler。
 */
function createStatsHandler(ctx, statsService) {
  return async (req, res, peer) => {
    // webServer 默认要求已认证连接，但开启远程访问时非 owner peer 也能到达；
    // 统计含会话 id 与用量，只允许已认证 owner peer（含已配对远程浏览器）读取。
    // 不要用 remoteAccess.allows：
    // 它依赖 Remote 调用上下文，在普通 HTTP handler 中会恒为 true。
    if (peer?.principal?.kind !== 'owner') {
      sendJson(res, 403, { error: 'owner-required' });
      return;
    }
    const method = typeof req?.method === 'string' ? req.method.toUpperCase() : 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { error: 'method-not-allowed' });
      return;
    }
    let url;
    try {
      url = new URL(req?.url ?? '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { error: 'invalid-url' });
      return;
    }
    const sessionId = url.searchParams.get('sessionId');
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      sendJson(res, 400, { error: 'missing-session-id' });
      return;
    }
    // 统计口径是“整个会话”：根会话 + 全部后代会话（子代理）。
    // 根会话暂无数据时 total 仍可能包含子代理，不能提前返回 null。
    const aggregate = await aggregateSessionStats(ctx, statsService, sessionId);
    const session = aggregate.root;
    sendJson(res, 200, {
      sessionId,
      ...(session ?? {}),
      session,
      total: aggregate.total,
      subagents: aggregate.subagents,
    }, method === 'HEAD');
  };
}

/**
 * 通过可选 `webServer` 服务注册统计端点（失败不影响插件主功能）。
 *
 * @param ctx - Cordis 根上下文。
 * @param statsService - 统计服务。
 */
function registerStatsEndpoint(ctx, statsService) {
  const route = {
    kind: 'exact',
    path: STATS_ENDPOINT,
    handler: createStatsHandler(ctx, statsService),
  };
  const mount = (scope) => {
    const server = scope?.webServer ?? (typeof scope?.get === 'function' ? scope.get('webServer') : undefined);
    if (server === undefined || server === null || typeof server.register !== 'function') return;
    try {
      if (typeof scope.effect === 'function') {
        scope.effect(() => server.register(route), 'tool-token-optimizer: stats endpoint');
      } else {
        server.register(route);
      }
    } catch {
      // webServer 不可用/路由冲突不影响主功能。
    }
  };
  // 必须通过 inject 获取 webServer 作用域；未 inject 时直接读 ctx.webServer 在真实
  // Cordis 中会抛 `cannot get property "webServer" without inject`（服务已就绪时甚至
  // 会发生在装配期），导致路由不挂载/徽标无数据。mock 上下文没有 inject 时才直读。
  if (typeof ctx?.inject === 'function') {
    try {
      ctx.inject(['webServer'], mount);
    } catch {
      // webServer 不可用/路由冲突不影响主功能。
    }
    return;
  }
  if (ctx?.webServer !== undefined) mount(ctx);
}

/** Cordis 插件名。 */
export const name = 'tool-token-optimizer';

/** 入口依赖：只在根上下文监听 `tools/post-execute`，不依赖额外服务。 */
export const inject = [];

/** Cordis 静态可识别的服务声明：本插件通过 ctx.provide 暴露统计服务。 */
export const provide = ['toolTokenOptimizerStats'];

/**
 * 运行时配置。
 *
 * 用包内自带的 Standard Schema 实现（`./schema.js`）而不是 `zod`：profile 侧插件解析
 * 不到 `zod`（本机已核实，官方 `dsh-session-cost` 也因此自带 schema）。好处是配置校验
 * 的代码路径与单元测试完全一致，且装配失败时会给出确切的字段与原因。
 *
 * 默认值来自真实语料回放（`tools/sweep2.mjs` + v1.0.15 的 `tools/bench2.mjs`）：
 * `inlineChars: 1200` 在 12,861 条真实结果上省掉 19.8% 的工具结果字符（`tools/bench2.mjs`
 * 的实测口径）；配合预算填充，被裁剪结果的中位成品长度从 589 字符升到 1,090 字符——
 * 省得更多、留得也更多。
 */
export const Config = object({
  /**
   * 总开关。`false` 时插件整体不生效（连监听器都不装），用于 A/B 对照或临时停用。
   * 这是**唯一**会让结果与优化前逐字节一致的方式，因此也用于“行为等价”对照实验。
   */
  enabled: boolean({ default: true }),
  /** 单条结果的文本内联预算（字符）。 */
  inlineChars: number({ default: 1200, integer: true, min: 0 }),
  /** 触发倍数：超过 `inlineChars × triggerRatio` 才裁剪。 */
  triggerRatio: number({ default: 1, min: 1 }),
  /** 裁剪时保留的头部占比。 */
  headRatio: number({ default: 0.55, min: 0, max: 1 }),
  /** 裁剪时保留的尾部占比（结论、报错、退出状态通常在尾部）。 */
  tailRatio: number({ default: 0.35, min: 0, max: 1 }),
  /** 尾部最少保留字符数，保证 DSH 自己的可恢复路径不会被切掉。 */
  minTailChars: number({ default: 300, integer: true, min: 0 }),
  /** 可疑行（错误/失败/警告/堆栈）预算占当前内联预算的比例（maxChars × ratio）。 */
  importantBudgetRatio: number({ default: 0.4, min: 0, max: 1 }),
  /** 工具级预算覆盖（字符）。未列出的工具用 `inlineChars`。 */
  toolBudgets: record(number({ integer: true, min: 0 }), { default: {} }),
  /** 完全跳过的工具（连可选规范化与预算裁剪都不做）。 */
  skipTools: array(string(), { default: [] }),
  /** 可选改写型规范化（CRLF/行尾空白/空行/重复行）；默认关闭，保证原文逐字节不变。 */
  losslessNormalize: boolean({ default: false }),
  /** 是否把省量写进 Host 日志。 */
  logSavings: boolean({ default: false }),
  /** 是否把会话统计写到 `<DSH_HOME>/tto/stats-<profile>.json`，重启后继续显示。 */
  persistStats: boolean({ default: false }),
  /** 可恢复性：`spill` = 把中段落盘并在说明行里给出路径；`hint` = 只给"重跑"提示。 */
  recovery: string({ default: 'hint', values: ['hint', 'spill'] }),
  /** 落盘目录；留空用 `~/.dsh/tto`。 */
  recoveryDir: string({ default: '' }),
  /** 落盘保留时长（小时），超时自动清理。 */
  recoveryTtlHours: number({ default: 168, min: 0 }),
  /** 落盘总量上限（MB），超限按最旧优先清理。 */
  recoveryMaxMB: number({ default: 200, integer: true, min: 0 }),
});

/**
 * 把任意来源的数值收敛成可用值。
 *
 * 配置理论上已经过 {@link Config} 校验，但插件不能把正确性押在“校验一定跑过”上：
 * 宿主版本差异、手工改写配置、字段被替换都可能让非法值抵达这里。非法值一律回落到
 * 默认值，因为一个 NaN 预算会让整条策略静默失效（比较永远为 false）。
 *
 * @param value - 候选值。
 * @param fallback - 默认值。
 * @param options - `{ integer, min, max }` 约束。
 * @returns 可用的数值。
 */
function numeric(value, fallback, options = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (options.integer === true && !Number.isInteger(value)) return fallback;
  if (options.min !== undefined && value < options.min) return fallback;
  if (options.max !== undefined && value > options.max) return fallback;
  return value;
}

/** 配置兜底：即使未经校验（或字段被写坏）也得到确定行为。 */
function resolveConfig(input) {
  const config = input ?? {};
  const budgets = config.toolBudgets;
  const toolBudgets = {};
  if (budgets !== null && typeof budgets === 'object' && !Array.isArray(budgets)) {
    for (const [tool, value] of Object.entries(budgets)) {
      const resolved = numeric(value, Number.NaN, { integer: true, min: 0 });
      if (Number.isFinite(resolved)) toolBudgets[tool] = resolved;
    }
  }
  return {
    enabled: config.enabled !== false,
    inlineChars: numeric(config.inlineChars, 1200, { integer: true, min: 0 }),
    triggerRatio: numeric(config.triggerRatio, 1, { min: 1 }),
    headRatio: numeric(config.headRatio, 0.55, { min: 0, max: 1 }),
    tailRatio: numeric(config.tailRatio, 0.35, { min: 0, max: 1 }),
    minTailChars: numeric(config.minTailChars, 300, { integer: true, min: 0 }),
    importantBudgetRatio: numeric(config.importantBudgetRatio, 0.4, { min: 0, max: 1 }),
    toolBudgets,
    skipTools: new Set(
      Array.isArray(config.skipTools) ? config.skipTools.filter((tool) => typeof tool === 'string') : [],
    ),
    losslessNormalize: config.losslessNormalize === true,
    logSavings: config.logSavings === true,
    persistStats: config.persistStats === true,
    recovery: config.recovery === 'spill' ? 'spill' : 'hint',
    recoveryDir: typeof config.recoveryDir === 'string' ? config.recoveryDir : '',
    recoveryTtlHours: numeric(config.recoveryTtlHours, 168, { min: 0 }),
    recoveryMaxMB: numeric(config.recoveryMaxMB, 200, { integer: true, min: 0 }),
  };
}

/**
 * 创建共享处理器与统计。
 *
 * 处理器是**幂等**的：同一条结果（按结果对象身份记账）只会被压缩一次，
 * 避免同一结果对象被重复派发时二次压缩。
 *
 * @param ctx - Cordis 上下文（仅用于日志）。
 * @param cfg - 解析后的配置。
 * @returns `{ handler, stats }`。
 */
function createHandler(ctx, cfg) {
  let profileContext;
  try {
    profileContext = typeof ctx?.get === 'function' ? ctx.get('profileContext') : undefined;
  } catch {
    profileContext = undefined;
  }
  const statsFile = cfg.persistStats === true
    ? join(dshHome(process.env, profileContext), 'tto', `stats-${profileTag(process.env, profileContext)}.json`)
    : '';
  const stats = {
    calls: 0,
    optimized: 0,
    tokensBefore: 0,
    tokensAfter: 0,
    savedChars: 0,
    elided: 0,
    lossless: 0,
    recoveries: 0,
  };
  const MAX_SESSION_STATS = 200;
  const sessions = new Map();
  const sessionOf = (exec) => {
    const candidates = [
      exec?.sessionId,
      exec?.agent?.id,
      exec?.agent?.session?.id,
      exec?.agent?.sessionId,
    ];
    let id = 'default';
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate !== '') {
        id = candidate;
        break;
      }
    }
    let entry = sessions.get(id);
    if (entry === undefined) {
      if (sessions.size >= MAX_SESSION_STATS) {
        sessions.delete(sessions.keys().next().value);
      }
      entry = {
        calls: 0,
        optimized: 0,
        tokensBefore: 0,
        tokensAfter: 0,
        savedChars: 0,
        elided: 0,
        lossless: 0,
        recoveries: 0,
      };
      sessions.set(id, entry);
    } else {
      // LRU：最近活跃会话移到末尾，满额时淘汰最久未活跃项。
      sessions.delete(id);
      sessions.set(id, entry);
    }
    return entry;
  };
  const textCharsOf = (content) => (Array.isArray(content) ? content : [])
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .reduce((sum, block) => sum + block.text.length, 0);
  // 只统计本插件自有的 `middle: <path>` 落盘恢复；DSH 原生 full output 提示不计入。
  const hasOwnRecoveryPath = (content) => (Array.isArray(content) ? content : [])
    .some(
      (block) =>
        block?.type === 'text' &&
        typeof block.text === 'string' &&
        block.text
          .split('\n')
          .some((line) => /^\[…\] omitted\b.*;\s*middle:\s*\S/.test(line)),
    );
  const handled = new WeakSet();
  const options = {
    inlineChars: cfg.inlineChars,
    triggerRatio: cfg.triggerRatio,
    headRatio: cfg.headRatio,
    tailRatio: cfg.tailRatio,
    minTailChars: cfg.minTailChars,
    importantBudgetRatio: cfg.importantBudgetRatio,
    toolBudgets: cfg.toolBudgets,
    minBlockChars: 400,
    losslessNormalize: cfg.losslessNormalize,
  };
  // 可恢复性存储：任何失败都只是让这条结果退回"重跑"提示。
  const recoveryStore = cfg.recovery === 'spill'
    ? createRecoveryStore({
      dir: cfg.recoveryDir,
      ttlHours: cfg.recoveryTtlHours,
      maxBytes: cfg.recoveryMaxMB * 1024 * 1024,
    })
    : null;
  if (recoveryStore !== null) {
    // 把路径预检（不写盘）与删除能力挂在回调函数上：retain.js 在写盘前用 pathFor
    // 判断“路径放不放得进预算”，放不下就根本不调用 record。
    const recordOmitted = (text, limits) => recoveryStore.record(text, limits);
    recordOmitted.pathFor = (text) => recoveryStore.pathFor(text);
    recordOmitted.remove = (path) => recoveryStore.remove(path);
    options.recordOmitted = recordOmitted;
    try {
      if (typeof ctx?.effect === 'function') {
        ctx.effect(() => () => recoveryStore.dispose?.(), 'tool-token-optimizer.recovery-store');
      }
    } catch {
      recoveryStore.dispose?.();
    }
  }

  /**
   * `prepend: true` 让本监听器位于 waterfall 最外层，并在 `next()` 之后决策：
   * 因此看到的是所有下游转换器（官方 spill-policy、fs-search 的溢出替换等）
   * 处理完之后的**最终内容**，不会与它们互相覆盖。
   */
  const handler = async (exec, result, next) => {
    const decision = await next();
    // 下游监听器可能返回空值（本插件无权假定协议一定被遵守）：此时**原样放行**，
    // 绝不因为自己而把工具调用变成失败。
    if (decision === null || typeof decision !== 'object') return decision;
    if (decision.kind !== 'accept') return decision;
    // 下游已经换成了结构化 value：那不是文本结果，无权改动。
    if (Object.hasOwn(decision, 'value')) return decision;
    if (result === null || typeof result !== 'object') return decision;
    if (handled.has(result)) return decision;

    const tool = exec?.name ?? 'unknown';
    if (cfg.skipTools.has(tool)) return decision;
    const content = decision.content ?? result.content;
    if (!Array.isArray(content) || content.length === 0) return decision;

    stats.calls += 1;
    const session = sessionOf(exec);
    session.calls += 1;
    let optimized;
    try {
      optimized = optimizeResult({ tool, content, isError: result.isError === true }, options);
    } catch (error) {
      // 任何意外都不能影响工具调用本身：原样放行，并把原因写进日志。
      safeLog(ctx, 'warn', `tool-token-optimizer: skipped ${tool}: ${error?.message ?? error}`);
      return decision;
    }
    if (!optimized.changed) return decision;

    // 成功改写过才记账：这样万一同一个结果对象被派发两次，第二次会原样放行，
    // 而不是在已压缩的文本上再压一次。记账放在 try 之后，一次瞬时异常不会
    // 让这条结果**永久**失去优化机会。
    handled.add(result);
    stats.optimized += 1;
    stats.tokensBefore += optimized.before;
    stats.tokensAfter += optimized.after;
    const savedChars = Math.max(0, textCharsOf(content) - textCharsOf(optimized.content));
    stats.savedChars += savedChars;
    const recovered = hasOwnRecoveryPath(optimized.content);
    if (recovered) stats.recoveries += 1;
    if (optimized.steps.includes('retain-middle')) stats.elided += 1;
    else stats.lossless += 1;
    session.optimized += 1;
    session.tokensBefore += optimized.before;
    session.tokensAfter += optimized.after;
    session.savedChars += savedChars;
    if (recovered) session.recoveries += 1;
    if (optimized.steps.includes('retain-middle')) session.elided += 1;
    else session.lossless += 1;
    if (cfg.logSavings) {
      safeLog(
        ctx,
        'info',
        `tool-token-optimizer: ${tool} ${optimized.before} -> ${optimized.after} tok ` +
          `(-${optimized.savedTokens}, ${optimized.steps.join('+')})`,
      );
    }
    return { ...decision, content: optimized.content };
  };
  /** 全局 + 分会话累计统计（实时快照）。 */
  const snapshot = () => {
      const sessionsSnapshot = {};
      for (const [id, entry] of sessions) {
        sessionsSnapshot[id] = {
          ...entry,
          savedTokens: entry.tokensBefore - entry.tokensAfter,
        };
      }
      return {
        ...stats,
        savedTokens: stats.tokensBefore - stats.tokensAfter,
        sessions: sessionsSnapshot,
      };
  };
  const format = () => {
    const snap = snapshot();
    const lines = [
      `tool-token-optimizer: optimized ${snap.optimized}/${snap.calls} results, ` +
        `saved ${snap.savedChars} chars / ~${snap.savedTokens} tok, recoveries ${snap.recoveries}`,
    ];
    for (const [id, entry] of Object.entries(snap.sessions)) {
      lines.push(
        `  ${id}: optimized ${entry.optimized}/${entry.calls}, ` +
          `saved ${entry.savedChars} chars / ~${entry.savedTokens} tok, recoveries ${entry.recoveries}`,
      );
    }
    return lines.join('\n');
  };
  const statsService = {
    snapshot,
    /** 单个会话的统计；不存在返回 null。 */
    session(id) {
      const entry = sessions.get(id);
      if (entry === undefined) return null;
      return { ...entry, savedTokens: entry.tokensBefore - entry.tokensAfter };
    },
    /** 已知会话 id 列表。 */
    listSessions() {
      return [...sessions.keys()];
    },
    format,
  };
  let lastPersistedPayload = '';
  if (statsFile !== '') {
    const stored = loadStatsFile(statsFile);
    if (stored !== null && stored.version === 1) {
      if (stored.stats !== null && typeof stored.stats === 'object') {
        for (const key of Object.keys(stats)) stats[key] = count(stored.stats[key]);
      }
      if (Array.isArray(stored.sessions)) {
        for (const item of stored.sessions.slice(-MAX_SESSION_STATS)) {
          if (!Array.isArray(item) || typeof item[0] !== 'string' || item[0] === '') continue;
          if (item[1] === null || typeof item[1] !== 'object') continue;
          const entry = item[1];
          sessions.delete(item[0]);
          sessions.set(item[0], {
            calls: count(entry.calls),
            optimized: count(entry.optimized),
            tokensBefore: count(entry.tokensBefore),
            tokensAfter: count(entry.tokensAfter),
            savedChars: count(entry.savedChars),
            elided: count(entry.elided),
            lossless: count(entry.lossless),
            recoveries: count(entry.recoveries),
          });
        }
      }
      lastPersistedPayload = JSON.stringify({ stats, sessions: [...sessions] });
    } else if (stored !== null) {
      safeLog(ctx, 'warn', 'tool-token-optimizer: ignored stats file with unsupported version');
    }
  }
  /** 把有变化的统计原子写入 profile 状态文件（只存计数与会话 id）。 */
  const flushPersistence = () => {
    if (statsFile === '') return false;
    const payload = { stats, sessions: [...sessions] };
    const encoded = JSON.stringify(payload);
    if (encoded === lastPersistedPayload) return true;
    if (!saveStatsFile(statsFile, { version: 1, savedAt: Date.now(), ...payload })) return false;
    lastPersistedPayload = encoded;
    return true;
  };
  return { handler, stats, statsService, flushPersistence };
}

/**
 * 在一个作用域里注册监听器，并在该作用域释放时汇报累计省量。
 *
 * @param ctx - 注册所在的 Cordis 上下文（决定监听器归属与可见作用域）。
 * @param handler - 共享处理器。
 * @param stats - 共享统计。
 * @param label - 日志里标识注册位置。
 */
function registerScope(ctx, handler, stats, label) {
  ctx.on('tools/post-execute', handler, { prepend: true });
  ctx.effect(
    () => () => {
      if (stats.optimized === 0) return;
      safeLog(
        ctx,
        'info',
        `tool-token-optimizer: released (${label}); optimized ${stats.optimized}/${stats.calls} results, ` +
          `${stats.tokensBefore} -> ${stats.tokensAfter} tok (saved ${stats.tokensBefore - stats.tokensAfter}), ` +
          `saved ${stats.savedChars} chars, recoveries ${stats.recoveries}`,
      );
    },
    `tool-token-optimizer.report.${label}`,
  );
}

/**
 * 安装结果策略。
 *
 * **装配阶段永不抛错**：插件的全部价值是“顺手把结果改小”，它没有资格因为任何
 * 环境差异（context 形状、字段只读、logger 缺失……）让宿主的一个插件行变成
 * failed、更不该影响工具调用本身。
 *
 * @param ctx - Cordis 上下文。
 * @param config - 插件配置（可能未经校验）。
 */
export function apply(ctx, config) {
  try {
    install(ctx, config);
  } catch (error) {
    safeLog(ctx, 'warn', `tool-token-optimizer: install failed, plugin disabled: ${error?.stack ?? error}`);
  }
}

/**
 * 真正的安装过程。
 *
 * @param ctx - Cordis 上下文（根作用域）。
 * @param config - 插件配置（可能未经校验）。
 */
function install(ctx, config) {
  const cfg = resolveConfig(config);
  // 每次装配（含 configEditor/reload 触发的重装）都重新读取，因此改配置即可即时生效。
  if (!cfg.enabled) {
    safeLog(ctx, 'info', 'tool-token-optimizer: disabled by config (enabled: false)');
    return;
  }
  const { handler, stats, statsService, flushPersistence } = createHandler(ctx, cfg);

  // 只在根作用域注册一次：DSH 0.3.0-rc.2 的 scope 过滤器放行无标签根上下文，
  // agent 作用域派发的 `tools/post-execute` 同样会命中这里；不再向 agent.ctx 注入。
  registerScope(ctx, handler, stats, 'root');
  if (cfg.persistStats === true && typeof ctx?.effect === 'function') {
    ctx.effect(() => {
      const timer = setInterval(flushPersistence, 5000);
      if (typeof timer.unref === 'function') timer.unref();
      return () => {
        clearInterval(timer);
        flushPersistence();
      };
    }, 'tool-token-optimizer: stats persistence');
  }

  // 真实 Cordis 服务：ctx.provide 注册的服务随插件 fiber 卸载自动移除，宿主可从
  // 根 ctx 读取 `toolTokenOptimizerStats` / `ctx.get('toolTokenOptimizerStats')`。
  // 只有上下文没有 provide（mock/单元测试）时才退回普通属性。
  let provided = false;
  try {
    if (typeof ctx?.provide === 'function') {
      ctx.provide('toolTokenOptimizerStats', statsService);
      provided = true;
    }
  } catch {
    provided = false;
  }
  if (!provided) {
    try {
      ctx.toolTokenOptimizerStats = statsService;
    } catch {
      // 某些 context 形状拒绝写入自定义属性：统计不是必需品，忽略。
    }
  }
  registerStatsEndpoint(ctx, statsService);
}
