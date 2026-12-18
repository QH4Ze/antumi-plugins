import { describe, expect, it } from 'vitest'
import { wikiToMarkdown } from './jira-wiki.js'

const md = (text: string) => wikiToMarkdown(text)

describe('wikiToMarkdown', () => {
  it('converts headings, marks and monospace', () => {
    expect(md('h1. 标题\nh3. Sub')).toBe('# 标题\n\n### Sub')
    expect(md('这是 *加粗* 和 _斜体_ 和 -删除- 和 +下划线+ 和 {{code_here}}')).toBe('这是 **加粗** 和 *斜体* 和 ~~删除~~ 和 下划线 和 `code_here`')
    expect(md('*问题：*金额不对')).toBe('**问题**：金额不对')
  })

  it('leaves look-alikes alone: snake_case, dates, arithmetic, arrows', () => {
    expect(md('call my_func_name on 2026-12-01, 2 * 3 * 4, a -> b -> c')).toBe('call my_func_name on 2026-12-01, 2 * 3 * 4, a -> b -> c')
  })

  it('keeps code and noformat blocks verbatim, with the language', () => {
    expect(md('{code:java}\nint *a* = b_c_d;\n{code}')).toBe('```java\nint *a* = b_c_d;\n```')
    expect(md('{code:title=A.java|borderStyle=solid}\nx\n{code}')).toBe('```\nx\n```')
    expect(md('{noformat}\n*raw* ```\n{noformat}')).toBe('````\n*raw* ```\n````')
    expect(md('before\n{code}one line{code} after')).toBe('before\n\n```\none line\n```\n\nafter')
    expect(md('{code}\nnever closed')).toBe('```\nnever closed\n```')
  })

  it('converts quotes', () => {
    expect(md('bq. 引用一行')).toBe('> 引用一行')
    expect(md('{quote}\n第一段\n\n*第二段*\n{quote}')).toBe('> 第一段\n>\n> **第二段**')
  })

  it('converts bullet and numbered lists, nested', () => {
    expect(md('* a\n** b\n* c\n- d')).toBe('- a\n  - b\n- c\n- d')
    expect(md('# one\n## sub\n## sub2\n# two\n#* mixed')).toBe('1. one\n   1. sub\n   2. sub2\n2. two\n   - mixed')
    expect(md('# a\n\n# b')).toBe('1. a\n\n1. b')
  })

  it('converts links, mentions and bare URLs', () => {
    expect(md('see [文档|https://example.com/a_b_c] and [https://example.com/x-y-z]')).toBe('see [文档](<https://example.com/a_b_c>) and [https://example.com/x-y-z](<https://example.com/x-y-z>)')
    expect(md('[~zhangsan] 请看 [SHOP-12] 和 [详情|SHOP-13]')).toBe('@zhangsan 请看 SHOP-12 和 详情（SHOP-13）')
    expect(md('open https://example.com/a_b_c/*x* now')).toBe('open https://example.com/a_b_c/*x* now')
    expect(md('[WIP] 先别合')).toBe('[WIP] 先别合')
    expect(md('[mail|mailto:a@example.com]')).toBe('[mail](<mailto:a@example.com>)')
  })

  it('names embedded images and attachment links through the describer', () => {
    const named: string[] = []
    const out = wikiToMarkdown('看 !shot.png|thumbnail! 和 !https://img.example.com/a.png! 以及 [^report.pdf]，好!', {
      describeMedia: (name) => (named.push(name ?? ''), `<${name}>`)
    })
    expect(out).toBe('看 <shot.png> 和 [图片：a.png](<https://img.example.com/a.png>) 以及 <report.pdf>，好!')
    expect(named).toEqual(['shot.png', 'report.pdf'])
    expect(md('!shot.png!')).toBe('（附件：shot.png）')
  })

  it('turns tables into GFM, escaping pipes and keeping links whole', () => {
    expect(md('||字段||值||\n|金额|[链接|https://example.com/a]|\n|{{a|b}}|*粗*|')).toBe('| 字段 | 值 |\n| --- | --- |\n| 金额 | [链接](<https://example.com/a>) |\n| `a\\|b` | **粗** |')
    expect(md('|x|y|\n|1|2|')).toBe('| x | y |\n| --- | --- |\n| 1 | 2 |')
  })

  it('degrades unknown macros to their text and never throws', () => {
    expect(md('{color:red}红字{color} {panel:title=说明}内容{panel} {status:colour=Green|title=OK}')).toBe('红字 内容')
    expect(md('----')).toBe('---')
    expect(md('line one\\\\line two')).toBe('line one\nline two')
    expect(md('{"json": [1, 2]} and {unclosed')).toBe('{"json": [1, 2]} and {unclosed')
    expect(wikiToMarkdown(null)).toBe('')
    expect(wikiToMarkdown({ type: 'doc' })).toBe('')
    expect(() => wikiToMarkdown('{quote}{code}*_-+[|]!{{'.repeat(2000))).not.toThrow()
  })

  it('normalizes Windows line endings', () => {
    expect(md('h2. A\r\n* b\r\n* c')).toBe('## A\n\n- b\n- c')
  })
})
