import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { announcement, dueMilestones, publish } from './milestones.mjs'
import { POSTER_STEPS, posterHtml, reached } from './poster.mjs'

const plugin = (id, extra = {}) => ({ id, name: 'Demo', author: 'acme', repository: 'acme/plugins', ...extra })
const statsOf = (counts) => ({ plugins: Object.fromEntries(Object.entries(counts).map(([id, downloads]) => [id, { downloads }])) })
const index = { plugins: [plugin('acme.a'), plugin('acme.b'), plugin('acme.c'), plugin('antumi.github', { repository: 'flyhero/antumi-plugins' })] }

test('tells of the highest new step only, never the official plugins', () => {
  const { due, next } = dueMilestones({ index, stats: statsOf({ 'acme.a': 1200, 'acme.b': 99, 'acme.c': 150, 'antumi.github': 20000 }), announced: { 'acme.c': 100 } })
  assert.deepEqual(due.map((item) => [item.plugin.id, item.n]), [['acme.a', 1000]])
  assert.deepEqual(next, { 'acme.c': 100, 'acme.a': 1000 })
})

test('the first run records and tells nobody; a drop is not told again', () => {
  const first = dueMilestones({ index, stats: statsOf({ 'acme.a': 1200 }), announced: null })
  assert.deepEqual(first, { due: [], next: { 'acme.a': 1000 } })
  assert.deepEqual(dueMilestones({ index, stats: statsOf({ 'acme.a': 150 }), announced: first.next }), { due: [], next: { 'acme.a': 1000 } })
})

test('a plugin name cannot mention anyone or add markup to the comment', () => {
  const text = announcement([{ plugin: plugin('acme.a', { name: '@everyone <img src=x> [x](https://evil.dev)\n# hi' }), n: 100 }])
  assert.ok(!/@everyone|<img src=x|\]\(|https:\/\/evil|\n# hi/.test(text))
  assert.match(text, /@acme 恭喜/)
  assert.match(text, /posters\/acme\.a-100\.png/)
})

test('a plugin\'s text cannot break out of the poster page', () => {
  const html = posterHtml({ plugin: plugin('acme.a', { name: '</h1><script>alert(1)</script>', icon: { data: 'data:image/png;base64,</script>' } }), n: 100, at: '2026-12-23T00:00:00Z' })
  assert.equal(html.match(/<script>/g).length, 1)
  assert.equal(html.match(/<\/script>/g).length, 1)
  assert.equal(reached(62, POSTER_STEPS), 50)
  assert.equal(reached(4, POSTER_STEPS), 0)
})

async function publishWith(comments) {
  const directory = await mkdtemp(path.join(tmpdir(), 'milestones-'))
  const calls = []
  const rendered = []
  const run = async (command, args) => {
    calls.push([command, ...args].filter((arg) => arg !== '-C' && arg !== directory).join(' '))
    if (args.includes('--paginate')) return comments
    return args.includes('--porcelain') ? ' M x\n' : ''
  }
  const due = [{ plugin: plugin('acme.a'), n: 100 }, { plugin: plugin('acme.b'), n: 1000 }]
  await publish({ due, next: { 'acme.a': 100, 'acme.b': 1000 }, at: '2026-12-23' }, { directory, issue: 7, run, render: (item, out) => rendered.push(path.basename(out)) })
  return { calls, rendered, state: JSON.parse(await readFile(path.join(directory, 'announced.json'), 'utf8')) }
}

test('posts one comment for the day, after the posters and before the record', async () => {
  const { calls, rendered, state } = await publishWith('')
  assert.deepEqual(rendered, ['acme.a-100.png', 'acme.b-1000.png'])
  const steps = calls.filter((call) => call.startsWith('git push') || call.includes('body=')).map((call) => call.split(' ')[0])
  assert.deepEqual(steps, ['git', 'gh', 'git'])
  assert.deepEqual(state, { 'acme.a': 100, 'acme.b': 1000 })
})

test('a rerun after a failed record notifies nobody again', async () => {
  const one = await publishWith('<!-- milestone acme.a 100 -->')
  assert.deepEqual(one.rendered, ['acme.b-1000.png'])
  const both = await publishWith('<!-- milestone acme.a 100 -->\n<!-- milestone acme.b 1000 -->')
  assert.ok(!both.calls.some((call) => call.includes('body=')))
  assert.deepEqual(both.state, { 'acme.a': 100, 'acme.b': 1000 })
})
