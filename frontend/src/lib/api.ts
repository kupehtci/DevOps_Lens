// Cliente HTTP y tipos compartidos con el backend (/api, cookie de sesión HttpOnly).

export class ApiError extends Error {
  status: number
  errors?: Record<string, string[]>
  constructor(status: number, message: string, errors?: Record<string, string[]>) {
    super(message)
    this.status = status
    this.errors = errors
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'include',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  if (res.status === 204) return undefined as T
  const text = await res.text()
  const data = text ? JSON.parse(text) : undefined
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/')) window.dispatchEvent(new Event('adolens:unauthorized'))
    const errors = data?.errors as Record<string, string[]> | undefined
    const msg =
      (errors && Object.values(errors).flat().join(' ')) ||
      data?.detail ||
      data?.title ||
      (res.status === 429 ? 'Demasiados intentos, espera un minuto.' : `Error ${res.status}`)
    throw new ApiError(res.status, msg, errors)
  }
  return data as T
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body?: unknown) => request<T>('POST', url, body ?? {}),
  put: <T>(url: string, body?: unknown) => request<T>('PUT', url, body ?? {}),
  del: <T>(url: string) => request<T>('DELETE', url),
}

export const withOrg = (url: string, orgId: string | null, extra: Record<string, string | number> = {}) => {
  const p = new URLSearchParams()
  if (orgId) p.set('orgId', orgId)
  Object.entries(extra).forEach(([k, v]) => p.set(k, String(v)))
  const qs = p.toString()
  return qs ? `${url}?${qs}` : url
}

// ---------- Tipos ----------
export interface User { id: string; email: string; displayName: string }

export interface Organization {
  id: string; name: string; displayName?: string | null; patHint: string; patExpiresAt?: string | null
  color?: string | null; createdAt: string; lastValidatedAt?: string | null; isValid: boolean; lastError?: string | null
}

export interface OrgRef { id: string; name: string; label: string; color?: string | null }
export interface OrgError { org: OrgRef; message: string }
export interface Aggregated<T> { items: T[]; errors: OrgError[] }

export interface Project {
  org: OrgRef; id: string; name: string; description?: string; state?: string; visibility?: string
  lastUpdateTime?: string; url: string
}

export interface Repository {
  id: string; name: string; defaultBranch?: string; size: number; isDisabled: boolean; isFork: boolean
  webUrl?: string; remoteUrl?: string; sshUrl?: string
}

export interface PipelineRunSummary {
  id: number; buildNumber?: string; status: string; result?: string | null; startTime?: string; finishTime?: string
  branch?: string; requestedFor?: string; url?: string
}
export interface BuildPipeline {
  id: number; name: string; folder?: string | null; kind: 'yaml' | 'classic'; yamlPath?: string | null; repository?: string | null
  queueStatus?: string; latestRun?: PipelineRunSummary | null; webUrl?: string
}
export interface ReleaseEnvStatus {
  environmentId: number; name: string; status: string; releaseId?: number | null; releaseName?: string | null; when?: string | null; url?: string | null
}
export interface ReleasePipeline {
  id: number; name: string; folder?: string | null; webUrl?: string; lastReleaseId?: number | null; lastReleaseName?: string | null
  lastReleaseOn?: string | null; environments: ReleaseEnvStatus[]; artifacts?: ReleaseArtifact[] | null
}
/** Origen de un artefacto. Para type=Build, sourceDefinitionId es la pipeline que lo compila. */
export interface ReleaseArtifact {
  alias: string; type: string; isPrimary: boolean; sourceDefinitionId?: number | null; sourceName?: string | null
  sourceProjectId?: string | null; sourceProjectName?: string | null; branch?: string | null
}
export interface ProjectPipelines { builds: BuildPipeline[]; releases: ReleasePipeline[]; buildError?: string | null; releaseError?: string | null }

export interface Tech {
  name: string; version?: string | null; role: 'principal' | 'secundaria' | 'infra'; evidence: string
  category: 'lang' | 'framework' | 'script' | 'infra'
}
export interface RepoTopology {
  org: OrgRef; projectId?: string; projectName: string; repoId: string; repoName: string; branch?: string; webUrl?: string
  size: number; fileCount: number; techs: Tech[]; error?: string | null; empty: boolean
}

export interface ServiceConnection {
  id: string; name: string; type: string; url?: string; description?: string; authScheme?: string; isReady: boolean
  isShared: boolean; owner?: string; createdBy?: string; target?: string; sharedWith: string[]; webUrl?: string
}
export interface ProjectConnections {
  org: OrgRef; projectId: string; projectName: string; projectUrl?: string; connections: ServiceConnection[]; error?: string | null
}

export interface FileMatch {
  org: OrgRef; projectId?: string; projectName: string; repoId: string; repoName: string; branch?: string; path: string
  webUrl?: string; content?: string | null; contentTruncated: boolean; contentError?: string | null
}
export interface FileSearch {
  items: FileMatch[]; errors: OrgError[]; reposScanned: number; reposSkipped: number; repoErrors: string[]
  truncated: boolean; contentSkipped: boolean
}

export interface JobRequest {
  requestId: number; planType?: string; definitionName?: string; ownerName?: string; url?: string
  agentName?: string; queueTime?: string; assignTime?: string; finishTime?: string; result?: string
  state: 'running' | 'queued' | 'completed'; projectId?: string; buildId?: number
}
export interface Agent {
  id: number; name: string; status: string; enabled: boolean; version?: string; osDescription?: string
  currentJob?: JobRequest | null; lastJobFinished?: string; lastJobResult?: string
}
export interface AgentPool { org: OrgRef; id: number; name: string; isHosted: boolean; agents: Agent[]; jobs: JobRequest[] }

export interface Run {
  org: OrgRef; projectId?: string; projectName: string; id: number; buildNumber: string; definitionId: number; definitionName: string
  status: string; result?: string | null; queueTime?: string; startTime?: string; finishTime?: string
  sourceBranch?: string; requestedFor?: string; reason?: string; url: string
  /** yaml = pipeline YAML, classic = build clásica (diseñador), release = despliegue de Release clásica a un entorno */
  kind: RunKind; releaseId?: number; environmentId?: number; environmentName?: string
}
export type RunKind = 'yaml' | 'classic' | 'release'

export interface Issue { type: string; message: string }
export interface TimelineNode {
  id: string; type: 'Stage' | 'Job' | 'Task' | string; name: string; state: 'pending' | 'inProgress' | 'completed' | string
  result?: string | null; startTime?: string; finishTime?: string; logId?: number | null; errorCount: number
  warningCount: number; workerName?: string; issues: Issue[]; children: TimelineNode[]
  /** Releases: clave para pedir el log de la tarea */
  logKey?: string | null
}
export interface LogTail { logId: number; totalLines: number; startLine: number; lines: string[] }
export interface StepFocus { path: string; step: TimelineNode; log?: LogTail | null; logNote?: string | null }
export interface RunDetails {
  run: Run; stages: TimelineNode[]; totalSteps: number; completedSteps: number
  current: StepFocus[]; failures: StepFocus[]; buildIssues: Issue[]
}

export interface PipelineStat {
  org: OrgRef; projectId?: string; projectName: string; definitionId: number; definitionName: string; runs: number
  failed: number; failureRate: number; avgDurationMinutes: number; avgQueueMinutes: number; lastResult?: string
  lastRun?: string; lastUrl?: string; lastRequestedFor?: string; lastBuildId?: number
  kind: RunKind; lastReleaseId?: number; lastEnvironmentId?: number
}
export interface ProjectStat {
  org: OrgRef; projectId?: string; projectName: string; total: number; succeeded: number; failed: number; successRate: number
}
export interface DayStat {
  date: string; succeeded: number; failed: number; other: number; avgDurationMinutes: number; avgQueueMinutes: number
}
export interface Analytics {
  days: number; total: number; succeeded: number; failed: number; partiallySucceeded: number; canceled: number
  successRate: number; avgDurationMinutes: number; avgQueueMinutes: number
  byOrg: { org: OrgRef; total: number; succeeded: number; failed: number; successRate: number }[]
  byDay: DayStat[]
  /** [díaSemana lunes=0][hora 0-23] */
  hourHeatmap: number[][]; hourHeatmapFailed: number[][]
  topFailing: PipelineStat[]; currentlyBroken: PipelineStat[]; mostActive: PipelineStat[]; slowest: PipelineStat[]
  byProject: ProjectStat[]; recentFailures: Run[]; errors: OrgError[]
}

export interface ProjectAdmin { displayName: string; email?: string; principalName?: string; kind: 'user' | 'group'; viaGroup?: string }

/** Zona horaria del navegador, para que el backend agrupe por días/horas locales. */
export const browserTz = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return 'UTC' }
}

export interface DevOpsUser {
  org: OrgRef; id: string; displayName: string; email?: string; principalName?: string; origin?: string
  accessLevel?: string; licenseStatus?: string; lastAccessedDate?: string; dateCreated?: string; descriptor?: string
}
export interface Group {
  descriptor: string; displayName: string; principalName?: string; description?: string; direct: boolean; viaGroup?: string
}
export interface ProjectAccess {
  projectId?: string; projectName: string; entitlementGroup?: string; assignmentSource?: string; groups: Group[]
}
export interface UserDetail { user: DevOpsUser; projects: ProjectAccess[]; orgGroups: Group[]; warnings: string[] }

export interface OrgOverview {
  org: OrgRef; ok: boolean; error?: string; projects: number; agentsOnline: number; agentsOffline: number
  agentsBusy: number; runningJobs: number; queuedJobs: number; patExpiresAt?: string
}
