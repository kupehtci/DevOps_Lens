import { useMemo, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Button, Card, CardBody, CardHeader, Input, Pagination, Select, SelectItem, Switch, Table, TableBody, TableCell,
  TableColumn, TableHeader, TableRow, Tooltip,
} from '@heroui/react'
import { Download, FolderGit2, RotateCw, Search } from 'lucide-react'
import { api, withOrg, type Aggregated, type RepoTopology, type Tech } from '../lib/api'
import { useOrgFilter } from '../lib/context'
import { ErrorsBanner, Loading, OrgChip, PageHeader, Stat } from '../components/Shared'

/** Color de identidad de cada tecnología (siempre acompañado de su nombre, nunca sólo color). */
const TECH_COLOR: Record<string, string> = {
  '.NET': '#512bd4', Java: '#e76f00', 'Spring Boot': '#6db33f', 'Node.js': '#3c873a', React: '#149eca',
  'React (Next.js)': '#149eca', Angular: '#dd0031', AngularJS: '#b52e31', Vue: '#42b883', 'Oracle Forms': '#c74634',
  'Oracle Reports': '#9e3a26', Python: '#3776ab', Bash: '#4eaa25', PowerShell: '#2671be', 'SQL / PL-SQL': '#8f8f8a',
  Docker: '#2496ed', Terraform: '#7b42bc', Helm: '#0f1689',
}
const colorOf = (n: string) => TECH_COLOR[n] ?? '#8f8f8a'
// Tecnologías cuyas versiones merece la pena desglosar (migraciones, obsolescencia…).
const VERSIONED = ['.NET', 'Java', 'Angular', 'React', 'Node.js', 'Spring Boot', 'Python']

const PAGE = 50
const size = (b: number) => {
  if (!b) return '—'
  const u = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(u.length - 1, Math.floor(Math.log(b) / Math.log(1024)))
  return `${(b / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`
}
const csvCell = (v: string) => (/[";\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
const fmt = (t: Tech) => (t.version ? `${t.name} (${t.version})` : t.name)

function TechChip({ t }: { t: Tech }) {
  const main = t.role === 'principal'
  const tip = t.role === 'secundaria'
    ? `Detectada, pero no parece la tecnología principal del repositorio: ${t.evidence}`
    : t.role === 'infra' ? `Infraestructura: ${t.evidence}` : t.evidence
  return (
    <Tooltip content={<span className="max-w-xs text-tiny">{tip}</span>}>
      <span className={`inline-flex items-center gap-1.5 rounded-small px-1.5 py-0.5 text-tiny ${
        main ? 'bg-default-100 font-medium text-foreground' : t.role === 'infra' ? 'border border-dashed border-default-300 text-default-500' : 'text-default-400'}`}>
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colorOf(t.name), opacity: main ? 1 : 0.45 }} />
        {t.name}{t.version && <span className={main ? 'text-default-500' : ''}>{t.version}</span>}
      </span>
    </Tooltip>
  )
}

export default function TopologyPage() {
  const { orgId } = useOrgFilter()
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  const [tech, setTech] = useState('all')
  const [withSecondary, setWithSecondary] = useState(false)
  const [hideEmpty, setHideEmpty] = useState(true)
  const [page, setPage] = useState(1)
  const [refreshing, setRefreshing] = useState(false)
  const key = ['topology', orgId]
  const { data, isLoading } = useQuery({
    queryKey: key,
    queryFn: () => api.get<Aggregated<RepoTopology>>(withOrg('/api/topology', orgId)),
    staleTime: 10 * 60_000,
  })

  const reanalyze = async () => {
    setRefreshing(true)
    try { qc.setQueryData(key, await api.get<Aggregated<RepoTopology>>(withOrg('/api/topology', orgId, { refresh: 'true' }))) }
    finally { setRefreshing(false) }
  }

  const repos = useMemo(() => data?.items ?? [], [data])
  const analyzed = repos.filter((r) => !r.empty && !r.error)
  const principal = (r: RepoTopology) => r.techs.filter((t) => t.role === 'principal')

  // Recuento de repos por tecnología principal y desglose de versiones.
  const summary = useMemo(() => {
    const byTech = new Map<string, number>()
    const versions = new Map<string, Map<string, number>>()
    for (const r of analyzed) for (const t of principal(r)) {
      byTech.set(t.name, (byTech.get(t.name) ?? 0) + 1)
      if (VERSIONED.includes(t.name)) {
        const m = versions.get(t.name) ?? new Map<string, number>()
        for (const v of (t.version ? t.version.split(', ') : ['sin versión'])) m.set(v, (m.get(v) ?? 0) + 1)
        versions.set(t.name, m)
      }
    }
    return {
      byTech: [...byTech.entries()].sort((a, b) => b[1] - a[1]),
      versions: VERSIONED.filter((n) => versions.has(n)).map((n) => [n, [...versions.get(n)!.entries()].sort((a, b) => b[1] - a[1])] as const),
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repos])
  const allTechs = useMemo(() => [...new Set(repos.flatMap((r) => r.techs.map((t) => t.name)))].sort(), [repos])

  const rows = useMemo(() => {
    const t = q.toLowerCase()
    return repos.filter((r) => {
      if (hideEmpty && (r.empty || (!r.error && r.techs.length === 0))) return false
      if (tech !== 'all' && !r.techs.some((x) => x.name === tech && (withSecondary || x.role === 'principal'))) return false
      return !t || [r.repoName, r.projectName, r.org.label, ...r.techs.map(fmt)].some((s) => s.toLowerCase().includes(t))
    })
  }, [repos, q, tech, withSecondary, hideEmpty])
  const pages = Math.max(1, Math.ceil(rows.length / PAGE))

  const exportCsv = () => {
    const head = ['Organización', 'Proyecto', 'Repositorio', 'Rama', 'Tecnologías principales', 'Secundarias', 'Infraestructura', 'Ficheros', 'URL']
    const lines = rows.map((r) => [r.org.label, r.projectName, r.repoName, r.branch ?? '',
      r.techs.filter((t) => t.role === 'principal').map(fmt).join(', '), r.techs.filter((t) => t.role === 'secundaria').map(fmt).join(', '),
      r.techs.filter((t) => t.role === 'infra').map(fmt).join(', '), String(r.fileCount), r.webUrl ?? ''].map(csvCell).join(';'))
    const blob = new Blob(['﻿' + [head.join(';'), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob); a.download = 'topologia-repositorios.csv'; a.click(); URL.revokeObjectURL(a.href)
  }

  const columns = [
    { key: 'where', label: 'ORGANIZACIÓN / PROYECTO' }, { key: 'repo', label: 'REPOSITORIO' },
    { key: 'techs', label: 'TECNOLOGÍAS' }, { key: 'files', label: 'FICHEROS' }, { key: 'size', label: 'TAMAÑO' },
  ]
  const cell = (r: RepoTopology, k: string): ReactNode => {
    switch (k) {
      case 'where': return <div className="flex flex-col items-start gap-1"><OrgChip org={r.org} /><span className="text-tiny text-default-500">{r.projectName}</span></div>
      case 'repo': return (
        <div>
          <span className="flex items-center gap-1">
            <FolderGit2 size={14} className="shrink-0 text-default-400" />
            {r.webUrl ? <a href={r.webUrl} target="_blank" rel="noreferrer" className="font-medium hover:text-primary">{r.repoName}</a> : <span className="font-medium">{r.repoName}</span>}
          </span>
          {r.branch && <div className="pl-5 text-tiny text-default-400">{r.branch}</div>}
        </div>
      )
      case 'techs':
        if (r.empty) return <span className="text-tiny text-default-400">Vacío o deshabilitado</span>
        if (r.error) return <Tooltip content={r.error}><span className="text-tiny text-warning">No se pudo leer</span></Tooltip>
        if (!r.techs.length) return <span className="text-tiny text-default-400">Sin tecnologías reconocidas</span>
        return <div className="flex max-w-xl flex-wrap gap-1">{r.techs.map((t) => <TechChip key={t.name} t={t} />)}</div>
      case 'files': return <span className="tabular-nums text-small">{r.empty ? '—' : r.fileCount.toLocaleString('es-ES')}</span>
      case 'size': return <span className="tabular-nums text-small text-default-500">{size(r.size)}</span>
      default: return null
    }
  }

  return (
    <>
      <PageHeader title="Topología" subtitle="Tecnologías de cada repositorio, detectadas a partir de sus ficheros clave (rama por defecto)"
        actions={<Tooltip content="Vuelve a leer el árbol de todos los repositorios (ignora la caché de 30 min)">
          <Button size="sm" variant="flat" isLoading={refreshing} startContent={!refreshing && <RotateCw size={14} />} onPress={reanalyze}>Reanalizar</Button>
        </Tooltip>} />
      <ErrorsBanner errors={data?.errors} />

      {isLoading ? <Loading label="Analizando repositorios… la primera vez puede tardar uno o dos minutos" /> : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
            <Stat label="Repositorios" value={repos.length} />
            <Stat label="Analizados" value={analyzed.length} hint={`${repos.filter((r) => r.empty).length} vacíos o deshabilitados`} />
            <Stat label="Sin tecnología reconocida" value={analyzed.filter((r) => principal(r).length === 0).length} />
            <Stat label="Multitecnología" value={analyzed.filter((r) => principal(r).filter((t) => t.category !== 'framework').length > 1).length}
              hint="más de un lenguaje principal" />
          </div>

          <div className="mb-6 grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="font-semibold">Repositorios por tecnología principal</CardHeader>
              <CardBody className="flex flex-col gap-2 pt-0">
                {summary.byTech.length === 0 && <span className="text-small text-default-500">Sin datos.</span>}
                {summary.byTech.map(([n, c]) => {
                  const max = summary.byTech[0][1]
                  return (
                    <button key={n} type="button" onClick={() => { setTech(tech === n ? 'all' : n); setPage(1) }}
                      className={`flex items-center gap-3 rounded-medium px-2 py-1 text-left hover:bg-default-100 ${tech === n ? 'bg-default-100' : ''}`}
                      aria-pressed={tech === n} aria-label={`Filtrar por ${n}`}>
                      <span className="w-32 shrink-0 truncate text-small">{n}</span>
                      <span className="h-3 flex-1 rounded-full bg-default-100">
                        <span className="block h-3 rounded-full" style={{ width: `${(100 * c) / max}%`, background: colorOf(n) }} />
                      </span>
                      <span className="w-10 text-right text-small tabular-nums">{c}</span>
                    </button>
                  )
                })}
              </CardBody>
            </Card>
            <Card>
              <CardHeader className="font-semibold">Versiones</CardHeader>
              <CardBody className="flex flex-col gap-3 pt-0">
                {summary.versions.length === 0 && <span className="text-small text-default-500">Sin datos de versiones.</span>}
                {summary.versions.map(([n, vs]) => (
                  <div key={n}>
                    <div className="mb-1 flex items-center gap-2 text-small font-medium">
                      <span className="h-2 w-2 rounded-full" style={{ background: colorOf(n) }} />{n}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {vs.map(([v, c]) => (
                        <button key={v} type="button" onClick={() => { setQ(v === 'sin versión' ? '' : v); setTech(n); setPage(1) }}
                          className="rounded-small bg-default-100 px-2 py-0.5 text-tiny hover:bg-default-200">
                          {v} <b className="tabular-nums">{c}</b>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </CardBody>
            </Card>
          </div>

          <div className="mb-4 flex flex-wrap items-center gap-3">
            <Input className="max-w-xs" size="sm" placeholder="Repositorio, proyecto, versión…" startContent={<Search size={16} />}
              value={q} onValueChange={(v) => { setQ(v); setPage(1) }} isClearable onClear={() => setQ('')} />
            <Select aria-label="Tecnología" size="sm" className="w-52" selectedKeys={[tech]}
              onSelectionChange={(k) => { setTech((Array.from(k)[0] as string) ?? 'all'); setPage(1) }}
              items={[{ key: 'all', label: 'Todas las tecnologías' }, ...allTechs.map((t) => ({ key: t, label: t }))]}>
              {(i) => <SelectItem key={i.key}>{i.label}</SelectItem>}
            </Select>
            <Switch size="sm" isSelected={withSecondary} onValueChange={setWithSecondary}>
              <span className="text-small">Incluir secundarias al filtrar</span>
            </Switch>
            <Switch size="sm" isSelected={hideEmpty} onValueChange={setHideEmpty}>
              <span className="text-small">Ocultar vacíos</span>
            </Switch>
            <span className="text-small text-default-500">{rows.length} repositorios</span>
            <Button size="sm" variant="flat" className="ml-auto" startContent={<Download size={14} />} onPress={exportCsv} isDisabled={!rows.length}>CSV</Button>
          </div>

          <Alert variant="faded" color="default" className="mb-4"
            description={<span className="text-tiny">Las tecnologías <b>en negrita</b> son las principales. Las atenuadas se han detectado pero no definen el repositorio (p. ej. unos scripts .sh en un proyecto .NET); las de borde discontinuo son infraestructura. Pasa el ratón por encima para ver en qué se basa la detección.</span>} />

          <Table aria-label="Topología de repositorios" bottomContent={pages > 1 && (
            <div className="flex justify-center"><Pagination page={page} total={pages} onChange={setPage} showControls size="sm" /></div>
          )}>
            <TableHeader columns={columns}>{(c) => <TableColumn key={c.key}>{c.label}</TableColumn>}</TableHeader>
            <TableBody items={rows.slice((page - 1) * PAGE, page * PAGE).map((r) => ({ ...r, key: `${r.org.id}-${r.repoId}` }))}
              emptyContent="No hay repositorios que coincidan.">
              {(r) => <TableRow key={r.key}>{(k) => <TableCell>{cell(r, String(k))}</TableCell>}</TableRow>}
            </TableBody>
          </Table>
        </>
      )}
    </>
  )
}
