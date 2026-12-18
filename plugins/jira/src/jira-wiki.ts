import { JIRA_KEY_PATTERN } from './jira-client.js'
import { emphasize, escapeLinkText, type MediaDescriber } from './jira-adf.js'

// Jira Server's wiki markup, the text its v2 API gives for descriptions and comments, as Markdown.
// Best effort and never throwing: what it does not know (an unknown macro, a colour) stays as text.

const describeFile: MediaDescriber = (name) => `（附件：${escapeLinkText(name ?? '文件')}）`
const LINK_SCHEME = /^(https?|ftp|mailto|file):/i
// Private-use characters stand in for finished pieces, so later passes cannot touch them.
const HOLD_OPEN = ''
const HOLD_CLOSE = ''

type Block = { kind: 'text' | 'list' | 'quote' | 'other'; text: string }

function fenced(code: string, language: string): string {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}${language}\n${code.replace(/^\n+|\n+$/g, '')}\n${fence}`
}

function codeSpan(code: string): string {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length))
  const ticks = '`'.repeat(longest + 1)
  return longest > 0 || code.startsWith(' ') || code.endsWith(' ') ? `${ticks} ${code} ${ticks}` : `${ticks}${code}${ticks}`
}

// {code:java}, {code:title=A.java|language=java}: the first bare parameter, or language=.
function languageOf(params: string | undefined): string {
  const parts = (params ?? '').split('|')
  const named = parts.find((part) => part.startsWith('language='))?.slice('language='.length)
  const bare = parts.find((part) => part && !part.includes('='))
  const language = (named ?? bare ?? '').trim()
  return /^[\w+#.-]{1,30}$/.test(language) ? language : ''
}

// A row's cells, split on runs of `|` (`||` edges a header cell) outside links and macros, where
// a `|` means something else.
function cells(line: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  let previous = ''
  for (const char of line) {
    if (char === '[' || char === '{') depth += 1
    if ((char === ']' || char === '}') && depth > 0) depth -= 1
    if (char === '|' && depth === 0) {
      if (previous !== '|') parts.push(current)
      current = ''
    } else {
      current += char
    }
    previous = char
  }
  parts.push(current)
  return parts.slice(1, parts.at(-1)?.trim() === '' ? -1 : undefined)
}

// A mark opens after a space or punctuation and closes before one, so snake_case, dates and
// arrows stay as they are. Spans are bounded so that hostile text cannot make a pass quadratic.
const MARKS: readonly [RegExp, string][] = [
  [/(^|[^\w*])\*(?!\s)([^*\n]{0,500}?[^\s\\*])\*(?![\w*])/g, '**'],
  [/(^|[^\w_])_(?!\s)([^_\n]{0,500}?[^\s\\_])_(?![\w_])/g, '*'],
  [/(^|[^\w-])-(?![\s>-])([^-\n]{0,500}?[^\s\\-])-(?![\w>-])/g, '~~'],
  [/(^|[^\w+])\+(?!\s)([^+\n]{0,500}?[^\s\\+])\+(?![\w+])/g, ''],
  [/(^|[^?])\?\?(?!\s)([^?\n]{0,500}?[^\s?])\?\?/g, '*']
]

class WikiRenderer {
  constructor(private readonly describeMedia: MediaDescriber) {}

  render(text: string): string {
    const lines = text.replace(/[]/g, '').replace(/\r\n?/g, '\n').split('\n')
    const blocks: Block[] = []
    const push = (kind: Block['kind'], line: string) => {
      const last = blocks.at(-1)
      if (last && last.kind === kind && kind !== 'other') last.text += `\n${line}`
      else blocks.push({ kind, text: line })
    }
    // Numbering per list depth; a line that is not a list item ends the list.
    let counters: number[] = []
    for (let index = 0; index < lines.length; index += 1) {
      const raw = lines[index] ?? ''
      const line = raw.trim()
      const block = /^\{(code|noformat|quote)(?::([^}]*))?\}(.*)$/.exec(line)
      if (!/^([*#]+|-)\s/.test(line)) counters = []
      if (block) {
        const [, name = '', params, rest = ''] = block
        const close = `{${name}}`
        const body: string[] = []
        let tail = rest
        let at = tail.indexOf(close)
        while (at < 0 && index + 1 < lines.length) {
          body.push(tail)
          index += 1
          tail = lines[index] ?? ''
          at = tail.indexOf(close)
        }
        body.push(at < 0 ? tail : tail.slice(0, at))
        const after = at < 0 ? '' : tail.slice(at + close.length)
        const inner = body.join('\n')
        if (name === 'quote') {
          const quoted = this.render(inner)
          if (quoted) push('other', quoted.split('\n').map((text) => (text ? `> ${text}` : '>')).join('\n'))
        } else {
          push('other', fenced(inner, name === 'code' ? languageOf(params) : ''))
        }
        // Whatever follows the closing tag on its line is read again as a line of its own.
        if (after.trim()) {
          lines.splice(index + 1, 0, after.trimStart())
        }
        continue
      }
      if (!line) {
        blocks.push({ kind: 'other', text: '' })
        continue
      }
      const heading = /^h([1-6])\.\s*(.*)$/.exec(line)
      if (heading) {
        push('other', `${'#'.repeat(Number(heading[1]))} ${this.inline(heading[2] ?? '')}`)
        continue
      }
      const quote = /^bq\.\s*(.*)$/.exec(line)
      if (quote) {
        push('quote', `> ${this.inline(quote[1] ?? '')}`)
        continue
      }
      if (/^-{4,}$/.test(line)) {
        push('other', '---')
        continue
      }
      const item = /^([*#]+|-)\s+(.*)$/.exec(line)
      if (item) {
        const markers = item[1] === '-' ? '*' : (item[1] ?? '*')
        const depth = markers.length
        counters = counters.slice(0, depth)
        const numbered = markers.endsWith('#')
        counters[depth - 1] = numbered ? (counters[depth - 1] ?? 0) + 1 : 0
        for (let level = 0; level < depth - 1; level += 1) counters[level] ??= 0
        const indent = [...markers.slice(0, -1)].map((marker) => (marker === '#' ? '   ' : '  ')).join('')
        push('list', `${indent}${numbered ? `${counters[depth - 1]}.` : '-'} ${this.inline(item[2] ?? '')}`)
        continue
      }
      if (line.startsWith('|')) {
        const rows: string[][] = []
        for (; index < lines.length && (lines[index] ?? '').trim().startsWith('|'); index += 1) {
          rows.push(cells((lines[index] ?? '').trim()).map((cell) => this.inline(cell).replace(/\n+/g, ' ').replace(/\|/g, '\\|').trim()))
        }
        index -= 1
        push('other', this.table(rows))
        continue
      }
      push('text', this.inline(raw.trimEnd()))
    }
    return blocks
      .map((block) => block.text)
      .join('\n\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }

  // GFM needs a header row, so the first row is one whether or not it was marked so.
  private table(rows: string[][]): string {
    const width = Math.max(1, ...rows.map((row) => row.length))
    const line = (row: string[]) => `| ${[...row, ...Array<string>(width - row.length).fill('')].join(' | ')} |`
    const [head = [], ...body] = rows
    return [line(head), `|${' --- |'.repeat(width)}`, ...body.map(line)].join('\n')
  }

  private inline(text: string): string {
    const held: string[] = []
    const hold = (value: string) => `${HOLD_OPEN}${held.push(value) - 1}${HOLD_CLOSE}`
    let out = text
      .replace(/\{\{([\s\S]{0,2000}?)\}\}/g, (_match, code: string) => hold(codeSpan(code)))
      .replace(/\{(code|noformat)(?::[^}]*)?\}([\s\S]{0,2000}?)\{\1\}/g, (_match, _name: string, code: string) => hold(codeSpan(code)))
      // !file.png!, !file.png|thumbnail!, !https://host/a.png!
      .replace(/!([^!\s|][^!|\n]{0,255}?\.[A-Za-z0-9]{2,5}|https?:\/\/[^!\s|]+)(?:\|[^!\n]*)?!/g, (_match, target: string) => hold(this.image(target)))
      .replace(/\[([^[\]\n]+)\]/g, (match, inside: string) => hold(this.link(match, inside)))
      .replace(/\b(?:https?|ftp):\/\/[^\s<>[\]|]+/g, (url) => hold(url))
      // Macros not known here ({color:red}, {panel}, {anchor:x}) go; what they held stays.
      .replace(/\{\w+(?::[^{}\n]*)?\}/g, '')
      .replace(/\\\\/g, '\n')
    for (const [pattern, markdown] of MARKS) {
      out = out.replace(pattern, (_match, before: string, inner: string) => `${before}${markdown ? emphasize(inner, markdown) : inner}`)
    }
    return out.replace(new RegExp(`${HOLD_OPEN}(\\d+)${HOLD_CLOSE}`, 'g'), (_match, at: string) => held[Number(at)] ?? '')
  }

  private image(target: string): string {
    if (/^https?:\/\//i.test(target)) {
      const name = decodeURIComponentSafe(target.split('/').at(-1) ?? '') || '外部图片'
      return `[图片：${escapeLinkText(name)}](<${target.replace(/[<>\s]/g, encodeURIComponent)}>)`
    }
    return this.describeMedia(target.trim())
  }

  // [text|url], [url], [~user], [^attachment]; a bracket that is none of these is left as it was.
  private link(match: string, inside: string): string {
    if (inside.startsWith('~')) return `@${inside.slice(1).trim()}`
    if (inside.startsWith('^')) return this.describeMedia(inside.slice(1).trim())
    const [first = '', second] = inside.split('|')
    const text = first.trim()
    const target = (second ?? first).trim()
    if (LINK_SCHEME.test(target)) {
      return `[${escapeLinkText(text || target)}](<${target.replace(/[<>\s]/g, encodeURIComponent)}>)`
    }
    if (JIRA_KEY_PATTERN.test(target)) return second === undefined ? target : `${text}（${target}）`
    return match
  }
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function wikiToMarkdown(value: unknown, options: { describeMedia?: MediaDescriber } = {}): string {
  if (typeof value !== 'string') return ''
  try {
    return new WikiRenderer(options.describeMedia ?? describeFile).render(value)
  } catch {
    // Never expected; the text as Jira wrote it beats no text.
    return value.trim()
  }
}
