import { z } from 'zod'
import { SourceError, type SourceCommentOptions, type SourceCommentPage, type SourceIssue } from '@antumi/plugin-sdk'
import { JiraClient, NO_WRITEBACK, readBytes, type JiraApi, type JiraCredentials, type JiraDeployment, type JiraIssue } from './jira-client.js'
import { JiraServerClient } from './jira-server-client.js'
import type { AdfDocument } from './markdown-adf.js'

// What a site tells anyone about itself; only deploymentType is read.
const ServerInfo = z.object({ deploymentType: z.string() })
const SERVER_INFO_BYTES = 64 * 1024
const DETECT_TIMEOUT_MS = 10_000

// Atlassian's own hosts are Cloud, and are not asked.
function atlassianCloud(site: string): boolean {
  const { hostname } = new URL(site)
  return hostname.endsWith('.atlassian.net') || hostname.endsWith('.jira.com')
}

// Whether the site is a self-hosted Server (or Data Center), from its unauthenticated serverInfo.
// Anything else, a failure included, is taken for Cloud, so a Cloud site goes on as before;
// `definite` says whether the site itself answered, and only then is the answer worth keeping.
export async function detectDeployment(site: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<{ deployment: JiraDeployment; definite: boolean }> {
  if (atlassianCloud(site)) return { deployment: 'cloud', definite: true }
  try {
    const response = await fetchImpl(`${site}/rest/api/2/serverInfo`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(DETECT_TIMEOUT_MS)]),
      redirect: 'error'
    })
    if (!response.ok) {
      await response.body?.cancel()
      return { deployment: 'cloud', definite: false }
    }
    const reply = ServerInfo.safeParse(JSON.parse(Buffer.from(await readBytes(response, SERVER_INFO_BYTES)).toString('utf8')))
    if (!reply.success) return { deployment: 'cloud', definite: false }
    const type = reply.data.deploymentType.toLowerCase()
    return { deployment: type === 'server' || type === 'datacenter' ? 'server' : 'cloud', definite: true }
  } catch {
    signal.throwIfAborted()
    return { deployment: 'cloud', definite: false }
  }
}

// A Jira site whose kind is found out on the first call (connecting is synchronous) and kept: a
// Server gets JiraServerClient, anything else JiraClient. A guess made after a failed probe is
// used for that call only, so a Server that was briefly unreachable is asked again.
export class JiraSiteClient implements JiraApi {
  private known: JiraApi | null = null

  constructor(
    private readonly credentials: JiraCredentials,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private async api(signal: AbortSignal): Promise<JiraApi> {
    if (this.known) return this.known
    const { deployment, definite } = await detectDeployment(this.credentials.site, signal, this.fetchImpl)
    const api = deployment === 'server' ? new JiraServerClient(this.credentials, this.fetchImpl) : new JiraClient(this.credentials, this.fetchImpl)
    if (definite) this.known = api
    return api
  }

  private async writer(signal: AbortSignal): Promise<Required<Pick<JiraApi, 'transitions' | 'transition' | 'addComment'>>> {
    const api = await this.api(signal)
    const { transitions, transition, addComment } = api
    if (!transitions || !transition || !addComment) throw new SourceError('request-failed', NO_WRITEBACK)
    return { transitions: transitions.bind(api), transition: transition.bind(api), addComment: addComment.bind(api) }
  }

  async deployment(signal: AbortSignal): Promise<JiraDeployment> {
    return (await (await this.api(signal)).deployment?.(signal)) ?? 'cloud'
  }

  async myself(signal: AbortSignal): Promise<{ displayName: string }> {
    return (await this.api(signal)).myself(signal)
  }

  async search(jql: string, signal: AbortSignal): Promise<SourceIssue[]> {
    return (await this.api(signal)).search(jql, signal)
  }

  async issue(key: string, signal: AbortSignal): Promise<JiraIssue> {
    return (await this.api(signal)).issue(key, signal)
  }

  async download(attachmentId: string, limit: number, signal: AbortSignal): Promise<Uint8Array> {
    return (await this.api(signal)).download(attachmentId, limit, signal)
  }

  async commentChanges(key: string, signal: AbortSignal, options: SourceCommentOptions): Promise<SourceCommentPage> {
    const api = await this.api(signal)
    if (!api.commentChanges) throw new SourceError('request-failed', 'Comment sync is unavailable')
    return api.commentChanges(key, signal, options)
  }

  async transitions(key: string, signal: AbortSignal) {
    return (await this.writer(signal)).transitions(key, signal)
  }

  async transition(key: string, id: string, signal: AbortSignal) {
    return (await this.writer(signal)).transition(key, id, signal)
  }

  async addComment(key: string, body: AdfDocument, signal: AbortSignal) {
    return (await this.writer(signal)).addComment(key, body, signal)
  }
}
