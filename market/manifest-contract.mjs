// The manifest fields the scan reads. Antumi's SDK predates some of them, so this is validated here
// rather than through the SDK schema.

import { EVENT_SCOPES } from './host-methods.mjs'

export const SCOPES = ['tasks:read', 'tasks:write', 'conversations:read', 'conversations:content', 'conversations:send', 'workspace:read', 'sources:read', 'agents:read', 'usage:read', 'routines:run', 'model:quick', 'notify']
export const KINDS = ['sources', 'pages', 'skills', 'chatCommands', 'mcpServers', 'pets', 'settings', 'events', 'schedules', 'commands', 'menus']
// Declarations whose code runs in the plugin's backend when they fire (rule set 2).
export const BACKEND_KINDS = ['events', 'schedules', 'commands']
const SETTING_TYPES = ['text', 'url', 'textarea', 'select', 'boolean', 'secret']
const MENU_PLACES = ['task', 'conversation', 'message', 'file']

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isCommandId = (value) => typeof value === 'string' && /^[a-z][a-zA-Z0-9.-]{0,63}$/.test(value)
const isText = (value, max = 4096) => typeof value === 'string' && value.length > 0 && value.length <= max
export const isHttpsOrigin = (value) => {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value && !url.username && !url.password
  } catch {
    return false
  }
}

// Returns { manifest } (normalised) or { errors }.
export function readManifest(bytes) {
  let raw
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return { errors: ['manifest.json is not valid UTF-8 JSON'] }
  }
  const errors = []
  const fail = (message) => errors.push(message)
  if (!isObject(raw)) return { errors: ['manifest.json must be an object'] }
  if (typeof raw.id !== 'string' || raw.id.length > 120 || !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(raw.id)) fail('id must look like vendor.name')
  if (typeof raw.version !== 'string' || raw.version.length > 80 || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(raw.version)) fail('version must be semver')
  if (!isObject(raw.engines) || !isText(raw.engines.antumi, 100)) fail('engines.antumi is required')
  if (raw.name !== undefined && !isText(raw.name, 200)) fail('name must be a non-empty string')
  if (raw.description !== undefined && !isText(raw.description, 2000)) fail('description must be a non-empty string')

  let entry = null
  if (raw.entry !== undefined) {
    if (!isObject(raw.entry) || raw.entry.runtime !== 'node' || !isText(raw.entry.main, 240)) fail('entry must be { runtime: "node", main }')
    else entry = { runtime: 'node', main: raw.entry.main }
  }

  const contributes = {}
  if (!isObject(raw.contributes)) fail('contributes is required')
  else {
    for (const [kind, list] of Object.entries(raw.contributes)) {
      if (!KINDS.includes(kind)) { fail(`contributes.${kind} is not a known kind`); continue }
      if (kind === 'menus') {
        if (!isObject(list)) fail('contributes.menus must be an object')
        else {
          for (const [place, ids] of Object.entries(list)) if (!MENU_PLACES.includes(place) || !Array.isArray(ids) || ids.length > 16 || !ids.every(isCommandId)) fail(`contributes.menus.${place} must be a list of up to 16 command ids for task, conversation, message or file`)
          if (Object.values(list).some((ids) => Array.isArray(ids) && ids.length)) contributes.menus = list
        }
        continue
      }
      if (!Array.isArray(list) || list.length > 64) { fail(`contributes.${kind} must be a list`); continue }
      list.forEach((item, i) => {
        const at = `contributes.${kind}[${i}]`
        if (kind === 'events') { if (!Object.hasOwn(EVENT_SCOPES, item)) fail(`${at} is not a known event`); return }
        if (!isObject(item)) return fail(`${at} must be an object`)
        if (kind === 'skills' || kind === 'pets') { if (!isText(item.path, 1024)) fail(`${at}.path is required`) }
        else if (kind === 'pages') { if (!isText(item.entry, 240)) fail(`${at}.entry is required`) }
        // A slash command either expands a prompt or runs one of the plugin's own commands (run).
        else if (kind === 'chatCommands') { if (!isText(item.name, 100) || typeof item.description !== 'string' || !(isText(item.run, 64) || isText(item.prompt, 20000))) fail(`${at} needs name, description and prompt or run`) }
        else if (kind === 'settings') {
          if (typeof item.key !== 'string' || !/^[a-z][a-zA-Z0-9]{0,31}$/.test(item.key) || !SETTING_TYPES.includes(item.type) || !isText(item.label, 200) || typeof item.required !== 'boolean') fail(`${at} needs a key, a known type, a label and required`)
        }
        else if (kind === 'schedules') {
          const every = Number.isInteger(item.every) && item.every >= 5 && item.every <= 7 * 24 * 60
          if (!(typeof item.id === 'string' && /^[a-z][a-zA-Z0-9-]{0,31}$/.test(item.id)) || every === isText(item.cron, 200)) fail(`${at} needs an id and exactly one of every (5 to 10080 minutes) or cron`)
        }
        else if (kind === 'commands') { if (!isCommandId(item.id) || !isText(item.title, 64)) fail(`${at} needs an id and a title`) }
        else if (kind === 'mcpServers') {
          if (!isText(item.name, 100)) fail(`${at}.name is required`)
          if (isText(item.main, 1024) === (item.url !== undefined)) fail(`${at} needs exactly one of main or url`)
          else if (item.url !== undefined && !(typeof item.url === 'string' && item.url.startsWith('https://') && URL.canParse(item.url))) fail(`${at}.url must be https`)
        }
      })
      const identity = { settings: 'key', schedules: 'id', commands: 'id' }[kind]
      const names = kind === 'events' ? list : identity ? list.map((item) => item?.[identity]) : []
      if (new Set(names).size !== names.length) fail(`contributes.${kind} lists the same ${identity ?? 'event'} twice`)
      if (list.length) contributes[kind] = list
    }
    // A slash command and a menu can only run a command the plugin declares.
    const commandIds = new Set((contributes.commands ?? []).map((item) => item.id))
    for (const item of contributes.chatCommands ?? []) if (item.run !== undefined && !item.prompt && !commandIds.has(item.run)) fail(`slash command ${item.name} runs undeclared command ${item.run}`)
    for (const [place, ids] of Object.entries(contributes.menus ?? {})) for (const id of ids) if (!commandIds.has(id)) fail(`contributes.menus.${place} names undeclared command ${id}`)
    if (!Object.keys(contributes).length && !errors.length) fail('contributes lists nothing')
  }

  let browserSites = []
  if (raw.browserSites !== undefined) {
    if (!Array.isArray(raw.browserSites) || raw.browserSites.length > 8) fail('browserSites must be a list of up to 8')
    else {
      browserSites = raw.browserSites.filter(isObject)
      raw.browserSites.forEach((site, i) => {
        if (!isObject(site) || !isHttpsOrigin(site.origin) || (site.requestOrigins !== undefined && !(Array.isArray(site.requestOrigins) && site.requestOrigins.every(isHttpsOrigin)))) fail(`browserSites[${i}] needs https origins`)
      })
    }
  }

  let env = []
  if (raw.env !== undefined) {
    if (!Array.isArray(raw.env) || raw.env.length > 32 || !raw.env.every((name) => typeof name === 'string' && /^[A-Z_][A-Z0-9_]*$/.test(name))) fail('env must be a list of variable names')
    else env = raw.env
  }

  const access = { antumi: [], network: [], files: [], processes: [], networkFromSettings: false }
  if (raw.access !== undefined) {
    if (!isObject(raw.access)) fail('access must be an object')
    else {
      const { antumi = [], network = [], files = [], processes = [], networkFromSettings, ...rest } = raw.access
      for (const key of Object.keys(rest)) fail(`access.${key} is not a known kind`)
      if (!Array.isArray(antumi) || !antumi.every((item) => isObject(item) && SCOPES.includes(item.scope) && (item.why === undefined || typeof item.why === 'string'))) fail('access.antumi must be a list of { scope, why? } with a known scope')
      else access.antumi = antumi.map((item) => ({ scope: item.scope, ...(item.why ? { why: item.why } : {}) }))
      if (!Array.isArray(network) || !network.every(isHttpsOrigin)) fail('access.network must be a list of https origins')
      else access.network = network
      if (!Array.isArray(files) || !files.every((item) => isObject(item) && isText(item.path, 1024) && (item.mode === 'read' || item.mode === 'write'))) fail('access.files must be a list of { path, mode }')
      else access.files = files.map((item) => ({ path: item.path, mode: item.mode }))
      if (networkFromSettings !== undefined && networkFromSettings !== true) fail('access.networkFromSettings can only be true')
      else access.networkFromSettings = networkFromSettings === true
      if (!Array.isArray(processes) || !processes.every((item) => isText(item, 256))) fail('access.processes must be a list of program names')
      else access.processes = processes
    }
  }
  if (errors.length) return { errors }
  return { manifest: { id: raw.id, version: raw.version, name: raw.name, description: raw.description, entry, contributes, browserSites, env, access, hasAccess: raw.access !== undefined } }
}

export const contributionKinds = (manifest) => Object.keys(manifest.contributes).sort()

// Paths the ZIP must hold for what the manifest contributes.
export function contributedPaths(manifest) {
  const { skills = [], pets = [], pages = [], mcpServers = [] } = manifest.contributes
  return [...skills.map((i) => i.path), ...pets.map((i) => i.path), ...pages.map((i) => i.entry), ...mcpServers.filter((i) => i.main).map((i) => i.main)]
}

export const mcpMains = (manifest) => (manifest.contributes.mcpServers ?? []).filter((i) => i.main).map((i) => i.main)

// The index's `code`, as the app defines it: a backend, or a script an agent runs (an MCP server's main).
export const hasCode = (manifest) => Boolean(manifest.entry) || mcpMains(manifest).length > 0

// Origins the manifest as a whole lets the plugin talk to.
export function declaredOrigins(manifest) {
  const origins = new Set(manifest.access.network)
  for (const site of manifest.browserSites) {
    origins.add(site.origin)
    for (const origin of site.requestOrigins ?? []) origins.add(origin)
  }
  return origins
}

// What an index entry records and what a widening is measured on: every item as a stable string.
export function accessItems(manifest) {
  return {
    antumi: manifest.access.antumi.map((i) => i.scope).sort(),
    network: [...manifest.access.network].sort(),
    files: manifest.access.files.map((i) => `${i.mode}:${i.path}`).sort(),
    processes: [...manifest.access.processes].sort(),
    networkFromSettings: manifest.access.networkFromSettings ? ['true'] : [],
    browserSites: [...new Set(manifest.browserSites.flatMap((s) => [s.origin, ...(s.requestOrigins ?? [])]))].sort(),
    env: [...manifest.env].sort(),
    code: manifest.entry ? ['node:' + manifest.entry.main] : [],
    mcpServers: (manifest.contributes.mcpServers ?? []).map((i) => (i.main ? `main:${i.main}` : `url:${i.url}`)).sort()
  }
}

// The shape stored in the index.
export const indexAccess = (manifest) => ({
  antumi: [...manifest.access.antumi].sort((a, b) => a.scope.localeCompare(b.scope)),
  network: [...manifest.access.network].sort(),
  files: [...manifest.access.files].sort((a, b) => a.path.localeCompare(b.path) || a.mode.localeCompare(b.mode)),
  processes: [...manifest.access.processes].sort(),
  ...(manifest.access.networkFromSettings ? { networkFromSettings: true } : {})
})
