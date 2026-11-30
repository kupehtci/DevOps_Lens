import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Button, Checkbox, Chip, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Progress, Select,
  SelectItem, Spinner, Switch, Tab, Tabs, Textarea, Tooltip,
} from '@heroui/react'
import {
  AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, CircleSlash, Copy, History, ListChecks, Mail, MinusCircle, PlusCircle, RotateCcw,
  Search, Undo2, User, UserMinus, UserPlus, Users, X, XCircle,
} from 'lucide-react'
import {
  api, withOrg, type AccessApplyOp, type AccessApplyResult, type AccessBatch, type AccessOpResult, type AccessPlan,
  type AccessProjectGroups, type AccessSubject, type AccessTarget, type Aggregated, type DevOpsUser, type PlanCellState, type Project,
  type SubjectGroup,
} from '../lib/api'
import { useOrgFilter, useOrganizations } from '../lib/context'
import { dateTime, timeAgo } from '../lib/format'
import { Loading, PageHeader } from '../components/Shared'

const CHUNK = 50
const LICENSES = [
  { k: 'stakeholder', l: 'Stakeholder (gratuita)' },
  { k: 'express', l: 'Basic' },
  { k: 'advanced', l: 'Basic + Test Plans' },
]

interface Picked { key: string; name: string; email?: string | null; kind: 'user' | 'group' }

// =====================================================================================================================

export default function AccessPage() {
  const { orgId: globalOrg } = useOrgFilter()
  const { data: orgs = [] } = useOrganizations()
  const [picked, setPicked] = useState<string | null>(null)
  const [tab, setTab] = useState('add')
  const orgId = picked ?? (orgs.some((o) => o.id === globalOrg) ? globalOrg : orgs[0]?.id) ?? null

  return (
    <>
      <PageHeader title="Accesos" subtitle="Altas y bajas masivas de usuarios en grupos de proyecto"
        actions={
          <Select aria-label="Organización" size="sm" className="w-64" selectedKeys={orgId ? [orgId] : []} disallowEmptySelection
            onSelectionChange={(k) => setPicked((Array.from(k)[0] as string) ?? null)}
            items={orgs.map((o) => ({ id: o.id, label: o.displayName || o.name }))}>
            {(o) => <SelectItem key={o.id}>{o.label}</SelectItem>}
          </Select>
        } />

      <Alert color="warning" variant="faded" className="mb-4" icon={<AlertTriangle size={18} />}
        title="Esta vista modifica Azure DevOps"
        description="Antes de aplicar nada verás el detalle de cada cambio. Todo queda registrado en el historial y se puede deshacer." />

      {!orgId ? <div className="text-default-500">Añade una organización para empezar.</div> : (
        <Tabs aria-label="Modo" selectedKey={tab} onSelectionChange={(k) => setTab(String(k))} variant="underlined" className="mb-2" destroyInactiveTabPanel={false}>
          <Tab key="add" title={<span className="flex items-center gap-2"><UserPlus size={16} />Dar acceso</span>}>
            <AddFlow key={orgId} orgId={orgId} />
          </Tab>
          <Tab key="clone" title={<span className="flex items-center gap-2"><Copy size={16} />Igual que…</span>}>
            <CloneFlow key={orgId} orgId={orgId} />
          </Tab>
          <Tab key="remove" title={<span className="flex items-center gap-2"><UserMinus size={16} />Quitar accesos</span>}>
            <RemoveFlow key={orgId} orgId={orgId} />
          </Tab>
          <Tab key="history" title={<span className="flex items-center gap-2"><History size={16} />Historial</span>}>
            <HistoryView orgId={orgId} />
          </Tab>
        </Tabs>
      )}
    </>
  )
}

// ------------------------------------------------------------------------------------------------------ bloques comunes

function Step({ n, title, hint, children }: { n: number; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-large border border-default-200 bg-content1 p-4">
      <div className="mb-3 flex items-baseline gap-2">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-tiny font-semibold text-primary-foreground">{n}</span>
        <h2 className="font-semibold">{title}</h2>
        {hint && <span className="text-small text-default-500">{hint}</span>}
      </div>
      {children}
    </section>
  )
}

function usePlan(orgId: string) {
  return useMutation({
    mutationFn: (body: { action: 'add' | 'remove'; subjects: string[]; targets: AccessTarget[] }) =>
      api.post<AccessPlan>(`/api/access/${orgId}/plan`, body),
  })
}

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

/** Buscador de usuarios y grupos (Entra ID incluido) con opción de pegar una lista de emails. */
function SubjectPicker({ orgId, value, onChange, single, allowPaste, placeholder }: {
  orgId: string; value: Picked[]; onChange: (v: Picked[]) => void; single?: boolean; allowPaste?: boolean; placeholder?: string
}) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [paste, setPaste] = useState('')
  const [showPaste, setShowPaste] = useState(false)
  const [showList, setShowList] = useState(false)
  const [allChips, setAllChips] = useState(false)
  const dq = useDebounced(q.trim())
  const { data = [], isFetching, error } = useQuery({
    queryKey: ['access-subjects', orgId, dq], enabled: dq.length >= 2,
    queryFn: () => api.get<AccessSubject[]>(withOrg(`/api/access/${orgId}/subjects`, null, { q: dq })),
  })

  const add = (items: Picked[]) => {
    const keys = new Set(value.map((v) => v.key.toLowerCase()))
    const fresh = items.filter((i) => !keys.has(i.key.toLowerCase()))
    onChange(single ? items.slice(0, 1) : [...value, ...fresh])
  }
  const pick = (s: AccessSubject) => {
    if (!s.descriptor) return
    add([{ key: s.descriptor, name: s.name, email: s.email, kind: s.kind }])
    setQ(''); setOpen(false)
  }
  const addPasted = () => {
    const items = [...new Set(paste.split(/[\s,;]+/).map((x) => x.trim()).filter((x) => x.length > 2))]
    add(items.map((x) => ({ key: x, name: x, email: x.includes('@') ? x : null, kind: 'user' as const })))
    setPaste(''); setShowPaste(false)
  }

  return (
    <div className="flex flex-col gap-2">
      {!(single && value.length) && (
        <div className="relative max-w-xl">
          <Input size="sm" placeholder={placeholder ?? 'Busca por nombre o email (usuarios y grupos de Entra ID)…'}
            startContent={<Search size={16} />} endContent={isFetching ? <Spinner size="sm" /> : null}
            value={q} onValueChange={(v) => { setQ(v); setOpen(true) }} onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)} />
          {open && dq.length >= 2 && (
            <div className="absolute z-30 mt-1 max-h-80 w-full overflow-auto rounded-medium border border-default-200 bg-content1 p-1 shadow-large">
              {error && <div className="p-2 text-small text-danger">{(error as Error).message}</div>}
              {!isFetching && !error && data.length === 0 && <div className="p-2 text-small text-default-500">Sin resultados.</div>}
              {data.map((s) => (
                <button key={s.descriptor} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(s)}
                  className="flex w-full items-center gap-2 rounded-small px-2 py-1.5 text-left hover:bg-default-100">
                  {s.kind === 'group' ? <Users size={16} className="shrink-0 text-secondary" /> : <User size={16} className="shrink-0 text-default-400" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-small">{s.name}</span>
                    {s.email && <span className="block truncate text-tiny text-default-500">{s.email}</span>}
                  </span>
                  {s.kind === 'group' && <Chip size="sm" variant="flat" color="secondary">Grupo</Chip>}
                  {s.origin && <span className="text-tiny uppercase text-default-400">{s.origin}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {allowPaste && !single && (showPaste ? (
        <div className="flex max-w-xl flex-col gap-2">
          <Textarea size="sm" minRows={3} placeholder={'ana.garcia@empresa.com\nluis.perez@empresa.com, …'} value={paste} onValueChange={setPaste}
            description="Uno por línea o separados por comas. Los que no estén en la organización se podrán invitar." />
          <div className="flex gap-2">
            <Button size="sm" color="primary" onPress={addPasted} isDisabled={!paste.trim()}>Añadir a la lista</Button>
            <Button size="sm" variant="light" onPress={() => setShowPaste(false)}>Cancelar</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <button type="button" className="flex w-fit items-center gap-1 text-small text-primary" onClick={() => setShowList(true)}>
            <ListChecks size={14} /> Elegir de los usuarios de la organización
          </button>
          <button type="button" className="flex w-fit items-center gap-1 text-small text-primary" onClick={() => setShowPaste(true)}>
            <Mail size={14} /> Pegar una lista de emails
          </button>
        </div>
      ))}
      {showList && <OrgUserPicker orgId={orgId} already={value} onClose={() => setShowList(false)} onPick={(items) => { add(items); setShowList(false) }} />}

      {value.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {(allChips ? value : value.slice(0, MAX_CHIPS)).map((v) => (
            <Chip key={v.key} variant="flat" color={v.kind === 'group' ? 'secondary' : 'default'} onClose={() => onChange(value.filter((x) => x.key !== v.key))}
              startContent={v.kind === 'group' ? <Users size={13} className="ml-1" /> : <User size={13} className="ml-1" />}>
              {v.name}
            </Chip>
          ))}
          {!allChips && value.length > MAX_CHIPS && (
            <button type="button" className="text-tiny text-primary" onClick={() => setAllChips(true)}>y {value.length - MAX_CHIPS} más…</button>
          )}
          {!single && value.length > 1 && (
            <button type="button" className="text-tiny text-default-500 hover:text-danger" onClick={() => onChange([])}>Quitar todos ({value.length})</button>
          )}
        </div>
      )}
    </div>
  )
}

const MAX_CHIPS = 12
const INACTIVE_DAYS = 90

/** Lista completa de usuarios de la organización con filtros y «seleccionar todos los filtrados». */
function OrgUserPicker({ orgId, already, onPick, onClose }: {
  orgId: string; already: Picked[]; onPick: (p: Picked[]) => void; onClose: () => void
}) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['users', orgId], queryFn: () => api.get<Aggregated<DevOpsUser>>(withOrg('/api/users', orgId)),
  })
  const [q, setQ] = useState('')
  const [level, setLevel] = useState('all')
  const [activeOnly, setActiveOnly] = useState(false)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const taken = useMemo(() => new Set(already.map((a) => a.key)), [already])
  const users = useMemo(() => (data?.items ?? []).filter((u) => u.org.id === orgId && u.descriptor), [data, orgId])
  const levels = useMemo(() => [...new Set(users.map((u) => u.accessLevel).filter(Boolean))] as string[], [users])
  const active = (u: DevOpsUser) => !!u.lastAccessedDate && Date.now() - new Date(u.lastAccessedDate).getTime() <= INACTIVE_DAYS * 86400000
  const rows = useMemo(() => {
    const t = q.toLowerCase()
    return users.filter((u) => (level === 'all' || u.accessLevel === level) && (!activeOnly || active(u)) &&
      (!t || [u.displayName, u.email, u.principalName].some((x) => x?.toLowerCase().includes(t))))
  }, [users, q, level, activeOnly])
  const selectable = rows.filter((u) => !taken.has(u.descriptor!))
  const allOn = selectable.length > 0 && selectable.every((u) => sel.has(u.descriptor!))
  const setMany = (us: DevOpsUser[], on: boolean) => {
    setSel((prev) => { const n = new Set(prev); us.forEach((u) => (on ? n.add(u.descriptor!) : n.delete(u.descriptor!))); return n })
  }
  const [limit, setLimit] = useState(200)

  return (
    <Modal isOpen onOpenChange={(o) => { if (!o) onClose() }} size="4xl" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader className="flex flex-col gap-1">
          Usuarios de la organización
          <span className="text-small font-normal text-default-500">Marca los que quieras o selecciona todos los que cumplan el filtro.</span>
        </ModalHeader>
        <ModalBody>
          <div className="flex flex-wrap items-center gap-3">
            <Input size="sm" className="max-w-xs" placeholder="Nombre, email…" startContent={<Search size={14} />} value={q}
              onValueChange={(v) => { setQ(v); setLimit(200) }} isClearable onClear={() => setQ('')} />
            <Select aria-label="Nivel de acceso" size="sm" className="w-52" selectedKeys={[level]} disallowEmptySelection
              items={[{ k: 'all', l: 'Todos los niveles' }, ...levels.map((l) => ({ k: l, l }))]}
              onSelectionChange={(k) => setLevel((Array.from(k)[0] as string) ?? 'all')}>
              {(i) => <SelectItem key={i.k}>{i.l}</SelectItem>}
            </Select>
            <Switch size="sm" isSelected={activeOnly} onValueChange={setActiveOnly}>Sólo activos ({INACTIVE_DAYS} días)</Switch>
          </div>
          {error && <Alert color="danger" variant="faded" title={(error as Error).message} />}
          {isLoading ? <Loading /> : (
            <div className="overflow-auto rounded-medium border border-default-200">
              <table className="w-full text-left text-small" aria-label="Usuarios">
                <thead className="sticky top-0 z-10 bg-default-100 text-tiny text-default-500">
                  <tr>
                    <th className="w-10 px-3 py-2">
                      <input type="checkbox" aria-label="Seleccionar todos los filtrados" className="h-4 w-4 accent-[hsl(var(--heroui-primary))]"
                        checked={allOn} disabled={!selectable.length} onChange={(e) => setMany(selectable, e.target.checked)} />
                    </th>
                    <th className="px-3 py-2 font-semibold">USUARIO</th>
                    <th className="px-3 py-2 font-semibold">NIVEL DE ACCESO</th>
                    <th className="px-3 py-2 font-semibold">ÚLTIMO ACCESO</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 && <tr><td colSpan={4} className="py-8 text-center text-default-400">Ningún usuario cumple el filtro.</td></tr>}
                  {rows.slice(0, limit).map((u) => {
                    const done = taken.has(u.descriptor!)
                    return (
                      <tr key={u.descriptor} className={`border-t border-divider ${done ? 'opacity-50' : 'cursor-pointer hover:bg-default-50'}`}
                        onClick={() => !done && setMany([u], !sel.has(u.descriptor!))}>
                        <td className="px-3 py-1.5">
                          <input type="checkbox" aria-label={u.displayName} className="h-4 w-4 accent-[hsl(var(--heroui-primary))]" disabled={done}
                            checked={done || sel.has(u.descriptor!)} onChange={() => {}} />
                        </td>
                        <td className="px-3 py-1.5">
                          <div>{u.displayName}{done && <span className="ml-2 text-tiny text-default-400">ya en la lista</span>}</div>
                          <div className="text-tiny text-default-500">{u.email ?? u.principalName}</div>
                        </td>
                        <td className="px-3 py-1.5 text-default-600">{u.accessLevel ?? '—'}</td>
                        <td className={`px-3 py-1.5 ${active(u) ? '' : 'text-warning'}`}>{u.lastAccessedDate ? timeAgo(u.lastAccessedDate) : 'Nunca'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              {rows.length > limit && (
                <button type="button" className="w-full border-t border-divider py-2 text-small text-primary" onClick={() => setLimit(limit + 500)}>
                  Mostrar más ({rows.length - limit} restantes; «seleccionar todos» ya los incluye)
                </button>
              )}
            </div>
          )}
        </ModalBody>
        <ModalFooter className="items-center">
          <span className="mr-auto text-small text-default-500">
            {sel.size} seleccionados · {rows.length} de {users.length} usuarios con el filtro actual
          </span>
          <Button variant="light" onPress={onClose}>Cancelar</Button>
          <Button color="primary" isDisabled={!sel.size}
            onPress={() => onPick(users.filter((u) => sel.has(u.descriptor!)).map((u) => ({ key: u.descriptor!, name: u.displayName, email: u.email ?? u.principalName, kind: 'user' as const })))}>
            Añadir {sel.size || ''} a la lista
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  )
}

/** Selección de proyectos y grupos destino. Los grupos se eligen por nombre: «Readers» marca el Readers de cada proyecto. */
function ProjectGroupPicker({ orgId, onChange }: { orgId: string; onChange: (t: AccessTarget[]) => void }) {
  const { data, isLoading } = useQuery({
    queryKey: ['projects', orgId], queryFn: () => api.get<Aggregated<Project>>(withOrg('/api/projects', orgId)),
  })
  const projects = useMemo(() => (data?.items ?? []).filter((p) => p.org.id === orgId), [data, orgId])
  const [filter, setFilter] = useState('')
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [names, setNames] = useState<Set<string>>(new Set())

  const visible = projects.filter((p) => !filter || p.name.toLowerCase().includes(filter.toLowerCase()))
  const ids = [...sel].sort()
  const groupsQ = useQuery({
    queryKey: ['access-groups', orgId, ids.join(',')], enabled: ids.length > 0, refetchOnWindowFocus: false,
    queryFn: () => api.get<AccessProjectGroups[]>(withOrg(`/api/access/${orgId}/groups`, null, { projectIds: ids.join(',') })),
  })

  const byName = useMemo(() => {
    const m = new Map<string, AccessTarget[]>()
    for (const p of groupsQ.data ?? [])
      for (const g of p.groups) {
        const list = m.get(g.name) ?? []
        list.push({ projectId: p.projectId, projectName: p.projectName, groupDescriptor: g.descriptor, groupName: g.name })
        m.set(g.name, list)
      }
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
  }, [groupsQ.data])

  // Sólo se notifica si cambia de verdad la selección (un refetch no debe invalidar el plan ya calculado).
  const last = useRef('')
  useEffect(() => {
    const t = byName.filter(([n]) => names.has(n)).flatMap(([, x]) => x)
    const sig = t.map((x) => x.groupDescriptor).sort().join(',')
    if (sig !== last.current) { last.current = sig; onChange(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [byName, names])

  const toggle = (set: Set<string>, k: string) => { const n = new Set(set); if (n.has(k)) n.delete(k); else n.add(k); return n }
  const okProjects = (groupsQ.data ?? []).filter((p) => !p.error).length

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div>
        <div className="mb-2 flex items-center gap-2">
          <Input size="sm" placeholder="Filtrar proyectos…" startContent={<Search size={14} />} value={filter} onValueChange={setFilter} isClearable onClear={() => setFilter('')} />
          <Button size="sm" variant="flat" onPress={() => setSel(new Set([...sel, ...visible.map((p) => p.id)]))}>Todos</Button>
          <Button size="sm" variant="light" onPress={() => setSel(new Set())}>Ninguno</Button>
        </div>
        <div className="max-h-72 overflow-auto rounded-medium border border-default-200 p-1">
          {isLoading && <Loading />}
          {visible.map((p) => (
            <label key={p.id} className="flex cursor-pointer items-center gap-2 rounded-small px-2 py-1 hover:bg-default-100">
              <Checkbox size="sm" isSelected={sel.has(p.id)} onValueChange={() => setSel(toggle(sel, p.id))} aria-label={p.name} />
              <span className="truncate text-small">{p.name}</span>
            </label>
          ))}
          {!isLoading && visible.length === 0 && <div className="p-2 text-small text-default-500">Sin proyectos.</div>}
        </div>
        <div className="mt-1 text-tiny text-default-500">{sel.size} de {projects.length} proyectos seleccionados</div>
      </div>

      <div>
        <div className="mb-2 flex items-center gap-3 text-small text-default-500">
          <span className="flex-1">Grupos {sel.size > 1 && '(por nombre, en todos los proyectos marcados que lo tengan)'}</span>
          {byName.length > 0 && <>
            <button type="button" className="text-tiny text-primary" onClick={() => setNames(new Set(byName.map(([n]) => n)))}>Todos</button>
            <button type="button" className="text-tiny" onClick={() => setNames(new Set())}>Ninguno</button>
          </>}
        </div>
        <div className="max-h-80 overflow-auto rounded-medium border border-default-200 p-1">
          {sel.size === 0 && <div className="p-2 text-small text-default-500">Marca uno o varios proyectos.</div>}
          {groupsQ.isFetching && <Loading />}
          {!groupsQ.isFetching && byName.map(([name, targets]) => {
            const missing = (groupsQ.data ?? []).filter((p) => !p.error && !targets.some((t) => t.projectId === p.projectId)).map((p) => p.projectName)
            return (
              <label key={name} className="flex cursor-pointer items-center gap-2 rounded-small px-2 py-1 hover:bg-default-100">
                <Checkbox size="sm" isSelected={names.has(name)} onValueChange={() => setNames(toggle(names, name))} aria-label={name} />
                <span className="min-w-0 flex-1 truncate text-small">{name}</span>
                {sel.size > 1 && (
                  <Tooltip isDisabled={!missing.length} content={<div className="max-w-xs text-tiny">No existe en: {missing.join(', ')}</div>}>
                    <span className={`shrink-0 text-tiny ${targets.length < okProjects ? 'text-warning' : 'text-default-400'}`}>
                      {targets.length === 1 ? targets[0].projectName : `en ${targets.length} de ${okProjects}`}
                    </span>
                  </Tooltip>
                )}
              </label>
            )
          })}
        </div>
        {(groupsQ.data ?? []).filter((p) => p.error).map((p) => (
          <div key={p.projectId} className="mt-1 text-tiny text-danger">{p.projectName}: {p.error}</div>
        ))}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------------ revisión y aplicación

const STATE: Record<PlanCellState, { label: string; color: 'success' | 'primary' | 'warning' | 'danger' | 'default'; icon: React.ReactNode }> = {
  add: { label: 'Se añadirá', color: 'primary', icon: <PlusCircle size={14} /> },
  invite: { label: 'Se invitará y añadirá', color: 'warning', icon: <Mail size={14} /> },
  remove: { label: 'Se quitará', color: 'danger', icon: <MinusCircle size={14} /> },
  member: { label: 'Ya es miembro', color: 'default', icon: <CheckCircle2 size={14} /> },
  notMember: { label: 'No es miembro', color: 'default', icon: <CircleSlash size={14} /> },
  error: { label: 'No se pudo leer el grupo', color: 'danger', icon: <XCircle size={14} /> },
}
const RESULT = {
  done: { label: 'Hecho', color: 'success' as const, icon: <CheckCircle2 size={14} /> },
  already: { label: 'No hacía falta', color: 'default' as const, icon: <CircleSlash size={14} /> },
  error: { label: 'Error', color: 'danger' as const, icon: <XCircle size={14} /> },
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

function PlanReview({ orgId, plan, kind }: { orgId: string; plan: AccessPlan; kind: 'add' | 'remove' | 'clone' }) {
  const qc = useQueryClient()
  const [excluded, setExcluded] = useState<Set<string>>(new Set())
  const [license, setLicense] = useState('stakeholder')
  const [showAll, setShowAll] = useState(false)
  const [rowLimit, setRowLimit] = useState(300)
  const [confirm, setConfirm] = useState(false)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState(0)
  const [total, setTotal] = useState(0)
  const [results, setResults] = useState<Map<string, AccessOpResult>>(new Map())
  const [batchId, setBatchId] = useState<string | null>(null)
  const [fatal, setFatal] = useState<string | null>(null)

  const undo = useMutation({
    mutationFn: () => api.post<AccessBatch>(`/api/access/history/${batchId}/undo`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['access-history'] }),
  })

  const key = (s: number, t: number) => `${s}|${t}`
  const rows = plan.cells.map((c) => ({ ...c, k: key(c.subject, c.target), s: plan.subjects[c.subject], t: plan.targets[c.target] }))
  const actionable = rows.filter((r) => r.state === 'add' || r.state === 'invite' || r.state === 'remove')
  const chosen = actionable.filter((r) => !excluded.has(r.k))
  const counts = rows.reduce<Record<string, number>>((a, r) => ({ ...a, [r.state]: (a[r.state] ?? 0) + 1 }), {})
  const problems = plan.subjects.filter((s) => s.status === 'notFound' || s.status === 'ambiguous')
  const invites = plan.subjects.filter((s) => s.status === 'notInOrg')
  const shown = showAll || results.size ? rows : actionable
  const finished = batchId !== null && !running
  const remove = plan.action === 'remove'

  const nSubjects = new Set(chosen.map((r) => r.subject)).size
  const nGroups = new Set(chosen.map((r) => r.target)).size
  const nProjects = new Set(chosen.map((r) => r.t.projectId)).size
  const nInvites = new Set(chosen.filter((r) => r.state === 'invite').map((r) => r.subject)).size

  const apply = async (list: typeof chosen = chosen) => {
    setConfirm(false); setRunning(true); setFatal(null); setProgress(0); setTotal(list.length)
    // email invitado → descriptor (incluye los de pasadas anteriores, para que un reintento no vuelva a invitar)
    const resolved = new Map<string, string>()
    rows.forEach((r) => { const d = results.get(r.k)?.subjectDescriptor; if (!r.s.descriptor && d) resolved.set(r.s.input.toLowerCase(), d) })
    let bid: string | null = batchId
    const all = new Map(results)
    for (let i = 0; i < list.length; i += CHUNK) {
      const part = list.slice(i, i + CHUNK)
      const ops: AccessApplyOp[] = part.map((r) => {
        const desc = r.s.descriptor ?? resolved.get(r.s.input.toLowerCase()) ?? null
        return {
          action: remove ? 'remove' : 'add', subjectDescriptor: desc, subjectName: r.s.name,
          inviteEmail: desc ? null : r.s.input, projectName: r.t.projectName, groupDescriptor: r.t.groupDescriptor, groupName: r.t.groupName,
        }
      })
      try {
        const res = await api.post<AccessApplyResult>(`/api/access/${orgId}/apply`, { batchId: bid, kind, license, ops })
        bid = res.batchId; setBatchId(bid)
        res.results.forEach((x) => {
          all.set(part[x.index].k, x)
          if (ops[x.index].inviteEmail && x.subjectDescriptor) resolved.set(ops[x.index].inviteEmail!.toLowerCase(), x.subjectDescriptor)
        })
        setResults(new Map(all))
      } catch (e) {
        setFatal((e as Error).message)
        break
      }
      setProgress(Math.min(list.length, i + CHUNK))
    }
    setRunning(false)
    qc.invalidateQueries({ queryKey: ['access-history'] })
    qc.invalidateQueries({ queryKey: ['access-subject-groups'] })
  }

  const done = [...results.values()]
  const failedRows = chosen.filter((r) => results.get(r.k)?.status === 'error')
  return (
    <Step n={3} title="Revisa los cambios" hint="Nada se modifica hasta que pulses «Aplicar».">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(Object.keys(STATE) as PlanCellState[]).filter((s) => counts[s]).map((s) => (
            <Chip key={s} size="sm" variant="flat" color={STATE[s].color} startContent={STATE[s].icon}>{STATE[s].label}: {counts[s]}</Chip>
          ))}
        </div>

        {problems.length > 0 && (
          <Alert color="danger" variant="faded" title={problems.length === 1 ? '1 entrada no se ha podido resolver y se omitirá' : `${problems.length} entradas no se han podido resolver y se omitirán`}
            description={<ul className="list-disc pl-4">{problems.map((p) => <li key={p.input}><b>{p.input}</b>: {p.note}</li>)}</ul>} />
        )}
        {plan.warnings.map((w) => <Alert key={w} color="warning" variant="faded" title={w} />)}
        {invites.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 rounded-medium border border-warning-200 bg-warning-50 p-3 text-small">
            <Mail size={16} className="text-warning" />
            <span className="flex-1">
              {plural(invites.length, 'persona no está', 'personas no están')} en la organización ({invites.map((i) => i.input).join(', ')}).
              Se les invitará con el nivel de acceso elegido. Desmárcalas abajo si no quieres invitarlas.
            </span>
            <Select aria-label="Nivel de acceso" size="sm" className="w-56" selectedKeys={[license]} disallowEmptySelection
              onSelectionChange={(k) => setLicense(Array.from(k)[0] as string)} items={LICENSES} isDisabled={running || finished}>
              {(i) => <SelectItem key={i.k}>{i.l}</SelectItem>}
            </Select>
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <Switch size="sm" isSelected={showAll} onValueChange={setShowAll}>Mostrar también lo que no cambia</Switch>
          {!finished && actionable.length > 0 && (
            <div className="flex gap-2 text-tiny">
              <button type="button" className="text-primary" onClick={() => setExcluded(new Set())}>Marcar todo</button>
              <button type="button" className="text-default-500" onClick={() => setExcluded(new Set(actionable.map((r) => r.k)))}>Desmarcar todo</button>
            </div>
          )}
        </div>

        <div className="max-h-[28rem] overflow-auto">
          <table className="w-full min-w-[680px] border-separate border-spacing-0 text-left text-small" aria-label="Cambios">
            <thead className="sticky top-0 z-10">
              <tr>{['', 'USUARIO / GRUPO', 'PROYECTO', 'GRUPO', 'ESTADO'].map((c, i) => (
                <th key={i} className={`bg-default-100 px-3 py-2 text-tiny font-semibold text-default-500 first:rounded-l-medium last:rounded-r-medium ${i === 0 ? 'w-10' : ''}`}>{c}</th>
              ))}</tr>
            </thead>
            <tbody>
              {shown.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-default-400">No hay nada que cambiar: {remove ? 'no es miembro de ninguno de esos grupos' : 'ya tienen todos esos accesos'}.</td></tr>}
              {shown.slice(0, rowLimit).map((r) => {
                const act = r.state === 'add' || r.state === 'invite' || r.state === 'remove'
                const res = results.get(r.k)
                const st = res ? RESULT[res.status] : STATE[r.state]
                return (
                  <tr key={r.k} className={act && excluded.has(r.k) ? 'opacity-40' : ''}>
                    <td className="border-b border-divider px-3 py-1.5">
                      {act && <Checkbox size="sm" aria-label="Incluir" isDisabled={running || finished} isSelected={!excluded.has(r.k)}
                        onValueChange={(v) => { const n = new Set(excluded); if (v) n.delete(r.k); else n.add(r.k); setExcluded(n) }} />}
                    </td>
                    <td className="border-b border-divider px-3 py-1.5">
                      <div className="flex items-center gap-1.5">
                        {r.s.kind === 'group' ? <Users size={14} className="text-secondary" /> : <User size={14} className="text-default-400" />}
                        <span>{r.s.name}</span>
                      </div>
                      {r.s.email && r.s.email !== r.s.name && <div className="pl-5 text-tiny text-default-500">{r.s.email}</div>}
                    </td>
                    <td className="border-b border-divider px-3 py-1.5">{r.t.projectName}</td>
                    <td className="border-b border-divider px-3 py-1.5">{r.t.groupName}</td>
                    <td className="border-b border-divider px-3 py-1.5">
                      <Chip size="sm" variant="flat" color={st.color} startContent={st.icon}>{st.label}</Chip>
                      {res?.error && <div className="mt-0.5 max-w-sm text-tiny text-danger">{res.error}</div>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {shown.length > rowLimit && (
            <button type="button" className="w-full py-2 text-small text-primary" onClick={() => setRowLimit(rowLimit + 500)}>
              Mostrar más ({shown.length - rowLimit} filas más; «Aplicar» ya las incluye)
            </button>
          )}
        </div>

        {running && <Progress size="sm" aria-label="Progreso" value={(progress / Math.max(1, total)) * 100} label={`Aplicando ${progress} de ${total}…`} showValueLabel />}
        {fatal && <Alert color="danger" variant="faded" title="Se detuvo la aplicación" description={fatal} />}

        {finished ? (
          <div className="flex flex-wrap items-center gap-3 rounded-medium bg-default-100 p-3 text-small">
            <CheckCircle2 size={18} className="text-success" />
            <span className="flex-1">
              {plural(done.filter((d) => d.status === 'done').length, 'cambio aplicado', 'cambios aplicados')}
              {done.some((d) => d.status === 'already') && `, ${done.filter((d) => d.status === 'already').length} no hacían falta`}
              {done.some((d) => d.status === 'error') && <b className="text-danger">, {plural(done.filter((d) => d.status === 'error').length, 'error', 'errores')}</b>}.
            </span>
            {!undo.isSuccess && failedRows.length > 0 && (
              <Button size="sm" variant="flat" startContent={<RotateCcw size={16} />} onPress={() => apply(failedRows)}>
                Reintentar {plural(failedRows.length, 'error', 'errores')}
              </Button>
            )}
            {undo.isSuccess ? <Chip color="default" variant="flat" startContent={<Undo2 size={14} />}>Deshecho</Chip> : (
              <Button size="sm" variant="flat" color="warning" startContent={<Undo2 size={16} />} isLoading={undo.isPending}
                isDisabled={!done.some((d) => d.status === 'done')} onPress={() => undo.mutate()}>
                Deshacer este lote
              </Button>
            )}
            {undo.error && <span className="w-full text-tiny text-danger">{(undo.error as Error).message}</span>}
          </div>
        ) : (
          <div className="flex justify-end">
            <Button color={remove ? 'danger' : 'primary'} isDisabled={chosen.length === 0 || running} isLoading={running} onPress={() => setConfirm(true)}
              startContent={!running && (remove ? <UserMinus size={16} /> : <UserPlus size={16} />)}>
              Aplicar {plural(chosen.length, 'cambio', 'cambios')}
            </Button>
          </div>
        )}
      </div>

      <Modal isOpen={confirm} onOpenChange={setConfirm}>
        <ModalContent>
          {(close) => (
            <>
              <ModalHeader>Confirmar cambios en Azure DevOps</ModalHeader>
              <ModalBody className="text-small">
                <p>
                  Vas a <b>{remove ? 'quitar' : 'añadir'}</b> {plural(nSubjects, 'usuario o grupo', 'usuarios o grupos')} {remove ? 'de' : 'a'}{' '}
                  {plural(nGroups, 'grupo', 'grupos')} en {plural(nProjects, 'proyecto', 'proyectos')}: <b>{plural(chosen.length, 'cambio', 'cambios')}</b>.
                </p>
                {nInvites > 0 && <p>Además se invitará a la organización a {plural(nInvites, 'persona', 'personas')} con licencia <b>{LICENSES.find((l) => l.k === license)?.l}</b>.</p>}
                {remove && <p className="text-danger">Las personas afectadas perderán los permisos que les daban esos grupos.</p>}
                <p className="text-default-500">Se podrá deshacer desde el historial{nInvites > 0 ? ' (las invitaciones no: los invitados seguirán en la organización)' : ''}.</p>
              </ModalBody>
              <ModalFooter>
                <Button variant="light" onPress={close}>Cancelar</Button>
                <Button color={remove ? 'danger' : 'primary'} onPress={() => apply()}>Sí, aplicar</Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>
    </Step>
  )
}

function PlanButton({ disabled, pending, error, onPress, label = 'Calcular cambios' }: {
  disabled: boolean; pending: boolean; error: Error | null; onPress: () => void; label?: string
}) {
  return (
    <div className="flex flex-col items-end gap-1">
      <Button color="primary" variant="flat" isDisabled={disabled} isLoading={pending} onPress={onPress}>{label}</Button>
      {error && <span className="text-tiny text-danger">{error.message}</span>}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------------ modos

function AddFlow({ orgId }: { orgId: string }) {
  const [subjects, setSubjects] = useState<Picked[]>([])
  const [targets, setTargets] = useState<AccessTarget[]>([])
  const plan = usePlan(orgId)
  const reset = plan.reset
  useEffect(() => { reset() }, [subjects, targets, reset])

  return (
    <div className="flex flex-col gap-4">
      <Step n={1} title="¿A quién?" hint="Usuarios o grupos de Entra ID">
        <SubjectPicker orgId={orgId} value={subjects} onChange={setSubjects} allowPaste />
      </Step>
      <Step n={2} title="¿Dónde?" hint="Proyectos y grupos destino">
        <ProjectGroupPicker orgId={orgId} onChange={setTargets} />
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-small text-default-500">
            {subjects.length > 0 && targets.length > 0 && `${plural(subjects.length, 'entrada', 'entradas')} × ${plural(targets.length, 'grupo', 'grupos')}`}
          </span>
          <PlanButton disabled={!subjects.length || !targets.length} pending={plan.isPending} error={plan.error}
            onPress={() => plan.mutate({ action: 'add', subjects: subjects.map((s) => s.key), targets })} />
        </div>
      </Step>
      {plan.data && <PlanReview orgId={orgId} plan={plan.data} kind="add" />}
    </div>
  )
}

function useSubjectGroups(orgId: string, descriptor?: string) {
  return useQuery({
    queryKey: ['access-subject-groups', orgId, descriptor], enabled: !!descriptor, refetchOnWindowFocus: false,
    queryFn: () => api.get<SubjectGroup[]>(withOrg(`/api/access/${orgId}/subject-groups`, null, { descriptor: descriptor! })),
  })
}

/** Lista de grupos de un usuario agrupada por proyecto, con casillas. */
function GroupChecklist({ groups, selected, onChange }: { groups: SubjectGroup[]; selected: Set<string>; onChange: (s: Set<string>) => void }) {
  const byProject = useMemo(() => {
    const m = new Map<string, SubjectGroup[]>()
    groups.forEach((g) => m.set(g.projectName, [...(m.get(g.projectName) ?? []), g]))
    return [...m.entries()]
  }, [groups])
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const flip = (s: Set<string>, ks: string[], on: boolean) => { const n = new Set(s); ks.forEach((k) => (on ? n.add(k) : n.delete(k))); return n }

  return (
    <div className="flex flex-col gap-1">
      <div className="mb-1 flex items-center gap-3 text-tiny">
        <span className="text-default-500">{selected.size} de {groups.length} grupos en {byProject.length} proyectos</span>
        <button type="button" className="text-primary" onClick={() => onChange(new Set(groups.map((g) => g.groupDescriptor)))}>Marcar todo</button>
        <button type="button" className="text-default-500" onClick={() => onChange(new Set())}>Desmarcar todo</button>
      </div>
      <div className="max-h-96 overflow-auto rounded-medium border border-default-200 p-1">
        {byProject.map(([project, gs]) => {
          const ks = gs.map((g) => g.groupDescriptor)
          const n = ks.filter((k) => selected.has(k)).length
          const open = !collapsed.has(project)
          return (
            <div key={project}>
              <div className="flex items-center gap-1 rounded-small px-1 py-1 hover:bg-default-50">
                <button type="button" aria-label={open ? 'Plegar' : 'Desplegar'} className="text-default-400"
                  onClick={() => setCollapsed(flip(collapsed, [project], open))}>
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                <Checkbox size="sm" isSelected={n === ks.length} isIndeterminate={n > 0 && n < ks.length}
                  onValueChange={(v) => onChange(flip(selected, ks, v))} aria-label={project} />
                <span className="text-small font-medium">{project}</span>
                <span className="text-tiny text-default-400">{n}/{ks.length}</span>
              </div>
              {open && gs.map((g) => (
                <label key={g.groupDescriptor} className="ml-9 flex cursor-pointer items-center gap-2 rounded-small px-2 py-0.5 hover:bg-default-100">
                  <Checkbox size="sm" isSelected={selected.has(g.groupDescriptor)} aria-label={g.groupName}
                    onValueChange={(v) => onChange(flip(selected, [g.groupDescriptor], v))} />
                  <Tooltip isDisabled={!g.description} content={<span className="max-w-xs text-tiny">{g.description}</span>} placement="right">
                    <span className="text-small">{g.groupName}</span>
                  </Tooltip>
                </label>
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}

const toTargets = (groups: SubjectGroup[], sel: Set<string>): AccessTarget[] =>
  groups.filter((g) => sel.has(g.groupDescriptor))
    .map((g) => ({ projectId: g.projectId ?? '', projectName: g.projectName, groupDescriptor: g.groupDescriptor, groupName: g.groupName }))

function CloneFlow({ orgId }: { orgId: string }) {
  const [ref, setRef] = useState<Picked[]>([])
  const [subjects, setSubjects] = useState<Picked[]>([])
  const [sel, setSel] = useState<Set<string>>(new Set())
  const groups = useSubjectGroups(orgId, ref[0]?.key)
  const plan = usePlan(orgId)
  const reset = plan.reset
  useEffect(() => { setSel(new Set((groups.data ?? []).map((g) => g.groupDescriptor))) }, [groups.data])
  useEffect(() => { reset() }, [subjects, sel, reset])

  return (
    <div className="flex flex-col gap-4">
      <Step n={1} title="Persona de referencia" hint="Se copiarán sus grupos de proyecto (pertenencia directa)">
        <SubjectPicker orgId={orgId} value={ref} onChange={setRef} single placeholder="Busca a quién tomar como modelo…" />
        {groups.isLoading && <Loading />}
        {groups.error && <Alert className="mt-2" color="danger" variant="faded" title={(groups.error as Error).message} />}
        {groups.data && (groups.data.length === 0
          ? <div className="mt-3 text-small text-default-500">No es miembro directo de ningún grupo de proyecto (puede tener acceso a través de un grupo de Entra ID).</div>
          : <div className="mt-3"><GroupChecklist groups={groups.data} selected={sel} onChange={setSel} /></div>)}
      </Step>
      <Step n={2} title="¿A quién dar esos mismos accesos?">
        <SubjectPicker orgId={orgId} value={subjects} onChange={setSubjects} allowPaste />
        <div className="mt-3 flex justify-end">
          <PlanButton disabled={!subjects.length || !sel.size} pending={plan.isPending} error={plan.error}
            onPress={() => plan.mutate({ action: 'add', subjects: subjects.map((s) => s.key), targets: toTargets(groups.data ?? [], sel) })} />
        </div>
      </Step>
      {plan.data && <PlanReview orgId={orgId} plan={plan.data} kind="clone" />}
    </div>
  )
}

function RemoveFlow({ orgId }: { orgId: string }) {
  const [who, setWho] = useState<Picked[]>([])
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [targets, setTargets] = useState<AccessTarget[]>([])
  const [mode, setMode] = useState<'project' | 'person'>('project')
  // Con una sola persona se pueden ver sus grupos; con varias se eligen proyectos y grupos.
  const byPerson = who.length === 1 && mode === 'person'
  const groups = useSubjectGroups(orgId, byPerson ? who[0]?.key : undefined)
  const plan = usePlan(orgId)
  const reset = plan.reset
  useEffect(() => { setSel(new Set()) }, [groups.data])
  // Al cambiar de modo el selector de proyectos se vuelve a montar vacío: no arrastrar su selección anterior.
  useEffect(() => { setTargets([]) }, [byPerson])
  useEffect(() => { reset() }, [who, sel, targets, mode, reset])
  const finalTargets = byPerson ? toTargets(groups.data ?? [], sel) : targets

  return (
    <div className="flex flex-col gap-4">
      <Step n={1} title="¿A quién?" hint="Uno o varios usuarios o grupos de Entra ID">
        <SubjectPicker orgId={orgId} value={who} onChange={setWho} allowPaste />
      </Step>
      {who.length > 0 && (
        <Step n={2} title="¿De qué grupos los quitamos?" hint="Sólo pertenencias directas; a quien no sea miembro no se le hace nada">
          {who.length === 1 && (
            <Tabs size="sm" aria-label="Cómo elegir los grupos" className="mb-3" selectedKey={mode} onSelectionChange={(k) => setMode(k as 'project' | 'person')}>
              <Tab key="project" title="Por proyecto" />
              <Tab key="person" title={`Grupos de ${who[0].name}`} />
            </Tabs>
          )}
          {byPerson ? (
            <>
              {groups.isLoading && <Loading />}
              {groups.error && <Alert color="danger" variant="faded" title={(groups.error as Error).message} />}
              {groups.data && (groups.data.length === 0
                ? <div className="text-small text-default-500">No es miembro directo de ningún grupo de proyecto.</div>
                : <GroupChecklist groups={groups.data} selected={sel} onChange={setSel} />)}
            </>
          ) : <ProjectGroupPicker orgId={orgId} onChange={setTargets} />}
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="text-small text-default-500">
              {finalTargets.length > 0 && `${plural(who.length, 'entrada', 'entradas')} × ${plural(finalTargets.length, 'grupo', 'grupos')}`}
            </span>
            <PlanButton disabled={!finalTargets.length} pending={plan.isPending} error={plan.error}
              onPress={() => plan.mutate({ action: 'remove', subjects: who.map((s) => s.key), targets: finalTargets })} />
          </div>
        </Step>
      )}
      {plan.data && <PlanReview orgId={orgId} plan={plan.data} kind="remove" />}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------------ historial

const KIND_LABEL: Record<AccessBatch['kind'], { label: string; icon: React.ReactNode; color: 'primary' | 'danger' | 'secondary' | 'default' }> = {
  add: { label: 'Alta', icon: <UserPlus size={14} />, color: 'primary' },
  clone: { label: 'Igual que…', icon: <Copy size={14} />, color: 'secondary' },
  remove: { label: 'Baja', icon: <UserMinus size={14} />, color: 'danger' },
  undo: { label: 'Deshacer', icon: <Undo2 size={14} />, color: 'default' },
}

function HistoryView({ orgId }: { orgId: string }) {
  const qc = useQueryClient()
  const { data = [], isLoading } = useQuery({
    queryKey: ['access-history', orgId], queryFn: () => api.get<AccessBatch[]>(withOrg('/api/access/history', orgId)),
  })
  const [open, setOpen] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<AccessBatch | null>(null)
  const undo = useMutation({
    mutationFn: (id: string) => api.post<AccessBatch>(`/api/access/history/${id}/undo`),
    onSuccess: () => { setConfirm(null); qc.invalidateQueries({ queryKey: ['access-history'] }) },
  })

  if (isLoading) return <Loading />
  if (data.length === 0) return <div className="py-10 text-center text-default-500">Todavía no se ha aplicado ningún cambio de accesos en esta organización.</div>

  return (
    <div className="flex flex-col gap-2">
      {data.map((b) => {
        const k = KIND_LABEL[b.kind] ?? KIND_LABEL.add
        const subjects = [...new Set(b.operations.map((o) => o.subjectName))]
        const isOpen = open === b.id
        return (
          <div key={b.id} className="rounded-large border border-default-200 bg-content1">
            <div className="flex flex-wrap items-center gap-3 p-3">
              <button type="button" className="text-default-400" aria-label={isOpen ? 'Plegar' : 'Desplegar'} onClick={() => setOpen(isOpen ? null : b.id)}>
                {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              </button>
              <Chip size="sm" variant="flat" color={k.color} startContent={k.icon}>{k.label}</Chip>
              <div className="min-w-0 flex-1">
                <div className="truncate text-small font-medium">
                  {subjects.slice(0, 3).join(', ')}{subjects.length > 3 && ` y ${subjects.length - 3} más`}
                </div>
                <Tooltip content={dateTime(b.createdAt)}><span className="text-tiny text-default-500">{timeAgo(b.createdAt)}</span></Tooltip>
              </div>
              <span className="text-tiny text-default-500">
                {b.done} hechos{b.already > 0 && ` · ${b.already} sin cambio`}{b.failed > 0 && <b className="text-danger"> · {b.failed} errores</b>}
              </span>
              {b.undoneAt
                ? <Tooltip content={dateTime(b.undoneAt)}><Chip size="sm" variant="flat" startContent={<Undo2 size={13} />}>Deshecho</Chip></Tooltip>
                : b.kind !== 'undo' && b.done > 0 && (
                  <Button size="sm" variant="flat" color="warning" startContent={<Undo2 size={14} />} onPress={() => setConfirm(b)}>Deshacer</Button>
                )}
            </div>
            {isOpen && (
              <div className="border-t border-divider px-3 pb-3">
                <table className="mt-2 w-full text-left text-small" aria-label="Operaciones">
                  <tbody>
                    {b.operations.map((o, i) => {
                      const r = RESULT[o.status as keyof typeof RESULT] ?? RESULT.error
                      return (
                        <tr key={i} className="border-b border-divider last:border-0">
                          <td className="py-1 pr-3">{o.action === 'add' ? <PlusCircle size={14} className="text-primary" /> : <MinusCircle size={14} className="text-danger" />}</td>
                          <td className="py-1 pr-3">{o.subjectName}{o.invited && <Chip size="sm" variant="flat" color="warning" className="ml-2">invitado</Chip>}</td>
                          <td className="py-1 pr-3 text-default-500">{o.projectName}</td>
                          <td className="py-1 pr-3">{o.groupName}</td>
                          <td className="py-1"><Chip size="sm" variant="flat" color={r.color} startContent={r.icon}>{r.label}</Chip>
                            {o.error && <div className="text-tiny text-danger">{o.error}</div>}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )
      })}

      <Modal isOpen={!!confirm} onOpenChange={(v) => { if (!v) { setConfirm(null); undo.reset() } }}>
        <ModalContent>
          {(close) => confirm && (
            <>
              <ModalHeader>Deshacer lote</ModalHeader>
              <ModalBody className="text-small">
                <p>
                  Se revertirán los <b>{plural(confirm.done, 'cambio', 'cambios')}</b> que hizo este lote
                  ({confirm.kind === 'remove' ? 'se volverán a añadir' : 'se quitarán'} esas pertenencias).
                  Lo que ya existía antes no se toca.
                </p>
                {confirm.operations.some((o) => o.invited) && <p className="text-default-500">Los usuarios invitados seguirán en la organización.</p>}
                {undo.error && <p className="text-danger">{(undo.error as Error).message}</p>}
              </ModalBody>
              <ModalFooter>
                <Button variant="light" onPress={close} startContent={<X size={14} />}>Cancelar</Button>
                <Button color="warning" isLoading={undo.isPending} onPress={() => undo.mutate(confirm.id)} startContent={!undo.isPending && <Undo2 size={14} />}>Deshacer</Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>
    </div>
  )
}
