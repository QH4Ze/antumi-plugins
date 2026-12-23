import { expect, it } from 'vitest'
import { readableMarks, withFallback } from './document-styles'
import { scaleOf, stepZoom } from './zoom'

it('gives every font list a face of its kind and a generic family', () => {
  expect(withFallback('Calibri')).toBe('Calibri, sans-serif')
  expect(withFallback('"Times New Roman"')).toBe('"Times New Roman", serif')
  expect(withFallback('Calibri, 宋体')).toMatch(/^Calibri, 宋体, "Songti SC".*, serif$/)
  expect(withFallback('"Times New Roman", 微软雅黑')).toMatch(/"PingFang SC".*, sans-serif$/)
  expect(withFallback('仿宋_GB2312')).toMatch(/FangSong, serif$/)
  expect(withFallback('"Courier New"')).toBe('"Courier New", monospace')
  for (const done of ['', 'Arial, sans-serif', 'Arial, var(--docx-minorHAnsi-font)']) expect(withFallback(done)).toBe(done)
})

it('writes Symbol and Wingdings marks with characters every font has', () => {
  expect(readableMarks('"\uf0b7\\9"', '•')).toBe('"•\\9"')
  expect(readableMarks('\uf0fe 完成')).toBe('☑ 完成')
  expect([readableMarks('\uf099'), readableMarks('\uf099', '•')]).toEqual(['\uf099', '•'])
})

it('fits by shrinking alone and steps from any scale', () => {
  expect([scaleOf('fit', 400, 800), scaleOf('fit', 1200, 800), scaleOf('fit', 40, 800), scaleOf(1.5, 400, 800)]).toEqual([0.5, 1, 0.25, 1.5])
  expect([stepZoom(0.45, 1), stepZoom(0.45, -1), stepZoom(1, 1), stepZoom(1, -1), stepZoom(3, 1), stepZoom(0.25, -1)]).toEqual([0.5, 0.25, 1.25, 0.75, 3, 0.25])
})
