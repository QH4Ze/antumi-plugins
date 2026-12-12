// The checks the app makes on a Markdown theme or a palette a plugin ships, ported from the main
// repository's packages/protocol/src/plugin-styles.ts (paletteValueProblem, PluginPaletteFile,
// PluginThemeShape) and core's plugin-style-files.ts (the size limits), which are the source of truth.
// `ANTUMI_REPO=<main repository> npm test` runs paletteValueProblem against the app's own test table.

export const PLUGIN_THEME_FILE_BYTES = 64 * 1024
export const PLUGIN_PALETTE_FILE_BYTES = 16 * 1024
export const PLUGIN_PALETTE_VALUE_MAX = 80

const COMPONENT = /^(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:%|deg|turn|rad|grad)?|none)$/
const HEX = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i
const FUNCTION = /^(rgba?|hsla?|oklch|oklab|lab|lch)\(([^()]*)\)$/i
const MIX_SPACE = /^in (?:srgb|srgb-linear|display-p3|lab|oklab|lch|oklch|hsl|hwb|xyz)(?: (?:shorter|longer|increasing|decreasing) hue)?$/
const MIX_STOP = /^(.+?)(?: (\d+(?:\.\d+)?)%)?$/

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// Splits at commas outside brackets, or null for brackets that do not match.
function topLevelParts(text) {
  const parts = []
  let depth = 0
  let from = 0
  for (const [at, character] of [...text].entries()) {
    if (character === '(') depth++
    else if (character === ')' && --depth < 0) return null
    else if (character === ',' && depth === 0) { parts.push(text.slice(from, at)); from = at + 1 }
  }
  if (depth !== 0) return null
  parts.push(text.slice(from))
  return parts.map((part) => part.trim())
}

function plainColour(value, depth) {
  if (HEX.test(value)) return true
  const call = FUNCTION.exec(value)
  if (call) return (call[2] ?? '').split(/[\s,/]+/).filter(Boolean).every((part) => COMPONENT.test(part))
  const mix = /^color-mix\((.*)\)$/i.exec(value)
  if (!mix || depth > 1) return false
  const parts = topLevelParts(mix[1] ?? '')
  if (!parts || parts.length !== 3 || !MIX_SPACE.test((parts[0] ?? '').toLowerCase())) return false
  return parts.slice(1).every((stop) => {
    const [, colour, share] = MIX_STOP.exec(stop) ?? []
    return colour !== undefined && plainColour(colour.trim(), depth + 1) && (share === undefined || Number(share) <= 100)
  })
}

// Why a palette value is refused, or null when it is a plain colour.
export function paletteValueProblem(value) {
  if (value.length > PLUGIN_PALETTE_VALUE_MAX) return `longer than ${PLUGIN_PALETTE_VALUE_MAX} characters`
  if (/[;{}\\<>"'@]|\/\*|url|var\(|expression|attr\(|env\(|image/i.test(value)) return 'not a plain colour'
  return plainColour(value.trim(), 0) ? null : 'not a plain colour'
}

const trimmedLength = (value, min, max) => typeof value === 'string' && value.trim().length >= min && value.trim().length <= max
const translated = (value, key) => value === undefined || (isObject(value) && isObject(value.en) && (value.en[key] === undefined || (typeof value.en[key] === 'string' && value.en[key].length >= 1 && value.en[key].length <= 64)))

function sideProblem(side, name) {
  if (!isObject(side)) return `${name} must be an object of tokens`
  const tokens = Object.entries(side)
  if (tokens.length > 64) return `${name} holds more than 64 tokens`
  for (const [token, value] of tokens) {
    if (!/^--[a-z][a-z0-9-]{0,40}$/.test(token)) return `${name} token ${JSON.stringify(token.slice(0, 40))} is not a custom property name`
    if (typeof value !== 'string') return `${name} ${token} must be a string`
    const problem = paletteValueProblem(value)
    if (problem) return `${name} ${token}: ${JSON.stringify(value.slice(0, 40))} is ${problem}`
  }
  return null
}

// Why a parsed palette file is refused, or null.
export function paletteFileProblem(file) {
  if (!isObject(file)) return 'not an object'
  if (file.format !== 'antumi-palette') return 'format must be "antumi-palette"'
  if (file.version !== 1) return 'version must be 1'
  if (typeof file.id !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(file.id)) return 'id must be lowercase letters, digits and hyphens, at most 32 characters'
  if (!trimmedLength(file.name, 1, 64)) return 'name must be 1 to 64 characters'
  if (!translated(file.translations, 'name')) return 'translations.en.name must be 1 to 64 characters'
  return sideProblem(file.light, 'light') ?? sideProblem(file.dark, 'dark')
}

// Why a parsed Markdown theme file is refused, or null. Its CSS is the app's to sanitise where it is applied.
export function themeFileProblem(file) {
  if (!isObject(file)) return 'not an object'
  if (file.format !== 'antumi-markdown-theme') return 'format must be "antumi-markdown-theme"'
  if (file.version !== 1) return 'version must be 1'
  if (!trimmedLength(file.name, 1, 80)) return 'name must be 1 to 80 characters'
  if (file.css !== undefined && (typeof file.css !== 'string' || file.css.length > PLUGIN_THEME_FILE_BYTES)) return `css must be a string of at most ${PLUGIN_THEME_FILE_BYTES} characters`
  return null
}

// Why the bytes of a declared theme or palette are refused, or null.
export function styleFileProblem(kind, bytes) {
  const limit = kind === 'theme' ? PLUGIN_THEME_FILE_BYTES : PLUGIN_PALETTE_FILE_BYTES
  if (bytes.length > limit) return `larger than ${limit / 1024} KiB`
  let json
  // Read as core reads it: lossy UTF-8, and a byte order mark is left in (so it breaks the JSON).
  try { json = JSON.parse(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)) } catch { return 'not valid JSON' }
  return kind === 'theme' ? themeFileProblem(json) : paletteFileProblem(json)
}
