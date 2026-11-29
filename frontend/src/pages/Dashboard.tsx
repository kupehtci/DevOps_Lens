import { useQuery } from '@tanstack/react-query'
import { useOpenRun } from '../components/RunDetails'
import { Link } from 'react-router-dom'
import { Alert, Button, Card, CardBody, CardHeader } from '@heroui/react'
import { AlertTriangle, ExternalLink, Plus } from 'lucide-react'
import { api, browserTz, withOrg, type Analytics, type OrgOverview } from '../lib/api'
import { useOrganizations } from '../lib/context'
import { daysUntil } from '../lib/format'
import { Empty, Loading, PageHeader, RefreshButton, ResultChip, Stat } from '../components/Shared'
import { timeAgo } from '../lib/format'

export default function DashboardPage() {
  const openRun = useOpenRun()
  const { data: orgs } = useOrganizations()
  const overview = useQuery({
    queryKey: ['overview'], queryFn: () => api.get<{ orgs: OrgOverview[] }>('/api/overview'),
    refetchInterval: 30000, enabled: !!orgs?.length,
  })
  const analytics = useQuery({
    queryKey: ['analytics', null, 1], queryFn: () => api.get<Analytics>(withOrg('/api/analytics', null, { days: 1, tz: browserTz() })),
    enabled: !!orgs?.length,
  })

  if (orgs && orgs.length === 0) {
    return (
      <>
        <PageHeader title="Resumen" />
        <Empty>
          <p className="mb-4">Todavía no has añadido ninguna organización de Azure DevOps.</p>
          <Button as={Link} to="/organizations" color="primary" startContent={<Plus size={16} />}>Añadir organización</Button>
        </Empty>
      </>
    )
  }

  const rows = overview.data?.orgs ?? []
  const sum = (f: (o: OrgOverview) => number) => rows.reduce((a, o) => a + f(o), 0)
  const expiring = (orgs ?? []).filter((o) => { const d = daysUntil(o.patExpiresAt); return d !== null && d <= 14 })
  const invalid = (orgs ?? []).filter((o) => !o.isValid)

  return (
    <>
      <PageHeader title="Resumen" subtitle="Estado global de todas tus organizaciones"
        actions={<RefreshButton loading={overview.isFetching} onPress={() => { overview.refetch(); analytics.refetch() }} />} />

      {(expiring.length > 0 || invalid.length > 0) && (
        <div className="mb-4 flex flex-col gap-2">
          {expiring.map((o) => {
            const d = daysUntil(o.patExpiresAt)!
            return <Alert key={o.id} color={d < 0 ? 'danger' : 'warning'} icon={<AlertTriangle />}
              title={`El PAT de ${o.displayName || o.name} ${d < 0 ? `caducó hace ${-d} días` : `caduca en ${d} días`}`} />
          })}
          {invalid.map((o) => <Alert key={o.id + 'i'} color="danger" title={`${o.displayName || o.name}: ${o.lastError ?? 'conexión no válida'}`} />)}
        </div>
      )}

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-6">
        <Stat label="Organizaciones" value={orgs?.length ?? '—'} />
        <Stat label="Proyectos" value={overview.data ? sum((o) => o.projects) : '—'} />
        <Stat label="Jobs en ejecución" value={overview.data ? sum((o) => o.runningJobs) : '—'} />
        <Stat label="Jobs en cola" value={overview.data ? sum((o) => o.queuedJobs) : '—'} tone={sum((o) => o.queuedJobs) > 5 ? 'warning' : undefined} />
        <Stat label="Agentes offline" value={overview.data ? sum((o) => o.agentsOffline) : '—'} tone={sum((o) => o.agentsOffline) > 0 ? 'warning' : undefined}
          hint="Agentes self-hosted" />
        <Stat label="Fallos (24 h)" value={analytics.data?.failed ?? '—'} tone={(analytics.data?.failed ?? 0) > 0 ? 'danger' : 'success'}
          hint={analytics.data ? `${analytics.data.successRate}% éxito de ${analytics.data.total}` : undefined} />
      </div>

      {overview.isLoading ? <Loading /> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((o) => (
            <Card key={o.org.id} className="border-t-4" style={{ borderTopColor: o.org.color ?? '#0078d4' }}>
              <CardHeader className="flex justify-between">
                <div>
                  <div className="font-semibold">{o.org.label}</div>
                  <div className="text-tiny text-default-500">{o.org.name}</div>
                </div>
                <Button as="a" href={`https://dev.azure.com/${o.org.name}`} target="_blank" isIconOnly size="sm" variant="light" aria-label="Abrir en Azure DevOps">
                  <ExternalLink size={14} />
                </Button>
              </CardHeader>
              <CardBody className="pt-0">
                {!o.ok ? <Alert color="danger" title={o.error} /> : (
                  <div className="grid grid-cols-3 gap-3 text-center">
                    <Mini label="Proyectos" v={o.projects} />
                    <Mini label="Ejecutando" v={o.runningJobs} />
                    <Mini label="En cola" v={o.queuedJobs} />
                    <Mini label="Online" v={o.agentsOnline} />
                    <Mini label="Ocupados" v={o.agentsBusy} />
                    <Mini label="Offline" v={o.agentsOffline} warn={o.agentsOffline > 0} />
                  </div>
                )}
              </CardBody>
            </Card>
          ))}
        </div>
      )}

      {analytics.data && analytics.data.recentFailures.length > 0 && (
        <Card className="mt-6">
          <CardHeader className="font-semibold">Últimos fallos (24 h)</CardHeader>
          <CardBody className="gap-2 pt-0">
            {analytics.data.recentFailures.slice(0, 8).map((r) => (
              <button type="button" key={`${r.org.id}-${r.id}`}
                onClick={() => r.projectId ? openRun({ org: r.org, projectId: r.projectId, buildId: r.id }) : window.open(r.url, '_blank', 'noreferrer')}
                className="flex items-center justify-between gap-3 rounded-medium p-2 text-left hover:bg-default-100">
                <div className="min-w-0">
                  <div className="truncate font-medium">{r.definitionName} <span className="text-default-400">#{r.buildNumber}</span></div>
                  <div className="truncate text-tiny text-default-500">{r.org.label} / {r.projectName} · {timeAgo(r.finishTime)}</div>
                </div>
                <ResultChip result={r.result} />
              </button>
            ))}
            <Button as={Link} to="/analytics" variant="light" size="sm" className="self-start">Ver analíticas</Button>
          </CardBody>
        </Card>
      )}
    </>
  )
}

function Mini({ label, v, warn }: { label: string; v: number; warn?: boolean }) {
  return (
    <div className="rounded-medium bg-default-100 p-2">
      <div className={`text-lg font-semibold tabular-nums ${warn ? 'text-warning' : ''}`}>{v}</div>
      <div className="text-tiny text-default-500">{label}</div>
    </div>
  )
}

