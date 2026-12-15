/**
 * dsh-tool-token-optimizer —— 浏览器半边。
 *
 * 输入栏右侧工具栏（`conversation.input.right`，与 exec 的闪电图标同排）放一个
 * 纯图标入口；平时不显示文字，不占用 composer dock（session-cost/内置用量那一行）。
 * 点击图标打开紧凑浮层，显示当前会话由本插件省下的字符、估算 token、已优化条数与
 * 可恢复份数；无数据时浮层只显示一行空态。
 *
 * 视觉使用 DSH design tokens、locale 字典和（可用时）DSH primitives 的 Tooltip/图标；
 * 数据来自 Host 只读端点 `GET /dsh-tool-token-optimizer/stats?sessionId=...`。
 *
 * DSH 客户端插件按 `exports["./client"]` 取文件，必须是
 * `window.__ModuleLoader__.load({ id, factory })` 形式，只依赖 `require('react')`
 * 与可选的 DSH 客户端 primitives（缺失时回退原生 SVG/title）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-tool-token-optimizer',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useRef, useState } = React;

    const ENDPOINT = '/dsh-tool-token-optimizer/stats';
    const REFRESH_MS = 15000;
    const NS = 'tool-token-optimizer';
    const STYLE_ID = 'dsh-tto-style';

    let primitives = null;
    try {
      // DSH 的浏览器 primitives 在 `/client` 子路径；包根是 Host 侧空入口。
      primitives = require('@deepseek-ai/dsh-client-ui-primitives/client');
    } catch {
      // 少数旧 loader 只暴露包根；再试一次，失败则回退内联 SVG/原生 title。
      try {
        primitives = require('@deepseek-ai/dsh-client-ui-primitives');
      } catch {
        primitives = null;
      }
    }
    const Tooltip = primitives && primitives.Tooltip ? primitives.Tooltip : null;
    const IconLayers = primitives && primitives.IconLayersOutlineRegular
      ? primitives.IconLayersOutlineRegular
      : null;
    let createPortal = null;
    try {
      const reactDom = require('react-dom');
      if (reactDom && typeof reactDom.createPortal === 'function') createPortal = reactDom.createPortal;
    } catch {
      // 没有 react-dom 时退回普通绝对定位面板；真实 DSH 客户端始终提供 createPortal。
    }

    /** 中文文案。 */
    const zh = {
      'tto.tooltip': '工具结果优化',
      'tto.tooltipWith': '工具结果优化 · 已省 {chars} 字符',
      'tto.title': '工具结果优化',
      'tto.chars': '字符',
      'tto.tokens': '估算 token',
      'tto.optimized': '已优化',
      'tto.recoveries': '可恢复',
      'tto.empty': '本会话暂无优化的工具结果',
      'tto.treeSubagents': '含 {count} 个子代理',
      'tto.treeDegraded': '子代理统计不可用',
    };

    /** 英文文案。 */
    const en = {
      'tto.tooltip': 'Tool-result optimization',
      'tto.tooltipWith': 'Tool-result optimization · saved {chars} chars',
      'tto.title': 'Tool-result optimization',
      'tto.chars': 'chars',
      'tto.tokens': 'est. tokens',
      'tto.optimized': 'optimized',
      'tto.recoveries': 'recoverable',
      'tto.empty': 'No optimized tool results in this session',
      'tto.treeSubagents': 'Includes {count} subagent(s)',
      'tto.treeDegraded': 'Subagent stats unavailable',
    };

    const style = `
[data-dsh-tto-root]{position:relative;display:inline-flex}
[data-dsh-tto-trigger]{display:inline-flex;align-items:center;justify-content:center;
  width:32px;height:32px;padding:0;margin:0;border:0;box-sizing:border-box;appearance:none;
  border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);
  corner-shape:round;cursor:pointer}
[data-dsh-tto-trigger]:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
[data-dsh-tto-trigger]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
[data-dsh-tto-trigger][data-active="0"]{color:var(--dsw-alias-label-tertiary);opacity:.65}
[data-dsh-tto-trigger][aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
[data-dsh-tto-trigger] svg{display:block}
[data-dsh-tto-panel]{position:absolute;right:0;bottom:calc(100% + 8px);z-index:1100;box-sizing:border-box;
  width:236px;max-width:calc(100vw - 32px);padding:10px 12px;
  border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);
  background:var(--dsw-alias-bg-module-platform);box-shadow:var(--dsw-elevation-prominent);
  color:var(--dsw-alias-label-primary);font-size:var(--dsh-content-font-size-secondary, 13px);line-height:1.45;
  max-height:calc(100dvh - 24px);overflow-y:auto}
[data-dsh-tto-title]{color:var(--dsw-alias-label-secondary);font-weight:600;font-size:.9em;
  line-height:1.35;margin-bottom:8px}
[data-dsh-tto-grid]{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
[data-dsh-tto-tile]{min-width:0;padding:6px 8px;border-radius:var(--dsw-radius-sm);
  background:var(--dsw-alias-interactive-bg-hover)}
[data-dsh-tto-value]{color:var(--dsw-alias-label-primary);font-size:1.08em;font-weight:600;
  line-height:1.45;font-variant-numeric:tabular-nums;white-space:nowrap}
[data-dsh-tto-label]{color:var(--dsw-alias-label-tertiary);font-size:.85em;line-height:1.35;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
[data-dsh-tto-empty]{color:var(--dsw-alias-label-tertiary);font-size:.9em;line-height:1.4}
[data-dsh-tto-scope]{margin-top:8px;color:var(--dsw-alias-label-tertiary);font-size:.82em;line-height:1.35}
[data-dsh-tto-scope="degraded"]{color:var(--dsw-alias-state-warn-primary)}
`;

    /** 紧凑数字：1234 -> 1.2K，1200000 -> 1.2M。 */
    function formatCompact(value) {
      const number = Number(value);
      if (!Number.isFinite(number) || number <= 0) return '0';
      if (number >= 1e6) return `${(number / 1e6).toFixed(1)}M`;
      if (number >= 1e3) return `${(number / 1e3).toFixed(1)}K`;
      return String(Math.round(number));
    }

    /** 没有 locale 服务时的中文 fallback（也用于纯函数测试）。 */
    function makeText(dict) {
      return (key, vars) => {
        let text = typeof dict[key] === 'string' ? dict[key] : String(key);
        if (vars !== null && typeof vars === 'object') {
          for (const [name, value] of Object.entries(vars)) text = text.split(`{${name}}`).join(String(value));
        }
        return text;
      };
    }

    /** 图标：优先 DSH primitives，缺失时用同一 stroke/currentColor 的内联 SVG。 */
    function renderIcon() {
      if (IconLayers !== null) return h(IconLayers, null);
      return h(
        'svg',
        {
          width: 16,
          height: 16,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: 'M2.5 4.5h11M2.5 11.5h11' }),
        h('path', { d: 'M10 2l2.5 2.5L10 7M6 14l-2.5-2.5L6 9' }),
      );
    }

    /** 一格统计：只放数字与短标签。 */
    function tile(value, name) {
      return h(
        'div',
        { className: 'dsh-tto-tile', 'data-dsh-tto-tile': '' },
        h('div', { className: 'dsh-tto-value', 'data-dsh-tto-value': '' }, value),
        h('div', { className: 'dsh-tto-label', 'data-dsh-tto-label': '' }, name),
      );
    }

    /**
     * 输入栏右侧的工具结果优化入口：纯图标 + 点开浮层。
     *
     * @param {object} props - slot 注入的 `{ sessionId, t }`。
     * @returns {object|null} React 元素。
     */
    function ToolTokenOptimizerButton(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : '';
      const t = typeof props?.t === 'function' ? props.t : makeText(zh);
      const [open, setOpen] = useState(false);
      const [payload, setPayload] = useState(null);
      const [refreshKey, setRefreshKey] = useState(0);
      const [panelStyle, setPanelStyle] = useState(null);
      const rootRef = useRef(null);
      const triggerRef = useRef(null);
      const panelRef = useRef(null);

      // 切换会话时清空上一会话数据与浮层。
      useEffect(() => {
        setPayload(null);
        setOpen(false);
      }, [sessionId]);

      // 首次请求/会话切换/打开浮层时刷新；定时刷新兜底（工具优化只在 Host 进程内统计）。
      useEffect(() => {
        if (sessionId === '' || typeof fetch !== 'function') return undefined;
        let cancelled = false;
        const load = async () => {
          try {
            const response = await fetch(
              `${ENDPOINT}?sessionId=${encodeURIComponent(sessionId)}`,
              { headers: { accept: 'application/json' } },
            );
            if (!response || response.ok === false) return;
            const data = await response.json();
            if (!cancelled) setPayload(data && typeof data === 'object' ? data : null);
          } catch {
            // 网络/端点不可用时保持静默；打开面板仍可显示已有数据或空态。
          }
        };
        void load();
        const timer = setInterval(load, REFRESH_MS);
        return () => {
          cancelled = true;
          clearInterval(timer);
        };
      }, [sessionId, refreshKey]);

      // 打开时支持 Esc 与点击外部关闭；监听器只在打开期间存在。
      useEffect(() => {
        if (!open) return undefined;
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setOpen(false);
        };
        const onPointerDown = (event) => {
          const root = rootRef.current;
          const panel = panelRef.current;
          const inRoot = root && typeof root.contains === 'function' && root.contains(event.target);
          const inPanel = panel && typeof panel.contains === 'function' && panel.contains(event.target);
          if (!inRoot && !inPanel) setOpen(false);
        };
        document.addEventListener('keydown', onKeyDown);
        document.addEventListener('pointerdown', onPointerDown);
        return () => {
          document.removeEventListener('keydown', onKeyDown);
          document.removeEventListener('pointerdown', onPointerDown);
        };
      }, [open]);

      // 面板 portal 到 body 后用 fixed 定位，避免会话容器 overflow:hidden 裁掉浮层。
      useEffect(() => {
        if (!open) return undefined;
        const update = () => {
          if (typeof window === 'undefined') return;
          const trigger = triggerRef.current;
          if (!trigger || typeof trigger.getBoundingClientRect !== 'function') return;
          const rect = trigger.getBoundingClientRect();
          const width = Math.min(236, window.innerWidth - 24);
          const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
          const spaceAbove = rect.top - 12 - 8;
          if (spaceAbove >= 170) {
            setPanelStyle({ position: 'fixed', left, bottom: window.innerHeight - rect.top + 8, zIndex: 1100 });
          } else {
            setPanelStyle({ position: 'fixed', left, top: rect.bottom + 8, zIndex: 1100 });
          }
        };
        update();
        window.addEventListener('resize', update);
        window.addEventListener('scroll', update, true);
        return () => {
          window.removeEventListener('resize', update);
          window.removeEventListener('scroll', update, true);
        };
      }, [open]);

      if (sessionId === '') return null;

      const session = payload !== null
        && typeof payload === 'object'
        && payload.session !== null
        && typeof payload.session === 'object'
        ? payload.session
        : null;
      const total = payload !== null
        && typeof payload === 'object'
        && payload.total !== null
        && typeof payload.total === 'object'
        ? payload.total
        : session;
      const subagents = payload !== null
        && typeof payload === 'object'
        && payload.subagents !== null
        && typeof payload.subagents === 'object'
        ? payload.subagents
        : null;
      const optimized = total !== null && Number.isFinite(Number(total.optimized)) ? Number(total.optimized) : 0;
      const calls = total !== null && Number.isFinite(Number(total.calls)) ? Number(total.calls) : 0;
      const savedChars = total !== null && Number.isFinite(Number(total.savedChars)) ? Number(total.savedChars) : 0;
      const savedTokens = total !== null && Number.isFinite(Number(total.savedTokens)) ? Number(total.savedTokens) : 0;
      const recoveries = total !== null && Number.isFinite(Number(total.recoveries)) ? Number(total.recoveries) : 0;
      const hasData = optimized > 0;
      const tooltipText = hasData
        ? t('tto.tooltipWith', { chars: formatCompact(savedChars) })
        : t('tto.tooltip');

      const handleToggle = () => {
        const next = !open;
        setOpen(next);
        if (next) setRefreshKey((value) => value + 1);
      };

      const trigger = h(
        'button',
        {
          type: 'button',
          className: 'dsh-tto-trigger',
          'data-dsh-tto-trigger': '',
          'data-active': hasData ? '1' : '0',
          ref: triggerRef,
          'aria-label': tooltipText,
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          onClick: handleToggle,
          ...(Tooltip ? {} : { title: tooltipText }),
        },
        renderIcon(),
      );

      const subagentCount = subagents !== null && Number.isFinite(Number(subagents.count))
        ? Number(subagents.count)
        : 0;
      const scopeNote = subagents !== null && subagents.degraded === true
        ? h('div', {
          className: 'dsh-tto-scope',
          'data-dsh-tto-scope': 'degraded',
        }, t('tto.treeDegraded'))
        : subagentCount > 0
          ? h('div', {
            className: 'dsh-tto-scope',
            'data-dsh-tto-scope': 'subagents',
          }, t('tto.treeSubagents', { count: subagentCount }))
          : null;
      const body = hasData
        ? h(
          'div',
          { className: 'dsh-tto-body', 'data-dsh-tto-body': '' },
          h(
            'div',
            { className: 'dsh-tto-grid', 'data-dsh-tto-grid': '' },
            tile(formatCompact(savedChars), t('tto.chars')),
            tile(`≈${formatCompact(savedTokens)}`, t('tto.tokens')),
            tile(`${optimized}/${calls}`, t('tto.optimized')),
            recoveries > 0 ? tile(String(recoveries), t('tto.recoveries')) : null,
          ),
          scopeNote,
        )
        : h('div', { className: 'dsh-tto-empty', 'data-dsh-tto-empty': '' }, t('tto.empty'));

      const panel = open
        ? h(
          'div',
          {
            className: 'dsh-tto-panel',
            'data-dsh-tto-panel': '',
            role: 'dialog',
            'aria-label': t('tto.title'),
            ref: panelRef,
            ...(panelStyle === null && createPortal !== null
              ? { style: { position: 'fixed', visibility: 'hidden' } }
              : panelStyle === null ? {} : { style: panelStyle }),
          },
          h('div', { className: 'dsh-tto-title', 'data-dsh-tto-title': '' }, t('tto.title')),
          body,
        )
        : null;

      return h(
        'div',
        { className: 'dsh-tto-root', ref: rootRef, 'data-dsh-tto-root': '' },
        Tooltip
          ? h(Tooltip, { label: tooltipText, side: 'top', portal: true, delayMs: 300, disabled: open }, trigger)
          : trigger,
        panel === null
          ? null
          : createPortal !== null
            ? createPortal(panel, document.body)
            : panel,
      );
    }

    /** 客户端插件主体：样式、locale 字典与 `conversation.input.right` 入口。 */
    function apply(ctx) {
      ctx.effect(() => {
        if (typeof document === 'undefined') return undefined;
        let node = document.getElementById(STYLE_ID);
        if (node === null) {
          node = document.createElement('style');
          node.id = STYLE_ID;
          document.head.append(node);
        }
        node.textContent = style;
        return () => {
          if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
            node.parentNode.removeChild(node);
          }
        };
      }, 'tool-token-optimizer: style');
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'tool-token-optimizer: locale');
      ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
        name: 'conversation.input.right',
        id: 'tool-token-optimizer',
        order: 21,
        locale: NS,
      }, ToolTokenOptimizerButton));
    }

    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
    exports.inject = ['slots', 'locale'];
    exports.apply = apply;
    exports.ToolTokenOptimizerButton = ToolTokenOptimizerButton;
    exports.formatCompact = formatCompact;
    exports.ENDPOINT = ENDPOINT;
    exports.REFRESH_MS = REFRESH_MS;
    return module.exports;
  },
});
