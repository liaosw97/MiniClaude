/**
 * 过滤控件渲染 — path filter / tool filter / sort / date picker / trace path bar
 *
 * 将 template.ts 中的 5 个空壳容器接上真实数据与交互（选 C）。
 * 所有控件在条目变化后由 main.ts 的 refreshControls() 统一刷新。
 */

import type { TraceEntry } from '../shared/types'
import { $, esc } from '../shared/dom'
import {
  getUniquePaths, getUniqueTools, getUniqueDates,
  setPathFilter, setToolFilter, setDateFilter, setSortMode,
  getPathFilter, getToolFilter, getDateFilter, getSortMode,
  type SortMode,
} from './sidebar/render'

// ─── 排序选项 ─────────────────────────────────────────────────────────────────

const SORT_OPTIONS: Array<{ mode: SortMode; label: string }> = [
  { mode: 'time', label: 'Time' },
  { mode: 'model', label: 'Model' },
  { mode: 'turn', label: 'Turn' },
  { mode: 'session', label: 'Session' },
]

// ─── 路径过滤（Header） ────────────────────────────────────────────────────────

/**
 * 渲染路径过滤 chips：All + 各唯一路径（带条目数）
 */
export function renderPathFilter(entries: TraceEntry[]): void {
  const container = $('#path-filter')
  if (!container) return

  const current = getPathFilter()
  const paths = getUniquePaths(entries)
  container.innerHTML = ''

  const all = document.createElement('button')
  all.className = `filter-chip${current === null ? ' active' : ''}`
  all.innerHTML = `All<span class="chip-count">${entries.length}</span>`
  all.addEventListener('click', () => {
    setPathFilter(null)
    renderPathFilter(entries)
  })
  container.appendChild(all)

  for (const path of paths) {
    const count = entries.filter(e => e.request.path === path).length
    const btn = document.createElement('button')
    btn.className = `filter-chip${current === path ? ' active' : ''}`
    btn.innerHTML = `${esc(path)}<span class="chip-count">${count}</span>`
    btn.addEventListener('click', () => {
      setPathFilter(path)
      renderPathFilter(entries)
    })
    container.appendChild(btn)
  }
}

// ─── 工具筛选（Sidebar） ───────────────────────────────────────────────────────

/**
 * 渲染工具筛选 chips：All + 各工具名。
 * 懒加载模式（body 为 null）下工具列表为空 → 容器清空，由 CSS `:empty` 隐藏。
 */
export function renderToolFilter(entries: TraceEntry[]): void {
  const container = $('#tool-filter')
  if (!container) return

  const tools = getUniqueTools(entries)
  if (tools.length === 0) {
    container.innerHTML = ''
    return
  }

  const current = getToolFilter()
  container.innerHTML = ''

  const all = document.createElement('button')
  all.className = `tool-chip${current === null ? ' active' : ''}`
  all.textContent = 'All'
  all.addEventListener('click', () => {
    setToolFilter(null)
    renderToolFilter(entries)
  })
  container.appendChild(all)

  for (const tool of tools) {
    const btn = document.createElement('button')
    btn.className = `tool-chip${current === tool ? ' active' : ''}`
    btn.textContent = tool
    btn.addEventListener('click', () => {
      setToolFilter(tool)
      renderToolFilter(entries)
    })
    container.appendChild(btn)
  }
}

// ─── 排序（Sidebar） ───────────────────────────────────────────────────────────

/**
 * 渲染排序分段：Time / Model / Turn / Session
 */
export function renderSortControl(): void {
  const container = $('#sidebar-sort')
  if (!container) return

  const current = getSortMode()
  container.innerHTML = ''

  for (const opt of SORT_OPTIONS) {
    const btn = document.createElement('button')
    btn.className = `sidebar-sort-segment${current === opt.mode ? ' active' : ''}`
    btn.textContent = opt.label
    btn.addEventListener('click', () => {
      setSortMode(opt.mode)
      renderSortControl()
    })
    container.appendChild(btn)
  }
}

// ─── 日期选择（Sidebar） ───────────────────────────────────────────────────────

/**
 * 渲染日期选择器：All dates + 各日期（倒序）+ Clear 按钮
 */
export function renderDatePicker(entries: TraceEntry[]): void {
  const container = $('#date-picker')
  if (!container) return

  const dates = getUniqueDates(entries)
  const current = getDateFilter()
  container.innerHTML = ''

  const select = document.createElement('select')
  const allOpt = document.createElement('option')
  allOpt.value = ''
  allOpt.textContent = 'All dates'
  select.appendChild(allOpt)

  for (const d of dates) {
    const opt = document.createElement('option')
    opt.value = d
    opt.textContent = d
    select.appendChild(opt)
  }
  select.value = current ?? ''
  select.addEventListener('change', () => {
    setDateFilter(select.value || null)
  })
  container.appendChild(select)

  const clear = document.createElement('button')
  clear.textContent = 'Clear'
  clear.addEventListener('click', () => {
    setDateFilter(null)
    renderDatePicker(entries)
  })
  container.appendChild(clear)
}

// ─── 路径栏（Header 下方） ─────────────────────────────────────────────────────

/**
 * 设置 trace 路径栏文本（file-drop 显示文件名 / live / embedded）
 */
export function setTracePathBar(text: string): void {
  const bar = $('#trace-path-bar')
  if (!bar) return
  bar.textContent = text
}
