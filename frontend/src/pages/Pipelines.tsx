import { useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Chip, Input, Pagination, Spinner, Switch, Tooltip } from '@heroui/react'
import { RelationsMap } from '../components/PipelineRelations'
import {
  ChevronDown, ChevronRight, FileCode2, Folder,
  GitBranch, GitMerge, PauseCircle, Play, Rocket, Search, ShieldAlert, XCircle,
} from 'lucide-react'
import { api, withOrg, type Aggregated, type BuildPipeline, type OrgRef, type Project, type ProjectPipelines, type ReleasePipeline } from '../lib/api'
import { useOrgFilter } from '../lib/context'
import { timeAgo } from '../lib/format'
import { Empty, ErrorsBanner, Loading, OrgChip, PageHeader, RefreshButton, ResultChip } from '../components/Shared'
import { KindChip, useOpenRun } from '../components/RunDetails'
import { CancelRunButton, LaunchRunModal, isActiveEnv, isActiveRun } from '../components/RunControls'
import { ActiveEnvCancels, EnvChip, LaunchReleaseModal } from '../components/ReleaseControls'

const PAGE = 30

export default function PipelinesPage() {
  const { orgId } = useOrgFilter()
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [relations, setRelations] = useState(() => { try { return localStorage.getItem('adolens.pipelineRelations') === '1' } catch { return false } })
  const setRel = (v: boolean) => { setRelations(v); try { localStorage.setItem('adolens.pipelineRelations', v ? '1' : '0') } catch { /* ignore */ } }
  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['projects', orgId], queryFn: () => api.get<Aggregated<Project>>(withOrg('/api/projects', orgId)),
  })
  const rows = useMemo(() => {
    const t = q.toLowerCase()
    return (data?.items ?? []).filter((p) => !t || [p.name, p.org.label].some((s) => s.toLowerCase().includes(t)))
  }, [data, q])
  const pages = Math.max(1, Math.ceil(rows.length / PAGE))
  const visible = rows.slice((page - 1) * PAGE, page * PAGE)
  const key = (p: Project) => `${p.org.id}-${p.id}`
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const allOpen = visible.length > 0 && visible.every((p) => open.has(key(p)))

  return (
    <>
      <PageHeader title="Pipelines" subtitle="Despliega un proyecto para ver sus pipelines YAML y sus Releases con el estado de la última ejecución"
        actions={<RefreshButton loading={isFetching} onPress={() => refetch()} />} />
      <ErrorsBanner errors={data?.errors} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input className="max-w-sm" size="sm" placeholder="Buscar proyecto…" startContent={<Search size={16} />}
          value={q} onValueChange={(v) => { setQ(v); setPage(1) }} isClearable onClear={() => setQ('')} />
        <span className="text-small text-default-500">{rows.length} proyectos</span>
        <Switch size="sm" isSelected={relations} onValueChange={setRel}>
          <span className="text-small">Mostrar relaciones YAML → Release</span>
        </Switch>
        <Tooltip content="Carga las pipelines de todos los proyectos de esta página">
          <Button size="sm" variant="flat" className="ml-auto"
            onPress={() => setOpen(allOpen ? new Set() : new Set([...open, ...visible.map(key)]))}>
            {allOpen ? 'Contraer todo' : 'Expandir página'}
          </Button>
        </Tooltip>
      </div>

      {isLoading ? <Loading /> : rows.length === 0 ? <Empty>Sin proyectos.</Empty> : (
        <div className="flex flex-col gap-2">
          {visible.map((p) => {
            const k = key(p)
            const isOpen = open.has(k)
            return (
              <div key={k} className="rounded-large bg-content1 shadow-small">
                <button type="button" onClick={() => toggle(k)} aria-expanded={isOpen}
                  className="flex w-full items-center gap-3 rounded-large px-4 py-3 text-left hover:bg-default-50">
                  {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  <span className="font-medium">{p.name}</span>
                  <OrgChip org={p.org} />
                  {isOpen && <ProjectCounts org={p.org} projectId={p.id} />}
                </button>
                {isOpen && <div className="border-t border-divider px-4 py-3"><ProjectPipelinesPanel org={p.org} projectId={p.id} relations={relations} /></div>}
              </div>
            )
          })}
          {pages > 1 && <div className="mt-2 flex justify-center"><Pagination page={page} total={pages} onChange={setPage} showControls size="sm" /></div>}
        </div>
      )}
    </>
  )
}

function usePipelines(org: OrgRef, projectId: string) {
  return useQuery({
    queryKey: ['project-pipelines', org.id, projectId],
    queryFn: () => api.get<ProjectPipelines>(`/api/projects/${org.id}/${projectId}/pipelines`),
    staleTime: 60_000,
    // Mientras haya ejecuciones en cola o en curso se refresca para ver cómo terminan.
    refetchInterval: (q) => (q.state.data?.builds.some((b) => isActiveRun(b.latestRun?.status))
      || q.state.data?.releases.some((r) => r.environments.some((e) => isActiveEnv(e.status))) ? 10_000 : false),
  })
}

/** Resumen en la cabecera del proyecto (usa la misma consulta que el panel, sin coste extra). */
function ProjectCounts({ org, projectId }: { org: OrgRef; projectId: string }) {
  const { data } = usePipelines(org, projectId)
  if (!data) return null
  const yaml = data.builds.filter((b) => b.kind === 'yaml').length
  const failing = data.builds.filter((b) => b.latestRun?.result === 'failed').length
    + data.releases.filter((r) => r.environments.some((e) => e.status === 'rejected')).length
  return (
    <span className="ml-auto flex items-center gap-2 text-tiny text-default-500">
      <span>{yaml} YAML</span>·<span>{data.releases.length} Release</span>
      {failing > 0 && <Chip size="sm" variant="flat" color="danger" startContent={<XCircle size={12} className="ml-1" />}>{failing} con fallo</Chip>}
    </span>
  )
}

function ProjectPipelinesPanel({ org, projectId, relations }: { org: OrgRef; projectId: string; relations: boolean }) {
  const { data, isLoading, error } = usePipelines(org, projectId)
  if (isLoading) return <div className="flex items-center gap-2 text-small text-default-500"><Spinner size="sm" /> Cargando pipelines…</div>
  if (error) return <div className="flex items-center gap-2 text-small text-warning"><ShieldAlert size={14} />{(error as Error).message}</div>
  if (!data) return null
  const yaml = data.builds.filter((b) => b.kind === 'yaml')
  const classic = data.builds.filter((b) => b.kind === 'classic')

  return (
    <div className="flex flex-col gap-5">
      {relations && !data.buildError && !data.releaseError && (
        <Section icon={<GitMerge size={15} />} title="Relaciones YAML → Release" count={data.releases.length}>
          <RelationsMap org={org} projectId={projectId} builds={data.builds} releases={data.releases} />
        </Section>
      )}
      <Section icon={<FileCode2 size={15} />} title="Pipelines YAML" count={yaml.length} error={data.buildError}>
        {yaml.length === 0 ? <None>Sin pipelines YAML.</None> : <BuildTable org={org} projectId={projectId} rows={yaml} />}
      </Section>
      <Section icon={<Rocket size={15} />} title="Releases" count={data.releases.length} error={data.releaseError}>
        {data.releases.length === 0 ? <None>Sin definiciones de Release.</None> : <ReleaseTable org={org} projectId={projectId} rows={data.releases} />}
      </Section>
      {classic.length > 0 && (
        <Section icon={<FileCode2 size={15} />} title="Builds clásicas" count={classic.length}>
          <BuildTable org={org} projectId={projectId} rows={classic} />
        </Section>
      )}
    </div>
  )
}

function Section({ icon, title, count, error, children }: { icon: ReactNode; title: string; count: number; error?: string | null; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 flex items-center gap-2 text-small font-semibold">{icon}{title}<span className="font-normal text-default-400">{count}</span></h3>
      {error ? <div className="flex items-center gap-2 text-small text-warning"><ShieldAlert size={14} />{error}</div> : children}
    </section>
  )
}
const None = ({ children }: { children: ReactNode }) => <div className="text-small text-default-500">{children}</div>

const FolderTag = ({ folder }: { folder?: string | null }) => folder
  ? <span className="flex items-center gap-1 text-tiny text-default-400"><Folder size={11} />{folder.replace(/\\/g, ' / ')}</span> : null

function BuildTable({ org, projectId, rows }: { org: OrgRef; projectId: string; rows: BuildPipeline[] }) {
  const openRun = useOpenRun()
  const [launch, setLaunch] = useState<BuildPipeline | null>(null)
  return (
    <div className="overflow-x-auto">
      {launch && (
        <LaunchRunModal org={org} projectId={projectId} definitionId={launch.id} name={launch.name} onClose={() => setLaunch(null)}
          onLaunched={(r) => { setLaunch(null); openRun({ org, projectId, buildId: r.buildId }) }} />
      )}
      <table className="w-full min-w-[880px] text-left text-small">
        <thead>
          <tr className="text-tiny text-default-500">
            <th className="py-1 pr-3 font-semibold">PIPELINE</th><th className="py-1 pr-3 font-semibold">DEFINICIÓN</th>
            <th className="py-1 pr-3 font-semibold">ÚLTIMA EJECUCIÓN</th><th className="py-1 pr-3 font-semibold">RAMA / LANZADA POR</th>
            <th className="sticky right-0 bg-content1 py-1 pl-3 text-right font-semibold">ACCIONES</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => {
            const r = b.latestRun
            return (
              <tr key={b.id} className="border-t border-divider align-top">
                <td className="py-2 pr-3">
                  <div className="flex items-center gap-2">
                    <KindChip kind={b.kind} />
                    {b.webUrl ? <a href={b.webUrl} target="_blank" rel="noreferrer" className="font-medium hover:text-primary">{b.name}</a> : <span className="font-medium">{b.name}</span>}
                    {b.queueStatus && b.queueStatus !== 'enabled' && (
                      <Chip size="sm" variant="flat" startContent={<PauseCircle size={12} className="ml-1" />}>{b.queueStatus === 'disabled' ? 'Deshabilitada' : 'Pausada'}</Chip>
                    )}
                  </div>
                  <FolderTag folder={b.folder} />
                </td>
                <td className="py-2 pr-3">
                  {b.yamlPath ? <div className="font-mono text-tiny">{b.yamlPath}</div> : <span className="text-default-400">—</span>}
                  {b.repository && <div className="text-tiny text-default-500">{b.repository}</div>}
                </td>
                <td className="py-2 pr-3">
                  {r ? (
                    <div className="flex flex-col items-start gap-1">
                      <button type="button" onClick={() => openRun({ org, projectId, buildId: r.id })}
                        className="flex items-center gap-2 rounded-medium hover:opacity-80" aria-label={`Ver detalle de la ejecución ${r.buildNumber}`}>
                        <ResultChip status={r.status} result={r.status === 'completed' ? r.result : undefined} />
                        <span className="text-tiny text-default-500 hover:text-primary">#{r.buildNumber}</span>
                      </button>
                      <span className="text-tiny text-default-400">{timeAgo(r.finishTime ?? r.startTime)}</span>
                    </div>
                  ) : <span className="text-tiny text-default-400">Nunca ejecutada</span>}
                </td>
                <td className="py-2 pr-3 text-tiny">
                  {r?.branch && <div className="flex items-center gap-1"><GitBranch size={11} />{r.branch}</div>}
                  {r?.requestedFor && <div className="text-default-500">{r.requestedFor}</div>}
                </td>
                <td className="sticky right-0 bg-content1 py-2 pl-3 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.25)]">
                  <div className="flex justify-end gap-1.5">
                    {r && isActiveRun(r.status) && (
                      <CancelRunButton org={org} projectId={projectId} buildId={r.id} compact label={`${b.name} #${r.buildNumber ?? r.id}`} />
                    )}
                    <Tooltip content={b.queueStatus === 'disabled' ? 'La pipeline está deshabilitada' : 'Lanzar una ejecución'}>
                      <span>
                        <Button size="sm" variant="flat" color="primary" startContent={<Play size={13} />} isDisabled={b.queueStatus === 'disabled'}
                          onPress={() => setLaunch(b)}>Ejecutar</Button>
                      </span>
                    </Tooltip>
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function ReleaseTable({ org, projectId, rows }: { org: OrgRef; projectId: string; rows: ReleasePipeline[] }) {
  const openRun = useOpenRun()
  const [launch, setLaunch] = useState<ReleasePipeline | null>(null)
  return (
    <div className="overflow-x-auto">
      {launch && (
        <LaunchReleaseModal org={org} projectId={projectId} definitionId={launch.id} name={launch.name} onClose={() => setLaunch(null)}
          onOpen={(releaseId, environmentId) => { setLaunch(null); openRun({ org, projectId, releaseId, environmentId }) }} />
      )}
      <table className="w-full min-w-[880px] text-left text-small">
        <thead>
          <tr className="text-tiny text-default-500">
            <th className="py-1 pr-3 font-semibold">RELEASE</th><th className="py-1 pr-3 font-semibold">ENTORNOS (ÚLTIMO DESPLIEGUE)</th>
            <th className="py-1 pr-3 font-semibold">ÚLTIMA RELEASE</th>
            <th className="sticky right-0 bg-content1 py-1 pl-3 text-right font-semibold">ACCIONES</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-divider align-top">
              <td className="py-2 pr-3">
                <div className="flex items-center gap-2">
                  <KindChip kind="release" />
                  {r.webUrl ? <a href={r.webUrl} target="_blank" rel="noreferrer" className="font-medium hover:text-primary">{r.name}</a> : <span className="font-medium">{r.name}</span>}
                </div>
                <FolderTag folder={r.folder} />
              </td>
              <td className="py-2 pr-3">
                {r.environments.length === 0 ? <span className="text-tiny text-default-400">Sin entornos</span> : (
                  <div className="flex flex-wrap items-center gap-1">
                    {r.environments.map((e, i) => (
                      <span key={`${e.name}-${i}`} className="flex items-center gap-1">
                        {i > 0 && <ChevronRight size={11} className="text-default-300" />}
                        <EnvChip org={org} projectId={projectId} env={e} />
                      </span>
                    ))}
                  </div>
                )}
              </td>
              <td className="py-2 pr-3 text-tiny">
                {r.lastReleaseName ? (
                  <>
                    <div className="font-medium">{r.lastReleaseName}</div>
                    <div className="text-default-400">{timeAgo(r.lastReleaseOn)}</div>
                  </>
                ) : <span className="text-default-400">Sin releases recientes</span>}
              </td>
              <td className="sticky right-0 bg-content1 py-2 pl-3 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.25)]">
                <div className="flex justify-end gap-1.5">
                  <ActiveEnvCancels org={org} projectId={projectId} release={r} />
                  <Tooltip content="Crear una release o desplegar / cancelar entornos">
                    <Button size="sm" variant="flat" color="secondary" startContent={<Play size={13} />} onPress={() => setLaunch(r)}>Desplegar</Button>
                  </Tooltip>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-tiny text-default-400">Pulsa un entorno para ver el detalle y los logs de su último despliegue; «Desplegar» crea una release o despliega una existente.</p>
    </div>
  )
}
