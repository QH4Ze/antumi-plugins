import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { changedEntries, reviewPullRequest } from './pr-review.mjs'
import { entryFor, fakeGitHub, versionOf } from './market-fixtures.mjs'

const quiet = () => {}
const v1 = versionOf('1.0.0')
const v2 = versionOf('1.1.0', { files: { 'main.mjs': 'const r = await fetch("https://api.acme.dev/v2")\n' } })

async function review(base, head, assets) {
  const dir = await mkdtemp(path.join(tmpdir(), 'market-pr-'))
  await writeFile(`${dir}/base.json`, JSON.stringify({ version: 1, plugins: base, flagged: [] }))
  await writeFile(`${dir}/head.json`, JSON.stringify({ version: 1, plugins: head, flagged: [] }))
  const { fetchImpl } = fakeGitHub({ releases: [], assets })
  return { ...(await reviewPullRequest({ baseFile: `${dir}/base.json`, headFile: `${dir}/head.json`, out: `${dir}/out`, fetchImpl, log: quiet })), dir }
}

test('finds the entries a pull request added or changed', () => {
  const a = entryFor(v1, 'v1.0.0')
  const b = entryFor(v2, 'v1.1.0')
  assert.deepEqual(changedEntries({ plugins: [a] }, { plugins: [a] }), [])
  assert.deepEqual(changedEntries({ plugins: [] }, { plugins: [a] }), [{ entry: a, previous: undefined }])
  assert.deepEqual(changedEntries({ plugins: [a] }, { plugins: [b] }), [{ entry: b, previous: a }])
})

test('a clean update passes and writes both reports', async () => {
  const result = await review([entryFor(v1, 'v1.0.0')], [entryFor(v2, 'v1.1.0')], { 'v1.0.0': v1, 'v1.1.0': v2 })
  assert.equal(result.ok, true)
  assert.match(result.summary, /Clean/)
  assert.deepEqual((await readdir(`${result.dir}/out`)).sort(), ['acme.demo-1.1.0.json', 'acme.demo-1.1.0.md', 'summary.md'])
})

test('a first listing passes the job but asks for a maintainer', async () => {
  const result = await review([], [entryFor(v1, 'v1.0.0')], { 'v1.0.0': v1 })
  assert.equal(result.ok, true)
  assert.match(result.summary, /Maintainer:\*\* First listing/)
})

test('widened access asks for a maintainer', async () => {
  const wide = versionOf('1.1.0', { manifest: { access: { antumi: [{ scope: 'tasks:write' }], network: ['https://api.acme.dev'] } } })
  const result = await review([entryFor(v1, 'v1.0.0')], [entryFor(wide, 'v1.1.0')], { 'v1.0.0': v1, 'v1.1.0': wide })
  assert.equal(result.ok, true)
  assert.match(result.summary, /Access widened/)
})

test('a wrong checksum, a block finding or an index that lies fails', async () => {
  const wrongSha = { ...entryFor(v2, 'v1.1.0'), sha256: 'c'.repeat(64) }
  const a = await review([entryFor(v1, 'v1.0.0')], [wrongSha], { 'v1.0.0': v1, 'v1.1.0': v2 })
  assert.equal(a.ok, false)
  assert.match(a.summary, /Failing:\*\* sha256/)
  const evil = versionOf('1.1.0', { files: { 'main.mjs': 'eval(x)' } })
  const b = await review([entryFor(v1, 'v1.0.0')], [entryFor(evil, 'v1.1.0')], { 'v1.0.0': v1, 'v1.1.0': evil })
  assert.equal(b.ok, false)
  assert.match(b.summary, /block finding/)
  const lie = { ...entryFor(v2, 'v1.1.0'), access: { antumi: [], network: [], files: [], processes: [] } }
  assert.equal((await review([entryFor(v1, 'v1.0.0')], [lie], { 'v1.0.0': v1, 'v1.1.0': v2 })).ok, false)
  const stale = { ...entryFor(v2, 'v1.1.0'), scanned: { at: '2026-12-01', rules: 99 } }
  assert.match((await review([entryFor(v1, 'v1.0.0')], [stale], { 'v1.0.0': v1, 'v1.1.0': v2 })).summary, /rule set/)
  const replaced = await review([entryFor(v1, 'v1.0.0')], [entryFor(v2, 'v1.1.0')], { 'v1.0.0': versionOf('1.0.0', { files: { 'main.mjs': 'x' } }), 'v1.1.0': v2 })
  assert.equal(replaced.ok, false)
  const missing = await review([], [entryFor(v1, 'v1.0.0')], {})
  assert.equal(missing.ok, false)
  assert.match(missing.summary, /download failed/)
})

test('an invalid index fails before anything is downloaded', async () => {
  const result = await review([], [{ ...entryFor(v1, 'v1.0.0'), sha256: 'x' }], {})
  assert.equal(result.ok, false)
  assert.match(result.summary, /Index is invalid/)
  assert.match(await readFile(`${result.dir}/out/summary.md`, 'utf8'), /sha256/)
})
