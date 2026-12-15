/**
 * 自动运行的真实 Cordis 探针测试：从本机 DSH app.asar 解出真实 Cordis 到临时目录，
 * 运行 `tools/repro-load.mjs`，验证真实装配/卸载、统计服务与 Host 端点契约。
 *
 * 找不到 app.asar（非 macOS 开发机/CI）时自动跳过；也可用 `DSH_APP_ASAR` 指定路径。
 *
 * @module dsh-tool-token-optimizer/test/cordis-real
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '..');
const asarPath = process.env.DSH_APP_ASAR ?? '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar';

/** 从 app.asar 解出 Cordis 运行所需的最小依赖树。 */
function extractCordis(asar, destination) {
  const fd = readFileSync(asar);
  const headerSize = fd.readUInt32LE(12);
  const header = JSON.parse(fd.subarray(16, 16 + headerSize).toString('utf8'));
  const base = 16 + headerSize;
  const wanted = [
    '/dsh/node_modules/@deepseek-ai/cordis/',
    '/dsh/node_modules/@deepseek-ai/cosmokit/',
    '/dsh/node_modules/@standard-schema/',
    '/dsh/node_modules/cordis/',
    '/dsh/node_modules/cosmokit/',
    '/dsh/node_modules/spec/',
  ];
  const walk = function* walk(node, prefix = '') {
    for (const [name, value] of Object.entries(node.files ?? {})) {
      const path = `${prefix}/${name}`;
      if (value.files !== undefined) {
        yield* walk(value, path);
      } else {
        yield [path, value];
      }
    }
  };
  for (const [path, meta] of walk(header)) {
    if (!wanted.some((entry) => path.startsWith(entry))) continue;
    if (meta.offset === undefined || meta.unpacked === true) continue;
    const target = join(destination, path.replace(/^\/dsh\/node_modules\//, ''));
    mkdirSync(dirname(target), { recursive: true });
    const offset = Number(meta.offset);
    writeFileSync(target, fd.subarray(base + offset, base + offset + meta.size));
  }
}

/** 读取 app.asar 里单个文件内容（用于校验 DSH 客户端 slot 源码契约）。 */
function readAsarEntry(asar, target) {
  const data = readFileSync(asar);
  const headerSize = data.readUInt32LE(12);
  const header = JSON.parse(data.subarray(16, 16 + headerSize).toString('utf8'));
  let node = header;
  for (const part of target.split('/').filter(Boolean)) {
    node = node.files?.[part];
    if (node === undefined) return null;
  }
  if (node.offset === undefined || node.unpacked === true) return null;
  const base = 16 + headerSize;
  return data.subarray(base + Number(node.offset), base + Number(node.offset) + node.size).toString('utf8');
}

test('真实 Cordis 探针：装配/卸载、统计服务、Host 端点与数字边界', { skip: !existsSync(asarPath) && 'app.asar 不存在' }, () => {
  const temp = mkdtempSync(join(tmpdir(), 'tto-cordis-'));
  try {
    const modules = join(temp, 'node_modules');
    extractCordis(asarPath, modules);
    const result = spawnSync(
      process.execPath,
      [join(pluginRoot, 'tools', 'repro-load.mjs'), modules, join(pluginRoot, 'lib')],
      { encoding: 'utf8', timeout: 30000 },
    );
    assert.equal(result.status, 0, `repro-load 失败:\n${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /18\/18 项通过/);
    assert.match(result.stdout, /真实 Cordis 暴露 toolTokenOptimizerStats 服务/);
    assert.match(result.stdout, /Host 端点返回会话省量 JSON/);
    assert.match(result.stdout, /卸载后端点路由移除/);
    // 客户端契约证据：DSH slot 源码确实声明 composer.dock（list / session scope）。
    const catalog = readAsarEntry(asarPath, 'dsh/node_modules/@deepseek-ai/dsh-cordis-client-runner/src/client/slot-catalog.ts');
    assert.ok(catalog !== null, '应能从 app.asar 读取 DSH slot catalog');
    assert.match(catalog, /key: 'conversation\.composer\.dock'/);
    assert.match(catalog, /conversation\.composer\.dock[\s\S]{0,200}kind: 'list'/);
    assert.ok(readAsarEntry(asarPath, 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/package.json') !== null);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
