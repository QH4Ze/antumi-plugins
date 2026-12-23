import { describe, expect, it } from 'vitest'
import { Axis } from './axis'

// The second and the last are hidden.
const axis = new Axis([20, 0, 30, 40, 0])

describe('Axis', () => {
  it('measures', () => {
    expect([axis.length, axis.start(2), axis.size(1), axis.span(0, 2)]).toEqual([90, 20, 0, 50])
  })

  it('finds what covers an offset, never a hidden one', () => {
    expect([-5, 0, 19, 20, 49, 50, 89, 90, 1000].map((offset) => axis.at(offset))).toEqual([0, 0, 0, 2, 2, 3, 3, 3, 3])
    expect(new Axis([0, 0, 10]).at(0)).toBe(2)
  })

  it('steps over hidden ones and stays at the ends', () => {
    expect([axis.step(0, 1), axis.step(2, -1), axis.step(3, 1), axis.step(0, -1)]).toEqual([2, 0, 3, 0])
  })

  it('scrolls no further than needed', () => {
    expect(axis.reveal(2, 2, 0, 60)).toBe(0)
    expect(axis.reveal(3, 3, 0, 60)).toBe(30)
    expect(axis.reveal(0, 0, 30, 60)).toBe(0)
    // Larger than the view: its start.
    expect(axis.reveal(2, 3, 0, 50)).toBe(20)
  })
})
