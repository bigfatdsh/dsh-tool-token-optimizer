/**
 * 第三轮回归：数字位数边界（99/100、999/1000、1000 切换）计数固定点、
 * findRecoveryPath 误匹配、importantBudgetRatio、低预算头部保留、
 * replay CLI/applyPolicy 预算同步。
 *
 * @module dsh-tool-token-optimizer/test/v12-boundary
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { optimizeResult } from '../lib/policy.js';
import { applyPolicy } from '../lib/replay-core.js';
import { findRecoveryPath, retainContent, retainMiddle } from '../lib/retain.js';

const OLD_OPTIONS = {
  inlineChars: 1200,
  triggerRatio: 1,
  headRatio: 0.55,
  tailRatio: 0.35,
  minTailChars: 300,
  importantBudgetChars: 480,
  toolBudgets: {},
  minBlockChars: 400,
};

const MIDDLE_OPTIONS = {
  headRatio: 0.55,
  tailRatio: 0.35,
  minTailChars: 300,
  importantBudgetChars: 480,
  tool: 'bash',
  recovery: 're-run this command (optionally piped) to see any range',
};

function assertNoticeArithmetic(text) {
  const notice = /\[…\] omitted (\d+) chars \/ (\d+) lines of (\d+)/.exec(text);
  assert.ok(notice !== null, `缺少省略说明: ${text.slice(0, 120)}`);
  const chars = Number(notice[1]);
  const total = Number(notice[3]);
  assert.equal(chars + text.length, total, `chars(${chars}) + len(${text.length}) != total(${total})`);
  return { chars, lines: Number(notice[2]), total };
}

test('数字边界：默认 1200 下 2051 字符 4 行不再退化为整块说明', () => {
  const middle = ['mid-a-1234567', 'mid-b-1234567'];
  const text = ['HEAD' + 'A'.repeat(1175), ...middle, 'SUMMARY' + 'B'.repeat(829) + 'THE-END'].join('\n');
  assert.equal(text.length, 2051);
  assert.equal(text.split('\n').length, 4);
  const result = optimizeResult(
    { tool: 'bash', content: [{ type: 'text', text }], isError: false },
    OLD_OPTIONS,
  );
  assert.equal(result.changed, true);
  const out = result.content[0].text;
  assert.ok(out.length <= 1200, `实际 ${out.length}`);
  assert.ok(out.includes('HEAD'), '头标记必须保留');
  assert.ok(out.includes('THE-END'), '尾标记必须保留');
  assert.ok(out.includes('SUMMARY'), '尾部开头必须保留');
  const { total } = assertNoticeArithmetic(out);
  assert.equal(total, 2051);
  // 不能退化成 97 字符左右的整块单行说明
  assert.ok(out.length > 200, `不应退化成整块说明: ${out}`);
});

test('数字边界参数化：retainMiddle 在 999/1000/1198/1200/1296 附近全部 changed 且计数自洽', () => {
  const middle = ['mid-a-1234567', 'mid-b-1234567'];
  const text = ['HEAD' + 'A'.repeat(1175), ...middle, 'SUMMARY' + 'B'.repeat(829) + 'THE-END'].join('\n');
  for (const budget of [999, 1000, 1198, 1199, 1200, 1201, 1295, 1296, 1297]) {
    const result = retainMiddle(text, { ...MIDDLE_OPTIONS, maxChars: budget });
    assert.equal(result.changed, true, `budget ${budget}: 不应 unchanged`);
    assert.ok(result.text.length <= budget, `budget ${budget}: ${result.text.length} 超预算`);
    assert.ok(result.text.includes('HEAD'), `budget ${budget}: 头丢失`);
    assert.ok(result.text.includes('THE-END'), `budget ${budget}: 尾丢失`);
    const { total } = assertNoticeArithmetic(result.text);
    assert.equal(total, text.length);
  }
});

test('单行结果数字边界：2046 字符在 1198-1201 预算下计数自洽且不丢头尾', () => {
  const text = `HEAD${'S'.repeat(1000)}TAIL${'X'.repeat(1035)}END`;
  assert.equal(text.length, 2046);
  for (const budget of [1198, 1199, 1200, 1201]) {
    const result = retainMiddle(text, { ...MIDDLE_OPTIONS, maxChars: budget });
    assert.equal(result.changed, true, `budget ${budget}`);
    assert.ok(result.text.length <= budget, `budget ${budget}: ${result.text.length} 超预算`);
    assert.ok(result.text.startsWith('HEAD'), `budget ${budget}: 头丢失`);
    assert.ok(result.text.endsWith('END'), `budget ${budget}: 尾丢失`);
    const { total } = assertNoticeArithmetic(result.text);
    assert.equal(total, text.length);
  }
});

test('数字边界 99/100：整块说明兜底同样收敛且不越界', () => {
  for (const total of [143, 144]) {
    const block = 'x'.repeat(total);
    const result = retainContent([{ type: 'text', text: block }], {
      ...OLD_OPTIONS,
      maxChars: 120,
      recovery: 'hint',
    });
    assert.equal(result.changed, true, `total ${total}`);
    const out = result.content[0].text;
    assert.ok(out.length <= 120);
    assert.ok(out.startsWith('[…] omitted'), out);
    const { chars, total: reported } = assertNoticeArithmetic(out);
    assert.equal(reported, total);
    assert.ok(chars === 99 || chars === 100, `total ${total}: chars=${chars}`);
  }
});

test('数字边界属性扫描：多行/单行/整块说明在密集预算下均满足算术与上界', () => {
  const multi = [
    'HEAD' + 'A'.repeat(1175),
    'mid-a-1234567',
    'mid-b-1234567',
    'SUMMARY' + 'B'.repeat(829) + 'THE-END',
  ].join('\n');
  for (let budget = 1150; budget <= 1350; budget += 1) {
    const result = retainMiddle(multi, { ...MIDDLE_OPTIONS, maxChars: budget });
    assert.equal(result.changed, true, `multi budget ${budget}`);
    assert.ok(result.text.length <= budget);
    const { total } = assertNoticeArithmetic(result.text);
    assert.equal(total, multi.length);
    assert.ok(result.text.includes('HEAD'));
    assert.ok(result.text.includes('THE-END'));
  }
  const single = `HEAD${'S'.repeat(1000)}TAIL${'X'.repeat(1035)}END`;
  for (let budget = 1100; budget <= 1300; budget += 1) {
    const result = retainMiddle(single, { ...MIDDLE_OPTIONS, maxChars: budget });
    assert.equal(result.changed, true, `single budget ${budget}`);
    assert.ok(result.text.length <= budget);
    const { total } = assertNoticeArithmetic(result.text);
    assert.equal(total, single.length);
    assert.ok(result.text.startsWith('HEAD'));
    assert.ok(result.text.endsWith('END'));
  }
  for (let total = 130; total <= 160; total += 1) {
    const result = retainContent([{ type: 'text', text: 'z'.repeat(total) }], {
      ...OLD_OPTIONS,
      maxChars: 120,
      recovery: 'hint',
    });
    if (!result.changed) continue;
    const out = result.content[0].text;
    assert.ok(out.length <= 120);
    const { total: reported } = assertNoticeArithmetic(out);
    assert.equal(reported, total);
  }
});

test('findRecoveryPath 不把普通 middle: 文本误当路径，且兼容真实通知格式', () => {
  // 普通代码/日志里的 middle: 不得误匹配
  assert.equal(findRecoveryPath('const x = `middle: /etc/hosts`;\nconsole.log(x);'), null);
  assert.equal(findRecoveryPath('some log\nmiddle: /etc/hosts\nmore'), null);
  assert.equal(
    findRecoveryPath('prefix […] omitted 10 chars / 1 lines of 20; middle: /etc/hosts'),
    null,
    '行首不是 […] omitted 的伪说明行不得匹配',
  );
  assert.equal(
    findRecoveryPath('  […] omitted 10 chars / 1 lines of 20; middle: /etc/hosts'),
    null,
    '前导空白后出现的 […] omitted 也不属于本插件说明行',
  );
  assert.equal(
    findRecoveryPath('[...] omitted 10 chars / 1 lines of 20\nmiddle: /tmp/not-inline'),
    null,
  );
  // 只有同一行带 […] omitted 前缀的说明行才接受
  assert.equal(
    findRecoveryPath(
      'header\n[…] omitted 10 chars / 1 lines of 20; middle: /tmp/a b/spill/c.txt\ntrailer',
    ),
    '/tmp/a b/spill/c.txt',
  );
  // DSH Output capped read footer 没有路径，不得伪造路径
  assert.equal(
    findRecoveryPath(
      '(Output capped. Showing lines 1-200. Use offset=201 to continue.)\n</content>',
    ),
    null,
  );
  assert.equal(
    findRecoveryPath('(Output capped. Showing lines 1-200. Use offset=201 to continue.)'),
    null,
  );
  // 既有格式（带空格路径）继续可解析
  assert.equal(findRecoveryPath('[output truncated; full output: /tmp/a b/log.txt]'), '/tmp/a b/log.txt');
  assert.equal(
    findRecoveryPath('(Full formatted result stored at: /tmp/a b/x.txt. Use read with offset/limit.)'),
    '/tmp/a b/x.txt',
  );
});

test('importantBudgetRatio 直接按 maxChars×ratio 生效，不再有 400 下限/0.3 硬帽', () => {
  const head = Array.from({ length: 40 }, (_, index) => `head ${index} ${'h'.repeat(40)}`);
  const tail = Array.from({ length: 40 }, (_, index) => `tail ${index} ${'t'.repeat(40)}`);
  const errors = Array.from({ length: 30 }, (_, index) => `Error: failure ${index} ${'e'.repeat(20)}`);
  const text = [...head, ...errors, ...tail].join('\n');
  const base = {
    maxChars: 1200,
    headRatio: 0.55,
    tailRatio: 0.35,
    minTailChars: 300,
    tool: 'bash',
    recovery: 'hint',
  };
  const zero = retainMiddle(text, { ...base, importantBudgetRatio: 0 });
  const narrow = retainMiddle(text, { ...base, importantBudgetRatio: 0.1 });
  const wide = retainMiddle(text, { ...base, importantBudgetRatio: 0.4 });
  assert.equal(zero.changed, true);
  assert.equal(zero.importantKept, 0, 'ratio=0 不应保留任何可疑行');
  assert.ok(narrow.importantKept > 0, 'ratio=0.1 应保留可疑行');
  assert.ok(wide.importantKept >= narrow.importantKept, 'ratio=0.4 不应比 0.1 少');
  assert.ok(wide.importantKept > 0);
  // 旧实现固定 importantBudgetChars=400/0.3 硬帽：ratio=0 也会保留行；现在不会
  assert.ok(zero.importantDropped > 0);
});

test('低预算头部保留：不能因 minTailChars=300 把长首行完全丢掉', () => {
  const first = `HEAD${'H'.repeat(500)}`;
  const middle = Array.from({ length: 20 }, (_, index) => `mid ${index} ${'m'.repeat(20)}`);
  const last = `SUMMARY${'S'.repeat(500)}THE-END`;
  const text = [first, ...middle, last].join('\n');
  for (const budget of [200, 250, 300, 350, 400]) {
    const result = retainMiddle(text, { ...MIDDLE_OPTIONS, maxChars: budget });
    assert.equal(result.changed, true, `budget ${budget}`);
    assert.ok(result.text.length <= budget);
    assert.ok(result.text.startsWith('HEAD'), `budget ${budget}: 头部被完全饿死`);
    assert.ok(result.text.includes('THE-END'), `budget ${budget}: 尾标记丢失`);
    const { total } = assertNoticeArithmetic(result.text);
    assert.equal(total, text.length);
  }
});

test('applyPolicy 默认预算与 inlineChars 覆盖时 important 预算同步；replay CLI 默认 1200', () => {
  const head = Array.from({ length: 40 }, (_, index) => `head ${index} ${'h'.repeat(40)}`);
  const tail = Array.from({ length: 40 }, (_, index) => `tail ${index} ${'t'.repeat(40)}`);
  const errors = Array.from({ length: 30 }, (_, index) => `Error: failure ${index} ${'e'.repeat(20)}`);
  const text = [...head, ...errors, ...tail].join('\n');
  const row = { tool: 'bash', content: [{ type: 'text', text }], isError: false };
  const defaulted = applyPolicy(row);
  assert.ok(defaulted.steps.includes('retain-middle'));
  const narrowed = applyPolicy(row, { inlineChars: 800 });
  const out800 = narrowed.content[0].text;
  assert.ok(out800.length <= 800, `inlineChars 覆盖未生效: ${out800.length}`);
  const ratioZero = applyPolicy(row, { inlineChars: 1200, importantBudgetRatio: 0 });
  const ratioWide = applyPolicy(row, { inlineChars: 1200, importantBudgetRatio: 0.4 });
  assert.ok(
    ratioZero.content[0].text.length < ratioWide.content[0].text.length,
    'importantBudgetRatio 覆盖应改变可疑行预算',
  );
  const cli = readFileSync(fileURLToPath(new URL('../tools/replay.mjs', import.meta.url)), 'utf8');
  assert.match(cli, /flag\('--inline', 1200\)/, 'replay CLI 默认 inlineChars 应为 1200');
  assert.equal(cli.includes('importantBudgetChars'), false, 'replay CLI 不应再硬编码 importantBudgetChars');
});
