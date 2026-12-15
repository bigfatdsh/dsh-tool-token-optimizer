/**
 * 有界保留：结果超预算时，保留「头 + 尾 + 全部可疑行」，中段换成**一行精确说明**。
 *
 * 关键不变量（v1.2.0 起由测试锁定）：
 * - 只要返回 changed，最终文本长度严格不超过 `maxChars`（多文本块则是所有文本块
 *   长度之和严格不超过 `maxChars`）；
 * - 说明行的 `chars + 成品长度 == of N`，行数、行号区间与最终未完整保留的行集合
 *   同源；read 的行号区间用文件行号，且不会拿绝对行号冒充；
 * - 只要把某段内容写盘（`recordOmitted` 返回路径），最终可见说明里一定包含这个
 *   完整路径；路径放不下时**不写盘**，退回 hint；
 * - 任何截断都只在代理对边界落刀。
 *
 * @module dsh-tool-token-optimizer/retain
 */

import { clipHead, clipTail, safeSlice } from './clip.js';
import { pickSections, sectionsOf } from './sections.js';
import { discardSpillPath } from './spill.js';

/** 省略说明的固定前缀（模型与测试都靠它识别）。 */
export const ELISION_PREFIX = '[…]';

/** 每个非文本块固定开销（与官方估计器一致）。 */
const DEFAULT_RECOVERY = 're-run this tool call to get the full text';

const STACK_FRAME = /^\s+at\s+\S+/;

const STATUS_PATTERNS = [
  /^\[(?:exit code|timed out|killed by signal|stopped|stderr|result truncated|output truncated|some output was dropped)[^\]]*\]/,
  /\[exit code:\s*-?\d+\]/,
  /\bexit code\b/i,
];

const ERROR_PATTERNS = [
  /\b(?:error|failed|failure|fatal|panic|exception|traceback)\b/i,
  /\w*(?:Error|Exception)\b/,
  /\bnpm ERR!/,
  /\b(?:ELIFECYCLE|MODULE_NOT_FOUND|ENOENT|EACCES|EPERM|EEXIST|EISDIR|ENOTDIR|ETIMEDOUT|ECONNREFUSED|ERR_[A-Z_]+)\b/,
  /^\s*at\s+\S+\s*\(/,
  /^\s*(?:FAIL|FAILED|not ok|panic:|fatal:)\b/,
  /^\s*[✗✘✖×]/,
  /^\s*Expected:.*(?:received|actual)/i,
  /^\s*(?:AssertionError|Assertion failed)\b/,
];

const WARN_PATTERNS = [/\b(?:warn|warning|deprecated)\b/i];

const IMPORTANT_HINT =
  /error|fail|fatal|panic|exception|traceback|warn|deprecat|exit code|stderr|assert|expected|ENOENT|EACCES|EPERM|EEXIST|EISDIR|ENOTDIR|ETIMEDOUT|ECONNREFUSED|MODULE_NOT_FOUND|ELIFECYCLE|ERR_|npm ERR|timed out|killed by signal|stopped|truncated|some output was dropped|not ok|FAIL|✗|✘|✖|×/i;

/**
 * 判断一行是否值得优先保留。
 *
 * @param line - 单行文本。
 * @returns 布尔。
 */
export function isImportantLine(line) {
  return importantPriority(line) > 0;
}

/**
 * 可疑行的优先级：3 = 状态行，2 = 错误/堆栈，1 = 警告，0 = 普通。
 *
 * @param line - 单行文本。
 * @returns 0..3。
 */
export function importantPriority(line) {
  if (typeof line !== 'string' || line === '') return 0;
  if (STACK_FRAME.test(line)) return 2;
  if (!IMPORTANT_HINT.test(line)) return 0;
  if (STATUS_PATTERNS.some((pattern) => pattern.test(line))) return 3;
  if (ERROR_PATTERNS.some((pattern) => pattern.test(line))) return 2;
  if (WARN_PATTERNS.some((pattern) => pattern.test(line))) return 1;
  return 0;
}

/**
 * 从别家插件写的说明里找出「全文在哪」。
 *
 * @param text - 结果文本。
 * @returns 路径或 null。
 */
export function findRecoveryPath(text) {
  if (typeof text !== 'string') return null;
  // 本插件自己的说明行：严格行首 `[…] omitted` 锚定，且 `middle: <path>` 在行尾；
  // 路径可含空格。普通代码/日志以及“前缀 + […] omitted”伪说明行都不匹配。
  let ownPath = null;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    const match = /^\[…\] omitted\b.*middle:[ \t]*(.+)$/.exec(line);
    if (match === null) continue;
    const value = match[1].trim();
    if (value !== '') ownPath = value;
  }
  if (ownPath !== null) return ownPath;
  // DSH 截断提示：路径直到 `]` 为止，允许空格。
  const truncated = /\[output truncated;\s*full output:\s*([^\]]+?)\s*\]/.exec(text);
  if (truncated !== null) {
    const value = truncated[1].trim().replace(/[.,;:]+$/, '').trim();
    if (value !== '') return value;
  }
  const stored = /Full (?:formatted|grep) result stored at:\s*([^\n]+)/.exec(text);
  if (stored !== null) {
    let value = stored[1].trim();
    value = value.replace(/\s+Use read\b[\s\S]*$/i, '');
    value = value.replace(/\s+read it with\b[\s\S]*$/i, '');
    value = value.replace(/[).,;:]+\s*$/, '').trim();
    if (value !== '') return value;
  }
  const spill = /\bFull text:\s*([^\n]+)/.exec(text);
  if (spill !== null) {
    let value = spill[1].trim();
    value = value.replace(/\s+[—–]\s+.*$/, '');
    value = value.replace(/\s+-\s+read\b[\s\S]*$/i, '');
    value = value.replace(/\s+read it with\b[\s\S]*$/i, '');
    value = value.replace(/[.,;:]+$/, '').trim();
    if (value !== '') return value;
  }
  return null;
}

function selectImportantLines(entries, budget, alreadyVisible) {
  const candidates = [];
  for (let index = 0; index < entries.length; index += 1) {
    const { line, absolute } = entries[index];
    const priority = importantPriority(line);
    if (priority === 0) continue;
    if (alreadyVisible !== undefined && alreadyVisible.has(line)) continue;
    candidates.push({ line, priority, index, absolute });
  }
  candidates.sort((left, right) => right.priority - left.priority || left.index - right.index);
  const kept = [];
  const dropped = [];
  let used = 0;
  for (const candidate of candidates) {
    const size = candidate.line.length + 1;
    if (used + size > budget) {
      dropped.push(candidate);
      continue;
    }
    used += size;
    kept.push(candidate);
  }
  kept.sort((left, right) => left.index - right.index);
  return { kept, dropped };
}

function importantDigest(dropped, limit) {
  if (dropped.length === 0 || limit < 24) return '';
  let out = '';
  let shown = 0;
  for (const item of dropped) {
    const room = limit - out.length - (shown === 0 ? 0 : 2) - 1;
    if (room < 16) break;
    const oneLine = item.line.trim().replace(/\s+/g, ' ');
    // 摘要截断同样不能切出孤立代理对。
    const clipped = oneLine.length > room ? `${safeSlice(oneLine, 0, room - 1)}…` : oneLine;
    out += `${shown === 0 ? '' : '; '}${clipped}`;
    shown += 1;
    if (shown >= 3) break;
  }
  if (shown === 0) return '';
  const remaining = dropped.length - shown;
  if (remaining > 0) {
    const tailText = ` (+${remaining} more)`;
    if (out.length + tailText.length <= limit) out += tailText;
  }
  return out;
}

/** 把连续行号压成 `a-b` 区间，最多展示两段。 */
function runText(numbers, label) {
  if (numbers.length === 0) return '';
  const runs = [];
  for (const number of numbers) {
    const last = runs[runs.length - 1];
    if (last !== undefined && number === last[1] + 1) last[1] = number;
    else runs.push([number, number]);
  }
  const shown = runs.slice(0, 2).map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`));
  const more = runs.length > 2 ? ` +${runs.length - 2} more` : '';
  return `${label} ${shown.join(', ')}${more}`;
}

/**
 * 生成省略说明行（**格式向后兼容**：前三个字段与 v1 完全一致）。
 *
 * @param options - `{ chars, lines, total, ranges, important, importantPresent, importantDropped, digest, recovery }`。
 * @returns 单行说明。
 */
export function elisionNotice(options) {
  // 渲染路径会给 chars 传固定宽度（与 of N 同宽的前导零），使说明长度不依赖自身数字位数。
  const charsText = Number.isInteger(options.charsWidth) && options.charsWidth > 0
    ? String(Math.max(0, options.chars)).padStart(options.charsWidth, '0')
    : String(options.chars);
  const parts = [`${ELISION_PREFIX} omitted ${charsText} chars / ${options.lines} lines of ${options.total}`];
  if (typeof options.ranges === 'string' && options.ranges !== '') parts.push(options.ranges);
  const present = options.importantPresent ?? options.important ?? 0;
  const kept = options.important ?? 0;
  if (present > 0) {
    parts.push(`${present} error line${present === 1 ? '' : 's'} inside`);
    if (kept > 0 && kept < present) parts.push(`${kept} kept`);
  }
  if (options.importantDropped > 0) {
    parts.push(`${options.importantDropped} only in full text`);
    if (typeof options.digest === 'string' && options.digest !== '') parts.push(`first: ${options.digest}`);
  }
  parts.push(options.recovery ?? DEFAULT_RECOVERY);
  return parts.join('; ');
}

/** 说明行的预留长度：经验上界，随后会被真实长度收敛掉。 */
function noticeReserve(maxChars = Number.POSITIVE_INFINITY) {
  // 说明行也是模型要付的 token：给它一个**固定份额**（约 20%，最多 240 字符），
  // 内容预算 = 总预算 − 这个份额。这样"说明写多长"永远不会挤掉内容，
  // 也不会出现"先按小份额算、装不下再回头砍内容"的两头不靠。
  const share = Math.floor(maxChars * 0.2);
  return Math.min(240, Math.max(72, share));
}

/** 单个保留单元的行集合（unit → 绝对行号 + 行文本）。 */
function linesOfUnit(unit) {
  const text = unit.text;
  const start = Number.isFinite(unit.line) ? unit.line : 1;
  const parts = text.split('\n');
  const out = new Array(parts.length);
  for (let index = 0; index < parts.length; index += 1) {
    out[index] = { no: start + index, text: parts[index] };
  }
  return out;
}

/** read 工具的行号前缀（`123: text`）。 */
function readLineNumber(text) {
  const match = /^(\d+):/.exec(text);
  return match === null ? null : Number(match[1]);
}

/**
 * 规划恢复方式：能否写盘、路径长度占位。
 *
 * 优先用回调上的 `.pathFor()` 做精确预检（`createRecoveryStore().record` 自带）；
 * 任意自定义回调没有预检能力时，只有预算足够大才尝试，占位按 128 字符估计。
 *
 * @param options - retain 选项。
 * @param maxChars - 当前预算。
 * @param hint - 退回时使用的取回提示。
 * @returns `{ spill, recovery, pathLength, hasPathFor }`。
 */
function planSpill(options, maxChars, hint) {
  const record = options.recordOmitted;
  if (typeof record !== 'function') {
    return { spill: false, recovery: hint, pathLength: 0, hasPathFor: false };
  }
  if (typeof record.pathFor === 'function') {
    let sample = null;
    try {
      sample = record.pathFor('probe');
    } catch {
      sample = null;
    }
    if (typeof sample !== 'string' || sample === '') {
      return { spill: false, recovery: hint, pathLength: 0, hasPathFor: false };
    }
    const pathLength = sample.length;
    return {
      spill: true,
      recovery: `middle: ${'x'.repeat(pathLength)}`,
      pathLength,
      hasPathFor: true,
    };
  }
  // 小预算下不拿“写盘后放不下路径”冒险；自定义回调无法预检路径长度。
  if (maxChars < 512) return { spill: false, recovery: hint, pathLength: 0, hasPathFor: false };
  const pathLength = 128;
  return { spill: true, recovery: `middle: ${'x'.repeat(pathLength)}`, pathLength, hasPathFor: false };
}

function recordSafe(record, text, pathLength) {
  try {
    return record(text, { maxPathChars: pathLength });
  } catch {
    return null;
  }
}

function dumpPath(record, path) {
  if (record !== null && typeof record.remove === 'function') {
    try {
      if (record.remove(path)) return;
    } catch {
      // 忽略。
    }
  }
  discardSpillPath(path);
}

/**
 * 保留头、尾与中段里的可疑行。
 *
 * @param text - 结果文本。
 * @param options - `{ maxChars, tool, headRatio, tailRatio, minTailChars, importantBudgetChars, recordOmitted, recovery, originalChars }`。
 * @returns `{ text, changed, omitted, omittedLines, importantKept, importantDropped, units }`。
 */
export function retainMiddle(text, options) {
  const maxChars = options.maxChars;
  const unchanged = {
    text,
    changed: false,
    omitted: 0,
    omittedLines: 0,
    importantKept: 0,
    importantDropped: 0,
  };
  if (typeof text !== 'string' || text.length <= maxChars) return unchanged;
  const originalChars = options.originalChars ?? text.length;
  if (!text.includes('\n')) return retainSingleLine(text, options, unchanged, originalChars);

  const hint = options.recovery ?? DEFAULT_RECOVERY;
  const headRatio = options.headRatio ?? 0.55;
  const tailRatio = options.tailRatio ?? 0.35;
  const minTailChars = options.minTailChars ?? 300;
  const firstBreak = text.indexOf('\n');
  const firstLineChars = firstBreak === -1 ? text.length : firstBreak;
  const lineCount = text.split('\n').length;

  /**
   * 针对一个 recovery 字符串准备内容裁剪（不写盘）。
   *
   * @param recovery - 说明行里的取回文案（可能是占位路径）。
   * @returns `{ render }` 或 null（预算装不下说明/内容）。
   */
  const prepare = (recovery) => {
    const minNotice = elisionNotice({
      chars: Math.max(0, originalChars),
      lines: Math.max(1, lineCount),
      total: originalChars,
      recovery,
    }).length;
    const floor = Math.max(
      noticeReserve(maxChars),
      minNotice,
    );
    const contentBudget = maxChars - floor - 4;
    if (contentBudget < 64) return null;
    const { units, kind } = sectionsOf(
      text,
      options.tool,
      Math.max(120, Math.floor(contentBudget / 4)),
      firstLineChars,
    );
    if (units.length === 0) return null;
    const pickOptions = { headRatio, tailRatio, minTailChars, keepLast: true };
    // 先用 80% 预算拿结构，剩下的留给中段报错行；若中段没有报错行，再按满预算取一次。
    let picked = pickSections(units, Math.floor(contentBudget * 0.8), pickOptions);
    const middleLines = [];
    for (const unit of picked.omittedUnitsList) middleLines.push(...linesOfUnit(unit));
    const visibleHead = new Set(picked.head.split('\n'));
    const visibleTail = new Set(picked.tail.split('\n'));
    const hasImportant = middleLines.some(
      (entry) => importantPriority(entry.text) > 0 && !visibleHead.has(entry.text) && !visibleTail.has(entry.text),
    );
    if (!hasImportant) picked = pickSections(units, contentBudget, pickOptions);
    return {
      render: (recoveryString) =>
        finish(text, units, kind, picked, options, originalChars, maxChars, floor, recoveryString),
    };
  };

  const plan = planSpill(options, maxChars, hint);
  if (plan.spill) {
    const prepared = prepare(plan.recovery);
    if (prepared !== null) {
      const draft = prepared.render(plan.recovery);
      if (draft !== null && typeof draft.omittedText === 'string' && draft.omittedText !== '') {
        const path = recordSafe(options.recordOmitted, draft.omittedText, plan.pathLength);
        if (typeof path === 'string' && path !== '') {
          const actualRecovery = `middle: ${path}`;
          let final = null;
          let finalPath = path;
          if (actualRecovery.length === plan.recovery.length) {
            final = prepared.render(actualRecovery);
            if (final !== null && final.omittedText !== draft.omittedText) {
              // 极少数自定义存储路径会随内容变长；重新校验一次，避免说明书与文件内容错位。
              const again = recordSafe(options.recordOmitted, final.omittedText, path.length);
              if (typeof again === 'string' && again.length === path.length) {
                final = prepared.render(`middle: ${again}`);
                if (final !== null) finalPath = again;
              } else {
                final = null;
              }
            }
          } else if (actualRecovery.length < plan.recovery.length) {
            final = prepared.render(actualRecovery);
            if (final !== null && final.omittedText !== draft.omittedText) final = null;
            if (final === null) finalPath = null;
          } else {
            const prepared2 = prepare(actualRecovery);
            if (prepared2 !== null) {
              const candidate = prepared2.render(actualRecovery);
              if (candidate !== null && candidate.omittedText === draft.omittedText) {
                final = candidate;
              } else if (candidate !== null) {
                const again = recordSafe(options.recordOmitted, candidate.omittedText, actualRecovery.length - 8);
                if (typeof again === 'string' && again !== '') {
                  const recovered = `middle: ${again}`;
                  const prepared3 = prepare(recovered);
                  final = prepared3 === null ? null : prepared3.render(recovered);
                  if (final !== null) finalPath = again;
                }
              }
            }
            if (final === null) finalPath = null;
          }
          if (final !== null && final.text.length <= maxChars) {
            if (finalPath !== null && finalPath !== path) dumpPath(options.recordOmitted, path);
            return final;
          }
          // 写盘成功但路径放不进最终结果：撤销这次写入并退回 hint。
          dumpPath(options.recordOmitted, path);
        }
      }
    }
  }

  const prepared = prepare(hint);
  const hinted = prepared === null ? null : prepared.render(hint);
  return hinted ?? unchanged;
}

/**
 * 单行结果（minified JSON、大 SQL dump、base64）：整行不是"很多行"，而是**一行**。
 * 保留策略是「前缀 + 说明 + 后缀」，两端都用 `clip.js` 带标记地截，绝不造伪行，
 * 也绝不让尾段退化成原文中间的碎片。
 *
 * @param text - 单行全文。
 * @param options - `retainMiddle` 的选项。
 * @param unchanged - 未改动时的返回值。
 * @param originalChars - 折叠前的原文长度。
 * @returns retainMiddle 的结果。
 */
function retainSingleLine(text, options, unchanged, originalChars) {
  const maxChars = options.maxChars;
  const hint = options.recovery ?? DEFAULT_RECOVERY;
  const headRatio = options.headRatio ?? 0.55;

  /**
   * 按固定 recovery 做一次几何裁剪（不写盘）。
   *
   * @param recovery - 说明行取回文案。
   * @returns 草稿或 null。
   */
  const attempt = (recovery) => {
    const minNotice = elisionNotice({
      chars: Math.max(0, originalChars),
      lines: 1,
      total: originalChars,
      recovery,
    }).length;
    const floor = Math.max(
      noticeReserve(maxChars),
      minNotice,
    );
    const contentBudget = maxChars - floor - 2;
    if (contentBudget < 96) return null;
    const headBudget = Math.max(40, Math.floor(contentBudget * headRatio));
    const tailBudget = Math.max(40, contentBudget - headBudget);
    const headClip = clipHead(text, headBudget);
    if (headClip.text.length > headBudget) return null;
    const headKept = text.length - headClip.clipped;
    const tailRoom = Math.min(tailBudget, Math.max(0, text.length - headKept));
    const tailClip = tailRoom > 40
      ? clipTail(text.slice(headKept), tailRoom)
      : { text: '', clipped: 0 };
    if (tailClip.text.length > tailBudget) return null;
    const headText = headClip.text;
    const tailText = tailClip.text;
    const omittedEnd = tailRoom > 40
      ? Math.max(headKept, headKept + tailClip.clipped)
      : text.length;
    const omittedText = text.slice(headKept, omittedEnd);
    const render = (recoveryString) => {
      const next = renderConsistentNotice(
        originalChars,
        (chars) => elisionNotice({
          chars,
          lines: 1,
          total: originalChars,
          recovery: recoveryString,
          charsWidth: String(originalChars).length,
        }),
        (notice) => [headText, notice, tailText].filter((part) => part !== '').join('\n'),
        {
          initialChars: Math.max(0, originalChars - (headText.length + tailText.length + 2 + minNotice)),
          budget: maxChars,
        },
      );
      if (next === null) return null;
      if (next.length > maxChars || next.length >= text.length) return null;
      return {
        text: next,
        changed: true,
        omitted: text.length - next.length,
        omittedLines: 1,
        importantKept: 0,
        importantDropped: 0,
        units: 'single-line',
        omittedText,
      };
    };
    return { render, omittedText };
  };

  const plan = planSpill(options, maxChars, hint);
  if (plan.spill) {
    const draft = attempt(plan.recovery);
    if (draft !== null && draft.omittedText !== '') {
      const path = recordSafe(options.recordOmitted, draft.omittedText, plan.pathLength);
      if (typeof path === 'string' && path !== '') {
        const actualRecovery = `middle: ${path}`;
        let final = null;
        let finalPath = path;
        if (actualRecovery.length <= plan.recovery.length) {
          // 实际路径更短只让成品更小；沿用同一几何，保证落盘内容与说明一致。
          final = draft.render(actualRecovery);
        } else {
          const retried = attempt(actualRecovery);
          if (retried !== null && retried.omittedText === draft.omittedText) {
            final = retried.render(actualRecovery);
          } else if (retried !== null) {
            const again = recordSafe(options.recordOmitted, retried.omittedText, actualRecovery.length - 8);
            if (typeof again === 'string' && again !== '') {
              const recovered = `middle: ${again}`;
              const settled = attempt(recovered);
              final = settled === null ? null : settled.render(recovered);
              if (final !== null) finalPath = again;
            }
          }
          if (final === null) finalPath = null;
        }
        if (final !== null && final.text.length <= maxChars) {
          if (finalPath !== null && finalPath !== path) dumpPath(options.recordOmitted, path);
          return final;
        }
        dumpPath(options.recordOmitted, path);
      }
    }
  }
  const hinted = attempt(hint);
  if (hinted === null) return unchanged;
  return hinted.render(hint) ?? unchanged;
}

/**
 * 渲染 `omitted chars + 成品长度 == of N` 自洽的成品。
 *
 * 说明行里的 chars 使用与 `of N` 同宽的前导零固定宽度，因此说明行长度不依赖
 * 自身数字值；999/1000、99/100 位数切换不再形成自引用振荡，也无需补尾随空格。
 *
 * @param originalChars - 原文总字符数。
 * @param buildNoticeText - `(chars) => noticeText`。
 * @param assemble - `(noticeText) => finalText`。
 * @param options - `{ initialChars, budget }`；budget 非有限时只保证计数自洽。
 * @returns 自洽成品或 null。
 */
function renderConsistentNotice(originalChars, buildNoticeText, assemble, options = {}) {
  const budget = Number.isFinite(options.budget) ? options.budget : Number.POSITIVE_INFINITY;
  let chars = Number.isFinite(options.initialChars)
    ? Math.max(0, Math.floor(options.initialChars))
    : Math.max(0, originalChars - 1);
  const seen = new Map();
  for (let round = 0; round < 32; round += 1) {
    const notice = buildNoticeText(chars);
    const output = assemble(notice);
    const actual = Math.max(0, originalChars - output.length);
    if (actual === chars) {
      return output.length <= budget ? output : null;
    }
    if (seen.has(chars)) {
      // chars 位数固定后正常收敛；仍成环说明格式仍自引用，直接失败而不补空格。
      for (let delta = -4; delta <= 4; delta += 1) {
        const value = Math.max(0, chars + delta);
        if (value === chars) continue;
        const alt = assemble(buildNoticeText(value));
        if (Math.max(0, originalChars - alt.length) === value && alt.length <= budget) return alt;
      }
      return null;
    }
    seen.set(chars, { chars, notice });
    chars = actual;
  }
  return null;
}

/**
 * 把选中结构渲染成最终文本。只做内存计算，不写盘。
 *
 * @returns 结果对象；预算无法满足（或装不下说明）时返回 null。
 */
function finish(text, units, kind, picked, options, originalChars, maxChars, noticeCap, recoveryString) {
  const headText = picked.head;
  const tailText = picked.tail;
  const alreadyVisible = new Set([...headText.split('\n'), ...tailText.split('\n')]);

  /** 未完整可见的原文行：no → { no, text, partial }。 */
  const omittedMap = new Map();
  const addOmitted = (no, lineText, partial = false) => {
    if (!Number.isFinite(no)) return;
    const previous = omittedMap.get(no);
    if (previous === undefined) {
      omittedMap.set(no, { no, text: lineText, partial });
    } else if (partial && !previous.partial) {
      omittedMap.set(no, { ...previous, partial: true });
    }
  };
  for (const entry of picked.clippedLines ?? []) addOmitted(entry.no, entry.text, entry.partial === true);
  for (const unit of picked.omittedUnitsList) {
    for (const entry of linesOfUnit(unit)) addOmitted(entry.no, entry.text, false);
  }

  const orderedEntries = [...omittedMap.values()].sort((left, right) => left.no - right.no);
  const importantCandidates = orderedEntries
    .filter((entry) => importantPriority(entry.text) > 0 && !alreadyVisible.has(entry.text))
    .map((entry, index) => ({
      line: entry.text,
      absolute: entry.no,
      priority: importantPriority(entry.text),
      index,
    }));

  const importantRatio = Number.isFinite(options.importantBudgetRatio)
    ? Math.max(0, Math.min(1, options.importantBudgetRatio))
    : null;
  const configuredImportantBudget = importantRatio !== null
    ? Math.max(0, Math.floor(maxChars * importantRatio))
    : Math.max(0, Math.min(maxChars, options.importantBudgetChars ?? Math.floor(maxChars * 0.4)));
  // 先按优先级尽量多收可疑行；若成品超预算，下面的收敛循环会先放弃警告、
  // 尽量保底错误行，再考虑更低优先级的行。
  const importantBudget = configuredImportantBudget;
  const selected = selectImportantLines(
    importantCandidates,
    importantBudget,
    alreadyVisible,
  );
  let kept = selected.kept;
  const keptNumbers = new Set(kept.map((item) => item.absolute));
  for (const id of keptNumbers) omittedMap.delete(id);
  // grep 的文件分组头（绝对路径/相对路径行）是离散结构信息：预算允许时 pin 住，
  // 避免超预算裁剪把中间文件"到底匹配了没有"整组丢掉。
  if (options.tool === 'grep') {
    const pinned = [];
    let pinnedBudget = importantBudget;
    for (const entry of orderedEntries) {
      if (keptNumbers.has(entry.no) || alreadyVisible.has(entry.text)) continue;
      if (!/^(?:\/|\.\/)/.test(entry.text)) continue;
      const size = entry.text.length + 1;
      if (pinnedBudget < size) continue;
      pinned.push(entry);
      pinnedBudget -= size;
    }
    if (pinned.length > 0) {
      kept = [
        ...kept,
        ...pinned.map((entry, index) => ({
          line: entry.text,
          absolute: entry.no,
          priority: 2,
          index: 100000 + index,
          pinned: true,
        })),
      ];
      for (const entry of pinned) omittedMap.delete(entry.no);
    }
  }

  const droppedOf = () => {
    const keptSet = new Set(kept.map((item) => item.absolute));
    return importantCandidates
      .filter((item) => !keptSet.has(item.absolute))
      .sort((left, right) => right.priority - left.priority || left.index - right.index);
  };

  /** read 结果里被省略的文件行号（忽略 footer 前空行/信封等非编号行）。 */
  const readNumbersFor = (omittedList) => {
    const numbers = [];
    for (const entry of omittedList) {
      const number = readLineNumber(entry.text);
      if (number !== null) numbers.push(number);
    }
    if (numbers.length === 0) return null;
    numbers.sort((left, right) => left - right);
    for (let index = 1; index < numbers.length; index += 1) {
      if (numbers[index] === numbers[index - 1]) return null;
    }
    return numbers;
  };

  const noticeLinesFor = (omittedList) => {
    if (options.tool !== 'read') return omittedList.length;
    const numbers = readNumbersFor(omittedList);
    return numbers === null ? omittedList.length : numbers.length;
  };

  const rangesFor = (omittedList) => {
    if (omittedList.length === 0) return '';
    if (options.tool === 'read') {
      const numbers = readNumbersFor(omittedList);
      return numbers === null ? '' : runText(numbers, 'file lines');
    }
    return runText(omittedList.map((entry) => entry.no), 'lines');
  };

  const buildNotice = (omittedList, chars, ranges, dropped) => {
    const base = {
      chars: Math.max(0, chars),
      charsWidth: String(originalChars).length,
      lines: noticeLinesFor(omittedList),
      total: originalChars,
      importantPresent: importantCandidates.length,
      important: kept.length,
      importantDropped: dropped.length,
      recovery: recoveryString,
    };
    const full = elisionNotice({ ...base, ranges });
    if (full.length <= noticeCap) {
      if (dropped.length > 0) {
        const room = noticeCap - full.length - 8;
        if (room >= 24) {
          const digest = importantDigest(dropped, Math.min(80, room));
          if (digest !== '') {
            const withDigest = elisionNotice({ ...base, ranges, digest });
            if (withDigest.length <= noticeCap) return withDigest;
          }
        }
      }
      return full;
    }
    const lean = elisionNotice({ ...base, ranges: '' });
    if (lean.length <= noticeCap) return lean;
    // 兜底：只保留最少字段；noticeCap 的预留在调用方按同样口径算过，正常不会超。
    return elisionNotice({
      chars: base.chars,
      charsWidth: base.charsWidth,
      lines: base.lines,
      total: base.total,
      recovery: recoveryString,
    });
  };

  const render = () => {
    const omittedList = [...omittedMap.values()].sort((left, right) => left.no - right.no);
    const keptText = kept.map((item) => item.line).join('\n');
    const ranges = rangesFor(omittedList);
    const dropped = droppedOf();
    const contentBase = [headText, keptText, '', tailText].filter((part) => part !== '');
    const baseLength = contentBase.reduce((sum, part) => sum + part.length, 0);
    const next = renderConsistentNotice(
      originalChars,
      (chars) => buildNotice(omittedList, chars, ranges, dropped),
      (notice) => [headText, keptText, notice, tailText].filter((part) => part !== '').join('\n'),
      {
        initialChars: Math.max(0, originalChars - (baseLength + Math.max(0, contentBase.length - 1) + noticeCap)),
      },
    );
    if (next === null) return null;
    return { next, omittedList, dropped };
  };

  let state = render();
  let guard = 0;
  while (state !== null && state.next.length > maxChars && kept.length > 0 && guard < 1024) {
    // 先放弃优先级最低的行（警告先于报错），报错行尽量保底。
    let victimIndex = 0;
    for (let index = 1; index < kept.length; index += 1) {
      const candidate = kept[index];
      const victim = kept[victimIndex];
      if (
        candidate.priority < victim.priority ||
        (candidate.priority === victim.priority && candidate.index > victim.index)
      ) {
        victimIndex = index;
      }
    }
    const [victim] = kept.splice(victimIndex, 1);
    omittedMap.set(victim.absolute, { no: victim.absolute, text: victim.line, partial: false });
    state = render();
    guard += 1;
  }
  if (state === null) return null;
  if (state.next.length > maxChars) return null;
  if (state.next.length >= text.length) return null;
  const omittedList = state.omittedList;
  const noticeMatch = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(state.next);
  if (noticeMatch !== null) {
    const total = Number(noticeMatch[3]);
    const charsValue = Number(noticeMatch[1]);
    if (total === originalChars && charsValue + state.next.length !== total) {
      // 数字位数导致的极小不自洽：宁可放弃裁剪也不交付错误计数。
      return null;
    }
  }
  return {
    text: state.next,
    changed: true,
    omitted: text.length - state.next.length,
    omittedLines: noticeLinesFor(omittedList),
    importantKept: kept.filter((item) => item.pinned !== true).length,
    importantDropped: state.dropped.length,
    units: kind,
    omittedText: omittedList.map((entry) => entry.text).join('\n'),
  };
}

/**
 * 整块替换成一行说明（预算小于 160 或 retainMiddle 装不下时使用）。
 * 只有说明能完整放进预算时才返回；路径放不下时不写盘，退回 hint。
 *
 * @returns `{ text }` 或 null。
 */
function fitBlockNotice(block, budget, options, originalChars) {
  const length = block.text.length;
  const original = originalChars ?? length;
  const lines = Math.max(1, block.text.split('\n').length);
  const hint = options.recovery ?? DEFAULT_RECOVERY;
  const fullNotice = (chars, recovery) =>
    elisionNotice({
      chars,
      lines,
      total: original,
      recovery,
      charsWidth: String(original).length,
    });
  const compactNotice = (chars, recovery) =>
    `${ELISION_PREFIX} omitted ${String(Math.max(0, chars)).padStart(String(original).length, '0')} chars; ${recovery}`;
  const fit = (recovery) => {
    for (const maker of [fullNotice, compactNotice]) {
      const text = renderConsistentNotice(
        original,
        (chars) => maker(chars, recovery),
        (notice) => notice,
        { budget },
      );
      if (text !== null) return text;
    }
    return null;
  };
  const record = typeof options.recordOmitted === 'function' ? options.recordOmitted : null;
  if (record !== null) {
    let pathRecovery = null;
    let pathLength = 0;
    let candidatePath = null;
    if (typeof record.pathFor === 'function') {
      try {
        candidatePath = record.pathFor(block.text);
      } catch {
        candidatePath = null;
      }
      if (typeof candidatePath === 'string' && candidatePath !== '') {
        pathRecovery = `middle: ${candidatePath}`;
        pathLength = candidatePath.length;
      }
    } else if (budget >= 512) {
      pathLength = 128;
      pathRecovery = `middle: ${'x'.repeat(pathLength)}`;
    }
    if (pathRecovery !== null && fit(pathRecovery) !== null) {
      const path = recordSafe(record, block.text, pathLength);
      if (typeof path === 'string' && path !== '') {
        const actualRecovery = `middle: ${path}`;
        const actual = fit(actualRecovery);
        if (actual !== null) return { text: actual };
        dumpPath(record, path);
      }
    }
  }
  const hinted = fit(hint);
  if (hinted !== null) return { text: hinted };
  return null;
}

function emptyContentResult(content) {
  return { content, changed: false, omittedChars: 0, importantKept: 0, importantDropped: 0 };
}

/**
 * 多文本块：总预算在块之间分配，**所有文本块长度之和永不超预算**。
 *
 * 块结构优先：每块在自己的额度内裁剪/整块说明；如果某块连最小说明都放不下
 * （块太多、预算太小），就把全部文本块合并成一个文本块再按总预算裁剪，
 * 富内容块原样保留。所有写盘都发生在“最终说明能容纳路径”之后。
 *
 * @param content - 内容块数组。
 * @param options - `retainMiddle` 的选项外加 `minBlockChars`。
 * @returns `{ content, changed, omittedChars, importantKept, importantDropped }`。
 */
export function retainContent(content, options) {
  const blocks = content ?? [];
  const textBlocks = blocks.filter((block) => block?.type === 'text' && typeof block.text === 'string');
  const totalChars = textBlocks.reduce((sum, block) => sum + block.text.length, 0);
  if (totalChars <= options.maxChars) return emptyContentResult(content);
  const minBlockChars = Math.max(0, options.minBlockChars ?? 400);
  const maxChars = Math.max(0, options.maxChars);
  const budgets = new Map();
  let assigned = 0;
  for (const block of textBlocks) {
    const share = Math.max(0, Math.floor((maxChars * block.text.length) / Math.max(1, totalChars)));
    budgets.set(block, share);
    assigned += share;
  }
  // 小块兜底：把剩余的预算（以及大块多占的部分）挪给不足 minBlockChars 的块，
  // 但**总和不超过 maxChars** —— 旧实现会把 20 个块顶到 4.7 倍预算。
  let remaining = Math.max(0, maxChars - assigned);
  for (const block of textBlocks) {
    const need = minBlockChars - budgets.get(block);
    if (need <= 0 || remaining <= 0) continue;
    const give = Math.min(need, remaining);
    budgets.set(block, budgets.get(block) + give);
    remaining -= give;
  }
  // 块数不多时，保证每块至少拿得到 160 字符（否则裁了也等于没裁，只能整块变说明）。
  // 差额从最大的块里挪，总量不变。
  if (textBlocks.length * 160 <= maxChars) {
    for (let pass = 0; pass < 3; pass += 1) {
      let moved = 0;
      for (const block of textBlocks) {
        const have = budgets.get(block);
        if (have >= 160) continue;
        const need = 160 - have;
        let donor = null;
        for (const candidate of textBlocks) {
          if (budgets.get(candidate) - need >= 160 && (donor === null || budgets.get(candidate) > budgets.get(donor))) {
            donor = candidate;
          }
        }
        if (donor === null) continue;
        budgets.set(donor, budgets.get(donor) - need);
        budgets.set(block, 160);
        moved += need;
      }
      if (moved === 0) break;
    }
  }
  if (remaining > 0 && textBlocks.length > 0) {
    let largest = textBlocks[0];
    for (const block of textBlocks) if (block.text.length > largest.text.length) largest = block;
    budgets.set(largest, budgets.get(largest) + remaining);
  }

  const originalChars = options.originalChars;
  const record = typeof options.recordOmitted === 'function' ? options.recordOmitted : null;
  // 块级处理可能先为前面的块生成路径（含 spill），但若后面的块装不下就会走合并兜底；
  // 为了不留下“写进磁盘却没有出现在最终说明里的文件”，有 pathFor 预检能力时先把
  // 落盘请求排队，等确认不会走合并分支后再真正写。
  const pendingWrites = [];
  let deferredRecord = null;
  if (record !== null && typeof record.pathFor === 'function') {
    deferredRecord = (text, limits) => {
      let path = null;
      try {
        path = record.pathFor(text);
      } catch {
        path = null;
      }
      if (typeof path !== 'string' || path === '') return null;
      if (
        limits !== null &&
        typeof limits === 'object' &&
        Number.isFinite(limits.maxPathChars) &&
        path.length > limits.maxPathChars
      ) {
        return null;
      }
      if (!pendingWrites.some((entry) => entry.path === path)) pendingWrites.push({ text, path });
      return path;
    };
    deferredRecord.pathFor = (text) => record.pathFor(text);
    deferredRecord.remove = (path) => {
      const index = pendingWrites.findIndex((entry) => entry.path === path);
      if (index >= 0) {
        pendingWrites.splice(index, 1);
        return true;
      }
      return typeof record.remove === 'function' ? record.remove(path) : false;
    };
  }
  const blockOptions = deferredRecord === null ? options : { ...options, recordOmitted: deferredRecord };

  const processBlock = (block, budget, workingOptions) => {
    const length = block.text.length;
    if (length <= budget) {
      return { block, changed: false, omittedChars: 0, importantKept: 0, importantDropped: 0 };
    }
    if (budget >= 160) {
      const retained = retainMiddle(block.text, {
        ...workingOptions,
        maxChars: budget,
        originalChars: originalChars?.get?.(block),
      });
      if (retained.changed && retained.text.length <= budget) {
        return {
          block: { ...block, text: retained.text },
          changed: true,
          omittedChars: retained.omitted,
          importantKept: retained.importantKept,
          importantDropped: retained.importantDropped,
        };
      }
    }
    const notice = fitBlockNotice(block, budget, workingOptions, originalChars?.get?.(block));
    if (notice === null) return null;
    return {
      block: { ...block, text: notice.text },
      changed: true,
      omittedChars: length,
      importantKept: 0,
      importantDropped: 0,
    };
  };

  let changed = false;
  let omittedChars = 0;
  let importantKept = 0;
  let importantDropped = 0;
  let failed = false;
  // 没有 pathFor 预检能力的自定义回调无法延迟写盘：多块场景先禁用 record 做一次
  // 可行性预演，确认不会走合并分支再真正处理，避免留下“已写盘但路径未出现在
  // 最终说明里”的孤儿文件。
  if (deferredRecord === null && record !== null && textBlocks.length > 1) {
    const dryOptions = { ...options };
    delete dryOptions.recordOmitted;
    for (const block of textBlocks) {
      const budget = Math.max(0, Math.min(maxChars, budgets.get(block) ?? 0));
      if (processBlock(block, budget, dryOptions) === null) {
        failed = true;
        break;
      }
    }
  }
  const out = blocks.map((block) => {
    if (block?.type !== 'text' || typeof block.text !== 'string') return block;
    if (failed) return block;
    const budget = Math.max(0, Math.min(maxChars, budgets.get(block) ?? 0));
    const processed = processBlock(block, budget, blockOptions);
    if (processed === null) {
      failed = true;
      return block;
    }
    if (processed.changed) {
      changed = true;
      omittedChars += processed.omittedChars;
      importantKept += processed.importantKept;
      importantDropped += processed.importantDropped;
      return processed.block;
    }
    return block;
  });
  const outChars = out
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .reduce((sum, block) => sum + block.text.length, 0);
  if (!failed && changed && outChars <= maxChars) {
    let flushFailed = false;
    if (deferredRecord !== null) {
      const written = [];
      for (const entry of pendingWrites) {
        const path = recordSafe(record, entry.text, entry.path.length);
        if (typeof path !== 'string' || path !== entry.path) {
          flushFailed = true;
          if (typeof path === 'string' && path !== '' && typeof record.remove === 'function') {
            try {
              record.remove(path);
            } catch {
              // 忽略。
            }
          }
          break;
        }
        written.push(path);
      }
      if (flushFailed) {
        for (const path of written) {
          if (typeof record.remove === 'function') {
            try {
              record.remove(path);
            } catch {
              // 忽略。
            }
          }
        }
      }
    }
    if (!flushFailed) return { content: out, changed, omittedChars, importantKept, importantDropped };
    pendingWrites.length = 0;
  }

  // 兜底：块数太多/单块预算装不下最小说明——合并所有文本块，再按总预算裁剪。
  if (textBlocks.length === 0) return emptyContentResult(content);
  const combined = textBlocks.map((block) => block.text).join('\n');
  const first = textBlocks[0];
  const merged = { ...first, text: combined };
  if (originalChars !== undefined && typeof originalChars.set === 'function') {
    let mergedOriginal = 0;
    for (const block of textBlocks) mergedOriginal += originalChars.get?.(block) ?? block.text.length;
    mergedOriginal += Math.max(0, textBlocks.length - 1);
    originalChars.set(merged, mergedOriginal);
  }
  pendingWrites.length = 0;
  const processed = processBlock(merged, maxChars, options);
  if (processed === null) return emptyContentResult(content);
  const mergedOut = [];
  let placed = false;
  for (const block of blocks) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      if (!placed) {
        mergedOut.push(processed.block);
        placed = true;
      }
    } else {
      mergedOut.push(block);
    }
  }
  const mergedChars = processed.block.text.length;
  if (mergedChars > maxChars) return emptyContentResult(content);
  return {
    content: mergedOut,
    changed: true,
    omittedChars: processed.omittedChars,
    importantKept: processed.importantKept,
    importantDropped: processed.importantDropped,
  };
}
