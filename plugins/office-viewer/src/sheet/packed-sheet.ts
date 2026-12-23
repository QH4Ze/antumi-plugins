// A worksheet as the worker hands it to the page: typed arrays that move without copying, and every
// text the grid shows, once, in one string. 50,000 rows as objects would freeze the page on arrival.
export const LIMITS = { rows: 100_000, columns: 1000 }

export const TEXT = 0
export const NUMBER = 1
export const CENTERED = 2

export type PackedSheet = {
  name: string
  rows: number
  columns: number
  // The limits the sheet went over, for the page to say so.
  cutRows: boolean
  cutColumns: boolean
  // Row r's cells are rowStarts[r] up to rowStarts[r + 1] in the three cell arrays, by column.
  rowStarts: Uint32Array<ArrayBuffer>
  cellColumns: Uint16Array<ArrayBuffer>
  cellTexts: Uint32Array<ArrayBuffer>
  cellKinds: Uint8Array<ArrayBuffer>
  // Text t is text.slice(textStarts[t], textStarts[t + 1]).
  text: string
  textStarts: Uint32Array<ArrayBuffer>
  // Four numbers each: first row, first column, last row, last column.
  merges: Uint32Array<ArrayBuffer>
  // In pixels; 0 is hidden.
  rowHeights: Float32Array<ArrayBuffer>
  columnWidths: Float32Array<ArrayBuffer>
}
export type PackedWorkbook = { sheets: PackedSheet[]; active: number }

export type Cell = { text: string; kind: number }
export type Merge = { row: number; column: number; lastRow: number; lastColumn: number }

export const transferables = (sheets: PackedSheet[]) => sheets.flatMap((sheet) => [sheet.rowStarts, sheet.cellColumns, sheet.cellTexts, sheet.cellKinds, sheet.textStarts, sheet.merges, sheet.rowHeights, sheet.columnWidths].map((array) => array.buffer))

export function cellAt(sheet: PackedSheet, row: number, column: number): Cell | null {
  let low = sheet.rowStarts[row] ?? 0
  let high = (sheet.rowStarts[row + 1] ?? 0) - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    const found = sheet.cellColumns[middle] ?? 0
    if (found === column) {
      const text = sheet.cellTexts[middle] ?? 0
      return { text: sheet.text.slice(sheet.textStarts[text], sheet.textStarts[text + 1]), kind: sheet.cellKinds[middle] ?? TEXT }
    }
    if (found < column) low = middle + 1
    else high = middle - 1
  }
  return null
}

// The last column with something in it in this row, or 0.
export const lastFilled = ({ rowStarts, cellColumns }: PackedSheet, row: number) => ((rowStarts[row + 1] ?? 0) > (rowStarts[row] ?? 0) ? cellColumns[(rowStarts[row + 1] ?? 0) - 1] ?? 0 : 0)

export function mergesOf({ merges }: PackedSheet): Merge[] {
  const list: Merge[] = []
  for (let i = 0; i < merges.length; i += 4) list.push({ row: merges[i] ?? 0, column: merges[i + 1] ?? 0, lastRow: merges[i + 2] ?? 0, lastColumn: merges[i + 3] ?? 0 })
  return list
}

export const mergeAt = (merges: Merge[], row: number, column: number) => merges.find((merge) => row >= merge.row && row <= merge.lastRow && column >= merge.column && column <= merge.lastColumn)

// 0 is A, 26 is AA.
export function columnName(column: number): string {
  let name = ''
  for (let rest = column + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) name = String.fromCharCode(65 + ((rest - 1) % 26)) + name
  return name
}
