/**
 * v1.2.0 回归测试：多块恢复路径 / 硬上界 / 默认字节保真 / spill 安全 /
 * 只根注册 / 行号与计数自洽 / 代理对 / 配置 enum / 幂等。
 *
 * @module dsh-tool-token-optimizer/test/v12
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { clipBoth, clipHead, clipTail } from '../lib/clip.js';
import { apply } from '../lib/index.js';
import { optimizeResult } from '../lib/policy.js';
import { retainContent, retainMiddle } from '../lib/retain.js';
import { createRecoveryStore } from '../lib/spill.js';

const OPTIONS = {
  inlineChars: 2000,
  triggerRatio: 1,
  headRatio: 0.55,
  tailRatio: 0.35,
  minTailChars: 300,
  importantBudgetChars: 800,
  toolBudgets: {},
  minBlockChars: 400,
};

const textBlocks = (content) =>
  content.filter((block) => block?.type === 'text' && typeof block.text === 'string');

const totalTextLength = (content) =>
  textBlocks(content).reduce((sum, block) => sum + block.text.length, 0);

/** 检查字符串里没有孤立代理项。 */
function assertNoLoneSurrogate(value, label) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      assert.ok(next >= 0xdc00 && next <= 0xdfff, `${label}: 孤立高位代理 @${index}`);
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      const previous = value.charCodeAt(index - 1);
      assert.ok(previous >= 0xd800 && previous <= 0xdbff, `${label}: 孤立低位代理 @${index}`);
    }
  }
}

test('多块 + spill：每条说明都包含完整可取回路径，且总长严格不超预算', () => {
  for (const [count, budget] of [[13, 2000], [50, 2000], [50, 500], [100, 1200]]) {
    const dir = mkdtempSync(join(tmpdir(), 'tto-v12-multi-'));
    try {
      const store = createRecoveryStore({ dir });
      const blocks = Array.from({ length: count }, (_, index) => ({
        type: 'text',
        text: `${index}:${'x'.repeat(998)}`,
      }));
      const result = retainContent(blocks, {
        ...OPTIONS,
        maxChars: budget,
        minBlockChars: 400,
        recordOmitted: store.record,
        recovery: 're-run this command (optionally piped) to see any range',
      });
      assert.equal(result.changed, true);
      assert.ok(totalTextLength(result.content) <= budget, `${count} 块 @ ${budget}: 超出预算`);
      const paths = [];
      for (const block of textBlocks(result.content)) {
        assert.ok(block.text.length <= budget);
        for (const match of block.text.matchAll(/middle: (\S+)/g)) {
          paths.push(match[1]);
        }
        if (block.text.includes('[…] omitted')) {
          assert.ok(
            block.text.includes('middle: ') || block.text.includes('re-run'),
            `说明行必须有可见的取回途径: ${block.text.slice(0, 120)}`,
          );
        }
      }
      assert.ok(paths.length > 0, '启用 spill 且预算足够时应给出路径');
      for (const path of paths) {
        assert.ok(existsSync(path), `说明里的路径必须真实存在: ${path}`);
        assert.ok(normalize(readFileSync(path, 'utf8')).length > 0);
        assert.ok(blockContainsPath(textBlocks(result.content), path), '路径必须完整出现在某个文本块里');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function normalize(text) {
  return text.replace(/\s+/g, '');
}

function blockContainsPath(blocks, path) {
  return blocks.some((block) => block.text.includes(path));
}

test('多块属性：1-100 块 / 多档预算 / 单行超长 / 空块 / 富内容邻居都不越界且保留富内容', () => {
  const counts = [1, 2, 3, 5, 8, 13, 20, 50, 100];
  const budgets = [40, 120, 200, 500, 1200, 2000];
  for (const count of counts) {
    for (const budget of budgets) {
      const dir = mkdtempSync(join(tmpdir(), 'tto-v12-prop-'));
      try {
        const store = createRecoveryStore({ dir });
        const image = { type: 'image', attachment: { mediaId: 'm1' } };
        const content = [];
        for (let index = 0; index < count; index += 1) {
          if (index % 4 === 0) content.push({ type: 'text', text: '' });
          content.push({
            type: 'text',
            text:
              index % 11 === 0
                ? `long-${index}:${'y'.repeat(3000)}`
                : `line-${index}\n${'z'.repeat(40 + ((index * 37) % 300))}`,
          });
          if (index % 7 === 0) content.push(image);
        }
        const result = retainContent(content, {
          ...OPTIONS,
          maxChars: budget,
          minBlockChars: 400,
          recordOmitted: store.record,
          recovery: 're-run this command (optionally piped) to see any range',
        });
        assert.equal(
          result.content.filter((block) => block.type === 'image').length,
          content.filter((block) => block.type === 'image').length,
          `${count} 块 @ ${budget}: 富内容块不得丢失`,
        );
        const textTotal = totalTextLength(result.content);
        if (result.changed) {
          assert.ok(textTotal <= budget, `${count} 块 @ ${budget}: 总长 ${textTotal} 超预算`);
          for (const block of textBlocks(result.content)) {
            for (const match of block.text.matchAll(/middle: (\S+)/g)) {
              assert.ok(existsSync(match[1]), `路径必须存在: ${match[1]}`);
              assert.ok(!match[1].endsWith('…'), '路径不能带省略号');
            }
          }
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }
});

test('路径放不进预算时不写盘，退回可用 hint', () => {
  const home = mkdtempSync(join(tmpdir(), 'tto-v12-long-'));
  try {
    const deep = join(home, 'a'.repeat(120), 'b'.repeat(120), 'c'.repeat(120));
    const store = createRecoveryStore({ dir: deep });
    const text = Array.from({ length: 300 }, (_, index) => `row ${index} ${'v'.repeat(40)}`).join('\n');
    const result = retainMiddle(text, {
      ...OPTIONS,
      maxChars: 400,
      tool: 'bash',
      recordOmitted: store.record,
      recovery: 're-run this command (optionally piped) to see any range',
    });
    assert.equal(result.changed, true);
    assert.ok(result.text.length <= 400);
    assert.match(result.text, /re-run this command/);
    assert.doesNotMatch(result.text, /middle: /);
    const spillDir = join(deep, 'spill');
    assert.equal(
      existsSync(spillDir) && readdirSync(spillDir).some((name) => /^[0-9a-f]{16}\.txt$/.test(name)),
      false,
      '路径放不下时不得落盘',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('默认不改写原文字节：CRLF / 裸 CR / 行尾空白 / 多空行在预算内逐字节保留', () => {
  const raw = 'a\r\nb   \r\nprogress 10%\rprogress 100%\r\n\r\n\r\n\r\n\r\nc\t\n';
  const result = optimizeResult(
    { tool: 'bash', content: [{ type: 'text', text: raw }], isError: false },
    OPTIONS,
  );
  assert.equal(result.changed, false);
  assert.equal(result.content[0].text, raw);
  assert.equal(JSON.stringify(result.content[0].text), JSON.stringify(raw));

  // 超预算时，头尾仍是原文的逐字节片段，唯一改写处是明确标注的省略说明。
  const big = `HEAD\r\n${Array.from({ length: 200 }, (_, index) => `line ${index}  \r`).join('\r\n')}\r\nTAIL`;
  const trimmed = optimizeResult(
    { tool: 'bash', content: [{ type: 'text', text: big }], isError: false },
    OPTIONS,
  );
  assert.equal(trimmed.changed, true);
  assert.ok(trimmed.content[0].text.startsWith('HEAD\r\n'));
  assert.ok(trimmed.content[0].text.includes('TAIL'));
  assert.match(trimmed.content[0].text, /\[…\] omitted \d+ chars/);
});

test('losslessNormalize 显式开启时才做可选规范化', () => {
  const raw = 'a\r\nb   \r\n\r\n\r\n\r\n\r\n';
  const off = optimizeResult(
    { tool: 'bash', content: [{ type: 'text', text: raw }], isError: false },
    OPTIONS,
  );
  assert.equal(off.changed, false);
  const on = optimizeResult(
    { tool: 'bash', content: [{ type: 'text', text: raw }], isError: false },
    { ...OPTIONS, losslessNormalize: true },
  );
  assert.equal(on.changed, true);
  assert.equal(on.content[0].text.includes('\r'), false);
});

test('spill 安全：独立目录、sentinel、权限、命名过滤、原子写入与 maxBytes=0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tto-v12-spill-'));
  try {
    // 根目录里原有文件一律不能被当成垃圾清理
    const foreignRoot = join(dir, 'keep.txt');
    writeFileSync(foreignRoot, 'keep');
    const store = createRecoveryStore({ dir, maxBytes: 1024 });
    assert.equal(store.record(''), null);
    const path = store.record('hello\nworld');
    assert.ok(typeof path === 'string' && existsSync(path));
    assert.equal(store.pathFor('hello\nworld'), path, '内容寻址路径可预检');
    assert.equal(dirname(path), join(dir, 'spill'));
    assert.equal(statSync(join(dir, 'spill')).mode & 0o777, 0o700);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(readFileSync(path, 'utf8'), 'hello\nworld');
    assert.equal(readFileSync(foreignRoot, 'utf8'), 'keep');
    assert.ok(existsSync(join(dir, 'spill', '.dsh-tto-spill')), '必须有归属 sentinel');

    // 目录里的非本插件命名文件在 sweep 时不会被删
    const storeDir = join(dir, 'spill');
    const decoy = join(storeDir, 'notes.txt');
    const nearMiss = join(storeDir, '0123456789abcde.txt');
    const wrongExt = join(storeDir, '0123456789abcdef.log');
    writeFileSync(decoy, 'notes');
    writeFileSync(nearMiss, 'near');
    writeFileSync(wrongExt, 'wrong');
    for (const file of [path, decoy, nearMiss, wrongExt]) {
      const old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
      utimesSync(file, old, old);
    }
    assert.equal(store.sweep(), true);
    assert.equal(existsSync(path), false, '过期且命名的受管文件应被清理');
    for (const file of [decoy, nearMiss, wrongExt, foreignRoot]) {
      assert.equal(existsSync(file), true, `非受管文件必须保留: ${file}`);
    }

    // maxBytes=0：不写盘，也不返回路径
    const zeroDir = join(dir, 'zero');
    const zero = createRecoveryStore({ dir: zeroDir, maxBytes: 0 });
    assert.equal(zero.record('anything'), null);
    assert.equal(existsSync(join(zeroDir, 'spill')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('spill 安全：拒绝符号链接、未认证目录与篡改 sentinel；TTL/间隔清理与总量上限', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tto-v12-spill2-'));
  try {
    const outside = join(dir, 'outside.txt');
    writeFileSync(outside, 'outside');

    // 目录已存在但没有 sentinel 且非空：拒绝接管，不删除任何东西
    const foreignDir = join(dir, 'foreign');
    mkdirSync(join(foreignDir, 'spill'), { recursive: true });
    const foreignFile = join(foreignDir, 'spill', '0123456789abcdef.txt');
    writeFileSync(foreignFile, 'not ours');
    const foreignStore = createRecoveryStore({ dir: foreignDir });
    assert.equal(foreignStore.record('x'), null);
    assert.equal(foreignStore.sweep(), false);
    assert.equal(existsSync(foreignFile), true);

    const workDir = join(dir, 'work');
    let clock = Date.now();
    const store = createRecoveryStore({ dir: workDir, ttlHours: 1, now: () => clock });
    const first = store.record('first');
    assert.ok(first);
    const storeDir = join(workDir, 'spill');

    // 符号链接：sweep 跳过受管名字的符号链接，绝不删目标文件
    const link = join(storeDir, '1111111111111111.txt');
    symlinkSync(outside, link);
    // record 的目标被换成符号链接时拒绝写
    const targetPath = store.pathFor('evil');
    symlinkSync(outside, targetPath);
    assert.equal(store.record('evil'), null);
    assert.equal(readFileSync(outside, 'utf8'), 'outside');

    // 间隔未到不清理；到期后首写触发清理
    const oldFile = join(storeDir, '2222222222222222.txt');
    writeFileSync(oldFile, 'old');
    const old = new Date(clock - 2 * 3600 * 1000);
    utimesSync(oldFile, old, old);
    clock += 60 * 1000;
    const second = store.record('second');
    assert.ok(second);
    assert.equal(existsSync(oldFile), true, '5 分钟间隔内不应清理');
    clock += 6 * 60 * 1000;
    const third = store.record('third');
    assert.ok(third);
    assert.equal(existsSync(oldFile), false, '间隔清理应删掉过期受管文件');
    assert.equal(existsSync(outside), true, '符号链接指向的目标绝不能删除');
    assert.equal(existsSync(link), true, '符号链接本身也不该被当成普通文件处理');

    // 总量上限按最旧优先清理
    const capDir = join(dir, 'cap');
    const cap = createRecoveryStore({ dir: capDir, maxBytes: 90 });
    const a = cap.record('a'.repeat(50));
    assert.ok(a);
    const past = new Date(Date.now() - 100000);
    utimesSync(a, past, past);
    const b = cap.record('b'.repeat(50));
    // 写入后首次清理已发生；再显式 sweep 保证按上限收敛
    cap.sweep();
    assert.ok(b && existsSync(b));
    assert.equal(existsSync(a), false, '超出 maxBytes 时先删最旧文件');

    // sentinel 被篡改：拒绝写与清理
    const marker = join(storeDir, '.dsh-tto-spill');
    writeFileSync(marker, 'tampered');
    const beforeCount = readdirSync(storeDir).length;
    assert.equal(store.record('after tamper'), null);
    assert.equal(store.sweep(), false);
    assert.equal(readdirSync(storeDir).length, beforeCount);
    assert.equal(readFileSync(outside, 'utf8'), 'outside');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('只根注册：插件不监听 agent/created，不调用 agent.ctx.inject，卸载由 root ctx 管理', () => {
  const listeners = [];
  const logs = [];
  const disposers = [];
  const agentInjectCalls = { count: 0 };
  const rootInjections = [];
  const agentCtx = {
    listeners: [],
    on(event, handler, options) {
      this.listeners.push({ event, handler, options });
    },
    inject() {
      agentInjectCalls.count += 1;
      return { dispose: async () => {} };
    },
    effect() {},
    logger: { info() {}, warn() {} },
  };
  const ctx = {
    on(event, handler, options) {
      listeners.push({ event, handler, options });
      return () => {};
    },
    effect(register, label) {
      disposers.push({ label, dispose: register() });
      return () => {};
    },
    inject(services) {
      rootInjections.push(services);
      return { dispose: async () => {} };
    },
    agents: { list: () => [{ id: 'agent-1', ctx: agentCtx }] },
    logger: { info: (message) => logs.push(message), warn: (message) => logs.push(message) },
  };
  apply(ctx, { inlineChars: 800 });
  assert.equal(listeners.filter((item) => item.event === 'tools/post-execute').length, 1);
  assert.equal(listeners.some((item) => item.event === 'agent/created'), false);
  assert.equal(agentCtx.listeners.length, 0);
  assert.deepEqual(rootInjections, [['webServer']]);
  assert.equal(agentInjectCalls.count, 0);
  // 模拟 agent/created：插件没有监听器，因此不会往 agent 上挂任何东西
  for (const item of listeners) if (item.event === 'agent/created') item.handler({ agent: { id: 'agent-2', ctx: agentCtx } });
  assert.equal(agentCtx.listeners.length, 0);
  for (const item of disposers) item.dispose();
});

test('行号/计数自洽：末行截断、空行、read 文件行号区间与错误行保底', () => {
  const options = { ...OPTIONS, maxChars: 500, tool: 'bash', recovery: 'hint' };
  const filler = Array.from({ length: 80 }, (_, index) => `line ${index + 1} ${'f'.repeat(40)}`);
  const last = `SUMMARY: FINAL ${'x'.repeat(1200)} THE-END`;
  const text = [...filler, last].join('\n');
  const result = retainMiddle(text, options);
  assert.equal(result.changed, true);
  assert.ok(result.text.length <= 500);
  assert.ok(result.text.includes('THE-END'));
  const notice = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(result.text);
  assert.ok(notice !== null);
  const chars = Number(notice[1]);
  const lines = Number(notice[2]);
  const total = Number(notice[3]);
  assert.equal(total, text.length);
  assert.equal(chars + result.text.length, total);
  const ranges = /; lines ([^;]+)/.exec(result.text)?.[1];
  assert.ok(ranges !== undefined, '末行被截断时也必须给出省略区间');
  assert.match(ranges, /81$/, '被截断的第 81 行必须计入行号区间');
  let spanSum = 0;
  for (const part of ranges.split(', ')) {
    const [from, to] = part.split('-').map(Number);
    spanSum += (to ?? from) - from + 1;
  }
  assert.equal(spanSum, lines, '区间跨度必须与 lines 计数一致');

  // 空行（中段与尾部）都参与行号计数
  const blankLines = [];
  for (let index = 0; index < 140; index += 1) {
    blankLines.push(index % 3 === 0 ? '' : `row ${index} ${'b'.repeat(25)}`);
  }
  const blankText = `${blankLines.join('\n')}\n\n`;
  const blankResult = retainMiddle(blankText, { ...options, maxChars: 600 });
  assert.equal(blankResult.changed, true);
  const blankNotice = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(blankResult.text);
  assert.ok(blankNotice !== null);
  assert.equal(Number(blankNotice[1]) + blankResult.text.length, Number(blankNotice[3]));
  const blankRanges = /; lines ([^;]+)/.exec(blankResult.text)?.[1];
  if (blankRanges && !blankRanges.includes('more')) {
    let blankSum = 0;
    for (const part of blankRanges.split(', ')) {
      const [from, to] = part.split('-').map(Number);
      blankSum += (to ?? from) - from + 1;
    }
    assert.equal(blankSum, Number(blankNotice[2]), '空行场景的行号区间与行数也必须一致');
  }

  // read：文件行号区间（不是绝对行号），且省略行数 == 区间跨度
  const readLines = ['<path>/tmp/demo.js</path>', '<content>'];
  for (let index = 1; index <= 160; index += 1) {
    readLines.push(`${index}: const value${index} = ${index};`);
  }
  readLines.push('(End of file - total 160 lines)', '</content>');
  const readText = readLines.join('\n');
  const readResult = retainMiddle(readText, { ...options, maxChars: 700, tool: 'read' });
  assert.equal(readResult.changed, true);
  const readNotice = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(readResult.text);
  assert.ok(readNotice !== null);
  const readRanges = /; file lines ([^;]+)/.exec(readResult.text)?.[1];
  assert.ok(readRanges !== undefined, 'read 必须给出文件行号区间');
  let readSpan = 0;
  for (const part of readRanges.split(', ')) {
    const [from, to] = part.split('-').map(Number);
    readSpan += (to ?? from) - from + 1;
  }
  assert.equal(readSpan, Number(readNotice[2]), 'read 的文件行号区间跨度必须等于省略行数');
  assert.ok(Number(readRanges.split('-')[0]) < readLines.length, '必须是文件行号而不是绝对行号');

  // 可疑行优先级：预算紧张时优先保留 Error，警告先被丢弃
  const suspicious = [];
  for (let index = 0; index < 60; index += 1) {
    suspicious.push(`warning: deprecation ${index} ${'w'.repeat(20)}`);
    if (index === 30) suspicious.push(`Error: critical failure ${'e'.repeat(20)}`);
  }
  const suspiciousText = [
    ...Array.from({ length: 40 }, (_, index) => `head ${index}`),
    ...suspicious,
    ...Array.from({ length: 40 }, (_, index) => `tail ${index}`),
  ].join('\n');
  const errorResult = retainMiddle(suspiciousText, {
    ...options,
    maxChars: 1200,
    importantBudgetChars: 260,
  });
  assert.equal(errorResult.changed, true);
  assert.ok(errorResult.importantKept >= 1);
  assert.ok(
    errorResult.text.includes('Error: critical failure') ||
      /only in full text/.test(errorResult.text),
    '错误行要么内联保留，要么在说明里明确提到',
  );
  assert.ok(
    !errorResult.text.includes('Error: critical failure') ? /error line/.test(errorResult.text) : true,
  );
});

test('代理对：多行裁剪、摘要截断与 clip 三函数都不产生孤立代理', () => {
  const longError = `Error: ${'😀'.repeat(300)}`;
  const text = [
    '😀'.repeat(200),
    ...Array.from({ length: 40 }, (_, index) => `row ${index} 🚀${'🧪'.repeat(60)}`),
    longError,
    '🚀'.repeat(200),
  ].join('\n');
  for (const budget of [220, 400, 800, 1200]) {
    const result = retainMiddle(text, {
      ...OPTIONS,
      maxChars: budget,
      tool: 'bash',
      recovery: 're-read with offset/limit to see any range',
    });
    if (result.changed) {
      assert.ok(result.text.length <= budget);
      assertNoLoneSurrogate(result.text, `retain @${budget}`);
    }
  }
  for (const budget of [40, 80, 300]) {
    const input = '😀🚀🧪'.repeat(200);
    for (const fn of [clipHead, clipTail, clipBoth]) {
      const clipped = fn(input, budget);
      assert.ok(clipped.text.length <= budget, `${fn.name} @${budget}: ${clipped.text.length}`);
      assertNoLoneSurrogate(clipped.text, `${fn.name} @${budget}`);
    }
  }
});

test('幂等：多块裁剪成品再次输入不再改变，已是说明的文本逐字节放行', () => {
  const content = Array.from({ length: 20 }, (_, index) => ({
    type: 'text',
    text: `${index}: ${'k'.repeat(500)}\nError: boom ${index}`,
  }));
  const first = optimizeResult({ tool: 'bash', content, isError: false }, OPTIONS);
  assert.equal(first.changed, true);
  const second = optimizeResult({ tool: 'bash', content: first.content, isError: false }, OPTIONS);
  assert.equal(second.changed, false);
  assert.deepEqual(second.content, first.content);
});
