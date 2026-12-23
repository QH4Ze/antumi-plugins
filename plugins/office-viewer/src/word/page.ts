import { connect, pickText, type PageFile } from '@antumi/plugin-sdk/page'
import { parseAsync, renderDocument } from 'docx-preview'
import { element, isRecord, placeKeeper, positive, showFile } from '../file-page'
import { openPackage } from '../office-file'
import { mendDocument } from './document-styles'
import { clampZoom, scaleOf, stepZoom, type Zoom } from './zoom'

const TEXT = {
  en: { zoom: 'Zoom', out: 'Zoom out', in: 'Zoom in', reset: 'Actual size', fit: 'Fit to width' },
  zh: { zoom: '缩放', out: '缩小', in: '放大', reset: '实际大小', fit: '适合宽度' }
}
// Around the page; the narrowest panel still shows the backdrop.
const MARGIN = 16
const OPTIONS = { inWrapper: false, ignoreLastRenderedPageBreak: false, renderAltChunks: false, useBase64URL: true }

async function start() {
  const host = await connect()
  const text = pickText(TEXT, host.locale)
  document.documentElement.lang = host.locale
  const stage = element('#stage')
  const pages = element('#pages')
  const toolbar = element('#zoom')
  const reset = element('#zoom-reset')
  const fit = element('#zoom-fit')

  const kept = isRecord(host.state) ? host.state : {}
  let zoom: Zoom = positive(kept.zoom) ? clampZoom(positive(kept.zoom)) : 'fit'
  // In the page's own pixels, so it holds at any zoom.
  let top = positive(kept.top)
  let left = positive(kept.left)
  let pageWidth = 0
  let scale = 1
  const keep = placeKeeper(host, () => ({ zoom, top, left }))

  const restore = () => stage.scrollTo({ top: top * scale, left: left * scale, behavior: 'instant' })
  // Keeps what is at the top of the view there.
  const layout = () => {
    if (!pageWidth) return
    scale = scaleOf(zoom, stage.clientWidth - MARGIN * 2, pageWidth)
    pages.style.zoom = String(scale)
    reset.textContent = `${Math.round(scale * 100)}%`
    fit.setAttribute('aria-pressed', String(zoom === 'fit'))
    restore()
  }
  const setZoom = (next: Zoom) => { zoom = next; layout(); keep() }

  stage.addEventListener('scroll', () => {
    if (stage.classList.contains('covered')) return
    top = stage.scrollTop / scale
    left = stage.scrollLeft / scale
    keep()
  })
  // A pinch arrives as a wheel with Ctrl held.
  stage.addEventListener('wheel', (event) => {
    if (!event.ctrlKey) return
    event.preventDefault()
    setZoom(clampZoom(scale * Math.exp(-event.deltaY / 200)))
  }, { passive: false })
  new ResizeObserver(layout).observe(stage)

  toolbar.setAttribute('aria-label', text.zoom)
  const actions: [string, string, () => void][] = [
    ['#zoom-out', text.out, () => setZoom(stepZoom(scale, -1))],
    ['#zoom-in', text.in, () => setZoom(stepZoom(scale, 1))],
    ['#zoom-reset', text.reset, () => setZoom(1)],
    ['#zoom-fit', text.fit, () => setZoom('fit')]
  ]
  for (const [selector, label, run] of actions) {
    const button = element(selector)
    button.title = label
    button.setAttribute('aria-label', label)
    button.addEventListener('click', run)
  }

  // A link never navigates the frame: the web opens in the app's browser, a bookmark scrolls to it.
  const follow = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest('a') : null
    if (!link) return
    event.preventDefault()
    if (event.type !== 'click') return
    const target = link.getAttribute('href') ?? ''
    if (/^https?:/i.test(target) && target.length <= 4096 && URL.canParse(target)) host.open(target)
    else if (target.length > 1 && target.startsWith('#')) pages.querySelector(`[id="${CSS.escape(target.slice(1))}"]`)?.scrollIntoView()
  }
  pages.addEventListener('click', follow)
  pages.addEventListener('auxclick', follow)

  async function open(file: PageFile, signal: AbortSignal) {
    const parts = await openPackage(new Uint8Array(file.bytes))
    if (signal.aborted) return
    const nodes = await renderDocument(await parseAsync(parts, OPTIONS), OPTIONS)
    if (signal.aborted) return
    const rendered = document.createElement('div')
    rendered.append(...nodes)
    for (const link of rendered.querySelectorAll('a')) if (/^https?:/i.test(link.getAttribute('href') ?? '')) link.title = link.href
    pages.replaceChildren(rendered)
    mendDocument(rendered)
    pageWidth = Math.max(...[...rendered.querySelectorAll<HTMLElement>('section.docx')].map((page) => page.offsetWidth))
    toolbar.hidden = false
    layout()
  }

  showFile(host, open)
}

void start()
