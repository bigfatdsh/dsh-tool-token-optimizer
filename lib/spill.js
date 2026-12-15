/**
 * 可恢复性存储：把**被裁掉的中段**写成一个普通文本文件，说明行里给出路径。
 *
 * 为什么值得做：实测 3,648 次裁剪里 95.5% 没有任何取回路径，模型想看一眼中段
 * 只能重跑整条命令（`read` 的返工率 51.7%，基线 33.1%）。把中段落成文件之后，
 * 「重跑一条命令」变成「read 一个几十行的文件」——同样的信息，成本差一个数量级。
 *
 * 安全约束（v1.2.0 收紧）：
 * 1. **任何失败都不抛**：落盘失败只意味着这条结果退回「重跑」提示。
 * 2. **只管理自己的文件**：文件写在 `<dir>/spill/` 独立子目录，自建目录 0700、文件 0600
 *    （已存在的用户目录不修改权限），
 *    且清理只认名字匹配 `^[0-9a-f]{16}\.txt$` 的普通文件；目录里先放归属 sentinel，
 *    sentinel 缺失/被篡改时整目录按“不是我们的”处理，一个文件都不删。
 * 3. **有界**：按 TTL + 总字节上限自清；只在首次写入和距上次清理超过
 *    `SWEEP_INTERVAL_MS` 时清理，不做每次写入的全目录扫描。
 * 4. **不跟随符号链接**：读写前都 lstat，符号链接、非普通文件一律拒绝；临时文件
 *    写完后 rename 原子替换。`maxBytes === 0` 时直接不写，绝不写后删再返回路径。
 * 5. **路径短**：路径本身要进上下文，每多一个字都是钱。
 *
 * @module dsh-tool-token-optimizer/spill
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

/** 两次清理之间的最小间隔。 */
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;

/** 本插件管理的文件名：内容寻址的 16 位十六进制 + `.txt`。 */
const MANAGED_NAME = /^[0-9a-f]{16}\.txt$/;

/** 本插件创建的临时文件（原子写/建 sentinel 过程中的残留）。 */
const TEMP_NAME = /^\.(?:tmp|sentinel)-\d+-[0-9a-f]+$/;

/** 子目录名与 sentinel 文件名。 */
const SPILL_SUBDIR = 'spill';
const SENTINEL_NAME = '.dsh-tto-spill';
const SENTINEL_CONTENT = 'dsh-tool-token-optimizer/spill/v1\n';

/** 进程内已创建的 store，用于安全的路径回收（只认自己 storeDir 下的受管文件）。 */
const activeStores = new Set();

/** lstat，但把 ENOENT 当作 null；其它错误照常抛出（由调用方统一吞掉）。 */
function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * 建一个可恢复性存储。
 *
 * @param options - `{ dir, ttlHours, maxBytes, now }`。
 * @returns `{ record, sweep, root, pathFor, storeDir, remove }`。
 */
export function createRecoveryStore(options = {}) {
  const root = typeof options.dir === 'string' && options.dir !== ''
    ? options.dir
    : join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'tto');
  const storeDir = join(root, SPILL_SUBDIR);
  const sentinel = join(storeDir, SENTINEL_NAME);
  const ttlMs = Math.max(0, Number.isFinite(options.ttlHours) ? options.ttlHours : 168) * 3600 * 1000;
  const maxBytes = Math.max(0, Number.isFinite(options.maxBytes) ? options.maxBytes : 200 * 1024 * 1024);
  const now = typeof options.now === 'function' ? options.now : Date.now;
  let lastSweep = null;
  let disposed = false;

  /**
   * 内容寻址路径。仅做纯字符串计算，不读写磁盘（供落盘前预算预检使用）。
   *
   * @param text - 要落盘的文本。
   * @returns 目标路径；非法输入返回 null。
   */
  const pathFor = (text) => {
    if (typeof text !== 'string' || text.length === 0) return null;
    const digest = createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 16);
    return join(storeDir, `${digest}.txt`);
  };

  /** sentinel 是否属于本插件。只读检查，不创建任何东西。 */
  const ownsStore = () => {
    try {
      const dirInfo = lstatOrNull(storeDir);
      if (dirInfo === null || dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return false;
      const marker = lstatOrNull(sentinel);
      if (marker === null || marker.isSymbolicLink() || !marker.isFile()) return false;
      return readFileSync(sentinel, 'utf8') === SENTINEL_CONTENT;
    } catch {
      return false;
    }
  };

  /**
   * 确保 `<root>/spill` 存在、权限 0700、sentinel 属于本插件。
   * 若目录已存在但没有 sentinel 且非空，视为别人的目录，拒绝接管。
   */
  const ensureOwnedStore = () => {
    try {
      const rootInfo = lstatOrNull(root);
      if (rootInfo === null) {
        mkdirSync(root, { recursive: true, mode: 0o700 });
        chmodSync(root, 0o700);
      } else if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
        return false;
      }
      const dirInfo = lstatOrNull(storeDir);
      if (dirInfo === null) {
        mkdirSync(storeDir, { recursive: true, mode: 0o700 });
        chmodSync(storeDir, 0o700);
      } else if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
        return false;
      }
      const marker = lstatOrNull(sentinel);
      if (marker !== null) {
        if (marker.isSymbolicLink() || !marker.isFile()) return false;
        return readFileSync(sentinel, 'utf8') === SENTINEL_CONTENT;
      }
      // 没有 sentinel：只有空目录才接管，避免把用户已有文件当成我们的垃圾。
      if (readdirSync(storeDir).length > 0) return false;
      const temp = join(storeDir, `.sentinel-${process.pid}-${randomBytes(4).toString('hex')}`);
      try {
        writeFileSync(temp, SENTINEL_CONTENT, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        chmodSync(temp, 0o600);
        renameSync(temp, sentinel);
      } catch {
        try {
          unlinkSync(temp);
        } catch {
          // 忽略。
        }
        return false;
      }
      return true;
    } catch {
      return false;
    }
  };

  /**
   * 清理过期/超限的受管文件。只操作 sentinel 校验通过、名字匹配且为普通文件的条目。
   *
   * @param protectedPath - 本次刚写入的文件（不能被本次清理删掉）。
   */
  const sweepInternal = (protectedPath) => {
    try {
      if (!ownsStore()) return false;
      const files = [];
      let total = 0;
      for (const name of readdirSync(storeDir)) {
        const full = join(storeDir, name);
        if (TEMP_NAME.test(name)) {
          try {
            const info = lstatSync(full);
            // record 是同步写（临时文件→rename），sweep 里出现的受管临时文件只能是
            // 崩溃残留；直接回收（符号链接/非普通文件仍跳过）。
            if (!info.isSymbolicLink() && info.isFile()) unlinkSync(full);
          } catch {
            // 并发删除/权限问题：跳过。
          }
          continue;
        }
        if (!MANAGED_NAME.test(name)) continue;
        let info;
        try {
          info = lstatSync(full);
        } catch {
          continue;
        }
        if (info.isSymbolicLink() || !info.isFile()) continue;
        files.push({ full, size: info.size, mtime: info.mtimeMs });
        total += info.size;
      }
      const cutoff = now() - ttlMs;
      const remaining = [];
      for (const file of files) {
        if (ttlMs > 0 && file.mtime < cutoff) {
          try {
            unlinkSync(file.full);
            total -= file.size;
          } catch {
            remaining.push(file);
          }
        } else {
          remaining.push(file);
        }
      }
      if (total > maxBytes) {
        remaining.sort((left, right) => left.mtime - right.mtime);
        for (const file of remaining) {
          if (total <= maxBytes) break;
          if (protectedPath !== null && file.full === protectedPath) continue;
          try {
            unlinkSync(file.full);
            total -= file.size;
          } catch {
            // 并发删除/权限问题：跳过。
          }
        }
      }
      return true;
    } catch {
      return false;
    }
  };

  /** 对外清理入口：只清理本插件 sentinel 认证过的目录与命名。 */
  const sweep = () => {
    if (disposed) return false;
    const ok = sweepInternal(null);
    lastSweep = now();
    return ok;
  };

  /**
   * 写入一段文本，返回可取回路径；失败一律返回 null。
   *
   * @param text - 要落盘的文本。
   * @param limits - 可选 `{ maxPathChars }`：路径超过该长度时直接拒绝（不写盘）。
   * @returns 文件路径或 null。
   */
  const record = (text, limits = {}) => {
    try {
      if (disposed) return null;
      if (typeof text !== 'string' || text.length === 0) return null;
      if (maxBytes <= 0) return null;
      const bytes = Buffer.byteLength(text, 'utf8');
      if (bytes > maxBytes) return null;
      const full = pathFor(text);
      if (full === null) return null;
      if (
        limits !== null &&
        typeof limits === 'object' &&
        Number.isFinite(limits.maxPathChars) &&
        full.length > limits.maxPathChars
      ) {
        return null;
      }
      if (!ensureOwnedStore()) return null;
      const existing = lstatOrNull(full);
      if (existing !== null && (existing.isSymbolicLink() || !existing.isFile())) return null;
      const temp = join(storeDir, `.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
      try {
        writeFileSync(temp, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        chmodSync(temp, 0o600);
        // rename 前再确认一次目标没有被换成符号链接/目录。
        const target = lstatOrNull(full);
        if (target !== null && (target.isSymbolicLink() || !target.isFile())) {
          throw new Error('unsafe spill target');
        }
        renameSync(temp, full);
      } catch {
        try {
          unlinkSync(temp);
        } catch {
          // 忽略。
        }
        return null;
      }
      const current = now();
      if (lastSweep === null || current - lastSweep >= SWEEP_INTERVAL_MS) {
        sweepInternal(full);
        lastSweep = current;
      }
      return full;
    } catch {
      return null;
    }
  };

  /**
   * 删除一个由本 store 创建的文件（仅在路径确实位于 storeDir 且名字合法时）。
   *
   * @param path - 文件路径。
   * @returns 是否删除成功。
   */
  const remove = (path) => {
    try {
      if (disposed) return false;
      if (typeof path !== 'string' || path === '') return false;
      if (dirname(path) !== storeDir || !MANAGED_NAME.test(basename(path))) return false;
      if (!ownsStore()) return false;
      const info = lstatSync(path);
      if (info.isSymbolicLink() || !info.isFile()) return false;
      unlinkSync(path);
      return true;
    } catch {
      return false;
    }
  };

  // 把预检/删除能力挂在 record 函数上：调用方直接传 `recordOmitted: store.record`
  // 或在上面包一层时，前者可直接做无副作用的路径长度预检。
  record.pathFor = pathFor;
  record.remove = remove;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    activeStores.delete(store);
  };
  const store = { record, sweep, root, pathFor, storeDir, remove, dispose };
  activeStores.add(store);
  return store;
}

/**
 * 尝试丢弃一个属于任一活跃 store 的受管文件（安全删除：必须位于该 store 的
 * `spill/` 目录、名字匹配、sentinel 校验通过且不是符号链接）。
 *
 * 用于覆盖“调用方把 `store.record` 包了一层箭头函数、拿不到 `.remove`”时，
 * 路径放不下/重新布局前的孤儿文件回收。
 *
 * @param path - 待丢弃路径。
 * @returns 是否删除了文件。
 */
export function discardSpillPath(path) {
  if (typeof path !== 'string' || path === '') return false;
  for (const store of activeStores) {
    try {
      if (dirname(path) !== store.storeDir) continue;
      if (!MANAGED_NAME.test(basename(path))) continue;
      if (store.remove(path)) return true;
    } catch {
      // 忽略。
    }
  }
  return false;
}
