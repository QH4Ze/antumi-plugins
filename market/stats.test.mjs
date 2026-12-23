import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectStats, entryStats, previousStats } from './stats.mjs'

const entry = (extra = {}) => ({ id: 'acme.demo', repository: 'acme/plugins', tag: 'v1.1.0', version: '1.1.0', asset: 'demo-1.1.0.zip', ...extra })
const release = (tag, name, count, extra = {}) => ({ tag_name: tag, draft: false, published_at: `2026-12-0${count % 9 + 1}T00:00:00Z`, assets: [{ name, download_count: count }], ...extra })
const quiet = () => {}

test('adds up every version of the plugin\'s own ZIP and dates the listed one', () => {
  const releases = [
    release('v1.2.0', 'demo-1.2.0.zip', 4),
    release('v1.1.0', 'demo-1.1.0.zip', 20, { published_at: '2026-12-20T08:00:00Z' }),
    release('v1.0.0-beta.1', 'demo-1.0.0-beta.1.zip', 3, { prerelease: true }),
    release('v9.0.0', 'demo-9.0.0.zip', 500, { draft: true }),
    release('pro-v1.0.0', 'demo-pro-1.0.0.zip', 700),
    release('v0.9.0', 'demo-0.9.0.tar.gz', 900)
  ]
  assert.deepEqual(entryStats(entry(), releases), { downloads: 27, releasedAt: '2026-12-20T08:00:00Z' })
  assert.deepEqual(entryStats(entry(), []), { downloads: 0 })
})

test('reads each repository once, through every page', async () => {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    const page = Number(new URL(url).searchParams.get('page'))
    return Response.json(page === 1 ? Array.from({ length: 100 }, (_, i) => release(`other-v1.0.${i}`, `other-1.0.${i}.zip`, 1)) : [release('v1.1.0', 'demo-1.1.0.zip', 7)])
  }
  const index = { plugins: [entry(), entry({ id: 'acme.other', tag: 'other-v1.0.0', version: '1.0.0', asset: 'other-1.0.0.zip' })] }
  const stats = await collectStats({ index, fetchImpl, now: new Date('2026-12-23T00:00:00Z'), log: quiet })
  assert.equal(calls.length, 2)
  assert.equal(stats.at, '2026-12-23T00:00:00.000Z')
  assert.equal(stats.plugins['acme.demo'].downloads, 7)
  assert.equal(stats.plugins['acme.other'].downloads, 100)
})

test('a repository that cannot be read keeps its previous numbers, and others still update', async () => {
  const fetchImpl = async (url) => String(url).includes('/gone/') ? new Response('', { status: 404 }) : Response.json([release('v1.1.0', 'demo-1.1.0.zip', 7)])
  const index = { plugins: [entry(), entry({ id: 'gone.known', repository: 'gone/known' }), entry({ id: 'gone.new', repository: 'gone/new' })] }
  const { plugins } = await collectStats({ index, previous: { 'gone.known': { downloads: 42 } }, fetchImpl, log: quiet })
  assert.deepEqual(Object.keys(plugins), ['acme.demo', 'gone.known'])
  assert.deepEqual(plugins['gone.known'], { downloads: 42 })
})

test('starts empty only when nothing was published', async () => {
  assert.deepEqual(await previousStats(async () => new Response('', { status: 404 })), {})
  await assert.rejects(previousStats(async () => new Response('', { status: 500 })), /500/)
})
