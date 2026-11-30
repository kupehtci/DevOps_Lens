import { useState, type ReactNode } from 'react'
import { KindChip, RunLink, targetOf } from '../components/RunDetails'
import { useQuery } from '@tanstack/react-query'
import {
  Card, CardBody, CardHeader, Progress, Tab, Table, TableBody, TableCell, TableColumn, TableHeader, TableRow, Tabs,
} from '@heroui/react'
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api, browserTz, withOrg, type Analytics, type PipelineStat, type ProjectStat } from '../lib/api'
import { useOrgFilter } from '../lib/context'
import { minutes, timeAgo } from '../lib/format'
import { ErrorsBanner, Loading, OrgChip, PageHeader, RefreshButton, ResultChip, Stat } from '../components/Shared'
import { CalendarHeatmap, HourHeatmap, type HeatMetric } from '../components/Heatmaps'
import { ProjectAdmins } from '../components/ProjectAdmins'

// Paleta de estado (good / critical) + neutro para "otras". Siempre acompañada de leyenda y tooltip.
const C = { ok: '#0ca30c', fail: '#d03b3b', other: '#8f8f8a' }
const axisTick = { fontSize: 12, fill: 'hsl(var(--heroui-default-500))' }
const tooltipStyle = { background: 'hsl(var(--heroui-content1))', border: '1px solid hsl(var(--heroui-default-200))', borderRadius: 12 }

export default function AnalyticsPage() {
  const { orgId } = useOrgFilter()
  const [days, setDays] = useState('30')
  const [metric, setMetric] = useState<HeatMetric>('runs')
  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['analytics', orgId, Number(days)],
    queryFn: () => api.get<Analytics>(withOrg('/api/analytics', orgId, { days, tz: browserTz() })),
  })

  return (
    <>
      <PageHeader title="Analíticas" subtitle="Salud y actividad de los pipelines en todas las organizaciones"
        actions={<>
          <Tabs size="sm" selectedKey={days} onSelectionChange={(k) => setDays(String(k))} aria-label="Periodo">
            <Tab key="1" title="24 h" /><Tab key="7" title="7 días" /><Tab key="30" title="30 días" />
            <Tab key="90" title="90 días" /><Tab key="180" title="180 días" />
          </Tabs>
          <RefreshButton loading={isFetching} onPress={() => refetch()} />
        </>} />
      <ErrorsBanner errors={data?.errors} />

      {isLoading || !data ? <Loading label="Calculando analíticas…" /> : (
        <div className="flex flex-col gap-6">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
            <Stat label="Ejecuciones" value={data.total} hint={`${(data.total / Math.max(1, data.days)).toFixed(1)} al día`} />
            <Stat label="Tasa de éxito" value={data.total ? `${data.successRate}%` : '—'}
              tone={!data.total ? undefined : data.successRate >= 90 ? 'success' : data.successRate >= 70 ? 'warning' : 'danger'} />
            <Stat label="Fallidas" value={data.failed} tone={data.failed ? 'danger' : undefined}
              hint={`${data.currentlyBroken.length} pipelines rotos ahora`} />
            <Stat label="Parciales / canceladas" value={`${data.partiallySucceeded} / ${data.canceled}`} />
            <Stat label="Duración media" value={minutes(data.avgDurationMinutes)} />
            <Stat label="Espera media en cola" value={minutes(data.avgQueueMinutes)}
              tone={data.avgQueueMinutes > 5 ? 'warning' : undefined} hint="Desde que se encola hasta que arranca" />
          </div>

          <div className="grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader className="font-semibold">Ejecuciones por día</CardHeader>
              <CardBody className="h-72">
                <ResponsiveContainer>
                  <BarChart data={data.byDay} barCategoryGap="20%">
                    <CartesianGrid vertical={false} stroke="hsl(var(--heroui-default-200))" />
                    <XAxis dataKey="date" tickFormatter={(d: string) => d.slice(5)} tickLine={false} axisLine={{ stroke: 'hsl(var(--heroui-default-300))' }} tick={axisTick} minTickGap={16} />
                    <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={axisTick} width={36} />
                    <Tooltip cursor={{ fill: 'hsl(var(--heroui-default-100))' }} contentStyle={tooltipStyle} />
                    <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="succeeded" name="Correctas" stackId="a" fill={C.ok} stroke="hsl(var(--heroui-content1))" strokeWidth={1} />
                    <Bar dataKey="other" name="Otras" stackId="a" fill={C.other} stroke="hsl(var(--heroui-content1))" strokeWidth={1} />
                    <Bar dataKey="failed" name="Fallidas" stackId="a" fill={C.fail} stroke="hsl(var(--heroui-content1))" strokeWidth={1} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </CardBody>
            </Card>

            <Card>
              <CardHeader className="font-semibold">Éxito por organización</CardHeader>
              <CardBody className="gap-4">
                {data.byOrg.length === 0 && <span className="text-default-500">Sin datos</span>}
                {data.byOrg.map((o) => (
                  <div key={o.org.id}>
                    <div className="mb-1 flex justify-between text-small">
                      <OrgChip org={o.org} />
                      <span className="tabular-nums text-default-600">{o.successRate}% · {o.failed} fallos / {o.total}</span>
                    </div>
                    <Progress aria-label={`Éxito ${o.org.label}`} size="sm" value={o.successRate}
                      color={o.successRate >= 90 ? 'success' : o.successRate >= 70 ? 'warning' : 'danger'} />
                  </div>
                ))}
              </CardBody>
            </Card>
          </div>

          <Card>
            <CardHeader className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold">Mapas de actividad</div>
                <div className="text-tiny text-default-500">Hora local ({browserTz()}). Pasa el ratón por una celda para ver el detalle.</div>
              </div>
              <Tabs size="sm" selectedKey={metric} onSelectionChange={(k) => setMetric(k as HeatMetric)} aria-label="Métrica">
                <Tab key="runs" title="Ejecuciones" /><Tab key="failed" title="Fallos" />
              </Tabs>
            </CardHeader>
            <CardBody className="grid gap-8 xl:grid-cols-[auto_1fr]">
              <div>
                <div className="mb-2 text-small text-default-600">Por día</div>
                <CalendarHeatmap days={data.byDay} metric={metric} />
              </div>
              <div className="min-w-0">
                <div className="mb-2 text-small text-default-600">Por día de la semana y hora de inicio</div>
                <HourHeatmap data={data.hourHeatmap} failed={data.hourHeatmapFailed} metric={metric} />
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHeader className="flex flex-col items-start">
              <span className="font-semibold">Duración media y espera en cola por día</span>
              <span className="text-tiny text-default-500">Si la espera en cola sube, faltan agentes o paralelismo.</span>
            </CardHeader>
            <CardBody className="h-64">
              <ResponsiveContainer>
                <LineChart data={data.byDay}>
                  <CartesianGrid vertical={false} stroke="hsl(var(--heroui-default-200))" />
                  <XAxis dataKey="date" tickFormatter={(d: string) => d.slice(5)} tickLine={false} axisLine={{ stroke: 'hsl(var(--heroui-default-300))' }} tick={axisTick} minTickGap={16} />
                  <YAxis tickLine={false} axisLine={false} tick={axisTick} width={40} unit=" m" />
                  <Tooltip contentStyle={tooltipStyle} formatter={(v) => minutes(Number(v))} />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                  <Line type="monotone" dataKey="avgDurationMinutes" name="Duración media" stroke="var(--series-1)" strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                  <Line type="monotone" dataKey="avgQueueMinutes" name="Espera en cola" stroke="var(--series-2)" strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                </LineChart>
              </ResponsiveContainer>
            </CardBody>
          </Card>

          <Card>
            <CardBody>
              <Tabs aria-label="Detalle" variant="underlined">
                <Tab key="broken" title={`Rotos ahora (${data.currentlyBroken.length})`}>
                  <p className="mb-2 text-small text-default-500">Pipelines cuya última ejecución completada ha fallado. Pulsa en los responsables para avisarles por correo.</p>
                  <PipelineTable rows={data.currentlyBroken} mode="broken" empty="Ningún pipeline roto. 🎉" />
                </Tab>
                <Tab key="top" title="Más fallos">
                  <PipelineTable rows={data.topFailing} mode="failing" empty="No hay fallos en el periodo." />
                </Tab>
                <Tab key="projects" title="Por proyecto">
                  <ProjectTable rows={data.byProject} />
                </Tab>
                <Tab key="active" title="Más activos">
                  <PipelineTable rows={data.mostActive} mode="active" empty="Sin ejecuciones." />
                </Tab>
                <Tab key="slow" title="Más lentos">
                  <PipelineTable rows={data.slowest} mode="slow" empty="Sin datos suficientes." />
                </Tab>
                <Tab key="recent" title={`Fallos recientes (${data.recentFailures.length})`}>
                  <Table aria-label="Fallos recientes" removeWrapper>
                    <TableHeader><TableColumn>PIPELINE</TableColumn><TableColumn>ORGANIZACIÓN / PROYECTO</TableColumn><TableColumn>LANZADO POR</TableColumn><TableColumn>CUÁNDO</TableColumn></TableHeader>
                    <TableBody emptyContent="Sin fallos.">
                      {data.recentFailures.map((r) => (
                        <TableRow key={`${r.org.id}-${r.id}`}>
                          <TableCell><div className="flex items-center gap-2"><KindChip kind={r.kind} /><RunLink label={r.definitionName} url={r.url} target={targetOf(r)} /></div><div className="text-tiny text-default-500">{r.kind === 'release' ? `${r.buildNumber} → ${r.environmentName}` : `#${r.buildNumber}`}</div></TableCell>
                          <TableCell><div className="flex items-center gap-2"><OrgChip org={r.org} /><span className="text-small">{r.projectName}</span></div></TableCell>
                          <TableCell className="text-small">{r.requestedFor}</TableCell>
                          <TableCell className="text-small">{timeAgo(r.finishTime)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Tab>
              </Tabs>
            </CardBody>
          </Card>
        </div>
      )}
    </>
  )
}

type Mode = 'broken' | 'failing' | 'active' | 'slow'
type Col = { key: string; label: string }

const COLUMNS: Record<Mode, Col[]> = {
  broken: [{ key: 'pipeline', label: 'PIPELINE' }, { key: 'where', label: 'ORGANIZACIÓN / PROYECTO' }, { key: 'last', label: 'FALLÓ' },
    { key: 'by', label: 'LANZADO POR' }, { key: 'admins', label: 'RESPONSABLES' }],
  failing: [{ key: 'pipeline', label: 'PIPELINE' }, { key: 'where', label: 'ORGANIZACIÓN / PROYECTO' }, { key: 'fails', label: 'FALLOS' },
    { key: 'rate', label: '% FALLO' }, { key: 'last', label: 'ÚLTIMA' }, { key: 'admins', label: 'RESPONSABLES' }],
  active: [{ key: 'pipeline', label: 'PIPELINE' }, { key: 'where', label: 'ORGANIZACIÓN / PROYECTO' }, { key: 'runs', label: 'EJECUCIONES' },
    { key: 'rate', label: '% FALLO' }, { key: 'dur', label: 'DURACIÓN MEDIA' }, { key: 'last', label: 'ÚLTIMA' }],
  slow: [{ key: 'pipeline', label: 'PIPELINE' }, { key: 'where', label: 'ORGANIZACIÓN / PROYECTO' }, { key: 'dur', label: 'DURACIÓN MEDIA' },
    { key: 'queue', label: 'ESPERA EN COLA' }, { key: 'runs', label: 'EJECUCIONES' }, { key: 'last', label: 'ÚLTIMA' }],
}

function PipelineTable({ rows, mode, empty }: { rows: PipelineStat[]; mode: Mode; empty: string }) {
  const items = rows.map((p) => ({ ...p, key: `${p.org.id}-${p.projectName}-${p.definitionId}` }))
  const cell = (p: PipelineStat, k: string): ReactNode => {
    switch (k) {
      case 'pipeline': return <div className="flex items-center gap-2"><KindChip kind={p.kind} /><RunLink label={p.definitionName} url={p.lastUrl}
        target={!p.projectId ? null : p.kind === 'release'
          ? (p.lastReleaseId && p.lastEnvironmentId ? { org: p.org, projectId: p.projectId, releaseId: p.lastReleaseId, environmentId: p.lastEnvironmentId } : null)
          : (p.lastBuildId ? { org: p.org, projectId: p.projectId, buildId: p.lastBuildId } : null)} /></div>
      case 'where': return <div className="flex items-center gap-2"><OrgChip org={p.org} /><span className="text-small">{p.projectName}</span></div>
      case 'fails': return <span className="tabular-nums">{p.failed} / {p.runs}</span>
      case 'runs': return <span className="tabular-nums">{p.runs}</span>
      case 'rate': return <span className="tabular-nums">{p.failureRate}%</span>
      case 'dur': return <span className="tabular-nums">{minutes(p.avgDurationMinutes)}</span>
      case 'queue': return <span className="tabular-nums">{minutes(p.avgQueueMinutes)}</span>
      case 'by': return <span className="text-small">{p.lastRequestedFor ?? '—'}</span>
      case 'last': return <div className="flex items-center gap-2"><ResultChip result={p.lastResult} /><span className="text-tiny text-default-500">{timeAgo(p.lastRun)}</span></div>
      case 'admins': return <ProjectAdmins org={p.org} projectId={p.projectId} projectName={p.projectName}
        notify={p.lastResult === 'failed' ? { pipeline: p.definitionName, url: p.lastUrl, when: timeAgo(p.lastRun), requestedFor: p.lastRequestedFor } : undefined} />
      default: return null
    }
  }
  return (
    <Table aria-label="Pipelines" removeWrapper>
      <TableHeader columns={COLUMNS[mode]}>{(c) => <TableColumn key={c.key}>{c.label}</TableColumn>}</TableHeader>
      <TableBody items={items} emptyContent={empty}>
        {(p) => <TableRow key={p.key}>{(k) => <TableCell>{cell(p, String(k))}</TableCell>}</TableRow>}
      </TableBody>
    </Table>
  )
}

function ProjectTable({ rows }: { rows: ProjectStat[] }) {
  return (
    <Table aria-label="Proyectos" removeWrapper>
      <TableHeader>
        <TableColumn>PROYECTO</TableColumn><TableColumn>EJECUCIONES</TableColumn><TableColumn>FALLOS</TableColumn>
        <TableColumn>ÉXITO</TableColumn><TableColumn>RESPONSABLES</TableColumn>
      </TableHeader>
      <TableBody emptyContent="Sin ejecuciones.">
        {rows.map((p) => (
          <TableRow key={`${p.org.id}-${p.projectName}`}>
            <TableCell><div className="flex items-center gap-2"><OrgChip org={p.org} /><span className="font-medium">{p.projectName}</span></div></TableCell>
            <TableCell className="tabular-nums">{p.total}</TableCell>
            <TableCell className={`tabular-nums ${p.failed ? 'text-danger' : ''}`}>{p.failed}</TableCell>
            <TableCell className="w-48">
              <div className="flex items-center gap-2">
                <Progress aria-label={`Éxito ${p.projectName}`} size="sm" value={p.successRate}
                  color={p.successRate >= 90 ? 'success' : p.successRate >= 70 ? 'warning' : 'danger'} />
                <span className="w-12 text-right text-tiny tabular-nums">{p.successRate}%</span>
              </div>
            </TableCell>
            <TableCell><ProjectAdmins org={p.org} projectId={p.projectId} projectName={p.projectName} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
