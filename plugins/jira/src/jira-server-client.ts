import { z } from 'zod'
import { commentPage, commentState, SourceComment, SourceError, type SourceCommentOptions, type SourceCommentPage, type SourceIssue } from '@antumi/plugin-sdk'
import {
  COMMENT_LIMIT, CommentPage, commentsSince, failure, ISSUE_FIELDS, IssueRow, JIRA_KEY_PATTERN, PAGE_SIZE, parse, readBytes, readJson, SEARCH_LIMIT,
  structuredComment, summarize, SUMMARY_FIELDS, time, TIMEOUT_MS, type JiraApi, type JiraAttachment, type JiraCredentials, type JiraIssue, type RawComment
} from './jira-client.js'
import { attachmentDescriber } from './jira-snapshot.js'
import { wikiToMarkdown } from './jira-wiki.js'

const SearchPage = z.object({
  issues: z.array(IssueRow),
  startAt: z.number().catch(0),
  total: z.number().nullish().catch(undefined)
})
// `content` is where the file's bytes are; it is followed only to the configured site.
const Attachments = z
  .array(
    z.object({
      id: z.union([z.string(), z.number()]).transform(String),
      filename: z.string(),
      mimeType: z.string().catch(''),
      size: z.number().catch(0),
      content: z.string().nullish().catch(undefined)
    })
  )
  .nullish()
const IssueDetail = IssueRow.extend({ fields: IssueRow.shape.fields.extend({ description: z.unknown(), attachment: Attachments }) })
const AttachmentFields = z.object({ fields: z.object({ attachment: Attachments }) })
const AttachmentMeta = z.object({ content: z.string() })

// A wiki embed: !name.png! or !name.png|thumbnail!; an attachment link: [^name.pdf].
const EMBED = /![^!\s|][^!\n]*!|\[\^[^\]\n]+\]/

// Jira Server or Data Center (8.x and later) through the v2 REST API, signed in with a username and
// password over HTTP Basic: a Server before 8.14 has no personal access tokens. Read only for now:
// it leaves the writeback methods out, which the provider reports as not supported.
export class JiraServerClient implements JiraApi {
  // Each attachment's download address, as the last reply that listed it gave it.
  private readonly contents = new Map<string, string>()

  constructor(
    private readonly credentials: JiraCredentials,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  async deployment(): Promise<'server'> {
    return 'server'
  }

  async myself(signal: AbortSignal): Promise<{ displayName: string }> {
    return parse(z.object({ displayName: z.string() }), await this.get('/rest/api/2/myself', signal))
  }

  async search(jql: string, signal: AbortSignal): Promise<SourceIssue[]> {
    const issues: SourceIssue[] = []
    for (let startAt = 0; issues.length < SEARCH_LIMIT; ) {
      const query = new URLSearchParams({ jql, fields: SUMMARY_FIELDS, startAt: String(startAt), maxResults: String(PAGE_SIZE) })
      const page = parse(SearchPage, await this.get(`/rest/api/2/search?${query}`, signal))
      issues.push(...page.issues.flatMap((row) => summarize(this.credentials.site, row) ?? []))
      // A server may cap maxResults below what was asked: the next page starts after what came.
      startAt = page.startAt + page.issues.length
      if (page.issues.length === 0 || (page.total != null && startAt >= page.total)) break
    }
    return issues.slice(0, SEARCH_LIMIT)
  }

  async issue(key: string, signal: AbortSignal): Promise<JiraIssue> {
    if (!JIRA_KEY_PATTERN.test(key)) throw new SourceError('not-found', `${key} 不是 Jira 事项编号`)
    const path = `/rest/api/2/issue/${encodeURIComponent(key)}`
    const row = parse(IssueDetail, await this.get(`${path}?${new URLSearchParams({ fields: ISSUE_FIELDS })}`, signal))
    const summary = summarize(this.credentials.site, row)
    if (!summary) {
      throw new SourceError('request-failed', 'Jira answered with a malformed issue key')
    }
    const attachments = this.remember(row.fields.attachment)
    const page = await this.latestComments(path, signal)
    const structured = page.comments.map((comment) => SourceComment.safeParse(structuredComment(this.credentials.site, comment, key, attachments, wikiToMarkdown)))
    let state = structured.every((value) => value.success) ? commentState(structured.flatMap((value) => (value.data ? [value.data] : []))) : undefined
    if (state && page.comments.length === COMMENT_LIMIT && page.comments.every((comment) => time(comment.created) === state?.checkpoint.createdAt)) {
      const complete = await this.commentChanges(key, signal, { checkpoint: { createdAt: state.checkpoint.createdAt, ids: [] }, continuation: null })
      state = { ...state, checkpoint: complete.checkpoint }
    }
    // Wiki markup turned into Markdown here, where the attachments it names are known.
    const describeMedia = attachmentDescriber(attachments)
    return {
      ...summary,
      ...(state ? { commentState: state } : {}),
      description: wikiToMarkdown(row.fields.description, { describeMedia }),
      comments: page.comments.map((comment) => ({ author: comment.author?.displayName ?? '', created: time(comment.created), body: wikiToMarkdown(comment.body, { describeMedia }) })).reverse(),
      commentTotal: page.total ?? page.comments.length,
      attachments
    }
  }

  // The newest comments, newest first. Should the server ignore orderBy and answer oldest first,
  // the page at the end is asked for instead.
  private async latestComments(path: string, signal: AbortSignal): Promise<{ comments: RawComment[]; total: number | null | undefined }> {
    const ask = async (startAt: number) => {
      const query = new URLSearchParams({ orderBy: '-created', startAt: String(startAt), maxResults: String(COMMENT_LIMIT) })
      return parse(CommentPage, await this.get(`${path}/comment?${query}`, signal))
    }
    const newest = (comments: readonly RawComment[]) => [...comments].sort((a, b) => (time(b.created) ?? 0) - (time(a.created) ?? 0))
    const first = await ask(0)
    const oldestFirst = (time(first.comments[0]?.created) ?? 0) < (time(first.comments.at(-1)?.created) ?? 0)
    if (oldestFirst && first.total != null && first.total > first.comments.length) {
      const last = await ask(Math.max(0, first.total - COMMENT_LIMIT))
      return { comments: newest(last.comments), total: first.total }
    }
    return { comments: newest(first.comments), total: first.total }
  }

  async commentChanges(key: string, signal: AbortSignal, options: SourceCommentOptions): Promise<SourceCommentPage> {
    if (!JIRA_KEY_PATTERN.test(key)) throw new SourceError('not-found', 'Invalid Jira issue key')
    const raw = await commentsSince((query) => this.get(`/rest/api/2/issue/${encodeURIComponent(key)}/comment?${query}`, signal), options.checkpoint.createdAt)
    // The issue's attachments, asked for only when a comment embeds or links a file.
    const attachments = raw.some((comment) => typeof comment.body === 'string' && EMBED.test(comment.body))
      ? this.remember(parse(AttachmentFields, await this.get(`/rest/api/2/issue/${encodeURIComponent(key)}?${new URLSearchParams({ fields: 'attachment' })}`, signal)).fields.attachment)
      : []
    const comments = raw.map((comment) => SourceComment.parse(structuredComment(this.credentials.site, comment, key, attachments, wikiToMarkdown)))
    return commentPage(comments, options)
  }

  // From the address Jira lists for the file, and only when that is on the configured site: the
  // password must never go to another host, and no redirect is followed.
  async download(attachmentId: string, limit: number, signal: AbortSignal): Promise<Uint8Array> {
    if (!/^\d+$/.test(attachmentId)) {
      throw new SourceError('request-failed', `not an attachment id: ${attachmentId}`)
    }
    const listed = this.contents.get(attachmentId) ?? parse(AttachmentMeta, await this.get(`/rest/api/2/attachment/${attachmentId}`, signal)).content
    let url: URL
    try {
      url = new URL(listed, this.credentials.site)
    } catch {
      throw new SourceError('request-failed', `attachment ${attachmentId} has no usable address`)
    }
    if (url.origin !== this.credentials.site) {
      throw new SourceError('request-failed', `attachment ${attachmentId} is served from ${url.origin}, not the configured site ${this.credentials.site}; set the site to the address Jira uses for itself (its Base URL)`)
    }
    return readBytes(await this.send(url.href, signal, '*/*'), limit)
  }

  private remember(listed: z.infer<typeof Attachments>): JiraAttachment[] {
    return (listed ?? []).map(({ content, ...file }) => {
      if (content) this.contents.set(file.id, content)
      return file
    })
  }

  private async get(pathAndQuery: string, signal: AbortSignal): Promise<unknown> {
    const response = await this.send(`${this.credentials.site}${pathAndQuery}`, signal, 'application/json')
    return readJson(response)
  }

  private async send(url: string, signal: AbortSignal, accept: string): Promise<Response> {
    const { email: username, token: password } = this.credentials
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        headers: { Accept: accept, Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` },
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        redirect: 'error'
      })
    } catch (error) {
      throw new SourceError('request-failed', error instanceof Error ? error.message : String(error))
    }
    // After a few wrong passwords a Server asks for a CAPTCHA, which only its web page can answer.
    if (response.status === 403 && response.headers.get('x-authentication-denied-reason')) {
      await response.body?.cancel()
      throw new SourceError('forbidden', 'Jira 要求先在网页上登录一次（输错几次密码后需要填验证码），之后再回到 Antumi 登录。')
    }
    if (!response.ok) {
      throw await failure(response)
    }
    return response
  }
}
