/**
 * 会话树统计聚合：根会话 + 全部子代理后代。
 *
 * TTO 的原始计数按 agent/session id 分开保存；浏览器只看当前主会话时，会漏掉
 * 子代理分支为同一项任务贡献的省量。本模块把根会话与 `subagents.listDescendants`
 * 返回的每个后代会话相加，作为“整个会话”的总数据。
 *
 * 只依赖公开的 statsService 读取接口与可选的 `subagents` 服务；子代理服务缺失或
 * 个别分支不可读时降级为主会话数据，并在 subagents 上标记 degraded，供 UI 提示。
 * 不保存、不返回任何会话正文。
 *
 * @module dsh-tool-token-optimizer/session-tree
 */

const STAT_FIELDS = [
  'calls',
  'optimized',
  'tokensBefore',
  'tokensAfter',
  'savedChars',
  'savedTokens',
  'elided',
  'lossless',
  'recoveries',
];

/** 非负整数归一化。 */
function count(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : 0;
}

/** 新建一份零值统计。 */
export function emptyStats() {
  const total = {};
  for (const field of STAT_FIELDS) total[field] = 0;
  return total;
}

/** 把 statsService.session() 的返回值归一成固定字段；无效值返回 null。 */
function normalizeSession(value) {
  if (value === null || value === undefined || typeof value !== 'object') return null;
  const out = emptyStats();
  for (const field of STAT_FIELDS) out[field] = count(value[field]);
  return out;
}

/** 把一份会话统计累加到合计。 */
function addInto(total, stats) {
  for (const field of STAT_FIELDS) total[field] += stats[field];
}

/** 读一个可选 Cordis 服务；服务缺失/读取抛错都返回 undefined。 */
function serviceOf(ctx, name) {
  try {
    if (typeof ctx?.get === 'function') return ctx.get(name);
    return ctx?.[name];
  } catch {
    return undefined;
  }
}

/**
 * 聚合根会话与全部后代子代理的统计。
 *
 * `subagents.count` 是**有统计记录的后代会话数**（真正进入 total 的分支）；
 * `subagents.listed` 是 listDescendants 返回的有效子会话条目数（不含 diagnostic，且已去重）；
 * 降级时 error 给出原因。
 *
 * @param {object} ctx - Cordis Host 上下文（用于可选读取 subagents 服务）。
 * @param {object} statsService - TTO 统计服务（session/snapshot/listSessions）。
 * @param {string} rootSessionId - 根会话 id（浏览器传入的 sessionId）。
 * @returns {Promise<{root: object|null, total: object, subagents: object}>} 聚合结果。
 */
export async function aggregateSessionStats(ctx, statsService, rootSessionId) {
  const root = normalizeSession(statsService?.session?.(rootSessionId));
  const total = emptyStats();
  if (root !== null) addInto(total, root);

  const subagents = {
    count: 0,
    listed: 0,
    diagnostics: 0,
    degraded: false,
  };
  const listing = serviceOf(ctx, 'subagents');
  if (typeof listing?.listDescendants !== 'function') {
    return {
      root,
      total,
      subagents: { ...subagents, degraded: true, error: 'subagents service unavailable' },
    };
  }

  let entries;
  try {
    entries = await listing.listDescendants(rootSessionId);
  } catch (error) {
    return {
      root,
      total,
      subagents: {
        ...subagents,
        degraded: true,
        error: error instanceof Error ? error.message : String(error),
      },
    };
  }

  if (!Array.isArray(entries)) {
    return {
      root,
      total,
      subagents: { ...subagents, degraded: true, error: 'invalid subagent listing' },
    };
  }

  const seen = new Set([rootSessionId]);
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    if (entry.kind === 'diagnostic') {
      subagents.diagnostics += 1;
      subagents.degraded = true;
      continue;
    }
    const id = typeof entry.id === 'string' ? entry.id : undefined;
    if (id === undefined || id === '' || seen.has(id)) continue;
    seen.add(id);
    subagents.listed += 1;
    const stats = normalizeSession(statsService?.session?.(id));
    if (stats === null) continue;
    addInto(total, stats);
    subagents.count += 1;
  }

  if (subagents.degraded && subagents.error === undefined) {
    subagents.error = 'some subagent sessions unavailable';
  }
  return { root, total, subagents };
}
