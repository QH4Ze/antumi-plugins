import { SyntaxKind as K } from 'typescript/unstable/ast'

const URL_PATTERN = /\b(https?|wss?):\/\/(?:[A-Za-z0-9._~%-]*@)?(\[[0-9A-Fa-f:.]*\]|[A-Za-z0-9._~%-]*)(:[0-9]*)?/gi
const WASM_CALLS = new Set(['instantiate', 'compile', 'instantiateStreaming', 'compileStreaming'])

function isStringLike(node) {
  return node.kind === K.StringLiteral || node.kind === K.NoSubstitutionTemplateLiteral
}

function unwrap(node) {
  let current = node
  for (;;) {
    if (current.kind === K.ParenthesizedExpression) current = current.expression
    else if (current.kind === K.BinaryExpression && current.operatorToken.kind === K.CommaToken) current = current.right
    else return current
  }
}

// `value.startsWith('https://')`: a bare scheme tested against a string names no host to call.
function isSchemeTest(node) {
  const call = node.parent
  return node.kind !== K.TemplateHead && /^(?:https?|wss?):\/\/$/i.test(node.text) && call.kind === K.CallExpression && call.arguments[0] === node &&
    call.expression.kind === K.PropertyAccessExpression && call.expression.name.text === 'startsWith'
}

function calleeName(call) {
  const callee = unwrap(call.expression)
  return callee.kind === K.Identifier ? callee.text : undefined
}

// `host` as the SDK hands it over: a variable or property of that name (context.host, a destructured host).
function isHostReference(node) {
  const target = unwrap(node)
  return (target.kind === K.Identifier && target.text === 'host') || (target.kind === K.PropertyAccessExpression && target.name.text === 'host')
}

const HOST_STORAGE_METHODS = new Set(['get', 'set', 'delete', 'keys'])
// A call that reaches Antumi's host: host.call('tasks.get', …) with the method as a string literal
// (method), anything else for it (dynamic), or the storage shortcut host.storage.get(…). A literal
// passed to some other `.call` is reported as via 'other', and counts only when it names a real method.
function hostCall(callee, first) {
  if (callee.kind !== K.PropertyAccessExpression) return null
  const member = callee.name.text
  const receiver = unwrap(callee.expression)
  if (member === 'call' && isHostReference(receiver)) return first && isStringLike(first) ? { method: first.text, via: 'host' } : { method: null, via: 'host' }
  if (HOST_STORAGE_METHODS.has(member) && receiver.kind === K.PropertyAccessExpression && receiver.name.text === 'storage' && isHostReference(receiver.expression)) return { method: `storage.${member}`, via: 'host' }
  if (member === 'call' && first && isStringLike(first)) return { method: first.text, via: 'other' }
  return null
}

function isProcessEnv(node) {
  return node.kind === K.PropertyAccessExpression && node.name.text === 'env' && node.expression.kind === K.Identifier && node.expression.text === 'process'
}

// Every http(s)/ws(s) URL in a string. `own` marks a string that is nothing but the URL: a request
// target. A URL inside a sentence is a mention, such as a documentation link in an error message.
export function urlsIn(text, isTemplateHead = false) {
  const found = []
  for (const match of text.matchAll(URL_PATTERN)) {
    const scheme = match[1].toLowerCase()
    const host = (match[2] ?? '').toLowerCase().replace(/\.$/, '')
    const own = match.index === 0 && !/\s/.test(text.trim())
    // In a template head the text stops where a value is inserted: `https://${host}`, `https://api.${tld}`.
    const open = isTemplateHead && match.index + match[0].length === text.length
    const dynamicHost = !host || (open && /[.\-@]$/.test(match[2] ?? ''))
    // `http://[${address}]`: an IPv6 literal being assembled.
    if (isTemplateHead && !host && text.slice(match.index + match[0].length).startsWith('[')) continue
    // A bare scheme in a sentence ("use http:// or https://") names no host.
    if (!own && dynamicHost && !isTemplateHead) continue
    const port = match[3] === undefined ? null : match[3] === ':' && open ? 'dynamic' : match[3].slice(1)
    const rest = text.slice(match.index + match[0].length).match(/^[^\s?#]*/)[0]
    found.push({ scheme, host, port, own, dynamic: dynamicHost, path: rest })
  }
  return found
}

// A path with Antumi's own data folder (~/.antumi) as one of its parts. Text with spaces is a
// sentence naming the folder, not a path to open.
export const isAntumiPath = (value) => /(?:^|[\\/])\.antumi(?:[\\/]|$)/.test(value) && !/\s/.test(value)

export function analyzeSource(file, text) {
  const lineStarts = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lineStarts.push(i + 1)
  const lineOf = (pos) => {
    let low = 0
    let high = lineStarts.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (lineStarts[mid] <= pos) low = mid
      else high = mid - 1
    }
    return low + 1
  }
  const where = (node) => {
    const start = node.getStart(file)
    return { line: lineOf(start), excerpt: text.slice(start, Math.min(node.end, start + 120)).replace(/\s+/g, ' ').trim() }
  }

  const facts = { modules: [], dynamic: [], urls: [], env: [], hostCalls: [], antumiPaths: [], longStrings: 0, longestBlob: 0 }
  const module = (node, specifier, how) => facts.modules.push({ module: specifier.replace(/^node:/, ''), how, ...where(node) })
  const dynamic = (rule, node) => facts.dynamic.push({ rule, ...where(node) })
  const environment = (node, name, kind) => facts.env.push({ name, kind, ...where(node) })

  const stack = [file]
  while (stack.length) {
    const node = stack.pop()
    switch (node.kind) {
      case K.ImportDeclaration:
      case K.ExportDeclaration:
        if (node.moduleSpecifier && isStringLike(node.moduleSpecifier)) module(node, node.moduleSpecifier.text, 'import')
        break
      case K.ExternalModuleReference:
        if (isStringLike(node.expression)) module(node, node.expression.text, 'import')
        break
      case K.CallExpression: {
        const callee = unwrap(node.expression)
        const first = node.arguments[0]
        const name = calleeName(node)
        if (callee.kind === K.ImportKeyword) {
          if (first && isStringLike(first)) module(node, first.text, 'import()')
          else dynamic('dynamic/import', node)
        } else if (name === 'require' || name === '__require' || (callee.kind === K.CallExpression && calleeName(callee) === 'createRequire')) {
          if (first && isStringLike(first)) module(node, first.text, 'require')
          else dynamic('dynamic/require', node)
        } else if (name === 'eval') dynamic('dynamic/eval', node)
        else if (name === 'Function') dynamic('dynamic/function-constructor', node)
        else if (callee.kind === K.PropertyAccessExpression) {
          const target = callee.expression.kind === K.Identifier ? callee.expression.text : ''
          const member = callee.name.text
          if (target === 'process' && (member === 'binding' || member === '_linkedBinding' || member === 'dlopen')) dynamic('dynamic/process-binding', node)
          else if (target === 'process' && member === 'getBuiltinModule' && first && isStringLike(first)) module(node, first.text, 'getBuiltinModule')
          else if (target === 'WebAssembly' && WASM_CALLS.has(member)) dynamic('dynamic/webassembly', node)
          else if (member === '_load' && /^(module|Module)$/.test(target)) dynamic('dynamic/module-load', node)
        }
        const hosted = hostCall(callee, first)
        if (hosted) facts.hostCalls.push({ ...hosted, ...where(node) })
        break
      }
      case K.NewExpression: {
        const target = unwrap(node.expression)
        if (target.kind === K.Identifier && target.text === 'Function') dynamic('dynamic/function-constructor', node)
        else if (target.kind === K.PropertyAccessExpression && target.expression.kind === K.Identifier && target.expression.text === 'WebAssembly' && /^(Module|Instance)$/.test(target.name.text)) dynamic('dynamic/webassembly', node)
        break
      }
      case K.TemplateMiddle:
      case K.TemplateTail:
        if (isAntumiPath(node.text)) facts.antumiPaths.push(where(node))
        break
      case K.StringLiteral:
      case K.NoSubstitutionTemplateLiteral:
      case K.TemplateHead: {
        const value = node.text
        if (isAntumiPath(value)) facts.antumiPaths.push(where(node))
        if (value.length > 200 || value.includes('://')) {
          if (value.length >= 1024 && /^[A-Za-z0-9+/=_-]+$/.test(value)) {
            facts.longStrings++
            facts.longestBlob = Math.max(facts.longestBlob, value.length)
          }
          if (!isSchemeTest(node)) for (const url of urlsIn(value, node.kind === K.TemplateHead)) facts.urls.push({ ...url, ...where(node) })
        }
        break
      }
      case K.PropertyAccessExpression:
      case K.ElementAccessExpression: {
        const base = node.expression
        if (!isProcessEnv(base)) break
        const parent = node.parent
        const assigned = parent.kind === K.BinaryExpression && parent.left === node && parent.operatorToken.kind === K.EqualsToken
        if (assigned) break
        if (node.kind === K.PropertyAccessExpression) environment(node, node.name.text, 'read')
        else if (isStringLike(node.argumentExpression)) environment(node, node.argumentExpression.text, 'read')
        else environment(node, null, 'dynamic')
        break
      }
      default:
    }
    // `process.env` used as a whole object: spread, iteration, destructuring, aliasing or passing it on.
    if (isProcessEnv(node)) {
      const parent = node.parent
      const member = (parent.kind === K.PropertyAccessExpression || parent.kind === K.ElementAccessExpression) && parent.expression === node
      if (!member) {
        const declaration = parent.kind === K.VariableDeclaration && parent.initializer === node && parent.name.kind === K.ObjectBindingPattern ? parent.name : undefined
        if (declaration) {
          for (const element of declaration.elements) {
            const key = element.propertyName ?? element.name
            if (element.dotDotDotToken || !key || (key.kind !== K.Identifier && !isStringLike(key))) environment(node, null, 'whole')
            else environment(node, key.text, 'read')
          }
        } else environment(node, null, 'whole')
      }
    }
    const children = []
    node.forEachChild((child) => { children.push(child) })
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i])
  }
  return facts
}

// Signals that code was made hard to read rather than written to be read.
export function readability(text) {
  const lines = text.split('\n')
  let longChars = 0
  let longest = 0
  for (const line of lines) {
    if (line.length > longest) longest = line.length
    if (line.length > 1000) longChars += line.length
  }
  // ASCII written as escapes is how obfuscators hide strings; escaped CJK is just esbuild's ASCII-only output.
  const escapes = (text.match(/\\x[0-9a-fA-F]{2}|\\u00[0-7][0-9a-fA-F]/g) ?? []).length
  let symbols = 0
  let visible = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c <= 32) continue
    visible++
    if (c === 40 || c === 41 || c === 91 || c === 93 || c === 33 || c === 43) symbols++
  }
  const mangled = new Set(text.match(/\b_0x[0-9a-f]{3,}\b/g) ?? []).size
  return {
    bytes: text.length,
    averageLine: Math.round(text.length / lines.length),
    longest,
    longLineShare: text.length ? longChars / text.length : 0,
    escapeShare: text.length ? (escapes * 5) / text.length : 0,
    mangledNames: mangled,
    // JSFuck-style code is written in []()!+ alone.
    symbolOnlyShare: visible > 200 ? symbols / visible : 0
  }
}
