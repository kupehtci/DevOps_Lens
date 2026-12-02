import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Button, Checkbox, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Select, SelectItem, Spinner, Tab, Tabs, Tooltip,
} from '@heroui/react'
import { AlertTriangle, Ban, CheckCircle2, CircleDashed, Clock, Loader2, Lock, Play, Rocket, Square, XCircle } from 'lucide-react'
import {
  api, type OrgRef, type ReleaseCreateResult, type ReleaseEnvStatus, type ReleaseInstance, type ReleaseInstanceEnv, type ReleaseLaunchInfo,
  type ReleasePipeline,
} from '../lib/api'
import { timeAgo } from '../lib/format'
import { CancelRunButton, isActiveEnv } from './RunControls'
import { useOpenRun } from './RunDetails'

const ENV_LABEL: Record<string, string> = {
  succeeded: 'Correcto', rejected: 'Fallido', partiallySucceeded: 'Parcial', inProgress: 'En curso', queued: 'En cola',
  scheduled: 'Programado', canceled: 'Cancelado', notStarted: 'Sin desplegar', undefined: 'Sin desplegar',
}
const ENV_CLS: Record<string, string> = {
  succeeded: 'bg-success-50 text-success-700 dark:text-success', rejected: 'bg-danger-50 text-danger-700 dark:text-danger',
  partiallySucceeded: 'bg-warning-50 text-warning-700 dark:text-warning', inProgress: 'bg-primary-50 text-primary-700 dark:text-primary',
}

function useRefresh(org: OrgRef, projectId: string) {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['project-pipelines', org.id, projectId] })
    qc.invalidateQueries({ queryKey: ['release-launch-info', org.id, projectId] })
    qc.invalidateQueries({ queryKey: ['run-details', org.id] })
    qc.invalidateQueries({ queryKey: ['runs'] })
  }
}

/**
 * Crear una release (artefactos, variables, entornos a desplegar) o desplegar / cancelar entornos de una release reciente.
 * onOpen abre el detalle de un despliegue (release + entorno).
 */
export function LaunchReleaseModal({ org, projectId, definitionId, name, onClose, onOpen }: {
  org: OrgRef; projectId: string; definitionId: number; name: string; onClose: () => void
  onOpen: (releaseId: number, environmentId: number) => void
}) {
  const [tab, setTab] = useState<'new' | 'existing'>('new')
  const { data: info, isLoading, error } = useQuery({
    queryKey: ['release-launch-info', org.id, projectId, definitionId],
    queryFn: () => api.get<ReleaseLaunchInfo>(`/api/releases/${org.id}/${projectId}/definitions/${definitionId}/launch-info`),
    staleTime: 15_000, refetchOnWindowFocus: false,
    // Mientras haya despliegues en curso en la pestaña de releases existentes se refresca su estado.
    refetchInterval: (q) => (tab === 'existing' && q.state.data?.recent.some((r) => r.environments.some((e) => isActiveEnv(e.status))) ? 8_000 : false),
  })

  return (
    <Modal isOpen onOpenChange={(o) => { if (!o) onClose() }} size="2xl" scrollBehavior="inside">
      <ModalContent>
        {(close) => (
          <>
            <ModalHeader className="flex flex-col gap-0.5">
              <span className="flex items-center gap-2"><Rocket size={18} className="text-secondary" /> Release</span>
              <span className="text-small font-normal text-default-500">{name}</span>
            </ModalHeader>
            <ModalBody className="gap-4">
              {isLoading && <div className="flex items-center gap-2 text-small text-default-500"><Spinner size="sm" /> Leyendo la definición…</div>}
              {error && <Alert color="danger" variant="faded" title={(error as Error).message} />}
              {info && (
                <>
                  {info.warnings.map((w) => <Alert key={w} color="warning" variant="faded" title={w} />)}
                  <Tabs size="sm" selectedKey={tab} onSelectionChange={(k) => setTab(k as 'new' | 'existing')} aria-label="Modo">
                    <Tab key="new" title="Crear release" />
                    <Tab key="existing" title={`Desplegar o cancelar (${info.recent.length})`} />
                  </Tabs>
                  {tab === 'new'
                    ? <NewRelease org={org} projectId={projectId} info={info} close={close} onOpen={onOpen} />
                    : <ExistingReleases org={org} projectId={projectId} recent={info.recent} onOpen={onOpen} />}
                </>
              )}
            </ModalBody>
            {(!info || tab === 'existing') && (
              <ModalFooter><Button variant="light" onPress={close}>Cerrar</Button></ModalFooter>
            )}
          </>
        )}
      </ModalContent>
    </Modal>
  )
}

function NewRelease({ org, projectId, info, close, onOpen }: {
  org: OrgRef; projectId: string; info: ReleaseLaunchInfo; close: () => void; onOpen: (releaseId: number, environmentId: number) => void
}) {
  const refresh = useRefresh(org, projectId)
  const [description, setDescription] = useState('')
  const [versions, setVersions] = useState<Record<string, string>>({})
  const [vars, setVars] = useState<Record<string, string>>({})
  const [deploy, setDeploy] = useState<Set<number>>(new Set())
  const [showVars, setShowVars] = useState(false)
  const [warnings, setWarnings] = useState<string[]>([])

  const create = useMutation({
    mutationFn: () => {
      const variables: Record<string, string> = {}
      Object.entries(vars).forEach(([k, v]) => { if (v !== '') variables[k] = v })
      return api.post<ReleaseCreateResult>(`/api/releases/${org.id}/${projectId}/definitions/${info.definitionId}/releases`, {
        description: description.trim() || null, artifacts: versions, variables, deployEnvironments: [...deploy],
      })
    },
    onSuccess: (r) => {
      refresh()
      if (r.warnings.length) { setWarnings(r.warnings); return }
      close()
      if (r.environmentId) onOpen(r.releaseId, r.environmentId)
    },
  })
  const missing = info.artifacts.filter((a) => !a.defaultVersion && !versions[a.alias])
  const auto = info.environments.filter((e) => e.trigger === 'release').map((e) => e.name)

  if (create.data && warnings.length) {
    return (
      <div className="flex flex-col gap-3">
        <Alert color="success" variant="faded" title={`Release ${create.data.name ?? create.data.releaseId} creada`} />
        {warnings.map((w) => <Alert key={w} color="warning" variant="faded" title={w} />)}
        <div className="flex justify-end gap-2">
          <Button variant="light" onPress={close}>Cerrar</Button>
          {create.data.environmentId && (
            <Button color="primary" onPress={() => { close(); onOpen(create.data!.releaseId, create.data!.environmentId!) }}>Ver despliegue</Button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <Input size="sm" label="Descripción" labelPlacement="outside" placeholder="Opcional" value={description} onValueChange={setDescription} maxLength={500} />

      {info.artifacts.length > 0 && (
        <section className="flex flex-col gap-3">
          <h3 className="text-small font-semibold">Artefactos</h3>
          {info.artifacts.map((a) => {
            const def = a.defaultVersion
            return (
              <div key={a.alias}>
                <Select size="sm" label={<span>{a.alias}{a.isPrimary && <span className="ml-1 text-default-400">(principal)</span>}</span>}
                  labelPlacement="outside" placeholder={def ? `Por defecto: ${def.name}` : 'Elige una versión'}
                  selectedKeys={versions[a.alias] ? [versions[a.alias]] : []}
                  onSelectionChange={(k) => setVersions({ ...versions, [a.alias]: String(Array.from(k)[0] ?? '') })}
                  description={[a.sourceName, a.type].filter(Boolean).join(' · ') || undefined}
                  isInvalid={!def && !versions[a.alias]} errorMessage={a.error ?? 'Sin versión por defecto: elige una.'}>
                  {a.versions.map((v) => <SelectItem key={v.id} textValue={v.name}>{v.name}{v.branch && <span className="ml-2 text-tiny text-default-400">{v.branch}</span>}</SelectItem>)}
                </Select>
              </div>
            )
          })}
        </section>
      )}

      <section className="flex flex-col gap-2">
        <h3 className="text-small font-semibold">Entornos</h3>
        {auto.length > 0 && <div className="text-tiny text-default-500">Se despliegan solos al crear la release: <b>{auto.join(', ')}</b>. Los que van tras otro entorno siguen su propio trigger.</div>}
        {info.environments.map((e) => (
          <div key={e.id} className="flex items-center gap-2">
            {e.trigger === 'release' ? (
              <Checkbox size="sm" isSelected isDisabled>{e.name}</Checkbox>
            ) : (
              <Checkbox size="sm" isSelected={deploy.has(e.id)}
                onValueChange={(v) => setDeploy((s) => { const n = new Set(s); if (v) n.add(e.id); else n.delete(e.id); return n })}>
                {e.name}
              </Checkbox>
            )}
            <span className="text-tiny text-default-400">
              {e.trigger === 'release' ? 'automático' : e.trigger === 'after' ? `tras ${e.after.join(', ')} · márcalo para desplegarlo ya` : 'manual · márcalo para desplegarlo ya'}
            </span>
          </div>
        ))}
      </section>

      {info.variables.length > 0 && (
        <section className="flex flex-col gap-2">
          <button type="button" className="w-fit text-small font-semibold hover:text-primary" onClick={() => setShowVars(!showVars)}>
            {showVars ? '▾' : '▸'} Variables modificables al crear la release ({info.variables.length})
          </button>
          {showVars && info.variables.map((v) => (
            <Input key={v.name} size="sm" label={v.name} labelPlacement="outside-left" classNames={{ label: 'w-48 shrink-0 font-mono text-tiny' }}
              placeholder={v.isSecret ? '(secreto: vacío = no cambiar)' : `${v.value ?? ''} (vacío = no cambiar)`}
              type={v.isSecret ? 'password' : 'text'} value={vars[v.name] ?? ''} onValueChange={(x) => setVars({ ...vars, [v.name]: x })}
              endContent={v.isSecret ? <Lock size={13} className="text-default-400" /> : null} />
          ))}
        </section>
      )}

      {create.error && <Alert color="danger" variant="faded" title="No se pudo crear la release" description={(create.error as Error).message} />}
      <div className="flex justify-end gap-2">
        <Button variant="light" onPress={close}>Cancelar</Button>
        <Button color="primary" startContent={!create.isPending && <Play size={15} />} isLoading={create.isPending}
          isDisabled={missing.length > 0} onPress={() => create.mutate()}>
          Crear release
        </Button>
      </div>
    </div>
  )
}

interface Pending { release: ReleaseInstance; env: ReleaseInstanceEnv; action: 'deploy' | 'cancel' }

function ExistingReleases({ org, projectId, recent, onOpen }: {
  org: OrgRef; projectId: string; recent: ReleaseInstance[]; onOpen: (releaseId: number, environmentId: number) => void
}) {
  const refresh = useRefresh(org, projectId)
  const [pending, setPending] = useState<Pending | null>(null)
  const [comment, setComment] = useState('')
  const act = useMutation({
    mutationFn: (p: Pending) => api.post(`/api/releases/${org.id}/${projectId}/${p.release.id}/${p.env.id}/${p.action}`, { comment: comment.trim() || null }),
    onSuccess: () => { setPending(null); setComment(''); refresh() },
  })
  if (recent.length === 0) return <div className="text-small text-default-500">Esta definición no tiene releases recientes. Crea una en la otra pestaña.</div>

  return (
    <div className="flex flex-col gap-3">
      <p className="text-tiny text-default-500">Pulsa ▶ para desplegar (o volver a desplegar) una release en un entorno, ■ para cancelar un despliegue en curso o en cola, y el nombre del entorno para ver su detalle.</p>
      {recent.map((r) => (
        <div key={r.id} className="rounded-medium border border-default-200 p-2">
          <div className="mb-1.5 flex items-baseline gap-2 text-small">
            <span className="font-medium">{r.name}</span>
            <span className="text-tiny text-default-400">{timeAgo(r.createdOn)}{r.createdBy && ` · ${r.createdBy}`}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {r.environments.map((e) => {
              const active = isActiveEnv(e.status)
              const started = !['notStarted', 'undefined'].includes(e.status)
              return (
                <span key={e.id} className={`inline-flex items-center gap-1 rounded-small px-1.5 py-0.5 text-tiny ${ENV_CLS[e.status] ?? 'bg-default-100 text-default-600'}`}>
                  {started
                    ? <button type="button" className="font-medium hover:underline" onClick={() => onOpen(r.id, e.id)}>{e.name}</button>
                    : <span className="font-medium">{e.name}</span>}
                  <span className="opacity-70">{ENV_LABEL[e.status] ?? e.status}</span>
                  {active ? (
                    <button type="button" aria-label={`Cancelar el despliegue de ${r.name} en ${e.name}`} className="ml-0.5 text-danger hover:opacity-70"
                      onClick={() => setPending({ release: r, env: e, action: 'cancel' })}><Square size={11} /></button>
                  ) : (
                    <button type="button" aria-label={`Desplegar ${r.name} en ${e.name}`} className="ml-0.5 text-primary hover:opacity-70"
                      onClick={() => setPending({ release: r, env: e, action: 'deploy' })}><Play size={11} /></button>
                  )}
                </span>
              )
            })}
          </div>
          {pending?.release.id === r.id && (
            <div className="mt-2 flex flex-col gap-2 rounded-medium bg-default-50 p-2">
              <div className="text-small">
                {pending.action === 'deploy'
                  ? <>¿{['notStarted', 'undefined'].includes(pending.env.status) ? 'Desplegar' : 'Volver a desplegar'} <b>{r.name}</b> en <b>{pending.env.name}</b>? Si el entorno tiene aprobaciones previas, quedará esperando.</>
                  : <>¿Cancelar el despliegue de <b>{r.name}</b> en <b>{pending.env.name}</b>? Los pasos ya hechos no se deshacen.</>}
              </div>
              {pending.action === 'deploy' && <Input size="sm" aria-label="Comentario" placeholder="Comentario (opcional)" value={comment} onValueChange={setComment} maxLength={500} />}
              {act.error && <Alert color="danger" variant="faded" title={(act.error as Error).message} />}
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="light" onPress={() => { setPending(null); act.reset() }}>No</Button>
                <Button size="sm" color={pending.action === 'deploy' ? 'primary' : 'danger'} isLoading={act.isPending} onPress={() => act.mutate(pending)}>
                  {pending.action === 'deploy' ? 'Sí, desplegar' : 'Sí, cancelar'}
                </Button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

/** Estado de un entorno: icono + texto, nunca sólo color. */
const ENV: Record<string, { label: string; cls: string; icon: ReactNode }> = {
  succeeded: { label: 'Correcto', cls: 'bg-success-50 text-success-700 dark:text-success', icon: <CheckCircle2 size={12} /> },
  rejected: { label: 'Fallido', cls: 'bg-danger-50 text-danger-700 dark:text-danger', icon: <XCircle size={12} /> },
  partiallySucceeded: { label: 'Parcial', cls: 'bg-warning-50 text-warning-700 dark:text-warning', icon: <AlertTriangle size={12} /> },
  inProgress: { label: 'En curso', cls: 'bg-primary-50 text-primary-700 dark:text-primary', icon: <Loader2 size={12} className="animate-spin" /> },
  queued: { label: 'En cola', cls: 'bg-default-100 text-default-600', icon: <Clock size={12} /> },
  scheduled: { label: 'Programado', cls: 'bg-default-100 text-default-600', icon: <Clock size={12} /> },
  canceled: { label: 'Cancelado', cls: 'bg-default-100 text-default-600', icon: <Ban size={12} /> },
  notStarted: { label: 'Sin desplegar', cls: 'border border-dashed border-default-300 text-default-400', icon: <CircleDashed size={12} /> },
}

export function EnvChip({ org, projectId, env }: { org: OrgRef; projectId: string; env: ReleaseEnvStatus }) {
  const openRun = useOpenRun()
  const m = ENV[env.status] ?? ENV.notStarted
  const can = !!env.releaseId && env.environmentId > 0
  const body = (
    <span className={`inline-flex items-center gap-1 rounded-small px-1.5 py-0.5 text-tiny ${m.cls} ${can ? 'cursor-pointer hover:opacity-80' : ''}`}>
      {m.icon}<span className="font-medium">{env.name}</span>
    </span>
  )
  return (
    <Tooltip content={<div className="text-tiny"><b>{env.name}</b>: {m.label}{env.releaseName && <> · {env.releaseName}</>}{env.when && <> · {timeAgo(env.when)}</>}</div>}>
      {can
        ? <button type="button" aria-label={`${env.name}: ${m.label}`} onClick={() => openRun({ org, projectId, releaseId: env.releaseId!, environmentId: env.environmentId })}>{body}</button>
        : body}
    </Tooltip>
  )
}

/** Botones de cancelar para los entornos con un despliegue en cola o en curso. */
export function ActiveEnvCancels({ org, projectId, release }: { org: OrgRef; projectId: string; release: ReleasePipeline }) {
  return (
    <>
      {release.environments.filter((e) => isActiveEnv(e.status) && e.releaseId && e.environmentId > 0).map((e) => (
        <CancelRunButton key={e.environmentId} org={org} projectId={projectId} releaseId={e.releaseId!} environmentId={e.environmentId}
          compact label={`${e.releaseName ?? release.name} → ${e.name}`} />
      ))}
    </>
  )
}
