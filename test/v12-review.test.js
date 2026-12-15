/**
 * 第二轮评审回归测试：长首行+长末行尾部记账、含空格恢复路径、整块说明计数、
 * 真实 read 信封、losslessNormalize 极小预算闸门、replay-core 默认值/归因、
 * spill 临时文件与 store 释放、logger 异常隔离。
 *
 * @module dsh-tool-token-optimizer/test/v12-review
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../lib/index.js';
import { optimizeResult } from '../lib/policy.js';
import { applyPolicy, isolatedSteps } from '../lib/replay-core.js';
import { findRecoveryPath, retainContent, retainMiddle } from '../lib/retain.js';
import { createRecoveryStore, discardSpillPath } from '../lib/spill.js';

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

test('长首行 + 长末行：尾部裁剪计入 tailChars，仍保留头尾且不越界', () => {
  const middle = Array.from({ length: 30 }, (_, index) => `middle line ${index} ${'m'.repeat(30)}`);
  const text = [`HEAD${'A'.repeat(1000)}`, ...middle, `SUMMARY${'B'.repeat(1000)}THE-END`].join('\n');
  const result = retainMiddle(text, { ...OPTIONS, maxChars: 800, tool: 'bash', recovery: 'hint' });
  assert.equal(result.changed, true, '不能退化成整块说明或 unchanged');
  assert.ok(result.text.length <= 800, `实际 ${result.text.length}`);
  assert.ok(result.text.includes('HEAD'), '头标记必须保留');
  assert.ok(result.text.includes('SUMMARY'), '尾标记开头必须保留');
  assert.ok(result.text.includes('THE-END'), '尾标记结尾必须保留');
  assert.match(result.text, /\[…\] omitted \d+ chars/);
  const notice = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(result.text);
  assert.ok(notice !== null);
  assert.equal(Number(notice[1]) + result.text.length, Number(notice[3]));
  assert.equal(Number(notice[3]), text.length);
});

test('recoveryDir 含空格：最终说明包含完整可读路径，文件不会被误删', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tto space '));
  try {
    const store = createRecoveryStore({ dir });
    const text = Array.from({ length: 200 }, (_, index) => `row ${index} ${'v'.repeat(40)}`).join('\n');
    const result = retainMiddle(text, {
      ...OPTIONS,
      maxChars: 700,
      tool: 'bash',
      recovery: 're-run this command',
      recordOmitted: store.record,
    });
    assert.equal(result.changed, true);
    const noticeLine = result.text.split('\n').find((line) => line.includes('[…] omitted'));
    assert.ok(noticeLine !== undefined);
    const marker = noticeLine.lastIndexOf('middle: ');
    assert.ok(marker >= 0, noticeLine);
    const path = noticeLine.slice(marker + 'middle: '.length);
    assert.ok(path.includes(' '), `路径应包含空格: ${path}`);
    assert.ok(existsSync(path), `说明里的路径必须存在: ${path}`);
    assert.equal(readFileSync(path, 'utf8').length > 0, true);
    assert.equal(findRecoveryPath(result.text), path);

    // 单行结果同样不能被路径解析误删
    const line = `HEAD${'x'.repeat(5000)}TAIL`;
    const single = retainMiddle(line, {
      ...OPTIONS,
      maxChars: 500,
      tool: 'bash',
      recovery: 're-run this command',
      recordOmitted: store.record,
    });
    assert.equal(single.changed, true);
    const singleLineNotice = single.text.split('\n').find((entry) => entry.includes('[…] omitted'));
    const singlePath = singleLineNotice.slice(singleLineNotice.lastIndexOf('middle: ') + 'middle: '.length);
    assert.ok(singlePath.includes(' '));
    assert.ok(existsSync(singlePath), '单行结果的路径同样必须存在');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('findRecoveryPath 兼容含空格的路径（本插件 / DSH 各种通知格式）', () => {
  assert.equal(
    findRecoveryPath('x\n[…] omitted 10 chars / 1 lines of 20; middle: /tmp/a b/spill/c.txt'),
    '/tmp/a b/spill/c.txt',
  );
  assert.equal(
    findRecoveryPath('x\n[output truncated; full output: /tmp/a b/file.log]'),
    '/tmp/a b/file.log',
  );
  assert.equal(
    findRecoveryPath('x\n(Full formatted result stored at: /tmp/a b/my file.txt. Use read with offset/limit.)'),
    '/tmp/a b/my file.txt',
  );
  assert.equal(
    findRecoveryPath('x\n(Full grep result stored at: /tmp/a b/g file.txt. Use read.)'),
    '/tmp/a b/g file.txt',
  );
  assert.equal(
    findRecoveryPath('x\n\nFull text: /tmp/a b/full.txt — read it with offset/limit'),
    '/tmp/a b/full.txt',
  );
});

test('整块说明计数自洽：chars + 成品长度 == of N', () => {
  const text = Array.from({ length: 8 }, (_, index) => `line ${index} ${'q'.repeat(60)}`).join('\n');
  const result = retainContent([{ type: 'text', text }], {
    ...OPTIONS,
    maxChars: 120,
    recovery: 're-run this command',
  });
  assert.equal(result.changed, true);
  const out = result.content[0].text;
  assert.match(out, /^\[…\] omitted \d+ chars \/ 8 lines of \d+; /);
  const notice = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(out);
  assert.ok(notice !== null);
  assert.equal(Number(notice[1]) + out.length, Number(notice[3]), `${out}`);
  assert.equal(Number(notice[3]), text.length);
  assert.equal(Number(notice[2]), 8);
});

test('真实 read 信封：footer 前空行不抑制文件行号区间，计数与区间同源', () => {
  const lines = ['<path>/tmp/demo.js</path>', '<type>file</type>', '<content>'];
  for (let index = 1; index <= 120; index += 1) {
    lines.push(`${index}: const value${index} = compute(${index});`);
  }
  lines.push('', '(End of file - total 120 lines)', '</content>');
  const text = lines.join('\n');
  const result = optimizeResult(
    { tool: 'read', content: [{ type: 'text', text }], isError: false },
    { ...OPTIONS, inlineChars: 900 },
  );
  assert.equal(result.changed, true);
  const out = result.content[0].text;
  assert.ok(out.includes('<path>/tmp/demo.js</path>'));
  assert.ok(out.includes('(End of file - total 120 lines)'));
  const notice = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(out);
  assert.ok(notice !== null, out);
  assert.equal(Number(notice[1]) + out.length, Number(notice[3]));
  assert.equal(Number(notice[3]), text.length);
  const range = /; file lines ([^;]+)/.exec(out)?.[1];
  assert.ok(range !== undefined, `真实 read 格式必须给出 file lines 区间: ${out.slice(-200)}`);
  let span = 0;
  for (const part of range.split(', ')) {
    const [from, to] = part.split('-').map(Number);
    span += (to ?? from) - from + 1;
  }
  assert.equal(span, Number(notice[2]), 'read 文件行号区间跨度必须等于 lines');
});

test('losslessNormalize=true 极小预算：changed ⇒ 最终文本长度 ≤ budget', () => {
  const raw = 'a\r\nb   \r\n'.repeat(10);
  for (const budget of [5, 20, 50, 100]) {
    const result = optimizeResult(
      { tool: 'bash', content: [{ type: 'text', text: raw }], isError: false },
      { ...OPTIONS, inlineChars: budget, losslessNormalize: true },
    );
    const text = result.content
      .filter((block) => block?.type === 'text')
      .reduce((sum, block) => sum + block.text.length, 0);
    if (result.changed) {
      assert.ok(text <= budget, `budget ${budget}: changed 结果长度 ${text} 超预算`);
    }
  }
  const tiny = optimizeResult(
    { tool: 'bash', content: [{ type: 'text', text: raw }], isError: false },
    { ...OPTIONS, inlineChars: 20, losslessNormalize: true },
  );
  assert.equal(tiny.changed, false, '极小预算装不下裁剪时应退回 unchanged 而不是超预算 changed');
});

test('replay-core：默认预算与插件一致（1200/480），isolatedSteps 单变换归因', () => {
  const text = Array.from({ length: 65 }, (_, index) => `line ${index} ${'v'.repeat(12)}`).join('\n');
  assert.ok(text.length > 1200 && text.length < 1600);
  const row = { tool: 'bash', content: [{ type: 'text', text }], isError: false };
  const applied = applyPolicy(row);
  assert.ok(
    applied.saved > 0 && applied.steps.includes('retain-middle'),
    '默认预算应是 1200：>1200 的结果会被裁剪',
  );
  const after = applied.content
    .filter((block) => block?.type === 'text')
    .reduce((sum, block) => sum + block.text.length, 0);
  assert.ok(after <= 1200, `applyPolicy 默认预算下输出 ${after} 超 1200`);

  const steps = isolatedSteps({
    isError: false,
    text: `x\r\ny  \n${'same\n'.repeat(6)}`,
  });
  const names = steps.map((step) => step.name);
  assert.ok(names.includes('newlines'), names.join(','));
  assert.ok(names.includes('trailing-spaces'), names.join(','));
  assert.ok(names.includes('duplicate-runs'), names.join(','));
  assert.equal(names.includes('json-break'), false, '不存在的 json-break 不应再出现');
  for (const step of steps) assert.ok(step.saved > 0);
});

test('spill 卫生：临时文件清理、store dispose 释放、已存在目录不改权限', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tto-hygiene-'));
  try {
    chmodSync(dir, 0o755);
    const store = createRecoveryStore({ dir });
    const path = store.record('content');
    assert.ok(path && existsSync(path));
    assert.equal(statSync(dir).mode & 0o777, 0o755, '已存在的用户目录不应被无条件 chmod');
    assert.equal(statSync(join(dir, 'spill')).mode & 0o777, 0o700, '自建 spill 目录应为 0700');
    assert.equal(statSync(path).mode & 0o777, 0o600);

    const storeDir = join(dir, 'spill');
    const oldTemp = join(storeDir, '.tmp-123-0123456789ab');
    const oldSentinelTemp = join(storeDir, '.sentinel-456-01234567');
    const freshTemp = join(storeDir, '.tmp-789-0123456789ac');
    const foreignTemp = join(storeDir, '.tmp-foreign');
    writeFileSync(oldTemp, 'tmp');
    writeFileSync(oldSentinelTemp, 'tmp');
    writeFileSync(freshTemp, 'tmp');
    writeFileSync(foreignTemp, 'not ours');
    const old = new Date(Date.now() - 60 * 60 * 1000);
    for (const file of [oldTemp, oldSentinelTemp, foreignTemp]) utimesSync(file, old, old);
    assert.equal(store.sweep(), true);
    assert.equal(existsSync(oldTemp), false, '过期 .tmp-* 残留应清理');
    assert.equal(existsSync(oldSentinelTemp), false, '过期 .sentinel-* 残留应清理');
    assert.equal(existsSync(freshTemp), false, '受管命名的临时残留也应清理');
    assert.equal(existsSync(foreignTemp), true, '非本插件命名文件不得清理');

    // dispose 从 activeStores 移除，但不应删除已经落盘的文件
    store.dispose();
    assert.equal(store.record('after dispose'), null);
    assert.equal(store.sweep(), false);
    assert.equal(discardSpillPath(path), false);
    assert.equal(existsSync(path), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('logger 抛错也不影响 apply / handler / dispose', async () => {
  const listeners = [];
  const disposers = [];
  const ctx = {
    on(event, handler, options) {
      listeners.push({ event, handler, options });
      return () => {};
    },
    effect(register) {
      disposers.push(register());
      return () => {};
    },
    logger: {
      info() {
        throw new Error('logger info boom');
      },
      warn() {
        throw new Error('logger warn boom');
      },
    },
  };
  assert.doesNotThrow(() => apply(ctx, { inlineChars: 400, logSavings: true }));
  const handler = listeners.find((item) => item.event === 'tools/post-execute')?.handler;
  assert.ok(handler !== undefined);
  const text = Array.from({ length: 100 }, (_, index) => `line ${index} ${'x'.repeat(30)}`).join('\n');
  const decision = await handler(
    { name: 'bash' },
    { isError: false, content: [{ type: 'text', text }] },
    async () => ({ kind: 'accept' }),
  );
  assert.equal(decision.kind, 'accept');
  assert.ok(decision.content[0].text.length < text.length);
  assert.doesNotThrow(() => {
    for (const dispose of disposers) if (typeof dispose === 'function') dispose();
  });
  assert.doesNotThrow(() =>
    apply(
      {
        on() {
          throw new Error('no listeners');
        },
        logger: {
          warn() {
            throw new Error('logger warn boom');
          },
        },
      },
      {},
    ),
  );
});

test('数字位数边界回归：2051 字符 4 行与单行 2046 默认 1200 下不退化为整块说明', () => {
  const middle = ['mid-a-1234567', 'mid-b-1234567'];
  const fourLines = ['HEAD' + 'A'.repeat(1175), ...middle, 'SUMMARY' + 'B'.repeat(829) + 'THE-END'].join('\n');
  assert.equal(fourLines.length, 2051);
  const result = optimizeResult(
    { tool: 'bash', content: [{ type: 'text', text: fourLines }], isError: false },
    { ...OPTIONS, inlineChars: 1200 },
  );
  const out = result.content[0].text;
  const notice = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(out);
  assert.equal(result.changed, true);
  assert.ok(out.length <= 1200 && out.length > 200, `长度 ${out.length}`);
  assert.ok(out.includes('HEAD') && out.includes('THE-END'));
  assert.ok(notice !== null);
  assert.equal(Number(notice[1]) + out.length, Number(notice[3]));
  assert.equal(Number(notice[3]), 2051);

  const single = `HEAD${'S'.repeat(1000)}TAIL${'X'.repeat(1035)}END`;
  assert.equal(single.length, 2046);
  const singleResult = optimizeResult(
    { tool: 'bash', content: [{ type: 'text', text: single }], isError: false },
    { ...OPTIONS, inlineChars: 1200 },
  );
  const singleOut = singleResult.content[0].text;
  const singleNotice = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(singleOut);
  assert.equal(singleResult.changed, true);
  assert.ok(singleOut.length <= 1200 && singleOut.startsWith('HEAD') && singleOut.endsWith('END'));
  assert.ok(singleNotice !== null);
  assert.equal(Number(singleNotice[1]) + singleOut.length, Number(singleNotice[3]));
  assert.equal(Number(singleNotice[3]), 2046);

  // findRecoveryPath 不把普通代码/日志里的 middle: 当路径
  assert.equal(findRecoveryPath('const x = `middle: /etc/hosts`;'), null);
});
