import { zipSync } from 'fflate'
import { read, set_cptable, SSF, utils, type CellObject, type ColInfo, type ParsingOptions, type WorkBook, type WorkSheet } from 'xlsx'
import { isEncryptedPackage, isOle, isZip, openPackage, type Parts } from '../office-file'
import { ProblemError } from '../problem'
import { CENTERED, LIMITS, NUMBER, TEXT, type PackedSheet, type PackedWorkbook } from './packed-sheet'

// A small sheet still looks like one, with room for text to run on into.
const SMALLEST = { rows: 50, columns: 26 }
const ROW_HEIGHT = 20
const COLUMN_WIDTH = 72
// Excel's own limits for a row; more would only push the rest out of reach.
const MAX_ROW_HEIGHT = 300
// Excel's own limit for a cell.
const MAX_CELL_TEXT = 32_767

// Old xls files hold text in the code page of the machine that wrote them.
const CODE_PAGES: Record<number, string> = { 874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 1200: 'utf-16le', 10000: 'macintosh', 65001: 'utf-8' }
const decode = (codePage: number, bytes: ArrayLike<number>) => new TextDecoder(CODE_PAGES[codePage] ?? (codePage >= 1250 && codePage <= 1258 ? `windows-${codePage}` : 'windows-1252')).decode(Uint8Array.from(bytes))
set_cptable({ utils: { decode } })

// Saved values and their number formats alone: no formulas, macros or HTML. One row past the limit
// tells that there are more.
const OPTIONS: ParsingOptions = { dense: true, cellFormula: false, cellHTML: false, cellStyles: true, bookVBA: false, sheetRows: LIMITS.rows + 1 }

// A .xls is often a web page or a text table some system exported under that name.
function readText(bytes: Uint8Array): WorkBook {
  if (bytes.subarray(0, 4096).includes(0)) throw new ProblemError('damaged')
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    text = new TextDecoder('gbk').decode(bytes)
  }
  return read(text, { ...OPTIONS, type: 'string' })
}

function readParts(parts: Parts): WorkBook {
  // Without the relations of drawings, pivots and the like, only what is shown is parsed.
  const stored = zipSync(Object.fromEntries(parts), { level: 0 })
  return read(stored, { ...OPTIONS, type: 'array' })
}

export async function readWorkbook(bytes: Uint8Array<ArrayBuffer>, extension: string, locale: string): Promise<PackedWorkbook> {
  let active = 0
  let book: WorkBook
  if (isZip(bytes)) {
    const parts = await openPackage(bytes)
    active = Number(/activeTab="(\d+)"/.exec(new TextDecoder().decode(parts.get('xl/workbook.xml')))?.[1] ?? 0)
    book = readParts(parts)
  } else if (isEncryptedPackage(bytes)) throw new ProblemError('encrypted')
  else if (isOle(bytes)) book = readOle(bytes)
  else if (extension === 'xls') book = readText(bytes)
  else throw new ProblemError('damaged')
  return packWorkbook(book, active, locale)
}

function readOle(bytes: Uint8Array): WorkBook {
  try {
    return read(bytes, { ...OPTIONS, type: 'array' })
  } catch (error) {
    // SheetJS's own words for a workbook with a password to open it.
    throw new ProblemError(error instanceof Error && /password|encrypt/i.test(error.message) ? 'encrypted' : 'damaged')
  }
}

export function packWorkbook(book: WorkBook, active: number, locale: string, limits = LIMITS): PackedWorkbook {
  const sheets: PackedSheet[] = []
  let opened = 0
  const { Sheets: properties = [], WBProps } = book.Workbook ?? {}
  book.SheetNames.forEach((name, i) => {
    const sheet = book.Sheets[name]
    // Chart and dialog sheets have no cells.
    if (!sheet || properties[i]?.Hidden || (sheet['!type'] && sheet['!type'] !== 'sheet')) return
    if (i === active) opened = sheets.length
    sheets.push(packSheet(name, sheet, { chinese: /^zh\b/.test(locale), date1904: WBProps?.date1904 === true }, limits))
  })
  if (!sheets.length) throw new ProblemError('damaged')
  return { sheets, active: opened }
}

// The date formats Excel shows in the system's own order; the file says only the American one.
const SYSTEM_DATES: Record<string, string> = { 'm/d/yy': 'yyyy/m/d', 'm/d/yy h:mm': 'yyyy/m/d h:mm' }
type Dates = { chinese: boolean; date1904: boolean }

function textOf(cell: CellObject, { chinese, date1904 }: Dates): string {
  if (cell.t === 'z' || cell.v === undefined || cell.v === null) return ''
  const date = chinese && cell.t === 'n' ? SYSTEM_DATES[String(cell.z)] : undefined
  if (date) return String(SSF.format(date, cell.v, { date1904 }))
  // A long order number in the General format: Excel shows 1.23457E+13, and all of it in its formula bar.
  if (cell.t === 'n' && (!cell.z || cell.z === 'General') && Number.isSafeInteger(cell.v)) return String(cell.v)
  const text = cell.w ?? (cell.t === 'b' ? String(cell.v).toUpperCase() : String(cell.v))
  // An accounting format pads with spaces, which means nothing in a right-aligned cell.
  return cell.t === 'n' ? text.trim() : text.replace(/\r\n?/g, '\n').slice(0, MAX_CELL_TEXT)
}

// Widths are in digits of the workbook's font, 7 pixels each in Excel's usual one; SheetJS guesses less.
const widthOf = (column: ColInfo | undefined) => (column?.hidden ? 0 : Math.round((column?.width ?? 0) * 7) || column?.wpx || COLUMN_WIDTH)

const kindOf = ({ t }: CellObject) => (t === 'n' || t === 'd' ? NUMBER : t === 'b' || t === 'e' ? CENTERED : TEXT)

export function packSheet(name: string, sheet: WorkSheet, dates: Dates, limits = LIMITS): PackedSheet {
  const data: (CellObject[] | undefined)[] = sheet['!data'] ?? []
  const texts = new Map<string, number>()
  const starts = [0]
  const cellColumns: number[] = []
  const cellTexts: number[] = []
  const cellKinds: number[] = []
  const rowStarts: number[] = [0]
  let columns = 0
  let cutColumns = false

  const rowCount = Math.min(data.length, limits.rows)
  for (let r = 0; r < rowCount; r++) {
    data[r]?.forEach((cell, c) => {
      const text = textOf(cell, dates)
      if (!text) return
      if (c >= limits.columns) { cutColumns = true; return }
      let id = texts.get(text)
      if (id === undefined) {
        id = texts.size
        texts.set(text, id)
        starts.push((starts[id] ?? 0) + text.length)
      }
      cellColumns.push(c)
      cellTexts.push(id)
      cellKinds.push(kindOf(cell))
      columns = Math.max(columns, c + 1)
    })
    rowStarts.push(cellColumns.length)
  }
  let rows = rowStarts.findLastIndex((start, r) => r > 0 && start > (rowStarts[r - 1] ?? 0))
  rows = Math.max(rows, 0)

  const merges: number[] = []
  for (const { s, e } of sheet['!merges'] ?? []) {
    // One outside the cells there are, or with nothing in it, is formatting alone.
    if (s.r >= rows || s.c >= columns) continue
    const lastRow = Math.min(e.r, limits.rows - 1)
    const lastColumn = Math.min(e.c, limits.columns - 1)
    if (lastRow === s.r && lastColumn === s.c) continue
    merges.push(s.r, s.c, lastRow, lastColumn)
  }
  for (let i = 0; i < merges.length; i += 4) {
    rows = Math.max(rows, (merges[i + 2] ?? 0) + 1)
    columns = Math.max(columns, (merges[i + 3] ?? 0) + 1)
  }
  if (rows) {
    rows = Math.max(rows, Math.min(SMALLEST.rows, limits.rows))
    columns = Math.max(columns, Math.min(SMALLEST.columns, limits.columns))
  }
  while (rowStarts.length <= rows) rowStarts.push(cellColumns.length)

  const rowInfo = sheet['!rows'] ?? []
  const columnInfo = sheet['!cols'] ?? []
  const full = sheet['!fullref'] ? utils.decode_range(sheet['!fullref']) : undefined
  return {
    name, rows, columns, cutColumns,
    // The full range is there only when the file states it.
    cutRows: data.length > limits.rows || (full !== undefined && full.e.r >= limits.rows),
    rowStarts: Uint32Array.from(rowStarts.slice(0, rows + 1)),
    cellColumns: Uint16Array.from(cellColumns),
    cellTexts: Uint32Array.from(cellTexts),
    cellKinds: Uint8Array.from(cellKinds),
    text: [...texts.keys()].join(''),
    textStarts: Uint32Array.from(starts),
    merges: Uint32Array.from(merges),
    // hpt is in points; SheetJS's own pixel value takes a point for a pixel.
    rowHeights: Float32Array.from({ length: rows }, (_, r) => (rowInfo[r]?.hidden ? 0 : Math.min(MAX_ROW_HEIGHT, Math.max(ROW_HEIGHT, Math.round((rowInfo[r]?.hpt ?? 0) * 4 / 3))))),
    columnWidths: Float32Array.from({ length: columns }, (_, c) => widthOf(columnInfo[c]))
  }
}
