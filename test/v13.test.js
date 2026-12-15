/**
 * v1.3.0 回归：统计服务（Cordis provide + 分会话）、固定宽度 chars 计数（无尾随空格）、
 * 合成代表性语料可用性、findRecoveryPath 严格锚定的补充检查。
 *
 * @module dsh-tool-token-optimizer/test/v13
 */

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { apply } from '../lib/index.js';
import * as pluginModule from '../lib/index.js';
import { optimizeResult } from '../lib/policy.js';
import { loadRows } from '../lib/replay-core.js';
import { retainContent, retainMiddle } from '../lib/retain.js';
import { aggregateSessionStats } from '../lib/session-tree.js';

const here = dirname(fileURLToPath(import.meta.url));

const OPTIONS = {
  inlineChars: 1200,
  triggerRatio: 1,
  headRatio: 0.55,
  tailRatio: 0.35,
  minTailChars: 300,
  importantBudgetChars: 480,
  toolBudgets: {},
  minBlockChars: 400,
};

test('固定宽度 chars：位数边界不再补尾随空格，计数仍自洽', () => {
  const middle = ['mid-a-1234567', 'mid-b-1234567'];
  const text = ['HEAD' + 'A'.repeat(1175), ...middle, 'SUMMARY' + 'B'.repeat(829) + 'THE-END'].join('\n');
  for (const budget of [1198, 1199, 1200, 1201, 1296]) {
    const result = retainMiddle(text, {
      ...OPTIONS,
      maxChars: budget,
      tool: 'bash',
      recovery: 're-run this command',
    });
    assert.equal(result.changed, true);
    const line = result.text.split('\n').find((entry) => entry.includes('[…] omitted'));
    assert.ok(line !== undefined);
    assert.equal(line.endsWith(' '), false, '不再以尾随空格凑长度');
    assert.match(line, /^\[…\] omitted \d{4} chars \/ \d+ lines of 2051/, line);
    const notice = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(line);
    assert.ok(notice !== null);
    assert.equal(Number(notice[1]) + result.text.length, Number(notice[3]));
    assert.equal(Number(notice[3]), 2051);
  }

  // 整块说明 99/100 边界同样用定宽 chars，且没有尾随空格
  for (const total of [143, 144]) {
    const result = retainContent([{ type: 'text', text: 'x'.repeat(total) }], {
      ...OPTIONS,
      maxChars: 120,
      recovery: 'hint',
    });
    const out = result.content[0].text;
    assert.equal(out.endsWith(' '), false);
    assert.match(out, /^\[…\] omitted \d{3} chars \/ 1 lines of \d{3}; hint$/);
    const notice = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(out);
    assert.ok(notice !== null);
    assert.equal(Number(notice[1]) + out.length, Number(notice[3]));
  }
});

test('统计服务：通过 ctx.provide 暴露全局/分会话统计，支持 format 与 session', async () => {
  const listeners = [];
  const provided = new Map();
  const effects = [];
  const ctx = {
    on(event, handler, options) {
      listeners.push({ event, handler, options });
      return () => {};
    },
    effect(register, label) {
      effects.push({ label, cleanup: register() });
      return () => {};
    },
    provide(name, value) {
      provided.set(name, value);
      return () => provided.delete(name);
    },
    logger: { info() {}, warn() {} },
  };
  const dir = mkdtempSync(join(tmpdir(), 'tto-stats-'));
  try {
    apply(ctx, { inlineChars: 400, recovery: 'spill', recoveryDir: dir });
    assert.equal(provided.has('toolTokenOptimizerStats'), true, '真实 ctx.provide 应注册服务');
    assert.equal(ctx.toolTokenOptimizerStats, undefined, 'provide 成功时不再写 mock 属性');
    const service = provided.get('toolTokenOptimizerStats');
    const handler = listeners.find((item) => item.event === 'tools/post-execute')?.handler;
    assert.ok(typeof handler === 'function');
    const bigA = Array.from({ length: 120 }, (_, i) => `A row ${i} ${'a'.repeat(30)}`).join('\n');
    const bigB = Array.from({ length: 180 }, (_, i) => `B row ${i} ${'b'.repeat(30)}`).join('\n');
    for (const [agentId, text2] of [['session-A', bigA], ['session-A', bigA], ['session-B', bigB], ['session-A', 'short']]) {
      const decision = await handler(
        { name: 'bash', agent: { id: agentId } },
        { isError: false, content: [{ type: 'text', text: text2 }] },
        async () => ({ kind: 'accept' }),
      );
      assert.equal(decision.kind, 'accept');
    }
    const snap = service.snapshot();
    assert.equal(snap.calls, 4);
    assert.equal(snap.optimized, 3);
    assert.ok(snap.savedChars > 0);
    assert.ok(snap.savedTokens > 0);
    assert.ok(snap.recoveries >= 1, 'spill 路径应计入恢复次数');
    assert.deepEqual(service.listSessions().sort(), ['session-A', 'session-B']);
    assert.equal(service.session('session-A').calls, 3);
    assert.equal(service.session('session-A').optimized, 2);
    assert.ok(service.session('session-A').savedChars > 0);
    assert.ok(service.session('session-B').savedChars > 0);
    assert.equal(service.session('session-B').calls, 1);
    assert.equal(service.session('missing'), null);
    const report = service.format();
    assert.match(report, /session-A/);
    assert.match(report, /session-B/);
    assert.match(report, /saved \d+ chars/);
    assert.match(report, /recoveries \d+/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('仓库内代表性语料可直接加载，不依赖用户会话日志', () => {
  const dir = join(here, 'fixtures', 'corpus');
  assert.equal(existsSync(dir), true);
  const rows = loadRows(dir);
  assert.ok(rows.length > 1000, `语料应可独立运行，实际 ${rows.length}`);
  const tools = new Set(rows.map((row) => row.tool));
  for (const tool of ['bash', 'read', 'grep', 'web_fetch', 'read_image']) {
    assert.equal(tools.has(tool), true, `缺少工具类型：${tool}`);
  }
  assert.ok(rows.some((row) => row.tool === 'read' && /\(End of file - total \d+ lines\)/.test(row.text)));
  assert.ok(rows.some((row) => row.isError === true));
  assert.ok(rows.some((row) => row.content.some((block) => block.type === 'image')));
});

test('默认策略在代表性语料上保持硬上界与计数自洽', () => {
  const rows = loadRows(join(here, 'fixtures', 'corpus'));
  for (const row of rows.slice(0, 300)) {
    const result = optimizeResult({ tool: row.tool, content: row.content, isError: row.isError }, OPTIONS);
    if (row.isError) {
      assert.equal(result.changed, false);
      continue;
    }
    if (!result.changed) continue;
    const text = result.content
      .filter((block) => block?.type === 'text')
      .map((block) => block.text)
      .join('\n');
    assert.ok(text.length <= OPTIONS.inlineChars, `${row.tool}: ${text.length} 超预算`);
    const notice = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(text);
    if (notice !== null) {
      assert.equal(Number(notice[1]) + text.length, Number(notice[3]));
    }
  }
});

test('provide 元数据 + 原生恢复提示不计入 recoveries', async () => {
  assert.deepEqual(pluginModule.provide, ['toolTokenOptimizerStats']);
  const listeners = [];
  const provided = new Map();
  const ctx = {
    on(event, handler, options) {
      listeners.push({ event, handler, options });
      return () => {};
    },
    effect(register) {
      register();
    },
    provide(name, value) {
      provided.set(name, value);
    },
    logger: { info() {}, warn() {} },
  };
  apply(ctx, { inlineChars: 400, recovery: 'hint' });
  const handler = listeners.find((item) => item.event === 'tools/post-execute')?.handler;
  const service = provided.get('toolTokenOptimizerStats');
  const lines = Array.from({ length: 120 }, (_, i) => `row ${i} ${'r'.repeat(30)}`);
  const text = `${lines.join('\n')}\n[output truncated; full output: /tmp/native-full.log]`;
  const decision = await handler(
    { name: 'bash', agent: { id: 'native-session' } },
    { isError: false, content: [{ type: 'text', text }] },
    async () => ({ kind: 'accept' }),
  );
  assert.equal(decision.kind, 'accept');
  // 原生提示若被保留在成品里，不得被算成插件自有 middle: 落盘恢复
  const snap = service.snapshot();
  assert.equal(snap.optimized, 1);
  assert.equal(snap.recoveries, 0, 'DSH 原生 full output 提示不应增加 recoveries');
  assert.equal(service.session('native-session').recoveries, 0);
});

test('sessions 会话统计有界 LRU（<=200），长期大量会话不会无限增长', async () => {
  const listeners = [];
  const provided = new Map();
  const ctx = {
    on(event, handler, options) {
      listeners.push({ event, handler, options });
      return () => {};
    },
    effect(register) {
      register();
    },
    provide(name, value) {
      provided.set(name, value);
    },
    logger: { info() {}, warn() {} },
  };
  apply(ctx, { inlineChars: 300, recovery: 'hint' });
  const handler = listeners.find((item) => item.event === 'tools/post-execute')?.handler;
  const service = provided.get('toolTokenOptimizerStats');
  const text = Array.from({ length: 60 }, (_, i) => `line ${i} ${'s'.repeat(30)}`).join('\n');
  for (let index = 0; index < 260; index += 1) {
    await handler(
      { name: 'bash', agent: { id: `session-${index}` } },
      { isError: false, content: [{ type: 'text', text }] },
      async () => ({ kind: 'accept' }),
    );
  }
  const sessions = service.listSessions();
  assert.equal(sessions.length, 200);
  assert.equal(sessions.includes('session-0'), false, '最旧会话应被 LRU 淘汰');
  assert.equal(sessions.includes('session-259'), true, '最近会话应保留');
  assert.equal(service.session('session-0'), null);
  assert.ok(service.session('session-259')?.savedChars > 0);
  assert.equal(service.format().includes('session-259'), true);
});

test('Host 统计端点：Cordis inject 取得 webServer 桩 + 路由注册/JSON/权限/方法校验', async () => {
  const listeners = [];
  const provided = new Map();
  const routes = new Map();
  const disposed = [];
  const webServer = {
    register(route) {
      routes.set(route.path, route);
      return () => {
        disposed.push(route.path);
        routes.delete(route.path);
      };
    },
  };
  const effects = [];
  const ctx = {
    on(event, handler, options) {
      listeners.push({ event, handler, options });
      return () => {};
    },
    effect(register, label) {
      const dispose = register();
      effects.push({ label, dispose });
      return dispose;
    },
    provide(name, value) {
      provided.set(name, value);
    },
    get(name) {
      // 真实 Cordis 在未 inject 的上下文读取服务会抛错；用同样的行为防止直读回归。
      if (name === 'webServer') throw new Error('cannot get property "webServer" without inject');
      if (name === 'subagents') {
        return {
          async listDescendants(rootId) {
            assert.equal(rootId, 'session-x');
            return [{ kind: 'child', id: 'session-child', depth: 1 }];
          },
        };
      }
      return undefined;
    },
    inject(services, callback) {
      if (services.includes('webServer')) {
        callback({
          ...ctx,
          webServer,
          get(name) {
            return name === 'webServer' ? webServer : undefined;
          },
        });
      }
    },
    logger: { info() {}, warn() {} },
  };
  apply(ctx, { inlineChars: 400, recovery: 'hint' });
  assert.equal(routes.has('/dsh-tool-token-optimizer/stats'), true);
  const route = routes.get('/dsh-tool-token-optimizer/stats');
  const callRoute = async (url, method = 'GET', peer = { principal: { kind: 'owner' } }) => {
    let body = '';
    const headers = {};
    const res = {
      statusCode: 0,
      setHeader(name, value) {
        headers[name] = value;
      },
      end(chunk) {
        if (chunk !== undefined) body = String(chunk);
      },
    };
    await route.handler({ url, method }, res, peer);
    return { status: res.statusCode, body: body === '' ? null : JSON.parse(body), headers };
  };
  const empty = await callRoute('/dsh-tool-token-optimizer/stats?sessionId=session-x');
  assert.equal(empty.status, 200);
  assert.equal(empty.body.session, null);
  assert.equal(empty.body.total.optimized, 0);
  assert.equal(empty.body.subagents.degraded, false);
  assert.equal((await callRoute('/dsh-tool-token-optimizer/stats')).status, 400);
  assert.equal((await callRoute('/dsh-tool-token-optimizer/stats?sessionId=x', 'POST')).status, 405);
  const forbidden = await callRoute(
    '/dsh-tool-token-optimizer/stats?sessionId=session-x',
    'GET',
    { principal: { kind: 'remote' } },
  );
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error, 'owner-required');

  const handler = listeners.find((item) => item.event === 'tools/post-execute')?.handler;
  const text = Array.from({ length: 100 }, (_, i) => `row ${i} ${'p'.repeat(30)}`).join('\n');
  await handler(
    { name: 'bash', agent: { id: 'session-x' } },
    { isError: false, content: [{ type: 'text', text }] },
    async () => ({ kind: 'accept' }),
  );
  const data = await callRoute('/dsh-tool-token-optimizer/stats?sessionId=session-x');
  assert.equal(data.status, 200);
  assert.equal(data.body.sessionId, 'session-x');
  assert.equal(data.body.session.optimized, 1);
  assert.ok(data.body.session.savedChars > 0);
  assert.ok(data.body.session.savedTokens > 0);
  assert.equal(data.body.total.optimized, 1);
  assert.equal(data.body.subagents.count, 0);
  const childText = Array.from({ length: 100 }, (_, i) => `child ${i} ${'q'.repeat(30)}`).join('\n');
  const childDecision = await handler(
    { name: 'bash', agent: { id: 'session-child' } },
    { isError: false, content: [{ type: 'text', text: childText }] },
    async () => ({ kind: 'accept' }),
  );
  assert.equal(childDecision.kind, 'accept');
  const tree = await callRoute('/dsh-tool-token-optimizer/stats?sessionId=session-x');
  assert.equal(tree.status, 200);
  assert.equal(tree.body.session.optimized, 1);
  assert.equal(tree.body.total.optimized, 2);
  assert.equal(tree.body.subagents.count, 1);
  assert.equal(tree.body.subagents.degraded, false);
  assert.ok(tree.body.total.savedChars > tree.body.session.savedChars);
  assert.equal(data.headers['content-type'], 'application/json; charset=utf-8');
  // 插件卸载/effect 释放时路由应被 dispose
  for (const item of effects) {
    if (item.label === 'tool-token-optimizer: stats endpoint' && typeof item.dispose === 'function') item.dispose();
  }
  assert.equal(routes.has('/dsh-tool-token-optimizer/stats'), false);
  assert.deepEqual(disposed, ['/dsh-tool-token-optimizer/stats']);
});

test('浏览器客户端 bundle：ModuleLoader 注册、input.right 图标入口、locale/浮层与空态', async () => {
  const pending = [];
  const window = {
    __ModuleLoader__: {
      load(entry) {
        pending.push(entry);
      },
    },
  };
  const styleNode = { id: '', textContent: '' };
  const document = { getElementById: () => null, createElement: () => styleNode, head: { append() {} } };
  let states = [false, null, 0];
  let stateIndex = 0;
  const react = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat() };
    },
    useState(initial) {
      const index = stateIndex;
      stateIndex += 1;
      return [states[index] === undefined ? initial : states[index], () => {}];
    },
    useEffect() {},
    useRef(initial) {
      return { current: initial };
    },
    __render(nextStates) {
      states = nextStates;
      stateIndex = 0;
    },
  };
  const require = (specifier) => {
    if (specifier === 'react') return react;
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives'
      || specifier === '@deepseek-ai/dsh-client-ui-primitives/client') {
      return { Tooltip: 'Tooltip', IconLayersOutlineRegular: 'IconLayers' };
    }
    throw new Error(`unexpected require ${specifier}`);
  };
  const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./client'], './client.js');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'));
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'));
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-primitives'));
  const code = readFileSync(join(here, '..', 'client.js'), 'utf8');
  // eslint-disable-next-line no-new-func
  new Function('window', 'document', 'require', code)(window, document, require);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, 'dsh-tool-token-optimizer');
  const exports = pending[0].factory(require);
  assert.deepEqual(exports.inject, ['slots', 'locale']);
  assert.equal(exports.ENDPOINT, '/dsh-tool-token-optimizer/stats');
  const registrations = [];
  const effects = [];
  const locales = [];
  exports.apply({
    effect(register, label) {
      effects.push({ label, dispose: register() });
    },
    locale: {
      register(namespace, dictionaries) {
        locales.push({ namespace, dictionaries });
        return () => {};
      },
    },
    slots: {
      inject(name, callback) {
        callback();
      },
      register(options, Component) {
        registrations.push({ options, Component });
      },
    },
  });
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].options.name, 'conversation.input.right');
  assert.equal(registrations[0].options.id, 'tool-token-optimizer');
  assert.equal(registrations[0].options.order, 21);
  assert.equal(registrations[0].options.locale, 'tool-token-optimizer');
  assert.equal(locales.length, 1);
  assert.equal(locales[0].dictionaries.zh['tto.tooltip'], '工具结果优化');
  assert.ok(effects.some((item) => /style/.test(item.label)));
  assert.equal(styleNode.id, 'dsh-tto-style');
  assert.match(styleNode.textContent, /--dsw-alias-bg-module-platform/);
  assert.equal(exports.formatCompact(1234), '1.2K');
  assert.equal(exports.formatCompact(1200000), '1.2M');

  const findNode = (node, predicate) => {
    if (node === null || node === undefined) return undefined;
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = findNode(child, predicate);
        if (hit !== undefined) return hit;
      }
      return undefined;
    }
    if (typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const hit = findNode(child, predicate);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  const textOf = (node) => {
    if (node === null || node === undefined) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return (node.children ?? []).map(textOf).join('');
  };
  const Component = registrations[0].Component;
  react.__render([false, null, 0]);
  assert.equal(Component({ sessionId: '' }), null);
  const idle = Component({ sessionId: 's1' });
  const idleTrigger = findNode(idle, (node) => node.props?.['data-dsh-tto-trigger'] !== undefined);
  assert.ok(idleTrigger);
  assert.equal(textOf(idleTrigger), '', '入口收起时只有图标，没有常驻文字');
  assert.equal(idleTrigger.props['aria-expanded'], 'false');
  assert.equal(findNode(idle, (node) => node.props?.['data-dsh-tto-panel'] !== undefined), undefined);

  react.__render([true, {
    session: { calls: 4, optimized: 1, savedChars: 1000, savedTokens: 300, recoveries: 0 },
    total: { calls: 12, optimized: 5, savedChars: 23456, savedTokens: 6789, recoveries: 3 },
    subagents: { count: 2, degraded: false },
  }, 0]);
  const open = Component({ sessionId: 's1' });
  const openTrigger = findNode(open, (node) => node.props?.['data-dsh-tto-trigger'] !== undefined);
  assert.equal(openTrigger.props['aria-expanded'], 'true');
  const tooltip = findNode(open, (node) => node.type === 'Tooltip');
  assert.ok(tooltip);
  assert.equal(tooltip.props.side, 'top');
  assert.equal(tooltip.props.portal, true);
  const panel = findNode(open, (node) => node.props?.['data-dsh-tto-panel'] !== undefined);
  assert.ok(panel);
  assert.match(textOf(panel), /工具结果优化/);
  assert.match(textOf(panel), /23\.5K/);
  assert.match(textOf(panel), /≈6\.8K/);
  assert.match(textOf(panel), /5\/12/);
  assert.match(textOf(panel), /可恢复/);
  assert.match(textOf(panel), /含 2 个子代理/);
  react.__render([true, {
    session: null,
    total: { calls: 3, optimized: 1, savedChars: 500, savedTokens: 120, recoveries: 0 },
    subagents: { count: 0, degraded: true, error: 'subagents service unavailable' },
  }, 0]);
  const degradedOpen = Component({ sessionId: 's1' });
  const degradedPanel = findNode(degradedOpen, (node) => node.props?.['data-dsh-tto-panel'] !== undefined);
  assert.match(textOf(degradedPanel), /子代理统计不可用/);

  react.__render([true, null, 0]);
  const emptyOpen = Component({ sessionId: 's1' });
  const emptyPanel = findNode(emptyOpen, (node) => node.props?.['data-dsh-tto-panel'] !== undefined);
  assert.match(textOf(emptyPanel), /本会话暂无优化的工具结果/);
});

test('会话树聚合：根会话 + 后代子代理，缺失服务/诊断降级', async () => {
  const byId = {
    root: { calls: 4, optimized: 1, savedChars: 1000, savedTokens: 300, recoveries: 0 },
    child: { calls: 3, optimized: 2, savedChars: 2000, savedTokens: 600, recoveries: 1 },
    child2: { calls: 2, optimized: 1, savedChars: 300, savedTokens: 100, recoveries: 0 },
  };
  const statsService = {
    session(id) {
      return Object.hasOwn(byId, id) ? byId[id] : null;
    },
  };
  const ctx = {
    get(name) {
      if (name !== 'subagents') return undefined;
      return {
        async listDescendants(id) {
          assert.equal(id, 'root');
          return [
            { kind: 'child', id: 'child', depth: 1 },
            { kind: 'child', id: 'missing', depth: 1 },
            { kind: 'diagnostic', id: 'bad', parentId: 'root', depth: 1, reason: 'unavailable' },
            { kind: 'child', id: 'child', depth: 2 },
            { kind: 'child', id: 'child2', depth: 1 },
            { kind: 'child', id: 'root', depth: 0 },
          ];
        },
      };
    },
  };
  const aggregate = await aggregateSessionStats(ctx, statsService, 'root');
  assert.equal(aggregate.root.optimized, 1);
  assert.equal(aggregate.total.calls, 9);
  assert.equal(aggregate.total.optimized, 4);
  assert.equal(aggregate.total.savedChars, 3300);
  assert.equal(aggregate.total.savedTokens, 1000);
  assert.equal(aggregate.total.recoveries, 1);
  assert.equal(aggregate.subagents.count, 2);
  assert.equal(aggregate.subagents.listed, 3);
  assert.equal(aggregate.subagents.diagnostics, 1);
  assert.equal(aggregate.subagents.degraded, true);
  assert.match(aggregate.subagents.error, /some subagent sessions unavailable/);

  const noService = await aggregateSessionStats({ get: () => undefined }, statsService, 'root');
  assert.equal(noService.root.optimized, 1);
  assert.equal(noService.total.optimized, 1);
  assert.equal(noService.subagents.degraded, true);
  assert.match(noService.subagents.error, /subagents service unavailable/);

  const failing = await aggregateSessionStats({
    get: () => ({ async listDescendants() { throw new Error('listing failed'); } }),
  }, statsService, 'root');
  assert.equal(failing.total.optimized, 1);
  assert.equal(failing.subagents.degraded, true);
  assert.match(failing.subagents.error, /listing failed/);
});

test('统计持久化：重启后按 profile 恢复会话计数（仅计数与会话 id）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tto-persist-'));
  const oldHome = process.env.DSH_HOME;
  const oldProfile = process.env.DSH_PROFILE;
  // 真实 Host 进程不继承 DSH_PROFILE；这里故意给错误环境值，验证优先采用 profileContext。
  process.env.DSH_HOME = join(dir, 'env-home');
  process.env.DSH_PROFILE = 'env-ignored';
  const makeCtx = () => {
    const listeners = [];
    const effects = [];
    const provided = new Map();
    return {
      listeners,
      effects,
      provided,
      ctx: {
        on(event, handler, options) {
          listeners.push({ event, handler, options });
          return () => {};
        },
        effect(register, label) {
          effects.push({ label, cleanup: register() });
          return () => {};
        },
        provide(name, value) {
          provided.set(name, value);
          return () => provided.delete(name);
        },
        get(name) {
          if (name === 'profileContext') return { name: 'persist-test', home: dir };
          return undefined;
        },
        logger: { info() {}, warn() {} },
      },
    };
  };
  try {
    const first = makeCtx();
    apply(first.ctx, { inlineChars: 400, recovery: 'hint', persistStats: true });
    const handler = first.listeners.find((item) => item.event === 'tools/post-execute')?.handler;
    assert.ok(typeof handler === 'function');
    const big = Array.from({ length: 80 }, (_, index) => `row ${index} ${'x'.repeat(20)}`).join('\n');
    const decision = await handler(
      { name: 'bash', agent: { id: 'session-persist' } },
      { isError: false, content: [{ type: 'text', text: big }] },
      async () => ({ kind: 'accept' }),
    );
    assert.equal(decision.kind, 'accept');
    assert.ok(first.provided.get('toolTokenOptimizerStats').session('session-persist').optimized > 0);
    for (const item of first.effects) {
      if (item.label === 'tool-token-optimizer: stats persistence' && typeof item.cleanup === 'function') {
        item.cleanup();
      }
    }
    const file = join(dir, 'tto', 'stats-persist-test.json');
    assert.equal(existsSync(file), true);
    assert.equal(statSync(file).mode & 0o777, 0o600, '统计文件权限 0600');
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(saved.version, 1);
    assert.equal(saved.sessions.length, 1);
    assert.equal(saved.sessions[0][0], 'session-persist');
    assert.equal(saved.sessions[0][1].optimized, 1);
    assert.equal(JSON.stringify(saved).includes('row 0'), false, '不保存工具结果正文');
    assert.equal(existsSync(join(dir, 'env-home', 'tto', 'stats-env-ignored.json')), false, '不采用错误 env profile');

    const second = makeCtx();
    apply(second.ctx, { inlineChars: 400, recovery: 'hint', persistStats: true });
    const service = second.provided.get('toolTokenOptimizerStats');
    assert.equal(service.session('session-persist').optimized, 1);
    assert.equal(service.snapshot().calls, 1);
    for (const item of second.effects) {
      if (item.label === 'tool-token-optimizer: stats persistence' && typeof item.cleanup === 'function') {
        item.cleanup();
      }
    }
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = oldHome;
    if (oldProfile === undefined) delete process.env.DSH_PROFILE;
    else process.env.DSH_PROFILE = oldProfile;
    rmSync(dir, { recursive: true, force: true });
  }
});
