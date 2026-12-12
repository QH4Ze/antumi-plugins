import { strToU8, zipSync } from 'fflate'

export const baseManifest = () => ({
  id: 'acme.demo',
  version: '1.0.0',
  engines: { antumi: '>=0.20.0 <1.0.0' },
  contributes: { sources: [{ id: 'demo', name: 'Demo' }] },
  entry: { runtime: 'node', main: 'main.mjs' },
  env: []
})

// Builds a package in memory; `manifest` overrides the default, null drops the field.
export function packageOf(files = {}, manifest = {}) {
  const merged = { ...baseManifest(), ...manifest }
  for (const [key, value] of Object.entries(merged)) if (value === null) delete merged[key]
  const entries = { 'manifest.json': strToU8(JSON.stringify(merged)) }
  if (merged.entry && !('main.mjs' in files)) entries['main.mjs'] = strToU8('export const ready = true\n')
  for (const [name, content] of Object.entries(files)) {
    if (content === null) delete entries[name]
    else entries[name] = typeof content === 'string' ? strToU8(content) : content
  }
  return zipSync(entries, { mtime: new Date(1980, 0, 1) })
}
