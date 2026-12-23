// A document names the fonts of the machine it was written on. Each list gets a face of the same kind
// that macOS, Windows or Linux has, and ends in a generic family.
const GENERIC = /(?:^|,)\s*(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|math)\s*$/i
const FACES: [RegExp, string][] = [
  [/仿宋|fang\s?song/i, 'STFangsong, FangSong, serif'],
  [/楷|kai/i, '"Kaiti SC", STKaiti, KaiTi, serif'],
  [/宋|明體|明朝|simsun|song|mincho|ming/i, '"Songti SC", SimSun, "Noto Serif CJK SC", serif'],
  [/黑|雅黑|等线|圆|hei|dengxian|gothic/i, '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'],
  [/mono|courier|consolas|menlo/i, 'monospace'],
  [/times|georgia|cambria|garamond|palatino|book|roman|(?<!sans[ -]?)serif/i, 'serif']
]

export function withFallback(family: string): string {
  // A theme's font (the variables docx-preview sets) has its own fallback.
  if (!family || GENERIC.test(family) || /var\([^)]*\)\s*$/.test(family)) return family
  // The last face named is the one for Chinese, Japanese and Korean, the first to be missing.
  const last = family.split(',').at(-1) ?? family
  const faces = FACES.find(([name]) => name.test(last)) ?? FACES.find(([name]) => name.test(family))
  return `${family}, ${faces ? faces[1] : 'sans-serif'}`
}

// Symbol and Wingdings keep their marks at private code points that no other font has.
const MARKS: Record<string, string> = {
  '\uf0b7': '•', '\uf06c': '●', '\uf0a1': '○', '\uf0a7': '▪', '\uf06e': '■', '\uf0a8': '◻', '\uf071': '❑', '\uf075': '◆', '\uf076': '❖',
  '\uf0d8': '➢', '\uf0e0': '→', '\uf0fc': '✓', '\uf0fb': '✗', '\uf0fe': '☑', '\uf052': '☑', '\uf053': '☒', '\uf0ab': '★'
}
const PRIVATE_MARK = /[\uf020-\uf0ff]/g
// A list's mark is a bullet at least; anywhere else one without a counterpart stays as it is.
export const readableMarks = (text: string, unknown?: string) => text.replace(PRIVATE_MARK, (mark) => MARKS[mark] ?? unknown ?? mark)

const THEME_FONTS = ['--docx-majorHAnsi-font', '--docx-minorHAnsi-font']
// What docx-preview writes for the text of the default paragraph style. Its first half reaches the
// paragraph but not the text in it, which then keeps the document's defaults over that style.
const DEFAULT_TEXT = /^\.docx p, (p\.docx_\S+ span)$/

// Word counts lines in the font's own line height, about 1.2 times its size; CSS counts in the size.
function mendLineHeight(style: CSSStyleDeclaration): void {
  if (/^[\d.]+$/.test(style.lineHeight)) style.lineHeight = String(Number(style.lineHeight) * 1.2)
}

function mendRule(rule: CSSStyleRule): void {
  const { style } = rule
  mendLineHeight(style)
  for (const property of ['font-family', ...THEME_FONTS]) {
    const family = style.getPropertyValue(property).trim()
    if (family) style.setProperty(property, withFallback(family))
  }
  const content = readableMarks(style.content, '•')
  if (content !== style.content) {
    style.content = content
    style.removeProperty('font-family')
  }
  const text = DEFAULT_TEXT.exec(rule.selectorText)
  if (text) rule.selectorText = `.docx p, .docx :where(p:not([class*="docx_"])) span, ${text[1]}`
}

// Mends what docx-preview wrote, once it is in the page: its style sheets, and the elements' own styles.
export function mendDocument(root: HTMLElement): void {
  for (const { sheet } of root.querySelectorAll('style')) {
    for (const rule of sheet?.cssRules ?? []) if (rule instanceof CSSStyleRule) mendRule(rule)
  }
  for (const spaced of root.querySelectorAll<HTMLElement>('[style*="line-height"]')) mendLineHeight(spaced.style)
  for (const styled of root.querySelectorAll<HTMLElement>('[style*="font-family"]')) {
    const mark = readableMarks(styled.textContent)
    if (mark !== styled.textContent && !styled.firstElementChild) {
      styled.textContent = mark
      styled.style.removeProperty('font-family')
    } else styled.style.fontFamily = withFallback(styled.style.fontFamily)
  }
}
