/**
 * 统一内联 SVG 图标集 — viewBox=16，颜色随 currentColor
 *
 * 用法：
 *   import { ICONS } from '../shared/icons'
 *   html += `<span class="icon">${ICONS.gear}</span>`        // icon() 包裹
 *   html += `<span class="tool-use-icon">${ICONS.gear}</span>` // 直插 svg（由容器 CSS 控制尺寸）
 *
 * 所有图标统一由 .icon 基准控制尺寸，见 layout.css：
 *   .icon { width:16px; height:16px; display:inline-flex; ... }
 *   .icon svg { width:100%; height:100%; }
 * 直插场景（> svg 子选择器）由具体容器类控制，见 viewer.css。
 */

/** 统一路径包裹：自动补 viewBox 与 fill=currentColor */
function svg(paths: string): string {
  return `<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">${paths}</svg>`
}

export const ICONS = {
  /** 工具调用 ⚙ */
  gear: svg(
    `<path d="M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0Zm0 2.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Zm0 10.5c-2 0-3.8-1-4.8-2.5.9-1.5 2.8-2.5 4.8-2.5s3.9 1 4.8 2.5c-1 1.5-2.8 2.5-4.8 2.5Z"/>`
  ),
  /** 工具结果成功 ✓（对勾） */
  check: svg(
    `<path d="M6 10.8 3.2 8l-1.4 1.4L6 13.6 14.2 5.4 12.8 4z"/>`
  ),
  /** JSON/树折叠展开 右箭头 ▶ */
  chevronRight: svg(
    `<path d="M5.5 2.5 11 8l-5.5 5.5V2.5z"/>`
  ),
  /** 展开态 下箭头 ▼ */
  chevronDown: svg(
    `<path d="M2.5 5.5 8 11l5.5-5.5H2.5z"/>`
  ),
  /** 关闭 ✕ */
  close: svg(
    `<path d="M8 6.6 11.6 3l1.4 1.4L9.4 8l3.6 3.6L11.6 13 8 9.4 4.4 13 3 11.6 6.6 8 3 4.4 4.4 3z"/>`
  ),
  /** 上一条/向上 ▲ */
  arrowUp: svg(
    `<path d="M8 2 13 7l-1.4 1.4L9 5.8V14H7V5.8L4.4 8.4 3 7z"/>`
  ),
  /** 下一条/向下 ▼ */
  arrowDown: svg(
    `<path d="M8 14 3 9l1.4-1.4L7 10.2V2h2v8.2l2.6-2.6L13 9z"/>`
  ),
  /** 返回 ← */
  arrowLeft: svg(
    `<path d="M7 2 1.5 7.5 7 13V9.5h7v-4H7V2z"/>`
  ),
  /** 前进/下一项 →（移动端 next 用） */
  arrowRight: svg(
    `<path d="M9 2l5.5 5.5L9 13V9.5H2v-4h7V2z"/>`
  ),
  /** 主题：月亮（暗色态显示；替代现有 .theme-icon CSS 圆月与 🌓 emoji） */
  moon: svg(
    `<path d="M8 1.5A6.5 6.5 0 1 0 8 14.5 5.5 5.5 0 0 1 8 1.5Z"/>`
  ),
  /** 主题：太阳（亮色态显示） */
  sun: svg(
    `<circle cx="8" cy="8" r="3"/><path d="M8 0v2M8 14v2M0 8h2M14 8h2M2.3 2.3 3.8 3.8M12.2 12.2l1.5 1.5M13.7 2.3 12.2 3.8M3.8 12.2 2.3 13.7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none"/>`
  ),
} as const

export type IconName = keyof typeof ICONS

/** 便捷：模板里按名取图标（包一层 .icon 基准） */
export function icon(name: IconName, cls = ''): string {
  const svgContent = ICONS[name]
  return cls
    ? `<span class="icon ${cls}">${svgContent}</span>`
    : `<span class="icon">${svgContent}</span>`
}

/** 便捷：直插 svg（由容器类控制尺寸，如 .tool-use-icon） */
export function rawIcon(name: IconName): string {
  return ICONS[name]
}
