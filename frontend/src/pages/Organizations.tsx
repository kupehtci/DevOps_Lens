import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Button, Chip, DatePicker, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Table, TableBody,
  TableCell, TableColumn, TableHeader, TableRow, Tooltip, addToast,
} from '@heroui/react'
import { getLocalTimeZone, parseDate, today } from '@internationalized/date'
import { Check, CheckCircle2, ExternalLink, KeyRound, Pencil, Pipette, Plus, PlugZap, Trash2, XCircle } from 'lucide-react'
import { api, type Organization } from '../lib/api'
import { useOrganizations } from '../lib/context'
import { dateTime, daysUntil, timeAgo } from '../lib/format'
import { Loading, PageHeader } from '../components/Shared'

// 24 colores bien diferenciados (fríos, cálidos y neutros) para identificar organizaciones.
const COLORS = [
  '#0078d4', '#2563eb', '#4f46e5', '#7c3aed', '#9333ea', '#c026d3', '#db2777', '#e11d48',
  '#dc2626', '#ea580c', '#d97706', '#ca8a04', '#65a30d', '#16a34a', '#059669', '#0d9488',
  '#0891b2', '#0284c7', '#475569', '#78716c', '#a16207', '#be123c', '#1e3a8a', '#14532d',
]
const EXPIRY_PRESETS = [30, 60, 90, 180, 365]

const SCOPES = [
  'Project and Team: Read', 'Build: Read', 'Agent Pools: Read',
  'Member Entitlement Management: Read', 'Graph: Read', 'Identity: Read',
]

type FormState = { name: string; displayName: string; pat: string; patExpiresAt: string; color: string }
const empty: FormState = { name: '', displayName: '', pat: '', patExpiresAt: '', color: COLORS[0] }

export default function OrganizationsPage() {
  const qc = useQueryClient()
  const { data: orgs, isLoading } = useOrganizations()
  const [editing, setEditing] = useState<Organization | 'new' | null>(null)
  const [toDelete, setToDelete] = useState<Organization | null>(null)
  const [form, setForm] = useState<FormState>(empty)
  const [error, setError] = useState<string>()
  const set = (k: keyof FormState) => (v: string) => setForm((f) => ({ ...f, [k]: v }))

  const invalidate = () => qc.invalidateQueries()

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        displayName: form.displayName || null, pat: form.pat || null, color: form.color,
        patExpiresAt: form.patExpiresAt ? new Date(form.patExpiresAt).toISOString() : null,
      }
      return editing === 'new'
        ? api.post<Organization>('/api/organizations', { ...body, name: form.name })
        : api.put<Organization>(`/api/organizations/${(editing as Organization).id}`, body)
    },
    onSuccess: (o) => {
      addToast({ title: `Organización ${o.displayName || o.name} guardada`, color: 'success' })
      setEditing(null); invalidate()
    },
    onError: (e: Error) => setError(e.message),
  })

  const test = useMutation({
    mutationFn: (o: Organization) => api.post<{ ok: boolean; error?: string; user?: string }>(`/api/organizations/${o.id}/test`),
    onSuccess: (r) => {
      addToast(r.ok
        ? { title: 'Conexión correcta', description: r.user ? `Autenticado como ${r.user}` : undefined, color: 'success' }
        : { title: 'La conexión falló', description: r.error, color: 'danger' })
      invalidate()
    },
  })

  const remove = useMutation({
    mutationFn: (o: Organization) => api.del(`/api/organizations/${o.id}`),
    onSuccess: () => { setToDelete(null); invalidate(); addToast({ title: 'Organización eliminada', color: 'default' }) },
  })

  // Colores ya usados por otras organizaciones (para sugerir uno libre y marcarlos en la paleta).
  const usedColors = new Map((orgs ?? []).filter((o) => editing === 'new' || o.id !== (editing as Organization | null)?.id)
    .map((o) => [(o.color ?? '').toLowerCase(), o.displayName || o.name]))
  const isCustomColor = !COLORS.includes(form.color.toLowerCase())

  const openNew = () => {
    const taken = new Set((orgs ?? []).map((o) => (o.color ?? '').toLowerCase()))
    setForm({ ...empty, color: COLORS.find((c) => !taken.has(c)) ?? COLORS[(orgs?.length ?? 0) % COLORS.length] })
    setError(undefined); setEditing('new')
  }
  const openEdit = (o: Organization) => {
    setForm({ name: o.name, displayName: o.displayName ?? '', pat: '', color: o.color ?? COLORS[0],
      patExpiresAt: o.patExpiresAt ? o.patExpiresAt.slice(0, 10) : '' })
    setError(undefined); setEditing(o)
  }

  return (
    <>
      <PageHeader title="Organizaciones" subtitle="Organizaciones de Azure DevOps que gestionas. Los PAT se guardan cifrados y nunca se vuelven a mostrar."
        actions={<Button color="primary" startContent={<Plus size={16} />} onPress={openNew}>Añadir organización</Button>} />

      {isLoading ? <Loading label="Cargando…" /> : (
        <Table aria-label="Organizaciones">
          <TableHeader>
            <TableColumn>ORGANIZACIÓN</TableColumn>
            <TableColumn>PAT</TableColumn>
            <TableColumn>CADUCIDAD</TableColumn>
            <TableColumn>ESTADO</TableColumn>
            <TableColumn align="end">ACCIONES</TableColumn>
          </TableHeader>
          <TableBody emptyContent="Aún no has añadido ninguna organización.">
            {(orgs ?? []).map((o) => {
              const d = daysUntil(o.patExpiresAt)
              return (
                <TableRow key={o.id}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <span className="h-3 w-3 rounded-full" style={{ background: o.color ?? COLORS[0] }} />
                      <div>
                        <div className="font-medium">{o.displayName || o.name}</div>
                        <a className="flex items-center gap-1 text-tiny text-default-500 hover:text-primary"
                          href={`https://dev.azure.com/${o.name}`} target="_blank" rel="noreferrer">
                          dev.azure.com/{o.name} <ExternalLink size={10} />
                        </a>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell><Chip size="sm" variant="flat" startContent={<KeyRound size={12} className="ml-1" />}>••••{o.patHint}</Chip></TableCell>
                  <TableCell>
                    {d === null ? <span className="text-default-400">Sin indicar</span> : (
                      <Chip size="sm" variant="flat" color={d < 0 ? 'danger' : d <= 14 ? 'warning' : 'default'}>
                        {d < 0 ? `Caducado hace ${-d} d` : `${dateTime(o.patExpiresAt).split(' ')[0]} · ${d} d`}
                      </Chip>
                    )}
                  </TableCell>
                  <TableCell>
                    <Tooltip content={o.lastError ?? `Validado ${timeAgo(o.lastValidatedAt)}`}>
                      <Chip size="sm" variant="flat" color={o.isValid ? 'success' : 'danger'}
                        startContent={o.isValid ? <CheckCircle2 size={12} className="ml-1" /> : <XCircle size={12} className="ml-1" />}>
                        {o.isValid ? 'Conectada' : 'Error'}
                      </Chip>
                    </Tooltip>
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      <Tooltip content="Probar conexión"><Button isIconOnly size="sm" variant="light" isLoading={test.isPending && test.variables?.id === o.id} onPress={() => test.mutate(o)}><PlugZap size={16} /></Button></Tooltip>
                      <Tooltip content="Editar / rotar PAT"><Button isIconOnly size="sm" variant="light" onPress={() => openEdit(o)}><Pencil size={16} /></Button></Tooltip>
                      <Tooltip content="Eliminar" color="danger"><Button isIconOnly size="sm" variant="light" color="danger" onPress={() => setToDelete(o)}><Trash2 size={16} /></Button></Tooltip>
                    </div>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      )}

      <Modal isOpen={editing !== null} onClose={() => setEditing(null)} size="lg" scrollBehavior="inside">
        <ModalContent>
          <form className="flex min-h-0 flex-1 flex-col" onSubmit={(e) => { e.preventDefault(); setError(undefined); save.mutate() }}>
            <ModalHeader>{editing === 'new' ? 'Añadir organización' : 'Editar organización'}</ModalHeader>
            <ModalBody>
              {error && <Alert color="danger" title={error} />}
              <Input label="Organización" description="Nombre o URL, p. ej. https://dev.azure.com/miorg" isRequired
                isDisabled={editing !== 'new'} value={form.name} onValueChange={set('name')} />
              <Input label="Alias (opcional)" value={form.displayName} onValueChange={set('displayName')} />
              <Input label={editing === 'new' ? 'Personal Access Token' : 'Nuevo PAT (vacío = mantener el actual)'} type="password"
                autoComplete="off" isRequired={editing === 'new'} value={form.pat} onValueChange={set('pat')} />
              <div className="flex flex-col gap-2">
                <DatePicker label="Caducidad del PAT (opcional)" showMonthAndYearPickers granularity="day"
                  minValue={editing === 'new' ? today(getLocalTimeZone()) : undefined}
                  value={form.patExpiresAt ? parseDate(form.patExpiresAt) : null}
                  onChange={(v) => set('patExpiresAt')(v ? v.toString() : '')}
                  description="Te avisaremos en el resumen cuando falten 14 días o menos." />
                <div className="flex flex-wrap items-center gap-1">
                  <span className="mr-1 text-tiny text-default-500">Caduca en:</span>
                  {EXPIRY_PRESETS.map((d) => {
                    const v = today(getLocalTimeZone()).add({ days: d }).toString()
                    return (
                      <Chip key={d} size="sm" variant={form.patExpiresAt === v ? 'solid' : 'flat'} color={form.patExpiresAt === v ? 'primary' : 'default'}
                        className="cursor-pointer" onClick={() => set('patExpiresAt')(v)}>
                        {d === 365 ? '1 año' : `${d} días`}
                      </Chip>
                    )
                  })}
                  {form.patExpiresAt && (
                    <Chip size="sm" variant="light" className="cursor-pointer" onClick={() => set('patExpiresAt')('')}>Sin fecha</Chip>
                  )}
                </div>
              </div>
              <div>
                <div className="mb-2 flex items-center justify-between text-small text-default-600">
                  <span>Color</span>
                  <span className="flex items-center gap-2 text-tiny text-default-500">
                    <span className="h-3 w-3 rounded-full" style={{ background: form.color }} />
                    {form.color.toUpperCase()}
                    {usedColors.has(form.color.toLowerCase()) && <span className="text-warning">· ya lo usa {usedColors.get(form.color.toLowerCase())}</span>}
                  </span>
                </div>
                <div className="grid grid-cols-8 gap-2 sm:grid-cols-[repeat(13,minmax(0,1fr))]">
                  {COLORS.map((c) => {
                    const owner = usedColors.get(c)
                    const selected = form.color.toLowerCase() === c
                    return (
                      <Tooltip key={c} content={owner ? `En uso: ${owner}` : c.toUpperCase()} delay={300}>
                        <button type="button" aria-label={`Color ${c}${owner ? `, en uso por ${owner}` : ''}`} aria-pressed={selected}
                          onClick={() => set('color')(c)}
                          className={`relative flex h-7 w-7 items-center justify-center rounded-full ring-offset-2 ring-offset-background transition-transform hover:scale-110 ${selected ? 'ring-2 ring-foreground' : ''} ${owner && !selected ? 'opacity-40' : ''}`}
                          style={{ background: c }}>
                          {selected && <Check size={14} className="text-white" />}
                        </button>
                      </Tooltip>
                    )
                  })}
                  <Tooltip content="Color personalizado" delay={300}>
                    <label className={`relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-2 border-dashed border-default-400 ring-offset-2 ring-offset-background hover:scale-110 ${isCustomColor ? 'ring-2 ring-foreground' : ''}`}
                      style={isCustomColor ? { background: form.color, borderStyle: 'solid', borderColor: 'transparent' } : undefined}>
                      <Pipette size={14} className={isCustomColor ? 'text-white' : 'text-default-500'} />
                      <input type="color" aria-label="Elegir color personalizado" className="absolute inset-0 cursor-pointer opacity-0"
                        value={form.color} onChange={(e) => set('color')(e.target.value)} />
                    </label>
                  </Tooltip>
                </div>
              </div>
              <Alert color="primary" variant="faded" title="Scopes recomendados del PAT (sólo lectura)"
                description={<div className="mt-1 flex flex-wrap gap-1">{SCOPES.map((s) => <Chip key={s} size="sm" variant="flat">{s}</Chip>)}</div>} />
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={() => setEditing(null)}>Cancelar</Button>
              <Button color="primary" type="submit" isLoading={save.isPending}>Validar y guardar</Button>
            </ModalFooter>
          </form>
        </ModalContent>
      </Modal>

      <Modal isOpen={toDelete !== null} onClose={() => setToDelete(null)}>
        <ModalContent>
          <ModalHeader>Eliminar organización</ModalHeader>
          <ModalBody>
            ¿Seguro que quieres eliminar <b>{toDelete?.displayName || toDelete?.name}</b>? Se borrará el PAT guardado. No afecta a Azure DevOps.
          </ModalBody>
          <ModalFooter>
            <Button variant="light" onPress={() => setToDelete(null)}>Cancelar</Button>
            <Button color="danger" isLoading={remove.isPending} onPress={() => toDelete && remove.mutate(toDelete)}>Eliminar</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  )
}
