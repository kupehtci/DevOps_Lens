import { Fragment, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Chip, Input, Pagination, Spinner, Tooltip } from '@heroui/react'
import { Archive, ChevronDown, ChevronRight, Copy, ExternalLink, FolderGit2, GitBranch, GitFork, Globe, Lock, Search, ShieldAlert } from 'lucide-react'
import { api, withOrg, type Aggregated, type OrgRef, type Project, type Repository } from '../lib/api'
import { useOrgFilter } from '../lib/context'
import { timeAgo } from '../lib/format'
import { ErrorsBanner, Loading, OrgChip, PageHeader, RefreshButton } from '../components/Shared'
import { ProjectAdmins } from '../components/ProjectAdmins'

const PAGE = 25
const COLS = ['', 'PROYECTO', 'ORGANIZACIÓN', 'ADMINISTRADORES', 'VISIBILIDAD', 'ÚLTIMA ACTUALIZACIÓN']

export default function ProjectsPage() {
  const { orgId } = useOrgFilter()
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['projects', orgId], queryFn: () => api.get<Aggregated<Project>>(withOrg('/api/projects', orgId)),
  })
  const rows = useMemo(() => {
    const t = q.toLowerCase()
    return (data?.items ?? []).filter((p) => !t || [p.name, p.description, p.org.label].some((s) => s?.toLowerCase().includes(t)))
  }, [data, q])
  const pages = Math.max(1, Math.ceil(rows.length / PAGE))
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n })

  return (
    <>
      <PageHeader title="Proyectos" subtitle={`${data?.items.length ?? 0} proyectos en total · despliega un proyecto para ver sus repositorios`}
        actions={<RefreshButton loading={isFetching} onPress={() => refetch()} />} />
      <ErrorsBanner errors={data?.errors} />
      <Input className="mb-4 max-w-sm" size="sm" placeholder="Buscar proyecto…" startContent={<Search size={16} />}
        value={q} onValueChange={(v) => { setQ(v); setPage(1) }} isClearable onClear={() => setQ('')} />
      {isLoading ? <Loading /> : (
        <div className="flex flex-col gap-4 rounded-large bg-content1 p-4 shadow-small">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-separate border-spacing-0 text-left" aria-label="Proyectos">
              <thead>
                <tr>
                  {COLS.map((c, i) => (
                    <th key={i} className={`bg-default-100 px-3 py-2 text-tiny font-semibold text-default-500 first:rounded-l-medium last:rounded-r-medium ${i === 0 ? 'w-10' : ''}`}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={COLS.length} className="py-10 text-center text-default-400">Sin proyectos.</td></tr>}
                {rows.slice((page - 1) * PAGE, page * PAGE).map((p) => {
                  const key = `${p.org.id}-${p.id}`
                  const isOpen = open.has(key)
                  return (
                    <Fragment key={key}>
                      <tr className="group">
                        <td className="border-b border-divider px-2 py-2 align-middle group-hover:bg-default-50">
                          <Button isIconOnly size="sm" variant="light" aria-expanded={isOpen}
                            aria-label={`${isOpen ? 'Ocultar' : 'Ver'} repositorios de ${p.name}`} onPress={() => toggle(key)}>
                            {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                          </Button>
                        </td>
                        <td className="border-b border-divider px-3 py-2 group-hover:bg-default-50">
                          <div className="flex items-center gap-1">
                            <button type="button" onClick={() => toggle(key)} className="text-left font-medium hover:text-primary">{p.name}</button>
                            <a href={p.url} target="_blank" rel="noreferrer" aria-label="Abrir en Azure DevOps" className="text-default-400 hover:text-primary"><ExternalLink size={12} /></a>
                          </div>
                          {p.description && <div className="line-clamp-1 max-w-xl text-tiny text-default-500">{p.description}</div>}
                        </td>
                        <td className="border-b border-divider px-3 py-2 group-hover:bg-default-50"><OrgChip org={p.org} /></td>
                        <td className="border-b border-divider px-3 py-2 group-hover:bg-default-50"><ProjectAdmins org={p.org} projectId={p.id} projectName={p.name} /></td>
                        <td className="border-b border-divider px-3 py-2 group-hover:bg-default-50">
                          <Chip size="sm" variant="flat" startContent={p.visibility === 'public' ? <Globe size={12} className="ml-1" /> : <Lock size={12} className="ml-1" />}>
                            {p.visibility === 'public' ? 'Público' : 'Privado'}
                          </Chip>
                        </td>
                        <td className="border-b border-divider px-3 py-2 text-small group-hover:bg-default-50">{timeAgo(p.lastUpdateTime)}</td>
                      </tr>
                      {isOpen && (
                        <tr>
                          <td colSpan={COLS.length} className="border-b border-divider bg-default-50 px-4 py-3">
                            <ProjectRepos org={p.org} projectId={p.id} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
          {pages > 1 && <div className="flex justify-center"><Pagination page={page} total={pages} onChange={setPage} showControls size="sm" /></div>}
        </div>
      )}
    </>
  )
}

const size = (b: number) => {
  if (!b) return '—'
  const u = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(u.length - 1, Math.floor(Math.log(b) / Math.log(1024)))
  return `${(b / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`
}

function ProjectRepos({ org, projectId }: { org: OrgRef; projectId: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['repos', org.id, projectId],
    queryFn: () => api.get<Repository[]>(`/api/projects/${org.id}/${projectId}/repos`),
    staleTime: 5 * 60_000,
  })
  if (isLoading) return <div className="flex items-center gap-2 text-small text-default-500"><Spinner size="sm" /> Cargando repositorios…</div>
  if (error) return <div className="flex items-center gap-2 text-small text-warning"><ShieldAlert size={14} />{(error as Error).message}</div>
  if (!data?.length) return <div className="text-small text-default-500">Este proyecto no tiene repositorios Git.</div>

  return (
    <div className="flex max-w-4xl flex-col gap-1">
      <div className="mb-1 text-tiny font-semibold text-default-500">{data.length} repositorio{data.length === 1 ? '' : 's'}</div>
      {data.map((r) => (
        <div key={r.id} className={`flex flex-wrap items-center gap-x-4 gap-y-1 rounded-medium px-2 py-1.5 hover:bg-default-100 ${r.isDisabled ? 'opacity-60' : ''}`}>
          <div className="flex min-w-56 flex-1 items-center gap-2">
            <FolderGit2 size={16} className="shrink-0 text-default-400" />
            {r.webUrl
              ? <a href={r.webUrl} target="_blank" rel="noreferrer" className="truncate font-medium hover:text-primary">{r.name}</a>
              : <span className="truncate font-medium">{r.name}</span>}
            {r.isDisabled && <Chip size="sm" variant="flat" startContent={<Archive size={12} className="ml-1" />}>Deshabilitado</Chip>}
            {r.isFork && <Chip size="sm" variant="flat" startContent={<GitFork size={12} className="ml-1" />}>Fork</Chip>}
          </div>
          <span className="flex w-40 items-center gap-1 truncate text-small text-default-600">
            <GitBranch size={12} className="shrink-0" />{r.defaultBranch ?? <span className="text-default-400">vacío</span>}
          </span>
          <span className="w-20 text-right text-small tabular-nums text-default-500">{size(r.size)}</span>
          <div className="flex items-center gap-1">
            {r.remoteUrl && <CopyBtn label="HTTPS" value={r.remoteUrl} />}
            {r.sshUrl && <CopyBtn label="SSH" value={r.sshUrl} />}
          </div>
        </div>
      ))}
    </div>
  )
}

function CopyBtn({ label, value }: { label: string; value: string }) {
  const [done, setDone] = useState(false)
  return (
    <Tooltip content={done ? '¡Copiado!' : `Copiar URL de clonado ${label}`}>
      <Button size="sm" variant="flat" className="h-6 min-w-0 px-2 text-tiny" startContent={<Copy size={11} />}
        onPress={() => { navigator.clipboard?.writeText(value); setDone(true); setTimeout(() => setDone(false), 1500) }}>
        {label}
      </Button>
    </Tooltip>
  )
}
