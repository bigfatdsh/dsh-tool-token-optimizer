/**
 * 边界安全的截断：只在"码点边界"落刀，并留下**可看见**的省略标记。
 *
 * 三条硬约束：
 * 1. 绝不把一行切成两半却不说话 —— 任何被切的文本都带 `⟨…⟩` 标记，
 *    模型能一眼看出"这里少了多少"，不会把片段当完整内容读。
 * 2. 绝不切断代理对 —— 从中间切 emoji 会产生孤立代理符，落进 JSON 就是替换符。
 * 3. 预算非极端小（放得下标记）时，输出长度不超过 budget。
 *
 * @module dsh-tool-token-optimizer/clip
 */

/** 省略标记的前缀字符；`⟨` 不会被任何工具输出当成结构。 */
export const CLIP_OPEN = '⟨';
export const CLIP_CLOSE = '⟩';

/**
 * 把索引退到安全的码点边界（不切开代理对）。
 *
 * @param text - 文本。
 * @param index - 期望切点。
 * @returns 安全切点。
 */
export function safeIndex(text, index) {
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  const code = text.charCodeAt(index);
  // 低位代理 = 切点落在代理对中间，退一格。
  if (code >= 0xdc00 && code <= 0xdfff) return index - 1;
  return index;
}

/**
 * 边界安全的切片：两端都不落在代理对中间。
 *
 * @param text - 文本。
 * @param start - 起始下标。
 * @param end - 结束下标（不含）。
 * @returns 切片文本。
 */
export function safeSlice(text, start, end) {
  if (typeof text !== 'string') return '';
  const from = Math.max(0, Math.min(text.length, Number.isFinite(start) ? start : 0));
  let to = Math.max(from, Math.min(text.length, Number.isFinite(end) ? end : text.length));
  if (to > 0 && to < text.length) {
    const code = text.charCodeAt(to);
    if (code >= 0xdc00 && code <= 0xdfff) to -= 1;
  }
  let cut = from;
  if (cut > 0 && cut < text.length) {
    const code = text.charCodeAt(cut);
    if (code >= 0xdc00 && code <= 0xdfff) cut -= 1;
  }
  return text.slice(cut, Math.max(cut, to));
}

/**
 * 保留开头，末尾加 `⟨…+N⟩` 标记。
 *
 * @param text - 原文。
 * @param budget - 成品最大长度（含标记）。小于标记长度时只返回标记。
 * @returns `{ text, clipped }`，`clipped` 是被丢掉的字符数。
 */
export function clipHead(text, budget) {
  if (budget <= 0) return { text: '', clipped: text.length, ranges: [] };
  if (text.length <= budget) return { text, clipped: 0, ranges: [[0, text.length]] };
  let cut = safeIndex(text, Math.max(0, Math.min(text.length, budget - 14)));
  for (let round = 0; round < 8; round += 1) {
    const marker = ` ${CLIP_OPEN}…+${text.length - cut}${CLIP_CLOSE}`;
    const maxCut = budget - marker.length;
    if (maxCut < 0) return { text: marker, clipped: text.length - cut, ranges: [[0, 0]] };
    if (cut <= maxCut) break;
    cut = safeIndex(text, maxCut);
  }
  let marker = ` ${CLIP_OPEN}…+${text.length - cut}${CLIP_CLOSE}`;
  while (cut > 0 && cut + marker.length > budget) {
    cut = safeIndex(text, cut - 1);
    marker = ` ${CLIP_OPEN}…+${text.length - cut}${CLIP_CLOSE}`;
  }
  const dropped = text.length - cut;
  if (dropped <= 0) return { text: text.slice(0, cut), clipped: 0, ranges: [[0, cut]] };
  if (cut === 0 && marker.length > budget) {
    return { text: marker, clipped: dropped, ranges: [[0, 0]] };
  }
  return { text: text.slice(0, cut) + marker, clipped: dropped, ranges: [[0, cut]] };
}

/**
 * 保留结尾，开头加 `⟨N…⟩` 标记。
 *
 * @param text - 原文。
 * @param budget - 成品最大长度（含标记）。
 * @returns `{ text, clipped }`。
 */
export function clipTail(text, budget) {
  if (budget <= 0) return { text: '', clipped: text.length, ranges: [] };
  if (text.length <= budget) return { text, clipped: 0, ranges: [[0, text.length]] };
  let cut = Math.max(0, text.length - Math.max(0, budget - 14));
  for (let round = 0; round < 10; round += 1) {
    cut = safeIndex(text, Math.min(text.length, cut));
    const marker = `${CLIP_OPEN}+${cut}…${CLIP_CLOSE} `;
    const outputLength = marker.length + (text.length - cut);
    if (outputLength <= budget) {
      if (cut <= 0) return { text: text.slice(cut), clipped: 0, ranges: [[0, text.length]] };
      return { text: marker + text.slice(cut), clipped: cut, ranges: [[cut, text.length]] };
    }
    const next = cut + (outputLength - budget);
    if (next >= text.length) {
      const soleMarker = `${CLIP_OPEN}+${text.length}…${CLIP_CLOSE} `;
      if (soleMarker.length > budget) return { text: soleMarker, clipped: text.length, ranges: [] };
      return { text: soleMarker, clipped: text.length, ranges: [[text.length, text.length]] };
    }
    cut = next;
  }
  const marker = `${CLIP_OPEN}+${cut}…${CLIP_CLOSE} `;
  if (cut <= 0) return { text: marker + text.slice(cut), clipped: 0, ranges: [[0, text.length]] };
  return { text: marker + text.slice(cut), clipped: cut, ranges: [[cut, text.length]] };
}

/**
 * 一道预算同时保住「开头」和「结尾」：中间用 `⟨…+N…⟩` 标记。
 *
 * 用在"最后一行自己就超过尾部预算"的场合——结论通常写在行首，而行尾又必须是真的结尾。
 *
 * @param text - 原文。
 * @param budget - 成品最大长度（含标记）。
 * @param prefixShare - 开头占比。
 * @returns `{ text, clipped }`。
 */
export function clipBoth(text, budget, prefixShare = 0.55) {
  if (budget <= 0) return { text: '', clipped: text.length, ranges: [] };
  if (text.length <= budget) return { text, clipped: 0, ranges: [[0, text.length]] };
  if (budget < 24) return clipHead(text, budget);
  let room = Math.max(0, budget - 16);
  for (let round = 0; round < 12; round += 1) {
    const prefix = Math.floor(room * prefixShare);
    const suffix = room - prefix;
    const headEnd = safeIndex(text, Math.max(0, prefix));
    const tailStart = safeIndex(text, Math.min(text.length, text.length - Math.max(0, suffix)));
    if (tailStart <= headEnd) {
      if (room <= 0) return clipHead(text, budget);
      room = Math.max(0, room - Math.max(1, Math.floor(room / 8)));
      continue;
    }
    const dropped = tailStart - headEnd;
    const marker = `${CLIP_OPEN}…+${dropped}…${CLIP_CLOSE}`;
    const outLength = headEnd + marker.length + (text.length - tailStart);
    if (outLength <= budget) {
      return {
        text: text.slice(0, headEnd) + marker + text.slice(tailStart),
        clipped: dropped,
        ranges: [[0, headEnd], [tailStart, text.length]],
      };
    }
    room = Math.max(0, room - (outLength - budget));
  }
  return clipHead(text, budget);
}
