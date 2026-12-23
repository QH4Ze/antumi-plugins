import { Axis } from './axis'
import { CENTERED, NUMBER, TEXT, cellAt, columnName, lastFilled, mergeAt, mergesOf, type Cell, type Merge, type PackedSheet } from './packed-sheet'

export type Place = { row: number; column: number; top: number; left: number }
export const START: Place = { row: 0, column: 0, top: 0, left: 0 }

const HEADER_HEIGHT = 24
// Drawn beyond the edges, so a scroll does not show blank cells before the next frame.
const EXTRA_ROWS = 6
const EXTRA_COLUMNS = 2
// The bar above the grid shows the whole text.
const MAX_SHOWN_TEXT = 1000
// A row this tall was made so for more than one line.
const TWO_LINES = 34

type Range = { first: number; last: number }
type Drawn = { sheet: PackedSheet; rows: Axis; columns: Axis; merges: Merge[]; headerWidth: number }

const make = (className: string, role?: string) => {
  const node = document.createElement('div')
  node.className = className
  if (role) node.setAttribute('role', role)
  return node
}
const box = (node: HTMLElement, left: number, top: number, width: number, height: number) => {
  node.style.cssText = `left:${left}px;top:${top}px;width:${width}px;height:${height}px`
  return node
}

// A worksheet of which only the cells in view are in the page. The headers stick to the edges of the
// one scrolling element, so they never trail behind the cells.
export class Grid {
  place: Place = { ...START }
  private drawn: Drawn | undefined
  private columnRange: Range = { first: 0, last: -1 }
  private readonly rowNodes = new Map<number, { cells: HTMLElement; header: HTMLElement }>()
  private readonly canvas = make('canvas')
  private readonly columnHeaders = make('column-headers')
  private readonly rowHeaders = make('row-headers')
  private readonly cells = make('cells')
  private readonly merged = make('merged')
  private readonly cursor = make('cursor')
  private frame = 0

  constructor(private readonly view: HTMLElement, private readonly changed: (cell: { name: string; text: string } | null) => void) {
    this.columnHeaders.setAttribute('aria-hidden', 'true')
    this.rowHeaders.setAttribute('aria-hidden', 'true')
    this.canvas.append(this.columnHeaders, this.rowHeaders, this.cells)
    view.append(this.canvas)
    view.addEventListener('scroll', () => {
      if (!this.drawn) return
      this.place.top = view.scrollTop
      this.place.left = view.scrollLeft
      this.frame ||= requestAnimationFrame(() => { this.frame = 0; this.draw() })
      this.changed(this.current())
    })
    view.addEventListener('keydown', (event) => this.key(event))
    this.cells.addEventListener('pointerdown', (event) => {
      if (!this.drawn || event.button !== 0) return
      const { left, top } = this.cells.getBoundingClientRect()
      this.select(this.drawn.rows.at(event.clientY - top), this.drawn.columns.at(event.clientX - left))
    })
    new ResizeObserver(() => this.draw()).observe(view)
  }

  show(sheet: PackedSheet, place: Place): void {
    const headerWidth = Math.max(36, String(sheet.rows).length * 8 + 16)
    this.drawn = { sheet, rows: new Axis(sheet.rowHeights), columns: new Axis(sheet.columnWidths), merges: mergesOf(sheet), headerWidth }
    const { rows, columns } = this.drawn
    this.canvas.style.cssText = `width:${headerWidth + columns.length}px;height:${HEADER_HEIGHT + rows.length}px;--header-width:${headerWidth}px`
    this.view.setAttribute('aria-rowcount', String(sheet.rows))
    this.view.setAttribute('aria-colcount', String(sheet.columns))
    this.clear()
    // The file may have changed since: the nearest cell that is still there and not hidden.
    const near = (axis: Axis, index: number) => (index < axis.count && axis.size(index) ? index : axis.step(Math.min(index, axis.count), index < axis.count ? 1 : -1))
    this.place = { ...place, row: near(rows, place.row), column: near(columns, place.column) }
    this.view.scrollTo({ top: place.top, left: place.left, behavior: 'instant' })
    this.draw()
    this.changed(this.current())
  }

  // The selected cell's name and whole text; null in a sheet without cells.
  current(): { name: string; text: string } | null {
    if (!this.drawn?.sheet.rows) return null
    const { row, column } = this.selection(this.drawn)
    return { name: `${columnName(column)}${row + 1}`, text: cellAt(this.drawn.sheet, row, column)?.text ?? '' }
  }

  // The selected cell, or the whole merge it is in.
  private selection({ merges }: Drawn): Merge {
    const { row, column } = this.place
    return mergeAt(merges, row, column) ?? { row, column, lastRow: row, lastColumn: column }
  }

  private select(row: number, column: number): void {
    if (!this.drawn) return
    this.place.row = row
    this.place.column = column
    const { rows, columns, headerWidth } = this.drawn
    const at = this.selection(this.drawn)
    this.view.scrollTo({
      top: rows.reveal(at.row, at.lastRow, this.view.scrollTop, this.view.clientHeight - HEADER_HEIGHT),
      left: columns.reveal(at.column, at.lastColumn, this.view.scrollLeft, this.view.clientWidth - headerWidth),
      behavior: 'instant'
    })
    this.draw()
    this.changed(this.current())
  }

  private key(event: KeyboardEvent): void {
    if (!this.drawn?.sheet.rows || event.metaKey || event.ctrlKey || event.altKey) return
    const { sheet, rows, columns } = this.drawn
    const at = this.selection(this.drawn)
    const page = this.view.clientHeight - HEADER_HEIGHT
    const moves: Record<string, () => [number, number]> = {
      ArrowUp: () => [rows.step(at.row, -1), at.column],
      ArrowDown: () => [at.lastRow === rows.step(at.lastRow, 1) ? at.row : rows.step(at.lastRow, 1), at.column],
      ArrowLeft: () => [at.row, columns.step(at.column, -1)],
      ArrowRight: () => [at.row, at.lastColumn === columns.step(at.lastColumn, 1) ? at.column : columns.step(at.lastColumn, 1)],
      PageUp: () => [rows.at(rows.start(at.row) - page), at.column],
      PageDown: () => [rows.at(rows.start(at.row) + page), at.column],
      Home: () => [at.row, columns.at(0)],
      End: () => [at.row, Math.max(at.column, lastFilled(sheet, at.row))]
    }
    const move = moves[event.key]
    if (!move) return
    event.preventDefault()
    this.select(...move())
  }

  private clear(): void {
    this.rowNodes.clear()
    this.columnRange = { first: 0, last: -1 }
    this.rowHeaders.replaceChildren()
    this.columnHeaders.replaceChildren(make('corner'))
    this.cells.replaceChildren(this.merged, this.cursor)
    this.merged.replaceChildren()
  }

  private draw(): void {
    if (!this.drawn) return
    const { sheet, rows, columns, merges, headerWidth } = this.drawn
    this.cursor.hidden = !sheet.rows
    if (!sheet.rows) return
    const { scrollTop, scrollLeft, clientHeight, clientWidth } = this.view
    const rowRange = { first: Math.max(0, rows.at(scrollTop) - EXTRA_ROWS), last: Math.min(rows.count - 1, rows.at(scrollTop + clientHeight) + EXTRA_ROWS) }
    const columnRange = { first: Math.max(0, columns.at(scrollLeft) - EXTRA_COLUMNS), last: Math.min(columns.count - 1, columns.at(scrollLeft + clientWidth) + EXTRA_COLUMNS) }

    if (columnRange.first !== this.columnRange.first || columnRange.last !== this.columnRange.last) {
      this.clear()
      this.columnRange = columnRange
      for (let c = columnRange.first; c <= columnRange.last; c++) {
        if (!columns.size(c)) continue
        const header = box(make('column-header'), headerWidth + columns.start(c), 0, columns.size(c), HEADER_HEIGHT)
        header.dataset.column = String(c)
        header.textContent = columnName(c)
        this.columnHeaders.append(header)
      }
    }

    const seen = merges.filter((merge) => merge.row <= rowRange.last && merge.lastRow >= rowRange.first && merge.column <= columnRange.last && merge.lastColumn >= columnRange.first)
    for (const [row, nodes] of this.rowNodes) {
      if (row >= rowRange.first && row <= rowRange.last) continue
      nodes.cells.remove()
      nodes.header.remove()
      this.rowNodes.delete(row)
    }
    const at = this.selection(this.drawn)
    for (let r = rowRange.first; r <= rowRange.last; r++) {
      if (!rows.size(r) || this.rowNodes.has(r)) continue
      const header = box(make('row-header'), 0, rows.start(r), headerWidth, rows.size(r))
      header.textContent = String(r + 1)
      const nodes = { cells: this.row(this.drawn, r, columnRange, seen), header }
      this.rowNodes.set(r, nodes)
      this.rowHeaders.append(header)
      this.cells.append(nodes.cells)
    }
    this.merged.replaceChildren(...seen.map((merge) => {
      const row = make('', 'row')
      row.setAttribute('aria-rowindex', String(merge.row + 1))
      const node = this.cell(merge.row, merge.column, cellAt(sheet, merge.row, merge.column))
      node.setAttribute('aria-colspan', String(merge.lastColumn - merge.column + 1))
      node.setAttribute('aria-rowspan', String(merge.lastRow - merge.row + 1))
      const height = rows.span(merge.row, merge.lastRow)
      if (height >= TWO_LINES) node.classList.add('wrap')
      row.append(box(node, columns.start(merge.column), rows.start(merge.row), columns.span(merge.column, merge.lastColumn), height))
      return row
    }))

    box(this.cursor, columns.start(at.column), rows.start(at.row), columns.span(at.column, at.lastColumn), rows.span(at.row, at.lastRow))
    for (const [row, { header }] of this.rowNodes) header.classList.toggle('current', row >= at.row && row <= at.lastRow)
    for (const header of this.columnHeaders.querySelectorAll<HTMLElement>('.column-header')) header.classList.toggle('current', Number(header.dataset.column) >= at.column && Number(header.dataset.column) <= at.lastColumn)
    this.cells.querySelector('[aria-selected]')?.removeAttribute('aria-selected')
    const id = `cell-${at.row}-${at.column}`
    this.cells.querySelector(`#${id}`)?.setAttribute('aria-selected', 'true')
    this.view.setAttribute('aria-activedescendant', id)
  }

  private row({ sheet, rows, columns }: Drawn, r: number, range: Range, merges: Merge[]): HTMLElement {
    const row = box(make('row', 'row'), 0, rows.start(r), columns.length, rows.size(r))
    row.setAttribute('aria-rowindex', String(r + 1))
    const free = (c: number) => c < columns.count && !mergeAt(merges, r, c) && !cellAt(sheet, r, c)
    for (let c = range.first; c <= range.last; c++) {
      if (!columns.size(c) || mergeAt(merges, r, c)) continue
      const cell = cellAt(sheet, r, c)
      const node = box(this.cell(r, c, cell), columns.start(c), 0, columns.size(c), rows.size(r))
      if (cell?.kind === TEXT) {
        // Text runs on over the empty cells after it, as in Excel, unless the row has room for more lines.
        let last = c
        if (!cell.text.includes('\n')) while (free(last + 1)) last++
        if (last > c) node.firstElementChild?.setAttribute('style', `max-width:${columns.span(c, last) - 1}px`)
        else if (cell.text.includes('\n') || rows.size(r) >= TWO_LINES) node.classList.add('wrap')
        if (last > c) node.classList.add('over')
      }
      row.append(node)
    }
    return row
  }

  private cell(row: number, column: number, cell: Cell | null): HTMLElement {
    const node = make('cell', 'gridcell')
    node.id = `cell-${row}-${column}`
    node.setAttribute('aria-colindex', String(column + 1))
    if (!cell) return node
    if (cell.kind === NUMBER) node.classList.add('number')
    if (cell.kind === CENTERED) node.classList.add('centered')
    const text = document.createElement('span')
    text.textContent = cell.text.slice(0, MAX_SHOWN_TEXT)
    node.append(text)
    return node
  }
}
