import { execFile } from 'node:child_process'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { OFFICIAL_REPOSITORY, readIndex } from './index.mjs'
import { reached, renderPoster } from './poster.mjs'

// Few on purpose: each one notifies the author, at most four times in a plugin's life.
export const ANNOUNCED_STEPS = [100, 1000, 10000, 100000]
const REPOSITORY = OFFICIAL_REPOSITORY
const BRANCH = 'market-milestones'
const marker = ({ plugin, n }) => `<!-- milestone ${plugin.id} ${n} -->`

// The highest step each plugin reached and has not been told of. announced is null on the very first
// run, which only records where everyone stands. A count that drops (a deleted release) is never told again.
export function dueMilestones({ index, stats, announced }) {
  const due = []
  const next = { ...announced }
  for (const plugin of index.plugins) {
    if (plugin.repository === OFFICIAL_REPOSITORY) continue
    const n = reached(stats.plugins[plugin.id]?.downloads ?? 0, ANNOUNCED_STEPS)
    if (n <= (announced?.[plugin.id] ?? 0)) continue
    next[plugin.id] = n
    if (announced) due.push({ plugin, n })
  }
  return { due, next }
}

export const posterName = ({ plugin, n }) => `${plugin.id}-${n}.png`

// The name is the plugin author's text: kept from starting Markdown, HTML or a mention of someone else.
const plain = (text) => text.replace(/\s+/g, ' ').replace(/[\\`*_{}[\]()#+!|<>~&@:/.-]/g, (c) => `&#${c.charCodeAt(0)};`)

export function announcement(due) {
  return due.map((item) => `${marker(item)}
### ${plain(item.plugin.name)}：${item.n.toLocaleString('en-US')} 次下载

@${item.plugin.author} 恭喜，谢谢你做了这个插件！海报可以直接保存，拿去分享。

<img src="https://raw.githubusercontent.com/${REPOSITORY}/${BRANCH}/posters/${posterName(item)}" width="420" alt="${item.n} downloads">`).join('\n\n---\n\n')
}

// Posters are pushed first (the comment shows them), the record last. A run that died in between
// finds its own marker in the comments, so nobody is notified twice.
export async function publish({ due, next, at }, { directory, issue, run, render = renderPoster }) {
  const git = (...args) => run('git', ['-C', directory, ...args])
  const push = async (message) => {
    await git('add', '-A')
    if (!(await git('status', '--porcelain')).trim()) return
    await git('commit', '-m', message)
    await git('push', 'origin', `HEAD:${BRANCH}`)
  }
  if (due.length) {
    const comments = await run('gh', ['api', '--paginate', `repos/${REPOSITORY}/issues/${issue}/comments?per_page=100`, '--jq', '.[] | select(.user.login == "github-actions[bot]") | .body'])
    const fresh = due.filter((item) => !comments.includes(marker(item)))
    if (fresh.length) {
      await mkdir(path.join(directory, 'posters'), { recursive: true })
      for (const item of fresh) render({ ...item, at }, path.join(directory, 'posters', posterName(item)))
      await push('chore(market): add milestone posters')
      await run('gh', ['api', `repos/${REPOSITORY}/issues/${issue}/comments`, '-f', `body=${announcement(fresh)}`, '--silent'])
    }
  }
  await writeFile(path.join(directory, 'announced.json'), JSON.stringify(next, null, 2) + '\n')
  await push('chore(market): record announced milestones')
}

const exec = promisify(execFile)
const runCommand = async (command, args) => (await exec(command, args, { maxBuffer: 16 * 1024 * 1024 })).stdout

// node market/milestones.mjs plan|publish <stats.json> <checkout of the milestones branch>
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, statsFile, directory] = process.argv.slice(2)
  if ((mode !== 'plan' && mode !== 'publish') || !directory) throw new Error('Usage: node market/milestones.mjs plan|publish <stats.json> <directory>')
  const stats = JSON.parse(await readFile(statsFile, 'utf8'))
  const announced = await readFile(path.join(directory, 'announced.json'), 'utf8').then(JSON.parse, (error) => { if (error.code === 'ENOENT') return null; throw error })
  const result = dueMilestones({ index: await readIndex(), stats, announced })
  console.log(announced ? `Due: ${result.due.map(posterName).join(', ') || 'none'}` : 'First run: recording where everyone stands')
  if (mode === 'plan') {
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `due=${result.due.length}\n`)
  } else {
    const issue = Number(process.env.MILESTONE_ISSUE)
    if (!Number.isInteger(issue) || issue < 1) throw new Error('MILESTONE_ISSUE must be the issue number')
    await publish({ ...result, at: stats.at }, { directory, issue, run: runCommand })
  }
}
