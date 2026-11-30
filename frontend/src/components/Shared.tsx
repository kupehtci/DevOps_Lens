import type { ReactNode } from 'react'
import { Alert, Button, Chip, Select, SelectItem, Spinner } from '@heroui/react'
import { CheckCircle2, CircleDashed, Clock, Loader2, RefreshCw, XCircle, AlertTriangle, Ban, Hourglass } from 'lucide-react'
import type { OrgError, OrgRef } from '../lib/api'
import { useOrgFilter, useOrganizations } from '../lib/context'

export function OrgChip({ org }: { org: OrgRef }) {
  return (
    <Chip size="sm" variant="flat" startContent={
      <span className="ml-1 inline-block h-2 w-2 rounded-full" style={{ background: org.color ?? '#0078d4' }} />
    }>
      {org.label}
    </Chip>
  )
}

/** Resultado/estado de una ejecución: siempre icono + texto (nunca sólo color). */
export function ResultChip({ status, result }: { status?: string; result?: string | null }) {
  const key = result ?? status ?? ''
  const map: Record<string, { label: string; color: 'success' | 'danger' | 'warning' | 'default' | 'primary'; icon: ReactNode }> = {
    succeeded: { label: 'Correcta', color: 'success', icon: <CheckCircle2 size={14} /> },
    failed: { label: 'Fallida', color: 'danger', icon: <XCircle size={14} /> },
    partiallySucceeded: { label: 'Parcial', color: 'warning', icon: <AlertTriangle size={14} /> },
    canceled: { label: 'Cancelada', color: 'default', icon: <Ban size={14} /> },
    inProgress: { label: 'En curso', color: 'primary', icon: <Loader2 size={14} className="animate-spin" /> },
    running: { label: 'En curso', color: 'primary', icon: <Loader2 size={14} className="animate-spin" /> },
    notStarted: { label: 'En cola', color: 'default', icon: <Clock size={14} /> },
    queued: { label: 'En cola', color: 'default', icon: <Clock size={14} /> },
    cancelling: { label: 'Cancelando', color: 'default', icon: <Ban size={14} /> },
    waitingApproval: { label: 'Esperando aprobación', color: 'warning', icon: <Hourglass size={14} /> },
  }
  const m = map[key] ?? { label: key || '—', color: 'default' as const, icon: <CircleDashed size={14} /> }
  return <Chip size="sm" variant="flat" color={m.color} startContent={m.icon}>{m.label}</Chip>
}

export function ErrorsBanner({ errors }: { errors?: OrgError[] }) {
  if (!errors?.length) return null
  return (
    <Alert color="warning" variant="faded" className="mb-4"
      title={`No se pudieron leer ${errors.length} organización(es)`}
      description={<ul className="list-disc pl-4">{errors.map((e) => <li key={e.org.id}><b>{e.org.label}</b>: {e.message}</li>)}</ul>} />
  )
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold">{title}</h1>
        {subtitle && <p className="text-small text-default-500">{subtitle}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </div>
  )
}

export function OrgSelect() {
  const { orgId, setOrgId } = useOrgFilter()
  const { data: orgs = [] } = useOrganizations()
  const items = [{ id: '__all', label: 'Todas las organizaciones' }, ...orgs.map((o) => ({ id: o.id, label: o.displayName || o.name }))]
  return (
    <Select aria-label="Organización" size="sm" className="w-64" items={items}
      selectedKeys={[orgId && orgs.some((o) => o.id === orgId) ? orgId : '__all']}
      onSelectionChange={(keys) => {
        const k = Array.from(keys)[0] as string | undefined
        setOrgId(!k || k === '__all' ? null : k)
      }}>
      {(i) => <SelectItem key={i.id}>{i.label}</SelectItem>}
    </Select>
  )
}

export function RefreshButton({ onPress, loading }: { onPress: () => void; loading?: boolean }) {
  return (
    <Button size="sm" variant="flat" onPress={onPress} isLoading={loading} startContent={!loading && <RefreshCw size={14} />}>
      Actualizar
    </Button>
  )
}

export function Loading({ label = 'Consultando Azure DevOps…' }: { label?: string }) {
  return <div className="flex justify-center py-16"><Spinner label={label} /></div>
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="py-12 text-center text-default-500">{children}</div>
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'danger' | 'success' | 'warning' }) {
  const color = tone === 'danger' ? 'text-danger' : tone === 'success' ? 'text-success' : tone === 'warning' ? 'text-warning' : ''
  return (
    <div className="rounded-large border border-default-200 bg-content1 p-4">
      <div className="text-small text-default-500">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${color}`}>{value}</div>
      {hint && <div className="mt-1 text-tiny text-default-400">{hint}</div>}
    </div>
  )
}
