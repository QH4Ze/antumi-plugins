import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { listReleases } from './discover.mjs'
import { INDEX_URL, VERSION, assetStem, validateIndex } from './index.mjs'
import { DownloadError } from './release-asset.mjs'

// Published on a branch of its own, so the daily numbers never touch the scanned index or main's history.
export const STATS_URL = 'https://raw.githubusercontent.com/flyhero/antumi-plugins/market-stats/stats.json'
const PER_PAGE = 100
const MAX_PAGES = 20

async function allReleases(entry, options) {
  const releases = []
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = await listReleases(entry, { ...options, page })
    releases.push(...batch)
    if (batch.length < PER_PAGE) break
  }
  return releases
}

// downloads: every published version's ZIP together, as GitHub counts them (updates, reinstalls and
// the market's own scans included). releasedAt: when the listed version was published.
export function entryStats(entry, releases) {
  const prefix = `${assetStem(entry)}-`
  let downloads = 0
  let releasedAt
  for (const release of releases) {
    if (release.draft) continue
    for (const asset of release.assets ?? []) {
      if (!asset.name.startsWith(prefix) || !asset.name.endsWith('.zip') || !VERSION.test(asset.name.slice(prefix.length, -4))) continue
      downloads += asset.download_count ?? 0
      if (release.tag_name === entry.tag && asset.name === entry.asset) releasedAt = release.published_at
    }
  }
  return { downloads, ...(releasedAt ? { releasedAt } : {}) }
}

// A repository that cannot be read keeps the numbers it had, so a passing failure never blanks a plugin.
export async function collectStats({ index, previous = {}, fetchImpl = fetch, token, now = new Date(), log = console.log }) {
  const repositories = new Map()
  const plugins = {}
  for (const entry of index.plugins) {
    try {
      if (!repositories.has(entry.repository)) repositories.set(entry.repository, allReleases(entry, { fetchImpl, token }))
      plugins[entry.id] = entryStats(entry, await repositories.get(entry.repository))
    } catch (error) {
      if (!(error instanceof DownloadError || error instanceof TypeError)) throw error
      if (previous[entry.id]) plugins[entry.id] = previous[entry.id]
      log(`${entry.id}: kept the previous numbers, ${error.message}`)
    }
  }
  return { version: 1, at: now.toISOString(), plugins }
}

// Nothing published yet (404) is an empty start; any other failure stops the run rather than lose numbers.
export async function previousStats(fetchImpl = fetch) {
  const response = await fetchImpl(STATS_URL, { headers: { 'user-agent': 'antumi-market' } })
  if (response.status === 404) return {}
  if (!response.ok) throw new Error(`The published stats could not be read: status ${response.status}`)
  return (await response.json()).plugins ?? {}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2]
  if (!file) throw new Error('Usage: node market/stats.mjs <output.json>')
  const index = JSON.parse(await readFile(INDEX_URL, 'utf8'))
  const errors = validateIndex(index)
  if (errors.length) throw new Error(`market/plugins.json is invalid: ${errors.join('; ')}`)
  const stats = await collectStats({ index, previous: await previousStats(), token: process.env.GITHUB_TOKEN })
  await writeFile(file, JSON.stringify(stats, null, 2) + '\n')
  for (const [id, item] of Object.entries(stats.plugins)) console.log(`${id}: ${item.downloads} downloads, released ${item.releasedAt ?? 'unknown'}`)
}
