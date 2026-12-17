import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { INDEX_URL, serializeIndex, validateIndex } from './index.mjs'
import { SubmissionError, buildEntry, checkRequest, insertEntry, isRefusal, scanSummary } from './entry.mjs'

// The issue label the form applies; the workflow runs only for issues that carry it.
export const LABEL = 'market-submission'
// The form's field labels, which are the headings GitHub writes into the issue body.
// They must match .github/ISSUE_TEMPLATE/submit-plugin.yml (a test checks).
export const FIELDS = {
  repository: '插件仓库 / Plugin repository',
  tag: 'Release 标签 / Release tag',
  asset: 'ZIP 文件名（可选） / Asset name (optional)',
  notes: '给维护者的备注 / Notes for the maintainer'
}

const NO_RESPONSE = '_No response_'

// The issue body as { heading: text }: GitHub writes each form field as `### <label>` then its value.
export function formSections(body) {
  const sections = {}
  let current
  for (const line of String(body ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const heading = /^###\s+(.+?)\s*$/.exec(line)
    // A repeated heading joins the first, so its value turns into lines and is refused.
    if (heading) sections[current = heading[1]] ??= []
    else if (current !== undefined) sections[current].push(line)
  }
  return Object.fromEntries(Object.entries(sections).map(([key, lines]) => [key, lines.join('\n').trim()]))
}

// One line, with a pair of backticks someone typed around it dropped. Empty for no answer.
function singleLine(value, field) {
  const text = (value ?? '').trim()
  if (!text || text === NO_RESPONSE) return ''
  if (text.includes('\n')) throw new SubmissionError(`「${FIELDS[field]}」 must be a single line`)
  return text.replace(/^`([^`]*)`$/, '$1').trim()
}

// `owner/repo`, or a github.com address of the repository or anything in it.
export function normalizeRepository(value) {
  const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#\s]+)\/([^/?#\s]+?)(?:\.git)?(?:[/?#][^\s]*)?$/i.exec(value)
  return url ? `${url[1]}/${url[2]}` : value
}

// What the issue asks for: { repository, tag, asset? }. Throws SubmissionError with the problem.
export function parseSubmission(body) {
  const sections = formSections(body)
  for (const field of ['repository', 'tag']) {
    if (!(FIELDS[field] in sections)) throw new SubmissionError(`The issue has no 「${FIELDS[field]}」 field: open it from the submission form`)
  }
  const repository = normalizeRepository(singleLine(sections[FIELDS.repository], 'repository'))
  const tag = singleLine(sections[FIELDS.tag], 'tag')
  const asset = singleLine(sections[FIELDS.asset], 'asset') || undefined
  if (!repository) throw new SubmissionError(`「${FIELDS.repository}」 is empty`)
  if (!tag) throw new SubmissionError(`「${FIELDS.tag}」 is empty`)
  checkRequest({ repository, tag, asset })
  return { repository, tag, asset }
}

// Builds the entry and the index it goes into. Returns { ok: true, ... } or { ok: false, reason }.
export async function prepare({ body, index, fetchImpl, token, today }) {
  try {
    const request = parseSubmission(body)
    const built = await buildEntry({ ...request, fetchImpl, token, today })
    const { index: updated, replaced } = insertEntry(index, built.entry)
    return { ok: true, request, ...built, index: updated, replaced }
  } catch (error) {
    if (!isRefusal(error)) throw error
    return { ok: false, reason: error.message }
  }
}

// Submitted text goes into comments; an @ in it must not notify anyone.
const inert = (text) => String(text).replace(/@/g, '@\u200b')

export function refusalComment(reason) {
  return [
    '没有生成插件市场条目 / No market entry was created:', '',
    ...inert(reason).split('\n').map((line) => `> ${line}`), '',
    '修改这个 issue 后会自动重试 / Edit this issue to try again.'
  ].join('\n')
}

export function pullRequestBody(prepared, issue) {
  const { entry, replaced, notes, markdown } = prepared
  return [
    `Closes #${issue}`, '',
    replaced ? `Replaces ${entry.id} ${replaced.version} with ${entry.version}.` : `First listing of ${entry.id}: a maintainer reviews the findings, the access list and the id before merging.`,
    ...notes.map((note) => `- ${note}`), '',
    '```json', JSON.stringify(entry, null, 2), '```', '',
    markdown
  ].join('\n').slice(0, 60000)
}

// Branches from the checked-out default branch, commits the index and opens (or refreshes) a pull request
// through `run`, which never goes through a shell. Never merges. Returns { url, state }.
export async function publish(prepared, { issue, run, branch, file = INDEX_URL, tmp }) {
  const { entry } = prepared
  const head = `market/submit-${entry.id}-${entry.version}`
  if (!/^[A-Za-z0-9._/-]+$/.test(head) || head.includes('..')) throw new SubmissionError(`${head} is not a usable branch name`)
  const listed = JSON.parse(await run('gh', ['pr', 'list', '--state', 'all', '--head', head, '--json', 'number,state,url']) || '[]')
  const open = listed.find((pr) => pr.state === 'OPEN')
  // A closed pull request is a maintainer's answer; a merged one is already listed.
  const settled = !open && listed[0]
  if (settled) return { url: settled.url, state: settled.state === 'MERGED' ? 'merged' : 'closed' }
  const errors = validateIndex(prepared.index)
  if (errors.length) throw new Error(`Updated index is invalid: ${errors.join('; ')}`)
  await run('git', ['switch', '-C', head])
  await writeFile(file, serializeIndex(prepared.index))
  await run('git', ['add', 'market/plugins.json'])
  await run('git', ['commit', '-m', `chore(market): list ${entry.id} ${entry.version}`, '-m', `Submitted in #${issue}. Scanned ${prepared.report.verdict} with rule set ${entry.scanned.rules}.`])
  // The branch belongs to this workflow: an edited issue replaces what an earlier run pushed.
  await run('git', ['push', '--force', 'origin', head])
  if (open) return { url: open.url, state: 'updated' }
  const bodyFile = path.join(tmp, 'market-submit-pr.md')
  await writeFile(bodyFile, pullRequestBody(prepared, issue))
  const title = prepared.replaced ? `Update ${entry.id} to ${entry.version}` : `List ${entry.id} ${entry.version}`
  const url = (await run('gh', ['pr', 'create', '--base', branch, '--head', head, '--title', title, '--body-file', bodyFile])).trim()
  return { url, state: 'opened' }
}

export function resultComment(prepared, { url, state }) {
  const { entry, report, notes } = prepared
  const what = `${entry.id} ${entry.version}`
  const lead = {
    opened: [`已开 PR，维护者审核后合并 / Opened a pull request for ${what}; a maintainer reviews and merges it: ${url}`],
    updated: [`已按修改后的 issue 更新 PR / Updated the pull request for ${what}: ${url}`],
    closed: [`${what} 的 PR 已被关闭，不再重新打开 / The pull request for ${what} was closed and is not reopened: ${url}`],
    merged: [`${what} 已经合并 / ${what} is already merged: ${url}`]
  }[state]
  return [...lead, '', `Scan: \`${scanSummary(report)}\`, rule set ${report.ruleSet}.`, ...notes.map((note) => `- ${inert(note)}`)].join('\n')
}

const exec = promisify(execFile)
const runCommand = async (command, args) => (await exec(command, args, { maxBuffer: 16 * 1024 * 1024 })).stdout

// The issue from the event that started the job, or, run by hand, the one numbered in ISSUE_NUMBER.
async function readIssue(run) {
  if (process.env.ISSUE_NUMBER) {
    if (!/^[1-9]\d{0,9}$/.test(process.env.ISSUE_NUMBER)) throw new Error('ISSUE_NUMBER must be an issue number')
    const issue = JSON.parse(await run('gh', ['issue', 'view', process.env.ISSUE_NUMBER, '--json', 'number,body,state,labels']))
    return { number: issue.number, body: issue.body, open: issue.state === 'OPEN', labels: issue.labels.map((l) => l.name) }
  }
  const { issue } = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'))
  return { number: issue.number, body: issue.body, open: issue.state === 'open', labels: issue.labels.map((l) => l.name) }
}

async function main() {
  const run = runCommand
  const tmp = process.env.RUNNER_TEMP ?? '/tmp'
  const issue = await readIssue(run)
  if (!issue.open || !issue.labels.includes(LABEL)) return void console.log(`#${issue.number} is closed or not labelled ${LABEL}; nothing to do`)
  const comment = async (text) => {
    const file = path.join(tmp, 'market-submit-comment.md')
    await writeFile(file, text)
    await run('gh', ['issue', 'comment', String(issue.number), '--body-file', file])
  }
  try {
    const index = JSON.parse(await readFile(INDEX_URL, 'utf8'))
    const prepared = await prepare({ body: issue.body, index, token: process.env.GITHUB_TOKEN })
    if (!prepared.ok) {
      console.log(`refused: ${prepared.reason}`)
      return void await comment(refusalComment(prepared.reason))
    }
    const result = await publish(prepared, { issue: issue.number, run, branch: process.env.DEFAULT_BRANCH ?? 'main', tmp })
    console.log(`${result.state}: ${result.url}`)
    await comment(resultComment(prepared, result))
  } catch (error) {
    const runUrl = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    await comment(`处理提交时出错，维护者会查看 / The submission could not be processed; a maintainer will look: ${runUrl}`).catch(() => {})
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
