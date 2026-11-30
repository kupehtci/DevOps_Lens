import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Chip, Input, Select, SelectItem, Switch, Tooltip } from '@heroui/react'
import { AlertTriangle, ChevronDown, ChevronRight, Download, ExternalLink, KeyRound, Plug, Search, Share2, ShieldAlert, XCircle } from 'lucide-react'
import { api, withOrg, type Aggregated, type ProjectConnections, type ServiceConnection } from '../lib/api'
import { useOrgFilter } from '../lib/context'
import { Empty, ErrorsBanner, Loading, OrgChip, PageHeader, RefreshButton, Stat } from '../components/Shared'

const TYPES: Record<string, string> = {
  azurerm: 'Azure Resource Manager', azure: 'Azure clásico', github: 'GitHub', githubenterprise: 'GitHub Enterprise',
  git: 'Git', generic: 'Genérica', dockerregistry: 'Docker Registry', kubernetes: 'Kubernetes', sonarqube: 'SonarQube',
  ssh: 'SSH', nuget: 'NuGet', npm: 'npm', externaltfs: 'Azure Repos/TFS', jenkins: 'Jenkins', bitbucket: 'Bitbucket',
  servicefabric: 'Service Fabric', azureservicebus: 'Service Bus', externalnpmregistry: 'npm', externalnugetfeed: 'NuGet',
  'jfrogartifactoryservice': 'JFrog Artifactory', nexusiqserviceconnection: 'Nexus IQ', aws: 'AWS', googlecloudserviceendpoint: 'Google Cloud',
}
const typeLabel = (t: string) => TYPES[t.toLowerCase()] ?? t

const AUTH: Record<string, { label: string; warn?: string }> = {
  serviceprincipal: { label: 'Service principal', warn: 'Usa un secreto o certificado que caduca. Considera migrarla a federación de identidad.' },
  workloadidentityfederation: { label: 'Federación de identidad' },
  managedserviceidentity: { label: 'Identidad administrada' },
  usernamepassword: { label: 'Usuario y contraseña' },
  token: { label: 'Token' },
  personalaccesstoken: { label: 'PAT' },
  installationtoken: { label: 'GitHub App' },
  oauth: { label: 'OAuth' },
  certificate: { label: 'Certificado' },
  none: { label: 'Sin autenticación' },
}
const authOf = (s?: string) => (s ? AUTH[s.toLowerCase()] ?? { label: s } : { label: '—' })
const isSecretSp = (c: ServiceConnection) => c.type.toLowerCase() === 'azurerm' && c.authScheme?.toLowerCase() === 'serviceprincipal'

const csvCell = (v: string) => (/[";\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

export default function ServiceConnectionsPage() {
  const { orgId } = useOrgFilter()
  const [q, setQ] = useState('')
  const [type, setType] = useState('all')
  const [auth, setAuth] = useState('all')
  const [onlyWith, setOnlyWith] = useState(false)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['service-connections', orgId],
    queryFn: () => api.get<Aggregated<ProjectConnections>>(withOrg('/api/service-connections', orgId)),
    staleTime: 5 * 60_000,
  })

  const projects = useMemo(() => data?.items ?? [], [data])
  const all = useMemo(() => projects.flatMap((p) => p.connections), [projects])
  const types = useMemo(() => [...new Set(all.map((c) => c.type))].sort((a, b) => typeLabel(a).localeCompare(typeLabel(b))), [all])
  const auths = useMemo(() => [...new Set(all.map((c) => c.authScheme ?? ''))].filter(Boolean).sort(), [all])

  const filtering = !!q || type !== 'all' || auth !== 'all'
  const visible = useMemo(() => {
    const t = q.toLowerCase()
    const match = (c: ServiceConnection) =>
      (type === 'all' || c.type === type) && (auth === 'all' || c.authScheme === auth) &&
      (!t || [c.name, c.type, typeLabel(c.type), c.target, c.url, c.createdBy, c.description].some((s) => s?.toLowerCase().includes(t)))
    return projects
      .map((p) => {
        const projMatch = !!q && [p.projectName, p.org.label].some((s) => s.toLowerCase().includes(q.toLowerCase()))
        const conns = p.connections.filter((c) => match(c) || (projMatch && type === 'all' && auth === 'all'))
        return { p, conns, show: filtering ? conns.length > 0 || (projMatch && type === 'all' && auth === 'all') : !onlyWith || p.connections.length > 0 || !!p.error }
      })
      .filter((x) => x.show)
  }, [projects, q, type, auth, onlyWith, filtering])

  const key = (p: ProjectConnections) => `${p.org.id}-${p.projectId}`
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const allOpen = visible.length > 0 && visible.every(({ p }) => open.has(key(p)))

  const exportCsv = () => {
    const head = ['Organización', 'Proyecto', 'Nombre', 'Tipo', 'Autenticación', 'Destino', 'URL', 'Estado', 'Compartida con', 'Creada por']
    const lines = visible.flatMap(({ p, conns }) => conns.map((c) => [p.org.label, p.projectName, c.name, typeLabel(c.type),
      authOf(c.authScheme).label, c.target ?? '', c.url ?? '', c.isReady ? 'OK' : 'Con error', c.sharedWith.join(', '), c.createdBy ?? '']
      .map(csvCell).join(';')))
    const blob = new Blob(['﻿' + [head.join(';'), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'service-connections.csv'
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const noAccess = projects.filter((p) => p.error).length

  return (
    <>
      <PageHeader title="Service connections" subtitle="Conexiones de servicio configuradas en cada proyecto"
        actions={<RefreshButton loading={isFetching} onPress={() => refetch()} />} />
      <ErrorsBanner errors={data?.errors} />

      {isLoading ? <Loading label="Leyendo service connections de todos los proyectos…" /> : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-5">
            <Stat label="Proyectos" value={projects.length} />
            <Stat label="Con service connections" value={projects.filter((p) => p.connections.length).length} />
            <Stat label="Service connections" value={all.length} />
            <Stat label="Con error" value={all.filter((c) => !c.isReady).length} tone={all.some((c) => !c.isReady) ? 'danger' : undefined} />
            <Stat label="Azure con secreto" value={all.filter(isSecretSp).length} tone={all.some(isSecretSp) ? 'warning' : undefined} />
          </div>

          <div className="mb-4 flex flex-wrap items-center gap-3">
            <Input className="max-w-xs" size="sm" placeholder="Nombre, proyecto, suscripción, URL…" startContent={<Search size={16} />}
              value={q} onValueChange={setQ} isClearable onClear={() => setQ('')} />
            <Select aria-label="Tipo" size="sm" className="w-56" selectedKeys={[type]} onSelectionChange={(k) => setType((Array.from(k)[0] as string) ?? 'all')}
              items={[{ key: 'all', label: 'Todos los tipos' }, ...types.map((t) => ({ key: t, label: typeLabel(t) }))]}>
              {(i) => <SelectItem key={i.key}>{i.label}</SelectItem>}
            </Select>
            <Select aria-label="Autenticación" size="sm" className="w-56" selectedKeys={[auth]} onSelectionChange={(k) => setAuth((Array.from(k)[0] as string) ?? 'all')}
              items={[{ key: 'all', label: 'Cualquier autenticación' }, ...auths.map((a) => ({ key: a, label: authOf(a).label }))]}>
              {(i) => <SelectItem key={i.key}>{i.label}</SelectItem>}
            </Select>
            <Switch size="sm" isSelected={onlyWith} onValueChange={setOnlyWith} isDisabled={filtering}>
              <span className="text-small">Ocultar proyectos sin conexiones</span>
            </Switch>
            <div className="ml-auto flex gap-2">
              <Button size="sm" variant="flat" onPress={() => setOpen(allOpen ? new Set() : new Set(visible.map(({ p }) => key(p))))}>
                {allOpen ? 'Contraer todo' : 'Expandir todo'}
              </Button>
              <Button size="sm" variant="flat" startContent={<Download size={14} />} onPress={exportCsv} isDisabled={!all.length}>CSV</Button>
            </div>
          </div>

          {noAccess > 0 && (
            <div className="mb-3 flex items-center gap-2 text-small text-warning">
              <ShieldAlert size={14} /> En {noAccess} proyecto(s) no se han podido leer las conexiones. El PAT necesita el permiso «Service Connections (Read)».
            </div>
          )}

          {visible.length === 0 ? <Empty>No hay service connections que coincidan.</Empty> : (
            <div className="flex flex-col gap-2">
              {visible.map(({ p, conns }) => {
                const k = key(p)
                const isOpen = open.has(k) || (filtering && conns.length > 0)
                const byType = Object.entries(p.connections.reduce<Record<string, number>>((acc, c) => ({ ...acc, [c.type]: (acc[c.type] ?? 0) + 1 }), {}))
                const broken = p.connections.filter((c) => !c.isReady).length
                return (
                  <div key={k} className="rounded-large bg-content1 shadow-small">
                    <button type="button" onClick={() => toggle(k)} aria-expanded={isOpen}
                      className="flex w-full flex-wrap items-center gap-3 rounded-large px-4 py-3 text-left hover:bg-default-50">
                      {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                      <span className="font-medium">{p.projectName}</span>
                      <OrgChip org={p.org} />
                      <Chip size="sm" variant="flat" color={p.connections.length ? 'primary' : 'default'} startContent={<Plug size={12} className="ml-1" />}>
                        {p.connections.length}
                      </Chip>
                      {broken > 0 && <Chip size="sm" variant="flat" color="danger" startContent={<XCircle size={12} className="ml-1" />}>{broken} con error</Chip>}
                      {p.error && <Tooltip content={p.error}><Chip size="sm" variant="flat" color="warning" startContent={<ShieldAlert size={12} className="ml-1" />}>Sin acceso</Chip></Tooltip>}
                      <span className="ml-auto hidden flex-wrap justify-end gap-1 md:flex">
                        {byType.slice(0, 5).map(([t, n]) => <span key={t} className="rounded-small bg-default-100 px-1.5 py-0.5 text-tiny text-default-600">{typeLabel(t)} · {n}</span>)}
                        {byType.length > 5 && <span className="text-tiny text-default-400">+{byType.length - 5}</span>}
                      </span>
                    </button>
                    {isOpen && (
                      <div className="border-t border-divider px-4 py-3">
                        {p.error ? <div className="text-small text-warning">{p.error}</div>
                          : conns.length === 0 ? <div className="text-small text-default-500">Este proyecto no tiene service connections.</div>
                            : <ConnectionsTable conns={conns} />}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}
    </>
  )
}

function ConnectionsTable({ conns }: { conns: ServiceConnection[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[760px] text-left text-small">
        <thead>
          <tr className="text-tiny text-default-500">
            <th className="py-1 pr-3 font-semibold">NOMBRE</th><th className="py-1 pr-3 font-semibold">TIPO</th>
            <th className="py-1 pr-3 font-semibold">AUTENTICACIÓN</th><th className="py-1 pr-3 font-semibold">DESTINO</th>
            <th className="py-1 pr-3 font-semibold">ESTADO</th><th className="py-1 pr-3 font-semibold">CREADA POR</th>
          </tr>
        </thead>
        <tbody>
          {conns.map((c) => {
            const a = authOf(c.authScheme)
            const warn = isSecretSp(c) ? a.warn : undefined
            return (
              <tr key={c.id} className="border-t border-divider align-top">
                <td className="py-2 pr-3">
                  <div className="flex items-center gap-1">
                    {c.webUrl ? <a href={c.webUrl} target="_blank" rel="noreferrer" className="font-medium hover:text-primary">{c.name}</a> : <span className="font-medium">{c.name}</span>}
                    {c.webUrl && <ExternalLink size={11} className="text-default-400" />}
                  </div>
                  {c.description && <div className="line-clamp-1 max-w-xs text-tiny text-default-500">{c.description}</div>}
                  {c.sharedWith.length > 0 && (
                    <Tooltip content={`También en: ${c.sharedWith.join(', ')}`}>
                      <span className="mt-1 inline-flex items-center gap-1 text-tiny text-default-500"><Share2 size={11} /> Compartida con {c.sharedWith.length} proyecto(s)</span>
                    </Tooltip>
                  )}
                </td>
                <td className="py-2 pr-3">{typeLabel(c.type)}</td>
                <td className="py-2 pr-3">
                  {warn ? (
                    <Tooltip content={warn} className="max-w-xs">
                      <span className="inline-flex items-center gap-1 text-warning-600 dark:text-warning"><KeyRound size={13} />{a.label}</span>
                    </Tooltip>
                  ) : a.label}
                </td>
                <td className="max-w-xs py-2 pr-3">
                  {c.target && <div className="truncate">{c.target}</div>}
                  {c.url && <div className="truncate font-mono text-tiny text-default-500" title={c.url}>{c.url}</div>}
                  {!c.target && !c.url && <span className="text-default-400">—</span>}
                </td>
                <td className="py-2 pr-3">
                  {c.isReady
                    ? <span className="text-default-600">Correcta</span>
                    : <span className="inline-flex items-center gap-1 text-danger"><AlertTriangle size={13} />Con error</span>}
                </td>
                <td className="py-2 pr-3 text-default-600">{c.createdBy ?? '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
