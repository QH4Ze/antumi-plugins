import { connect, pageWorker, pickText, type PageFile } from '@antumi/plugin-sdk/page'
import { element, isRecord, placeKeeper, positive, showFile } from '../file-page'
import { ProblemError } from '../problem'
import { Grid, START, type Place } from './grid'
import { LIMITS, type PackedWorkbook } from './packed-sheet'
import type { SheetRequest, SheetResponse } from './worker'

const TEXT = {
  en: {
    grid: 'Cells', sheets: 'Sheets', text: 'Text of the selected cell', empty: 'This sheet is empty',
    rows: (count: string) => `Only the first ${count} rows are shown.`,
    columns: (count: string) => `Only the first ${count} columns are shown.`
  },
  zh: {
    grid: '单元格', sheets: '工作表', text: '所选单元格的内容', empty: '这个工作表是空的',
    rows: (count: string) => `只显示前 ${count} 行。`,
    columns: (count: string) => `只显示前 ${count} 列。`
  }
}
// A workbook within the size limits is read in seconds; one that is not would never end.
const READ_TIMEOUT_MS = 60_000
// A place is about 100 bytes, and the host keeps 32 KiB.
const KEPT_PLACES = 100

// Reads the workbook off the page's thread; a newer version ends the worker, whatever it is doing.
function readWorkbook(request: SheetRequest, signal: AbortSignal): Promise<PackedWorkbook> {
  const worker = pageWorker('worker.js')
  const ended = new AbortController()
  return new Promise<PackedWorkbook>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ProblemError('tooLarge')), READ_TIMEOUT_MS)
    ended.signal.addEventListener('abort', () => clearTimeout(timer))
    signal.addEventListener('abort', () => reject(signal.reason), { signal: ended.signal })
    worker.addEventListener('message', ({ data }: MessageEvent<SheetResponse>) => {
      if ('workbook' in data) resolve(data.workbook)
      else reject(new ProblemError(data.problem))
    })
    // Out of memory, most likely.
    worker.addEventListener('error', () => reject(new ProblemError('tooLarge')))
    worker.postMessage(request, [request.bytes])
  }).finally(() => {
    ended.abort()
    worker.terminate()
  })
}

function placeOf(value: unknown): Place {
  if (!isRecord(value)) return { ...START }
  return { row: Math.floor(positive(value.row)), column: Math.floor(positive(value.column)), top: positive(value.top), left: positive(value.left) }
}

async function start() {
  const host = await connect()
  const text = pickText(TEXT, host.locale)
  document.documentElement.lang = host.locale
  const view = element('#grid')
  const tabs = element('#tabs')
  const cellName = element('#cell-name')
  const cellText = element('#cell-text')
  const empty = element('#empty')
  const limit = element('#limit')
  view.setAttribute('aria-label', text.grid)
  tabs.setAttribute('aria-label', text.sheets)
  cellText.setAttribute('aria-label', text.text)
  empty.textContent = text.empty

  // Where each sheet was left, by name, the last seen last.
  const kept = isRecord(host.state) ? host.state : {}
  const places = new Map(Object.entries(isRecord(kept.places) ? kept.places : {}).map(([name, place]) => [name, placeOf(place)]))
  let current = typeof kept.sheet === 'string' ? kept.sheet : undefined
  let workbook: PackedWorkbook | undefined

  const keep = placeKeeper(host, () => ({ sheet: current, places: Object.fromEntries([...places].slice(-KEPT_PLACES)) }))
  const grid = new Grid(view, (cell) => {
    if (cellName.textContent !== (cell?.name ?? '')) cellName.textContent = cell?.name ?? ''
    if (cellText.textContent !== (cell?.text ?? '')) cellText.textContent = cell?.text ?? ''
    if (current === undefined) return
    places.delete(current)
    places.set(current, grid.place)
    keep()
  })

  const showSheet = (index: number) => {
    const sheet = workbook?.sheets[index]
    if (!sheet) return
    current = sheet.name
    empty.hidden = sheet.rows > 0
    const notes = [sheet.cutRows && text.rows(LIMITS.rows.toLocaleString(host.locale)), sheet.cutColumns && text.columns(LIMITS.columns.toLocaleString(host.locale))].filter(Boolean)
    limit.hidden = !notes.length
    limit.textContent = notes.join(' ')
    for (const [i, tab] of [...tabs.children].entries()) {
      tab.setAttribute('aria-selected', String(i === index))
      tab.setAttribute('tabindex', i === index ? '0' : '-1')
      if (i === index) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    grid.show(sheet, places.get(sheet.name) ?? START)
  }

  tabs.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    const all = [...tabs.querySelectorAll('button')]
    const next = all[all.findIndex((tab) => tab === event.target) + step]
    if (!step || !next || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    next.focus()
    next.click()
  })
  document.addEventListener('copy', (event) => {
    // Text selected in the bar copies as usual.
    const cell = grid.current()
    if (!cell || !getSelection()?.isCollapsed) return
    event.clipboardData?.setData('text/plain', cell.text)
    event.preventDefault()
  })

  showFile(host, async (file: PageFile, signal) => {
    const read = await readWorkbook({ bytes: file.bytes, extension: file.extension, locale: host.locale }, signal)
    if (signal.aborted) return
    workbook = read
    tabs.replaceChildren(...read.sheets.map((sheet, i) => {
      const tab = Object.assign(document.createElement('button'), { type: 'button', role: 'tab', textContent: sheet.name, title: sheet.name })
      tab.addEventListener('click', () => showSheet(i))
      return tab
    }))
    const last = read.sheets.findIndex((sheet) => sheet.name === current)
    showSheet(last < 0 ? read.active : last)
  })
}

void start()
