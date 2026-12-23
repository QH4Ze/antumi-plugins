import { describe, expect, it } from 'vitest'
import { utils, write, type BookType, type WorkSheet } from 'xlsx'
import { cellAt, columnName, lastFilled, mergeAt, mergesOf, type PackedSheet } from './packed-sheet'
import { packSheet, packWorkbook, readWorkbook } from './workbook'

const bytesOf = (sheets: Record<string, WorkSheet>, bookType: BookType = 'xlsx', hidden: string[] = []) => {
  const book = utils.book_new()
  for (const [name, sheet] of Object.entries(sheets)) utils.book_append_sheet(book, sheet, name)
  book.Workbook = { Sheets: book.SheetNames.map((name) => ({ name, Hidden: hidden.includes(name) ? 1 : 0 })) }
  return new Uint8Array(write(book, { type: 'array', bookType, cellStyles: true }))
}
const open = async (bytes: Uint8Array<ArrayBuffer>, extension = 'xlsx', locale = 'zh-CN') => readWorkbook(bytes, extension, locale)
const text = (sheet: PackedSheet | undefined, row: number, column: number) => (sheet ? cellAt(sheet, row, column)?.text : undefined)

describe('packing a workbook', () => {
  it('keeps saved values as they are formatted, and how they align', async () => {
    const sheet = utils.aoa_to_sheet([['名称', 1234.5, 0.256, 46000, true, 12345678901234], ['名称', null, 'a\r\nb']])
    for (const [at, z] of [['B1', '"¥"#,##0.00'], ['C1', '0.0%'], ['D1', 'm/d/yy']] as const) sheet[at].z = z
    for (const type of ['xlsx', 'biff8'] as const) {
      const [packed] = (await open(bytesOf({ 表: sheet }, type), type === 'xlsx' ? 'xlsx' : 'xls')).sheets
      if (!packed) throw new Error('No sheet')
      expect([0, 1, 2, 3, 4, 5].map((c) => cellAt(packed, 0, c))).toEqual([
        { text: '名称', kind: 0 }, { text: '¥1,234.50', kind: 1 }, { text: '25.6%', kind: 1 }, { text: '2025/12/9', kind: 1 }, { text: 'TRUE', kind: 2 }, { text: '12345678901234', kind: 1 }
      ])
      expect(cellAt(packed, 1, 1)).toBeNull()
      expect(text(packed, 1, 2)).toBe('a\nb')
      expect(lastFilled(packed, 1)).toBe(2)
      // 名称 is there twice and kept once.
      expect(packed.textStarts).toHaveLength(8)
    }
    expect(text((await open(bytesOf({ 表: sheet }), 'xlsx', 'en')).sheets[0], 0, 3)).toBe('12/9/25')
  })

  it('leaves hidden sheets out and hides rows and columns', async () => {
    const sheet = utils.aoa_to_sheet([[1, 2], [3, 4]])
    sheet['!cols'] = [{ wch: 20 }, { hidden: true }]
    sheet['!rows'] = [{ hpt: 30 }, { hidden: true }]
    const { sheets, active } = await open(bytesOf({ 藏: utils.aoa_to_sheet([[1]]), 看: sheet }, 'xlsx', ['藏']))
    expect(sheets.map(({ name }) => name)).toEqual(['看'])
    expect(active).toBe(0)
    expect(sheets[0]?.columnWidths[0]).toBeGreaterThan(130)
    expect(sheets[0]?.columnWidths[1]).toBe(0)
    expect([...sheets[0]?.rowHeights.slice(0, 3) ?? []]).toEqual([40, 0, 20])
  })

  it('cuts rows and columns off at the limits and says so', () => {
    const limits = { rows: 3, columns: 2 }
    const dates = { chinese: false, date1904: false }
    const dense = (rows: unknown[][]) => utils.aoa_to_sheet(rows, { dense: true })
    const cut = packSheet('a', dense([[1, 2, 3], [1], [1], [1]]), dates, limits)
    expect([cut.rows, cut.columns, cut.cutRows, cut.cutColumns]).toEqual([3, 2, true, true])
    const whole = packSheet('a', dense([[1, 2], [1], [1]]), dates, limits)
    expect([whole.cutRows, whole.cutColumns]).toEqual([false, false])
  })

  it('keeps merges around something, clipped to the limits', () => {
    const sheet = utils.aoa_to_sheet([['a', 'b'], ['c']], { dense: true })
    sheet['!merges'] = ['A2:B9', 'B1:B1', 'Z90:Z99'].map((range) => utils.decode_range(range))
    const packed = packSheet('a', sheet, { chinese: false, date1904: false }, { rows: 5, columns: 5 })
    const merges = mergesOf(packed)
    expect(merges).toEqual([{ row: 1, column: 0, lastRow: 4, lastColumn: 1 }])
    expect(mergeAt(merges, 3, 1)).toBe(merges[0])
    expect(mergeAt(merges, 0, 0)).toBeUndefined()
    expect(packed.rows).toBe(5)
  })

  it('takes a sheet of formatting alone as empty', () => {
    const { sheets } = packWorkbook({ SheetNames: ['a'], Sheets: { a: { '!data': [[{ t: 'z' }]] } } }, 0, 'en')
    expect([sheets[0]?.rows, sheets[0]?.columns]).toEqual([0, 0])
  })

  it('reads a web page or a text table saved as .xls, and nothing else that is not a workbook', async () => {
    // 订单 in GBK.
    const page = new Uint8Array([...Buffer.from('<table><tr><td>'), 0xb6, 0xa9, 0xb5, 0xa5, ...Buffer.from('</td><td>12.50</td></tr></table>')])
    expect(text((await open(page, 'xls')).sheets[0], 0, 0)).toBe('订单')
    expect(text((await open(new Uint8Array(Buffer.from('a\tb\nc\td')), 'xls')).sheets[0], 1, 1)).toBe('d')
    await expect(open(page, 'xlsx')).rejects.toThrow('damaged')
    await expect(open(new Uint8Array([1, 0, 2, 0]), 'xls')).rejects.toThrow('damaged')
    await expect(open(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), 'xls')).rejects.toThrow('damaged')
  })
})

it('names columns as Excel does', () => {
  expect([0, 25, 26, 51, 701, 702, 16383].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'ZZ', 'AAA', 'XFD'])
})
