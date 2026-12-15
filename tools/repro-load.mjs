/**
 * 装配复现：用**真实的 Cordis 运行时**复刻宿主装载本插件的过程，验证：
 *
 * 1. `apply(ctx, config)` 在真实 Cordis 上能装成功（fiber 不因装配而失败）；
 * 2. 只在根作用域注册的 `tools/post-execute` 监听器确实会改写结果；
 * 3. 数字位数边界（2051 字符 4 行 / 2046 字符单行，默认 1200、recovery hint）
 *    计数自洽且不会退化为整块说明；
 * 4. 失败结果 / 结构化 value 决策放行；
 * 5. recovery spill 到含空格目录时路径可见、文件可读。
 *
 * 当前生命周期为只根注册（DSH 0.3.0-rc.2 的 scope 过滤器放行无标签根上下文），
 * 不再依赖 agents 服务或向 agent.ctx 注入监听器。
 *
 * 依赖真实的 `@deepseek-ai/cordis`（可从 `app.asar` 解出）。用法：
 *
 *   node tools/repro-load.mjs <cordis-node_modules-dir> <plugin-lib-dir>
 *
 * 例：
 *   node tools/repro-load.mjs /tmp/repro/node_modules /Users/…/dsh-tool-token-optimizer/lib
 *
 * @module dsh-tool-token-optimizer/tools/repro-load
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [cordisRoot, pluginLibDir] = process.argv.slice(2);
if (cordisRoot === undefined || pluginLibDir === undefined) {
  console.error('usage: node tools/repro-load.mjs <node_modules-dir-with-@deepseek-ai/cordis> <plugin-lib-dir>');
  process.exit(2);
}

const { Context } = await import(`${cordisRoot}/@deepseek-ai/cordis/lib/index.js`);
const plugin = await import(`${pluginLibDir}/index.js`);

const checks = [];
const check = (label, ok, detail = '') => {
  checks.push({ label, ok: Boolean(ok), detail });
  console.log(`${ok ? '✔' : '✖'} ${label}${detail === '' ? '' : ` — ${detail}`}`);
};

/** 造一个带 logger 的真实 Cordis 根上下文。 */
function createRoot() {
  const logs = [];
  const ctx = new Context();
  ctx.logger = {
    info: (message) => logs.push(['info', String(message)]),
    warn: (message) => logs.push(['warn', String(message)]),
    error: (message) => logs.push(['error', String(message)]),
    debug: () => {},
  };
  return { ctx, logs };
}

const accept = async () => ({ kind: 'accept' });
const call = (ctx, exec, result, next = accept) =>
  ctx.events.waterfall(ctx, 'tools/post-execute', exec, result, next);

function noticeArithmetic(out) {
  const match = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(out);
  if (match === null) return false;
  return Number(match[1]) + out.length === Number(match[3]);
}

const fourLineText = [
  'HEAD' + 'A'.repeat(1175),
  'mid-a-1234567',
  'mid-b-1234567',
  'SUMMARY' + 'B'.repeat(829) + 'THE-END',
].join('\n');
const singleLineText = `HEAD${'S'.repeat(1000)}TAIL${'X'.repeat(1035)}END`;

// ---- 1) 真实 Cordis 装配 + 根作用域 2051 字符 4 行数字边界 -------------------------
{
  const { ctx, logs } = createRoot();
  const fiber = ctx.plugin(plugin, { inlineChars: 1200, recovery: 'hint' });
  await fiber;
  check('真实 Cordis 上装配完成（fiber 无错误）', fiber._error === undefined, `fiber.state=${fiber.state}`);
  check('装配过程没有 warn/error 日志', logs.filter(([level]) => level !== 'info').length === 0);
  const stats = ctx.get('toolTokenOptimizerStats');
  check('真实 Cordis 暴露 toolTokenOptimizerStats 服务', typeof stats?.snapshot === 'function');
  const decision = await call(
    ctx,
    { name: 'bash', agent: { id: 'session-probe' } },
    { isError: false, content: [{ type: 'text', text: fourLineText }] },
  );
  const out = decision.content?.[0]?.text ?? '';
  check('根作用域 2051 字符 4 行：changed 且 ≤1200', out.length > 0 && out.length <= 1200, `${out.length} chars`);
  check('保留 HEAD 与 THE-END 且不退化为整块说明', out.includes('HEAD') && out.includes('THE-END') && out.length > 200);
  check('说明行 chars + 成品长度 == of N', noticeArithmetic(out));
  const snap = stats?.snapshot?.();
  check(
    '统计服务可读全局与会话省量',
    snap?.optimized === 1 &&
      snap.savedChars > 0 &&
      snap.savedTokens >= 0 &&
      (snap.sessions?.['session-probe']?.savedChars ?? 0) > 0 &&
      String(stats.format()).includes('session-probe'),
  );
  await fiber.dispose();
  check(
    '插件卸载后服务自动移除',
    ctx.get('toolTokenOptimizerStats') === undefined && ctx.toolTokenOptimizerStats === undefined,
  );
}

// ---- 2) 单行 2046 字符数字边界 ----------------------------------------------------
{
  const { ctx } = createRoot();
  await ctx.plugin(plugin, { inlineChars: 1200, recovery: 'hint' });
  const decision = await call(ctx, { name: 'bash' }, { isError: false, content: [{ type: 'text', text: singleLineText }] });
  const out = decision.content?.[0]?.text ?? '';
  check('单行 2046 字符：≤1200 且保留头尾', out.length > 0 && out.length <= 1200 && out.startsWith('HEAD') && out.endsWith('END'));
  check('单行 2046 字符：计数自洽', noticeArithmetic(out));
}

// ---- 3) 失败结果 / 结构化 value 一律放行 -----------------------------------------
{
  const { ctx } = createRoot();
  await ctx.plugin(plugin, { inlineChars: 200 });
  const failed = await call(
    ctx,
    { name: 'bash' },
    { isError: true, content: [{ type: 'text', text: fourLineText }] },
  );
  check('失败结果逐字节放行', failed.content === undefined);
  const valued = await call(
    ctx,
    { name: 'bash' },
    { isError: false, content: [{ type: 'text', text: fourLineText }] },
    async () => ({ kind: 'accept', value: 1 }),
  );
  check('结构化 value 决策放行', valued.value === 1 && valued.content === undefined);
}

// ---- 4) recovery spill：含空格目录路径可见且文件可读 ------------------------------
{
  const dir = mkdtempSync(join(tmpdir(), 'tto repro '));
  try {
    const { ctx } = createRoot();
    await ctx.plugin(plugin, { inlineChars: 800, recovery: 'spill', recoveryDir: dir });
    const text = Array.from({ length: 200 }, (_, index) => `row ${index} ${'v'.repeat(40)}`).join('\n');
    const decision = await call(ctx, { name: 'bash' }, { isError: false, content: [{ type: 'text', text }] });
    const out = decision.content?.[0]?.text ?? '';
    const line = out.split('\n').find((item) => item.includes('[…] omitted'));
    const at = line === undefined ? -1 : line.lastIndexOf('middle: ');
    const path = at === -1 ? '' : line.slice(at + 'middle: '.length);
    check('recoveryDir 含空格时说明行包含完整路径', path.includes(' ') && existsSync(path), path.slice(-30));
    check('落盘文件可读且计数自洽', path !== '' && readFileSync(path, 'utf8').length > 0 && noticeArithmetic(out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- 5) Host 统计端点（Cordis inject + webServer.register 服务桩）+ provide 元数据 + 卸载清理 ----
{
  const { ctx } = createRoot();
  const routes = new Map();
  const webServer = {
    register(route) {
      routes.set(route.path, route);
      return () => routes.delete(route.path);
    },
  };
  ctx.provide('webServer', webServer);
  const fiber = ctx.plugin(plugin, { inlineChars: 400, recovery: 'hint' });
  await fiber;
  check('provide 元数据声明统计服务', Array.isArray(plugin.provide) && plugin.provide.includes('toolTokenOptimizerStats'));
  check('真实 Cordis 注册统计端点', routes.has('/dsh-tool-token-optimizer/stats'));
  const route = routes.get('/dsh-tool-token-optimizer/stats');
  await call(
    ctx,
    { name: 'bash', agent: { id: 'session-endpoint' } },
    { isError: false, content: [{ type: 'text', text: fourLineText }] },
  );
  let payload = '';
  const res = {
    statusCode: 0,
    setHeader() {},
    end(chunk) {
      payload = String(chunk);
    },
  };
  await route.handler(
    { url: '/dsh-tool-token-optimizer/stats?sessionId=session-endpoint', method: 'GET' },
    res,
    { principal: { kind: 'owner' } },
  );
  const data = JSON.parse(payload);
  check(
    'Host 端点返回会话省量 JSON',
    res.statusCode === 200 &&
      data.session?.optimized === 1 &&
      data.session?.savedChars > 0 &&
      data.session?.calls === 1,
  );
  await fiber.dispose();
  check('卸载后端点路由移除', routes.has('/dsh-tool-token-optimizer/stats') === false);
}

const failed = checks.filter((item) => !item.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} 项通过`);
process.exit(failed.length === 0 ? 0 : 1);
