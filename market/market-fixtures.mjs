import { RULE_SET, scanPackage } from './scan.mjs'
import { sha256 } from './release-asset.mjs'
import { packageOf } from './fixture-packages.mjs'

const network = ['https://api.acme.dev']
export const versionOf = (version, { files = {}, manifest = {} } = {}) => packageOf({ 'main.mjs': 'const r = await fetch("https://api.acme.dev/v")\n', ...files }, { version, access: { network }, ...manifest })

// The index entry a package would be listed under.
export function entryFor(bytes, tag, extra = {}) {
  const { package: pkg, indexEntry } = scanPackage(bytes)
  return {
    id: pkg.id, name: 'Demo', description: '演示', descriptionEn: 'Demo', author: 'acme', repository: 'acme/plugins',
    tag, version: pkg.version, asset: `demo-${pkg.version}.zip`, sha256: sha256(bytes), ...indexEntry,
    scanned: { at: '2026-12-01', rules: RULE_SET }, ...extra
  }
}

// A fetch that serves a release list and the downloads named in `assets` ({ tag: bytes }).
export function fakeGitHub({ releases, assets }) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const href = String(url)
    calls.push(href)
    if (href.startsWith('https://api.github.com/repos/acme/plugins/releases')) return Response.json(releases)
    const match = /^https:\/\/github\.com\/acme\/plugins\/releases\/download\/(.+)\/demo-[^/]+\.zip$/.exec(href)
    if (match && assets[match[1]]) return new Response(assets[match[1]])
    return new Response('not found', { status: 404 })
  }
  return { fetchImpl, calls }
}

export const release = (tag, version, overrides = {}) => ({ tag_name: tag, draft: false, prerelease: false, assets: [{ name: `demo-${version}.zip` }], ...overrides })

// A fetch that serves one release by tag (`/releases/tags/<tag>`) and its downloads (`assets`: { name: bytes }).
export function fakeTaggedRelease({ repository = 'acme/plugins', tag, assets, release: overrides = {} }) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const href = String(url)
    calls.push({ href, authorization: init.headers?.authorization })
    if (href === `https://api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(tag)}`) {
      return Response.json({ tag_name: tag, draft: false, prerelease: false, assets: Object.keys(assets).map((name) => ({ name })), ...overrides })
    }
    if (href.startsWith('https://api.github.com/')) return new Response('{"message":"Not Found"}', { status: 404 })
    const prefix = `https://github.com/${repository}/releases/download/${tag}/`
    const name = href.startsWith(prefix) ? decodeURIComponent(href.slice(prefix.length)) : undefined
    if (name && assets[name]) return new Response(assets[name])
    return new Response('not found', { status: 404 })
  }
  return { fetchImpl, calls }
}
