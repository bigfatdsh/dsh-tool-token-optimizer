/**
 * 代表性语料基准：在仓库内合成语料（默认 `test/fixtures/corpus`）上运行真实
 * `optimizeResult` 策略，输出可复现的字符/估算 token 省量、各工具分布、
 * 头尾/错误行保留、真实 read 行号信封、恢复路径可读性、不变量检查与性能。
 *
 * 用法：
 *   node tools/bench-corpus.mjs [语料目录] [--out docs/CORPUS-BENCHMARK.md] [--json out.json]
 *
 * @module dsh-tool-token-optimizer/tools/bench-corpus
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { optimizeResult } from '../lib/policy.js';
import { loadRows } from '../lib/replay-core.js';
import { importantPriority } from '../lib/retain.js';
import { createRecoveryStore } from '../lib/spill.js';
import { estimateContent } from '../lib/tokens.js';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : args[at + 1];
};
let dirArg = null;
for (let index = 0; index < args.length; index += 1) {
  const value = args[index];
  if (value === '--out' || value === '--json' || value === '--budget') {
    index += 1;
    continue;
  }
  if (!value.startsWith('--')) {
    dirArg = value;
    break;
  }
}
const dir = resolve(dirArg ?? join(here, '..', 'test', 'fixtures', 'corpus'));
if (!existsSync(dir)) {
  console.error(`corpus directory not found: ${dir}`);
  process.exit(2);
}
const budget = Number(flag('--budget', 1200));
const outPath = flag('--out', null);
const jsonPath = flag('--json', null);
const options = {
  inlineChars: budget,
  triggerRatio: 1,
  headRatio: 0.55,
  tailRatio: 0.35,
  minTailChars: 300,
  importantBudgetRatio: 0.4,
  toolBudgets: {},
  minBlockChars: 400,
  recovery: 'recovery path',
};

const storeDir = mkdtempSync(join(tmpdir(), 'tto-bench-'));
const store = createRecoveryStore({ dir: storeDir });
const rows = loadRows(dir);
const toolStats = new Map();
const durations = [];
let beforeChars = 0;
let afterChars = 0;
let beforeTokens = 0;
let afterTokens = 0;
let errors = 0;
let changed = 0;
let trimmed = 0;
let losslessOnly = 0;
let badBudget = 0;
let badArithmetic = 0;
let grew = 0;
let byteChanged = 0;
let readRows = 0;
let readWithFooter = 0;
let readFooterKept = 0;
let readNumbered = 0;
let readNumberedKept = 0;
let recoveryPaths = 0;
let recoveryReadable = 0;
let suspiciousTotal = 0;
let suspiciousAccounted = 0;
let headerKept = 0;
let headerChecked = 0;
let tailKept = 0;
let tailChecked = 0;

const textOf = (content) =>
  (content ?? [])
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');

for (const row of rows) {
  const entry = toolStats.get(row.tool) ?? { calls: 0, trimmed: 0, savedChars: 0, savedTokens: 0 };
  entry.calls += 1;
  if (row.isError) {
    errors += 1;
    toolStats.set(row.tool, entry);
    continue;
  }
  beforeChars += row.chars;
  beforeTokens += row.baselineTokens;
  const start = performance.now();
  const result = optimizeResult(
    { tool: row.tool, content: row.content, isError: false },
    { ...options, recordOmitted: store.record },
  );
  durations.push(performance.now() - start);
  const outText = textOf(result.content);
  const afterCharsRow = outText.length;
  afterChars += afterCharsRow;
  const afterTokensRow = estimateContent(result.content);
  afterTokens += afterTokensRow;
  entry.savedChars += Math.max(0, row.chars - afterCharsRow);
  entry.savedTokens += Math.max(0, row.baselineTokens - afterTokensRow);
  if (result.changed) changed += 1;
  if (result.steps.includes('retain-middle')) {
    trimmed += 1;
    entry.trimmed += 1;
  } else if (result.changed) {
    losslessOnly += 1;
  }
  if (afterCharsRow > budget && result.changed) badBudget += 1;
  if (afterTokensRow > row.baselineTokens) grew += 1;
  if (!result.changed && JSON.stringify(result.content) !== JSON.stringify(row.content)) byteChanged += 1;
  if (result.changed && result.steps.includes('retain-middle')) {
    // 多文本块时每块有各自的省略说明；逐块校验 chars + 块成品长度 == of N。
    for (const block of result.content) {
      if (block?.type !== 'text' || typeof block.text !== 'string') continue;
      const notice = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(block.text);
      if (notice !== null && Number(notice[1]) + block.text.length !== Number(notice[3])) badArithmetic += 1;
    }
    const originalLines = row.text.split('\n').filter((line) => line.length > 0);
    const first = originalLines[0];
    const last = originalLines.at(-1);
    if (typeof first === 'string' && first.length > 0) {
      headerChecked += 1;
      if (outText.includes(first) || outText.startsWith(first.slice(0, 24))) headerKept += 1;
    }
    if (typeof last === 'string' && last.length > 0) {
      tailChecked += 1;
      if (outText.includes(last) || outText.includes(last.slice(-24))) tailKept += 1;
    }
    const suspicious = row.text.split('\n').filter((line) => importantPriority(line) > 0);
    for (const line of suspicious) {
      suspiciousTotal += 1;
      if (outText.includes(line) || outText.includes(line.trim().slice(0, 20))) suspiciousAccounted += 1;
    }
    for (const match of outText.matchAll(/middle: ([^\n]+)/g)) {
      recoveryPaths += 1;
      const path = match[1].trim();
      if (existsSync(path) && readFileSync(path, 'utf8').length > 0) recoveryReadable += 1;
    }
  }
  if (row.tool === 'read') {
    readRows += 1;
    const footer = /\((?:Showing lines|Output capped|End of file)[^)]*\)/.exec(row.text);
    if (footer !== null) {
      readWithFooter += 1;
      if (outText.includes(footer[0])) readFooterKept += 1;
    }
    const numbered = row.text.split('\n').filter((line) => /^\d+:/.test(line));
    if (numbered.length > 0) {
      readNumbered += 1;
      if (outText.includes('<path>') && outText.includes('</content>')) readNumberedKept += 1;
    }
  }
  toolStats.set(row.tool, entry);
}
rmSync(storeDir, { recursive: true, force: true });

durations.sort((left, right) => left - right);
const pct = (a, b) => (b === 0 ? '0.0' : ((100 * a) / b).toFixed(1));
const savedChars = beforeChars - afterChars;
const savedTokens = beforeTokens - afterTokens;
const average = durations.length > 0 ? durations.reduce((a, b) => a + b, 0) / durations.length : 0;
const p95 = durations.length > 0 ? durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))] : 0;
const summary = {
  generatedAt: new Date().toISOString(),
  corpusDir: dir,
  rows: rows.length,
  errors,
  changed,
  trimmed,
  losslessOnly,
  budget,
  chars: { before: beforeChars, after: afterChars, saved: savedChars, pct: Number(pct(savedChars, beforeChars)) },
  tokens: { before: beforeTokens, after: afterTokens, saved: savedTokens, pct: Number(pct(savedTokens, beforeTokens)) },
  performanceMs: { total: Number(durations.reduce((a, b) => a + b, 0).toFixed(2)), average: Number(average.toFixed(4)), p95: Number(p95.toFixed(4)) },
  invariants: {
    badBudget,
    badArithmetic,
    grew,
    byteChanged,
    headerKept: `${headerKept}/${headerChecked}`,
    tailKept: `${tailKept}/${tailChecked}`,
    suspiciousAccounted: `${suspiciousAccounted}/${suspiciousTotal}`,
    recoveryPaths,
    recoveryReadable,
    readRows,
    readWithFooter,
    readFooterKept,
    readNumbered,
    readNumberedKept,
  },
  tools: Object.fromEntries(
    [...toolStats.entries()].sort((a, b) => b[1].calls - a[1].calls),
  ),
};
const lines = [
  '# 代表性语料基准（合成语料，可复现）',
  '',
  `- 语料目录：\`${dir.replace(`${resolve(here, '..')}/`, '')}\`（由 \`tools/gen-corpus.mjs\` 生成，**合成/脱敏**，不含用户会话数据）`,
  `- 样本：${summary.rows} 条工具结果（${errors} 条 isError 失败结果），预算 inlineChars=${budget} / importantBudgetRatio=0.4`,
  `- 结果：改动 ${changed} 条（裁剪 ${trimmed} 条，仅可选规范化 ${losslessOnly} 条）`,
  `- 字符：${beforeChars.toLocaleString()} → ${afterChars.toLocaleString()}（省 ${savedChars.toLocaleString()}，${pct(savedChars, beforeChars)}%）`,
  `- 估算 token：${beforeTokens.toLocaleString()} → ${afterTokens.toLocaleString()}（省 ${savedTokens.toLocaleString()}，${pct(savedTokens, beforeTokens)}%）`,
  `- 性能：${summary.performanceMs.total} ms / ${durations.length} 条，平均 ${summary.performanceMs.average} ms，P95 ${summary.performanceMs.p95} ms`,
  '',
  '## 不变量',
  '',
  `- 超预算 changed：${badBudget}；计数不自洽：${badArithmetic}；变大：${grew}；未改动却改字节：${byteChanged}`,
  `- 头部保留：${headerKept}/${headerChecked}；尾部保留：${tailKept}/${tailChecked}`,
  `- 可疑行保留/提及：${suspiciousAccounted}/${suspiciousTotal}`,
  `- 恢复路径：${recoveryPaths} 条，可读 ${recoveryReadable} 条`,
  `- read：${readRows} 条，带 footer ${readWithFooter} 条（保留 ${readFooterKept}），编号正文信封 ${readNumberedKept}/${readNumbered}`,
  '',
  '## 工具分布',
  '',
  '| 工具 | 条数 | 裁剪 | 省字符 | 省估算 token |',
  '|---|---:|---:|---:|---:|',
  ...Object.entries(summary.tools).map(
    ([tool, entry]) => `| \`${tool}\` | ${entry.calls} | ${entry.trimmed} | ${entry.savedChars} | ${entry.savedTokens} |`,
  ),
  '',
];
const markdown = `${lines.join('\n')}`;
if (outPath !== null) writeFileSync(resolve(outPath), markdown, 'utf8');
if (jsonPath !== null) writeFileSync(resolve(jsonPath), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
console.log(markdown);
