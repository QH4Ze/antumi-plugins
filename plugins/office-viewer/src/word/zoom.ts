export type Zoom = 'fit' | number

export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3]
const MIN = 0.25
const MAX = 3

// Fitting only ever shrinks: a page on a wide panel stays at its own size.
export const scaleOf = (zoom: Zoom, available: number, pageWidth: number) => (zoom === 'fit' ? Math.min(1, Math.max(MIN, available / pageWidth)) : zoom)

export const clampZoom = (scale: number) => Math.min(MAX, Math.max(MIN, scale))

// The next step up or down from any scale, a fitted one included.
export function stepZoom(scale: number, direction: 1 | -1): number {
  const near = 0.01
  const next = direction > 0 ? ZOOM_STEPS.find((step) => step > scale + near) : ZOOM_STEPS.findLast((step) => step < scale - near)
  return next ?? (direction > 0 ? MAX : MIN)
}
