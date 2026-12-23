// The rows or the columns of a sheet along one direction: where each starts, and which is where.
export class Axis {
  readonly count: number
  private readonly starts: Float64Array

  // Sizes in pixels; one of 0 is hidden, and is never found or stepped to.
  constructor(sizes: ArrayLike<number>) {
    this.count = sizes.length
    this.starts = new Float64Array(sizes.length + 1)
    for (let i = 0; i < sizes.length; i++) this.starts[i + 1] = (this.starts[i] ?? 0) + (sizes[i] ?? 0)
  }

  get length(): number { return this.start(this.count) }
  start(index: number): number { return this.starts[index] ?? 0 }
  size(index: number): number { return this.start(index + 1) - this.start(index) }
  // From the start of one to the end of another.
  span(first: number, last: number): number { return this.start(last + 1) - this.start(first) }

  // The visible one covering an offset, or the nearest end's.
  at(offset: number): number {
    let low = 0
    let high = this.count - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (this.start(middle) <= offset) low = middle
      else high = middle - 1
    }
    return this.size(low) > 0 ? low : this.step(low, -1)
  }

  // The next visible one that way, or the same at the end.
  step(index: number, direction: 1 | -1): number {
    for (let next = index + direction; next >= 0 && next < this.count; next += direction) if (this.size(next) > 0) return next
    return index
  }

  // How far to scroll a view of this size so that one part is inside it.
  reveal(first: number, last: number, scroll: number, view: number): number {
    const start = this.start(first)
    const end = this.start(last + 1)
    if (start < scroll || end - start > view) return start
    return end > scroll + view ? end - view : scroll
  }
}
