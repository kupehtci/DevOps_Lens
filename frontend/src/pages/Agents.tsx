import { useMemo, useState } from 'react'
import { RunLink } from '../components/RunDetails'
import { useQuery } from '@tanstack/react-query'
import {
  Card, CardBody, CardHeader, Chip, Input, Switch, Tab, Table, TableBody, TableCell, TableColumn, TableHeader,
  TableRow, Tabs, Tooltip,
} from '@heroui/react'
import { Circle, Cloud, Search, Server } from 'lucide-react'
import { api, withOrg, type Aggregated, type AgentPool } from '../lib/api'
import { useOrgFilter } from '../lib/context'
import { duration, timeAgo } from '../lib/format'
import { Empty, ErrorsBanner, Loading, OrgChip, PageHeader, RefreshButton, ResultChip, Stat } from '../components/Shared'

export default function AgentsPage() {
  const { orgId } = useOrgFilter()
  const [auto, setAuto] = useState(true)
  const [q, setQ] = useState('')
  const { data, isLoading, isFetching, refetch, dataUpdatedAt } = useQuery({
    queryKey: ['agents', orgId], queryFn: () => api.get<Aggregated<AgentPool>>(withOrg('/api/agents', orgId)),
    refetchInterval: auto ? 15000 : false,
  })

  const pools = data?.items ?? []
  const jobs = useMemo(() => pools.flatMap((p) => p.jobs.map((j) => ({ ...j, pool: p }))), [pools])
  const agents = useMemo(() => pools.filter((p) => !p.isHosted).flatMap((p) => p.agents.map((a) => ({ ...a, pool: p }))), [pools])
  const term = q.toLowerCase()
  const fJobs = jobs.filter((j) => !term || [j.definitionName, j.ownerName, j.agentName, j.pool.name, j.pool.org.label].some((s) => s?.toLowerCase().includes(term)))
  const fAgents = agents.filter((a) => !term || [a.name, a.pool.name, a.pool.org.label, a.currentJob?.definitionName].some((s) => s?.toLowerCase().includes(term)))

  return (
    <>
      <PageHeader title="Agentes" subtitle={`Qué se está ejecutando ahora mismo · actualizado ${timeAgo(new Date(dataUpdatedAt || Date.now()).toISOString())}`}
        actions={<>
          <Switch size="sm" isSelected={auto} onValueChange={setAuto}>Auto (15 s)</Switch>
          <RefreshButton loading={isFetching} onPress={() => refetch()} />
        </>} />
      <ErrorsBanner errors={data?.errors} />

      {isLoading ? <Loading /> : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-5">
            <Stat label="En ejecución" value={jobs.filter((j) => j.state === 'running').length} />
            <Stat label="En cola" value={jobs.filter((j) => j.state === 'queued').length} />
            <Stat label="Agentes online" value={agents.filter((a) => a.status === 'online').length} tone="success" />
            <Stat label="Agentes ocupados" value={agents.filter((a) => a.currentJob).length} />
            <Stat label="Agentes offline" value={agents.filter((a) => a.status !== 'online').length}
              tone={agents.some((a) => a.status !== 'online') ? 'warning' : undefined} />
          </div>

          <Input className="mb-4 max-w-sm" size="sm" placeholder="Buscar pipeline, agente, pool…" startContent={<Search size={16} />} value={q} onValueChange={setQ} isClearable onClear={() => setQ('')} />

          <Tabs aria-label="Vista" variant="underlined">
            <Tab key="jobs" title={`Trabajos activos (${fJobs.length})`}>
              <Table aria-label="Trabajos activos" removeWrapper>
                <TableHeader>
                  <TableColumn>ESTADO</TableColumn><TableColumn>PIPELINE</TableColumn><TableColumn>ORGANIZACIÓN</TableColumn>
                  <TableColumn>POOL</TableColumn><TableColumn>AGENTE</TableColumn><TableColumn>TIEMPO</TableColumn>
                </TableHeader>
                <TableBody emptyContent="No hay trabajos en ejecución ni en cola.">
                  {fJobs.map((j) => (
                    <TableRow key={`${j.pool.org.id}-${j.pool.id}-${j.requestId}`}>
                      <TableCell><ResultChip status={j.state} /></TableCell>
                      <TableCell>
                        <RunLink label={j.definitionName ?? '—'} url={j.url}
                          target={j.projectId && j.buildId ? { org: j.pool.org, projectId: j.projectId, buildId: j.buildId } : null} />
                        <div className="text-tiny text-default-500">{j.ownerName}</div>
                      </TableCell>
                      <TableCell><OrgChip org={j.pool.org} /></TableCell>
                      <TableCell>{j.pool.isHosted ? <Chip size="sm" variant="flat" startContent={<Cloud size={12} className="ml-1" />}>{j.pool.name}</Chip> : j.pool.name}</TableCell>
                      <TableCell>{j.agentName ?? <span className="text-default-400">—</span>}</TableCell>
                      <TableCell className="tabular-nums">
                        {j.state === 'running' ? duration(j.assignTime) : <Tooltip content="Tiempo en cola"><span>{duration(j.queueTime)}</span></Tooltip>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Tab>
            <Tab key="agents" title={`Agentes self-hosted (${fAgents.length})`}>
              {fAgents.length === 0 ? <Empty>No hay agentes self-hosted.</Empty> : (
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {Object.values(Object.groupBy(fAgents, (a) => `${a.pool.org.id}|${a.pool.id}`)).map((list) => {
                    const pool = list![0].pool
                    return (
                      <Card key={`${pool.org.id}-${pool.id}`}>
                        <CardHeader className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 font-semibold"><Server size={16} /> {pool.name}</div>
                          <OrgChip org={pool.org} />
                        </CardHeader>
                        <CardBody className="gap-2 pt-0">
                          {list!.map((a) => (
                            <div key={a.id} className="flex items-center justify-between gap-2 rounded-medium bg-default-50 p-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 text-small font-medium">
                                  <Circle size={10} className={a.status === 'online' ? 'fill-success text-success' : 'fill-default-400 text-default-400'} />
                                  {a.name}
                                  <span className="text-tiny font-normal text-default-500">{a.status === 'online' ? 'online' : 'offline'}{!a.enabled && ' · deshabilitado'}</span>
                                </div>
                                <div className="truncate text-tiny text-default-500">
                                  {a.currentJob ? <>Ejecutando <RunLink label={a.currentJob.definitionName ?? "—"} target={a.currentJob.projectId && a.currentJob.buildId ? { org: a.pool.org, projectId: a.currentJob.projectId, buildId: a.currentJob.buildId } : null} /> · {duration(a.currentJob.assignTime)}</>
                                    : a.lastJobFinished ? `Último job ${timeAgo(a.lastJobFinished)}` : a.osDescription}
                                </div>
                              </div>
                              {a.currentJob ? <ResultChip status="running" /> : a.lastJobResult && <ResultChip result={a.lastJobResult} />}
                            </div>
                          ))}
                        </CardBody>
                      </Card>
                    )
                  })}
                </div>
              )}
            </Tab>
          </Tabs>
        </>
      )}
    </>
  )
}
