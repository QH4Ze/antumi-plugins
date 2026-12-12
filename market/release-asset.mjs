import { createHash } from 'node:crypto'
import { MAX_BYTES } from './plugin-archive.mjs'

// Release downloads start at github.com and may only be sent on to GitHub's own object hosts.
const ALLOWED_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'])
const MAX_REDIRECTS = 5

export class DownloadError extends Error {}

// The one URL shape a listed version is fetched from.
export function releaseAssetUrl({ repository, tag, asset }) {
  const url = `https://github.com/${repository}/releases/download/${tag.split('/').map(encodeURIComponent).join('/')}/${encodeURIComponent(asset)}`
  if (!/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+\/releases\/download\/[^?#]+$/.test(url)) throw new DownloadError('Not a release asset URL')
  return url
}

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

// Downloads at most 32 MiB, following redirects by hand so none can leave GitHub. No credentials are sent.
export async function fetchAsset(url, { fetchImpl = fetch, maxBytes = MAX_BYTES } = {}) {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = new URL(current)
    if (target.protocol !== 'https:' || !ALLOWED_HOSTS.has(target.hostname) || target.username || target.password) throw new DownloadError(`Refusing to fetch ${target.origin}`)
    if (hop === 0 && target.hostname !== 'github.com') throw new DownloadError('A release download starts at github.com')
    const response = await fetchImpl(target, { redirect: 'manual', headers: { 'user-agent': 'antumi-market' }, signal: AbortSignal.timeout(60_000) })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) throw new DownloadError('Redirect without a location')
      current = new URL(location, target).href
      continue
    }
    if (!response.ok) throw new DownloadError(`Download failed with status ${response.status}`)
    if (Number(response.headers.get('content-length') ?? 0) > maxBytes) throw new DownloadError('Asset is larger than 32 MiB')
    const chunks = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > maxBytes) throw new DownloadError('Asset is larger than 32 MiB')
      chunks.push(chunk)
    }
    const bytes = new Uint8Array(size)
    let at = 0
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length }
    return bytes
  }
  throw new DownloadError('Too many redirects')
}
