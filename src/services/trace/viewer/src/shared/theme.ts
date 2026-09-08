/**
 * 主题管理 — 亮色/暗色切换
 */

import { ICONS } from './icons'

const THEME_KEY = 'claude-tap-theme'

type Theme = 'light' | 'dark'

/**
 * 获取当前主题
 */
export function getTheme(): Theme {
  return (document.documentElement.getAttribute('data-theme') as Theme) || 'light'
}

/**
 * 初始化主题
 */
export function initTheme(): void {
  const saved = localStorage.getItem(THEME_KEY)
  if (saved === 'dark' || saved === 'light') {
    applyTheme(saved)
  } else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
    applyTheme('dark')
  } else {
    applyTheme('light')
  }
}

/**
 * 切换主题
 */
export function toggleTheme(): void {
  const current = getTheme()
  applyTheme(current === 'dark' ? 'light' : 'dark')
}

/**
 * 应用主题
 */
export function applyTheme(theme: Theme): void {
  document.documentElement.setAttribute('data-theme', theme)
  localStorage.setItem(THEME_KEY, theme)

  // 更新切换按钮：首次注入 moon/sun 双 SVG，之后由 [data-theme] CSS 显隐（见 layout.css），
  // 不再用 textContent 覆盖（避免 emoji 替换 SVG）
  const btn = document.getElementById('theme-toggle')
  if (btn) {
    if (!btn.querySelector('.icon-sun')) {
      btn.innerHTML =
        `<span class="icon icon-moon">${ICONS.moon}</span>` +
        `<span class="icon icon-sun">${ICONS.sun}</span>`
    }
    btn.title = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'
  }
}
