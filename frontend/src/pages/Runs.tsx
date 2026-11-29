import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Input, Pagination, Select, SelectItem, Table, TableBody, TableCell, TableColumn, TableHeader, TableRow, Tooltip,
} from '@heroui/react'
import { GitBranch, Search } from 'lucide-react'
import { api, withOrg, type Aggregated, type Run } from '../lib/api'
import { useOrgFilter } from '../lib/context'
import { branch, dateTime, duration, timeAgo } from '../lib/format'
import { RunLink } from '../components/RunDetails'
import { ErrorsBanner, Loading, OrgChip, PageHeader, RefreshButton, ResultChip } from '../components/Shared'

const FILTERS = [
  { key: 'all', label: 'Todas' },
  { key: 'running', label: 'En curso / cola' },
  { key: 'failed', label: 'Fallidas' },
  { key: 'succeeded', label: 'Correctas' },
  { key: 'partiallySucceeded', label: 'Parciales' },
  { key: 'canceled', label: 'Canceladas' },
]
const PAGE = 25

export default function RunsPage() {
  const { orgId } = useOrgFilter()
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('all')
  const [page, setPage] = useState(1)
  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['runs', orgId], queryFn: () => api.get<Aggregated<Run>>(withOrg('/api/runs', orgId, { perProject: 20 })),
    refetchInterval: 30000,
  })

  const rows = useMemo(() => {
    const t = q.toLowerCase()
    return (data?.items ?? []).filter((r) => {
      if (filter === 'running' && r.status === 'completed') return false
      if (!['all', 'running'].includes(filter) && r.result !== filter) return false
      return !t || [r.definitionName, r.projectName, r.org.label, r.buildNumber, r.requestedFor, r.sourceBranch].some((s) => s?.toLowerCase().includes(t))
    })
  }, [data, q, filter])
  const pages = Math.max(1, Math.ceil(rows.length / PAGE))
  const visible = rows.slice((page - 1) * PAGE, page * PAGE)

  return (
    <>
      <PageHeader title="Ejecuciones" subtitle="Últimas ejecuciones de todos los proyectos · pulsa en una para ver sus pasos y logs"
        actions={<RefreshButton loading={isFetching} onPress={() => refetch()} />} />
      <ErrorsBanner errors={data?.errors} />

      <div className="mb-4 flex flex-wrap gap-3">
        <Input className="max-w-sm" size="sm" placeholder="Pipeline, proyecto, rama, usuario…" startContent={<Search size={16} />}
          value={q} onValueChange={(v) => { setQ(v); setPage(1) }} isClearable onClear={() => setQ('')} />
        <Select aria-label="Estado" size="sm" className="w-48" selectedKeys={[filter]}
          onSelectionChange={(k) => { setFilter((Array.from(k)[0] as string) ?? 'all'); setPage(1) }}>
          {FILTERS.map((f) => <SelectItem key={f.key}>{f.label}</SelectItem>)}
        </Select>
        <span className="self-center text-small text-default-500">{rows.length} ejecuciones</span>
      </div>

      {isLoading ? <Loading /> : (
        <Table aria-label="Ejecuciones" bottomContent={pages > 1 && (
          <div className="flex justify-center"><Pagination page={page} total={pages} onChange={setPage} showControls size="sm" /></div>
        )}>
          <TableHeader>
            <TableColumn>RESULTADO</TableColumn><TableColumn>PIPELINE</TableColumn><TableColumn>ORGANIZACIÓN / PROYECTO</TableColumn>
            <TableColumn>RAMA</TableColumn><TableColumn>LANZADO POR</TableColumn><TableColumn>INICIO</TableColumn><TableColumn>DURACIÓN</TableColumn>
          </TableHeader>
          <TableBody emptyContent="No hay ejecuciones que coincidan.">
            {visible.map((r) => (
              <TableRow key={`${r.org.id}-${r.id}`}>
                <TableCell><ResultChip status={r.status} result={r.status === 'completed' ? r.result : undefined} /></TableCell>
                <TableCell>
                  <RunLink label={r.definitionName} url={r.url}
                    target={r.projectId ? { org: r.org, projectId: r.projectId, buildId: r.id } : null} />
                  <div className="text-tiny text-default-500">#{r.buildNumber} · {r.reason}</div>
                </TableCell>
                <TableCell><div className="flex flex-col items-start gap-1"><OrgChip org={r.org} /><span className="text-tiny text-default-500">{r.projectName}</span></div></TableCell>
                <TableCell><span className="flex items-center gap-1 text-small"><GitBranch size={12} />{branch(r.sourceBranch)}</span></TableCell>
                <TableCell className="text-small">{r.requestedFor}</TableCell>
                <TableCell><Tooltip content={dateTime(r.startTime ?? r.queueTime)}><span className="text-small">{timeAgo(r.startTime ?? r.queueTime)}</span></Tooltip></TableCell>
                <TableCell className="tabular-nums text-small">{duration(r.startTime, r.finishTime)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  )
}
