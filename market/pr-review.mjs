import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { validateIndex } from './index.mjs'
import { RULE_SET, scanPackage } from './scan.mjs'
import { renderMarkdown } from './scan-report.mjs'
import { DownloadError, fetchAsset, releaseAssetUrl, sha256 } from './release-asset.mjs'

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// Entries a pull request adds or changes, each with the entry it replaces.
export function changedEntries(base, head) {
  const before = new Map(base.plugins.map((entry) => [entry.id, entry]))
  return head.plugins.filter((entry) => !same(before.get(entry.id), entry)).map((entry) => ({ entry, previous: before.get(entry.id) }))
}

// Checks one entry against what its release really holds. Returns { problems, report, markdown? }.
export async function reviewEntry({ entry, previous }, { fetchImpl, scan = scanPackage }) {
  const problems = []
  const bytes = await fetchAsset(releaseAssetUrl(entry), { fetchImpl })
  if (sha256(bytes) !== entry.sha256) problems.push(`sha256 of ${entry.asset} is ${sha256(bytes)}, the entry says ${entry.sha256}`)
  if (entry.scanned.rules !== RULE_SET) problems.push(`scanned.rules is ${entry.scanned.rules}, the current rule set is ${RULE_SET}`)
  let older
  if (previous) {
    older = await fetchAsset(releaseAssetUrl(previous), { fetchImpl })
    if (sha256(older) !== previous.sha256) problems.push(`The listed ${previous.version} no longer matches its recorded sha256: its release asset was replaced`)
  }
  const report = scan(bytes, { previous: older, indexEntry: entry })
  if (report.verdict === 'blocked') problems.push(`${report.summary.block} block finding(s)`)
  if (!previous) problems.push('First listing: a maintainer must review the findings and the access list before merging')
  else if (report.accessWidened) problems.push('Access widened: a maintainer must review it before merging')
  return { problems, report, firstListing: !previous }
}

// Only a block finding or a mismatch fails the job; the maintainer notes are for the reader.
const failing = (problem) => !/^(First listing|Access widened)/.test(problem)

export async function reviewPullRequest({ baseFile, headFile, out, fetchImpl, scan, log = console.log }) {
  const base = JSON.parse(await readFile(baseFile, 'utf8'))
  const head = JSON.parse(await readFile(headFile, 'utf8'))
  await mkdir(out, { recursive: true })
  const invalid = validateIndex(head)
  if (invalid.length) {
    const summary = `## Index is invalid\n\n${invalid.map((e) => `- ${e}`).join('\n')}\n`
    log(summary)
    await writeFile(path.join(out, 'summary.md'), summary)
    return { ok: false, summary }
  }
  const parts = []
  let ok = true
  for (const change of changedEntries(base, head)) {
    const id = change.entry.id
    let result
    try {
      result = await reviewEntry(change, { fetchImpl, scan })
    } catch (error) {
      ok = false
      const kind = error instanceof DownloadError ? 'download failed' : 'package invalid'
      parts.push(`## ${id} ${change.entry.version}\n\n**Failed (${kind}):** ${error.message}\n`)
      continue
    }
    const markdown = renderMarkdown(result.report)
    const bad = result.problems.filter(failing)
    if (bad.length) ok = false
    await writeFile(path.join(out, `${id}-${change.entry.version}.json`), JSON.stringify(result.report, null, 2) + '\n')
    await writeFile(path.join(out, `${id}-${change.entry.version}.md`), markdown)
    parts.push(`${result.problems.map((p) => `> ${failing(p) ? '**Failing:** ' : '**Maintainer:** '}${p}`).join('\n')}\n\n${markdown}`)
  }
  if (!parts.length) parts.push('No listed plugin changed in this pull request.')
  const summary = parts.join('\n\n---\n\n')
  await writeFile(path.join(out, 'summary.md'), summary)
  return { ok, summary }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [baseFile, headFile, out] = process.argv.slice(2)
  const { ok } = await reviewPullRequest({ baseFile, headFile, out })
  process.exitCode = ok ? 0 : 1
}
