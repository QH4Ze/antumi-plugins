import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { INDEX_URL, assetStem, serializeIndex, validateIndex } from './index.mjs'
import { PackageError } from './plugin-archive.mjs'
import { RULE_SET, scanPackage } from './scan.mjs'
import { renderMarkdown } from './scan-report.mjs'
import { DownloadError, fetchAsset, releaseAssetUrl, sha256 } from './release-asset.mjs'

const STABLE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

function compareVersions(a, b) {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

// The newest stable release of the entry's plugin: not a draft, not a prerelease, under its tag prefix.
export function newestRelease(entry, releases) {
  const stem = assetStem(entry)
  let best
  for (const release of releases) {
    if (release.draft || release.prerelease || typeof release.tag_name !== 'string') continue
    const version = entry.tagPrefix !== undefined ? (release.tag_name.startsWith(entry.tagPrefix) ? release.tag_name.slice(entry.tagPrefix.length) : '') : release.tag_name.replace(/^v/, '')
    if (!STABLE.test(version)) continue
    const asset = `${stem}-${version}.zip`
    if (!release.assets?.some((a) => a.name === asset)) continue
    if (!best || compareVersions(version, best.version) > 0) best = { tag: release.tag_name, version, asset }
  }
  return best
}

export async function listReleases(entry, { fetchImpl, token, page = 1 }) {
  const response = await fetchImpl(`https://api.github.com/repos/${entry.repository}/releases?per_page=100&page=${page}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'antumi-market', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) }
  })
  if (!response.ok) throw new DownloadError(`Release list for ${entry.repository} failed with status ${response.status}`)
  return response.json()
}

// For each listed plugin with a newer release: scan it against the listed version and decide whether it
// may be listed without a person (`auto`) or needs a pull request.
export async function discover({ index, fetchImpl = fetch, token, today = new Date().toISOString().slice(0, 10), scan = scanPackage, log = console.log }) {
  const auto = []
  const review = []
  const failed = []
  for (const entry of index.plugins) {
    try {
      const release = newestRelease(entry, await listReleases(entry, { fetchImpl, token }))
      if (!release || compareVersions(release.version, entry.version) <= 0) continue
      const bytes = await fetchAsset(releaseAssetUrl({ repository: entry.repository, ...release }), { fetchImpl })
      const listed = await fetchAsset(releaseAssetUrl(entry), { fetchImpl })
      if (sha256(listed) !== entry.sha256) throw new DownloadError(`The listed ${entry.version} no longer matches its recorded sha256`)
      // The scan runs here, not in a pull request's workflow: a pull request opened with the workflow
      // token does not trigger other workflows, so nothing else would scan this version.
      const report = scan(bytes, { previous: listed })
      const next = {
        ...entry,
        tag: release.tag,
        version: release.version,
        asset: release.asset,
        sha256: sha256(bytes),
        ...report.indexEntry,
        scanned: { at: today, rules: RULE_SET }
      }
      const result = { entry, next, report, markdown: renderMarkdown(report) }
      // A release whose manifest says another id or version than its tag is a person's question.
      const consistent = report.package.id === entry.id && report.package.version === release.version
      if (consistent && report.verdict === 'clean' && !report.accessWidened) auto.push(result)
      else review.push(result)
      log(`${entry.id}: ${entry.version} -> ${release.version} (${report.verdict}${report.accessWidened ? ', access widened' : ''})`)
    } catch (error) {
      if (!(error instanceof DownloadError || error instanceof PackageError)) throw error
      failed.push({ entry, error: error.message })
      log(`${entry.id}: skipped, ${error.message}`)
    }
  }
  return { auto, review, failed }
}

const withEntry = (index, next) => ({ ...index, plugins: index.plugins.map((e) => (e.id === next.id ? next : e)) })

// Turns the result into git and gh calls through `run`, which never goes through a shell.
// Pull requests branch from the untouched base, then the automatic updates go in one commit.
export async function publish(result, { index, run, branch, log = console.log, file = INDEX_URL }) {
  const base = (await run('git', ['rev-parse', 'HEAD'])).trim()
  for (const item of result.review) {
    const head = `market/${item.next.id}-${item.next.version}`
    const existing = await run('gh', ['pr', 'list', '--state', 'all', '--head', head, '--json', 'number', '--jq', 'length'])
    // A closed pull request is a maintainer's answer; asking again every day would be noise.
    if (existing.trim() !== '0') { log(`${head}: a pull request already exists`); continue }
    const updated = withEntry(index, item.next)
    const errors = validateIndex(updated)
    if (errors.length) { log(`${head}: ${errors.join('; ')}`); continue }
    await run('git', ['switch', '--detach', base])
    await writeFile(file, serializeIndex(updated))
    await run('git', ['switch', '-c', head])
    await run('git', ['add', 'market/plugins.json'])
    await run('git', ['commit', '-m', `chore(market): list ${item.next.id} ${item.next.version}`])
    await run('git', ['push', 'origin', head])
    await writeFile(`${process.env.RUNNER_TEMP ?? '/tmp'}/market-pr-body.md`, item.markdown.slice(0, 60000))
    await run('gh', ['pr', 'create', '--base', branch, '--head', head, '--title', `Update ${item.next.id} to ${item.next.version}`, '--body-file', `${process.env.RUNNER_TEMP ?? '/tmp'}/market-pr-body.md`])
  }
  await run('git', ['switch', '--detach', base])
  if (!result.auto.length) return
  let updated = index
  for (const item of result.auto) updated = withEntry(updated, item.next)
  const errors = validateIndex(updated)
  if (errors.length) throw new Error(`Updated index is invalid: ${errors.join('; ')}`)
  await writeFile(file, serializeIndex(updated))
  await run('git', ['add', 'market/plugins.json'])
  await run('git', ['commit', '-m', `chore(market): list ${result.auto.map((i) => `${i.next.id} ${i.next.version}`).join(', ')}`, '-m', 'Scanned clean, access unchanged.'])
  await run('git', ['push', 'origin', `HEAD:${branch}`])
}

const exec = promisify(execFile)
const runCommand = async (command, args) => (await exec(command, args, { maxBuffer: 16 * 1024 * 1024 })).stdout

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const index = JSON.parse(await readFile(INDEX_URL, 'utf8'))
  const errors = validateIndex(index)
  if (errors.length) throw new Error(`market/plugins.json is invalid: ${errors.join('; ')}`)
  const result = await discover({ index, token: process.env.GITHUB_TOKEN })
  await publish(result, { index, run: runCommand, branch: process.env.DEFAULT_BRANCH ?? 'main' })
  if (result.failed.length) process.exitCode = 1
}
