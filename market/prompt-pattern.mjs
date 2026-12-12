// Which regular expressions a plugin's promptContext may use, ported from promptPatternProblem in the
// main repository's packages/protocol/src/plugin-prompt-match.ts, which is the source of truth: the
// app refuses a manifest whose pattern is outside the subset, so the scan must too. Only the verdict
// is ported (character tests are not needed to give it), so the messages are the app's own.
// `ANTUMI_REPO=<main repository> npm test` runs this against the app's accepted and refused tables.

export const PROMPT_PATTERN_MAX_LENGTH = 100
const MAX_REPEAT = 100
const MAX_BRANCHES = 8
const MAX_STATES = 256
const SPECIAL = new Set([...'\\^$.|?*+()[]{}'])
const CONTROL_ESCAPES = { n: 10, t: 9, r: 13, f: 12, v: 11 }
const CLASS_ESCAPES = new Set([...'dDwWsS'])

class Refused extends Error {}

function parse(pattern) {
  let at = 0
  const peek = () => pattern[at]
  const escapedLiteral = () => {
    const ch = pattern[at]
    if (ch === undefined) throw new Refused('a pattern cannot end with a backslash')
    if (/[1-9]/.test(ch) || ch === 'k') throw new Refused(`backreferences (\\${ch}) are not allowed`)
    if (Object.hasOwn(CONTROL_ESCAPES, ch)) { at += 1; return CONTROL_ESCAPES[ch] }
    if (/[A-Za-z0-9_]/.test(ch)) throw new Refused(`the escape \\${ch} is not supported`)
    at += 1
    return ch.charCodeAt(0)
  }
  const classAtom = () => {
    if (peek() === '^') at += 1
    // A character, or a class escape (null code).
    const single = () => {
      const ch = pattern[at]
      if (ch === undefined) throw new Refused('a character class is not closed')
      at += 1
      if (ch !== '\\') return { code: ch.charCodeAt(0) }
      const name = pattern[at]
      if (name !== undefined && CLASS_ESCAPES.has(name)) { at += 1; return { code: null } }
      if (name === 'b') throw new Refused('the escape \\b inside a class is not supported')
      return { code: escapedLiteral() }
    }
    while (peek() !== ']') {
      const from = single()
      if (peek() === '-' && pattern[at + 1] !== undefined && pattern[at + 1] !== ']') {
        at += 1
        const to = single()
        if (from.code === null || to.code === null) throw new Refused('a range in a class must be between two characters')
        if (from.code > to.code) throw new Refused('a range in a class is out of order')
      }
    }
    at += 1
  }
  const quantifier = () => {
    const ch = peek()
    let bounds = null
    if (ch === '*') bounds = { min: 0, max: Infinity }
    else if (ch === '+') bounds = { min: 1, max: Infinity }
    else if (ch === '?') bounds = { min: 0, max: 1 }
    else if (ch === '{') {
      const found = /^\{(\d{1,5})(,(\d{0,5}))?\}/.exec(pattern.slice(at))
      if (!found) throw new Refused('a { must be a repetition such as {2,5}, or escaped as \\{')
      const min = Number(found[1])
      const max = found[2] === undefined ? min : found[3] === '' ? Infinity : Number(found[3])
      if (max < min) throw new Refused('a repetition is out of order')
      if (min > MAX_REPEAT || (max !== Infinity && max > MAX_REPEAT)) throw new Refused(`a repetition may be at most ${MAX_REPEAT}`)
      at += found[0].length - 1
      bounds = { min, max }
    }
    if (!bounds) return null
    at += 1
    if (peek() === '?') at += 1
    if (peek() !== undefined && '*+?{'.includes(peek())) throw new Refused('a quantifier cannot follow another quantifier')
    return bounds
  }
  const group = () => {
    if (pattern.startsWith('?=', at) || pattern.startsWith('?!', at)) throw new Refused('lookahead is not allowed')
    if (pattern.startsWith('?<=', at) || pattern.startsWith('?<!', at)) throw new Refused('lookbehind is not allowed')
    if (pattern.startsWith('?<', at)) throw new Refused('named groups are not allowed')
    if (pattern.startsWith('?:', at)) at += 2
    else if (peek() === '?') throw new Refused('this kind of group is not supported')
    // Each alternative as its length in characters.
    const options = [0]
    for (;;) {
      const ch = pattern[at]
      if (ch === undefined) throw new Refused('a group is not closed')
      at += 1
      if (ch === ')') break
      if (ch === '|') { options.push(0); continue }
      if (ch === '(') throw new Refused('groups cannot be nested')
      if (ch === '\\') {
        if (pattern[at] !== undefined && /[dDwWsSbB]/.test(pattern[at])) throw new Refused('a group may hold only alternatives of plain text, not classes or assertions')
        escapedLiteral()
        options[options.length - 1] += 1
        continue
      }
      if (SPECIAL.has(ch)) throw new Refused(`a group may hold only alternatives of plain text, not ${ch}`)
      options[options.length - 1] += 1
    }
    if (options.length > MAX_BRANCHES) throw new Refused(`a group may have at most ${MAX_BRANCHES} alternatives`)
    const bounds = quantifier()
    if (bounds && !(bounds.min === 0 && bounds.max === 1)) throw new Refused('a quantifier other than ? cannot apply to a group')
    return { kind: 'group', options, optional: bounds !== null }
  }

  const branches = [[]]
  while (at < pattern.length) {
    const ch = pattern[at]
    at += 1
    const terms = branches[branches.length - 1]
    if (ch === '|') {
      branches.push([])
      if (branches.length > MAX_BRANCHES) throw new Refused(`a pattern may have at most ${MAX_BRANCHES} alternatives`)
      continue
    }
    if (ch === '^' || ch === '$' || (ch === '\\' && (peek() === 'b' || peek() === 'B'))) {
      if (ch === '\\') at += 1
      if (peek() !== undefined && '*+?{'.includes(peek())) throw new Refused('a quantifier cannot apply to an anchor or \\b')
      terms.push({ kind: 'assert' })
      continue
    }
    if (ch === '(') { terms.push(group()); continue }
    if (ch === '.') { /* any character but a line end */ }
    else if (ch === '[') classAtom()
    else if (ch === '\\') {
      if (peek() !== undefined && CLASS_ESCAPES.has(peek())) at += 1
      else escapedLiteral()
    } else if (ch === ')') throw new Refused('a ) has no ( before it')
    else if (ch === ']' || ch === '}') throw new Refused(`escape a literal ${ch} as \\${ch}`)
    else if ('*+?{'.includes(ch)) throw new Refused(`${ch} has nothing to repeat`)
    const bounds = quantifier() ?? { min: 1, max: 1 }
    terms.push({ kind: 'atom', ...bounds })
  }
  for (const terms of branches) {
    const consumes = terms.some((term) => (term.kind === 'atom' && term.min > 0) || (term.kind === 'group' && !term.optional && term.options.every((length) => length > 0)))
    if (!consumes) throw new Refused(branches.length > 1 ? 'an alternative matches without any text, so every message would match' : 'the pattern matches without any text, so every message would match')
  }
  return branches
}

// Counts the states the matcher would hold once repetitions are written out, as the app's compile does.
function checkSize(branches) {
  let count = 1
  const add = (n = 1) => {
    count += n
    if (count > MAX_STATES) throw new Refused(`the pattern is too large once its repetitions are written out (at most ${MAX_STATES} states)`)
  }
  for (const terms of branches) {
    for (const term of [...terms].reverse()) {
      if (term.kind === 'assert') add()
      else if (term.kind === 'group') {
        for (const length of term.options) add(length)
        add(term.options.length - 1)
        if (term.optional) add()
      } else if (term.max === Infinity) add(2 + term.min)
      else add(2 * (term.max - term.min) + term.min)
    }
  }
  add(branches.length - 1)
}

// Null when the pattern is in the subset, else what in it is not.
export function promptPatternProblem(pattern) {
  if (pattern.length === 0) return 'the pattern is empty'
  if (pattern.length > PROMPT_PATTERN_MAX_LENGTH) return `the pattern is longer than ${PROMPT_PATTERN_MAX_LENGTH} characters`
  try {
    checkSize(parse(pattern))
    return null
  } catch (error) {
    if (error instanceof Refused) return error.message
    throw error
  }
}
