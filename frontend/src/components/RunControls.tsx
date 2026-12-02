import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Button, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Select, SelectItem, Spinner, Switch, Tooltip,
} from '@heroui/react'
import { GitBranch, Lock, Play, Plus, Square, Trash2 } from 'lucide-react'
import { api, type OrgRef, type QueueInfo, type QueueResult } from '../lib/api'

/** Estados de una build en los que tiene sentido cancelar. */
export const isActiveRun = (status?: string | null) => status === 'inProgress' || status === 'notStarted'
/** Estados de un entorno de release en los que se puede cancelar el despliegue. */
export const isActiveEnv = (status?: string | null) => status === 'inProgress' || status === 'queued' || status === 'scheduled'

/** Tras lanzar o cancelar: refresca lo que muestra el estado de las ejecuciones. */
function useRefreshRuns(org: OrgRef, projectId: string) {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['project-pipelines', org.id, projectId] })
    qc.invalidateQueries({ queryKey: ['run-details', org.id] })
    qc.invalidateQueries({ queryKey: ['runs'] })
    qc.invalidateQueries({ queryKey: ['release-launch-info', org.id, projectId] })
  }
}

// ---------------------------------------------------------------- cancelar

/** Cancela una build (buildId) o el despliegue de un entorno de release (releaseId + environmentId). */
export function CancelRunButton({ org, projectId, buildId, releaseId, environmentId, label, compact }: {
  org: OrgRef; projectId: string; buildId?: number; releaseId?: number; environmentId?: number; label?: string; compact?: boolean
}) {
  const [confirm, setConfirm] = useState(false)
  const refresh = useRefreshRuns(org, projectId)
  const isRel = releaseId != null
  const cancel = useMutation({
    mutationFn: () => isRel
      ? api.post(`/api/releases/${org.id}/${projectId}/${releaseId}/${environmentId}/cancel`, {})
      : api.post(`/api/runs/${org.id}/${projectId}/${buildId}/cancel`),
    onSuccess: () => { setConfirm(false); refresh() },
  })
  return (
    <>
      <Tooltip content={isRel ? `Cancelar el despliegue${label ? ` de ${label}` : ''}` : 'Cancelar la ejecución'} isDisabled={!compact}>
        <Button size="sm" variant="flat" color="danger" isIconOnly={compact} aria-label={isRel ? `Cancelar el despliegue${label ? ` de ${label}` : ''}` : 'Cancelar la ejecución'}
          startContent={compact ? undefined : <Square size={13} />} isDisabled={cancel.isSuccess} onPress={() => setConfirm(true)}>
          {compact ? <Square size={13} /> : cancel.isSuccess ? 'Cancelando…' : 'Cancelar'}
        </Button>
      </Tooltip>
      <Modal isOpen={confirm} onOpenChange={(o) => { setConfirm(o); if (!o) cancel.reset() }} size="sm">
        <ModalContent>
          {(close) => (
            <>
              <ModalHeader>{isRel ? '¿Cancelar el despliegue?' : '¿Cancelar la ejecución?'}</ModalHeader>
              <ModalBody className="text-small">
                <p>Se detendrá <b>{label ?? (isRel ? `el despliegue de la release ${releaseId}` : `la ejecución ${buildId}`)}</b> en Azure DevOps. Los pasos ya hechos no se deshacen.</p>
                {cancel.error && <Alert color="danger" variant="faded" title={(cancel.error as Error).message} />}
              </ModalBody>
              <ModalFooter>
                <Button variant="light" onPress={close}>No</Button>
                <Button color="danger" isLoading={cancel.isPending} onPress={() => cancel.mutate()}>Sí, cancelar</Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>
    </>
  )
}

// ---------------------------------------------------------------- lanzar

interface Extra { key: string; value: string }

export function LaunchRunModal({ org, projectId, definitionId, name, onClose, onLaunched }: {
  org: OrgRef; projectId: string; definitionId: number; name: string; onClose: () => void; onLaunched: (r: QueueResult) => void
}) {
  const refresh = useRefreshRuns(org, projectId)
  const { data: info, isLoading, error } = useQuery({
    queryKey: ['queue-info', org.id, projectId, definitionId],
    queryFn: () => api.get<QueueInfo>(`/api/pipelines/${org.id}/${projectId}/${definitionId}/queue-info`),
    staleTime: 60_000, refetchOnWindowFocus: false,
  })
  const [branch, setBranch] = useState('')
  const [params, setParams] = useState<Record<string, string>>({})
  const [vars, setVars] = useState<Record<string, string>>({})
  const [extras, setExtras] = useState<Extra[]>([])
  const [showVars, setShowVars] = useState(false)

  useEffect(() => {
    if (!info) return
    setBranch(info.defaultBranch ?? '')
    setParams(Object.fromEntries(info.parameters.map((p) => [p.name, p.default ?? (p.type === 'boolean' ? 'false' : '')])))
  }, [info])

  const launch = useMutation({
    mutationFn: () => {
      // Sólo se envían los parámetros cambiados respecto al valor por defecto y las variables que se hayan rellenado.
      const parameters: Record<string, string> = {}
      info?.parameters.forEach((p) => { if ((params[p.name] ?? '') !== (p.default ?? (p.type === 'boolean' ? 'false' : ''))) parameters[p.name] = params[p.name] ?? '' })
      const variables: Record<string, string> = {}
      Object.entries(vars).forEach(([k, v]) => { if (v !== '') variables[k] = v })
      extras.filter((e) => e.key.trim()).forEach((e) => {
        if (info?.kind === 'yaml') parameters[e.key.trim()] = e.value
        else variables[e.key.trim()] = e.value
      })
      return api.post<QueueResult>(`/api/pipelines/${org.id}/${projectId}/${definitionId}/runs`,
        { branch: branch.trim() || null, parameters, variables })
    },
    onSuccess: (r) => { refresh(); onLaunched(r) },
  })

  const branchOk = !info?.branches.length || !branch.trim() || info.branches.includes(branch.trim())
  const listId = `branches-${definitionId}`
  const disabled = info?.queueStatus === 'disabled'

  return (
    <Modal isOpen onOpenChange={(o) => { if (!o) onClose() }} size="2xl" scrollBehavior="inside">
      <ModalContent>
        {(close) => (
          <>
            <ModalHeader className="flex flex-col gap-0.5">
              <span className="flex items-center gap-2"><Play size={18} className="text-primary" /> Ejecutar pipeline</span>
              <span className="text-small font-normal text-default-500">{name}</span>
            </ModalHeader>
            <ModalBody className="gap-4">
              {isLoading && <div className="flex items-center gap-2 text-small text-default-500"><Spinner size="sm" /> Leyendo la definición…</div>}
              {error && <Alert color="danger" variant="faded" title={(error as Error).message} />}
              {info && (
                <>
                  {disabled && <Alert color="warning" variant="faded" title="La pipeline está deshabilitada" description="Azure DevOps rechazará la ejecución hasta que se habilite." />}
                  {info.warnings.map((w) => <Alert key={w} color="warning" variant="faded" title={w} />)}

                  <div>
                    <Input size="sm" label="Rama" labelPlacement="outside" placeholder={info.defaultBranch ?? 'main'} value={branch} onValueChange={setBranch}
                      startContent={<GitBranch size={14} className="text-default-400" />} list={listId}
                      description={info.repositoryName ? `Repositorio ${info.repositoryName}${info.branches.length ? ` · ${info.branches.length} ramas` : ''}` : undefined}
                      color={branchOk ? 'default' : 'warning'} />
                    <datalist id={listId}>{info.branches.map((b) => <option key={b} value={b} />)}</datalist>
                    {!branchOk && <div className="mt-1 text-tiny text-warning">Esa rama no existe en el repositorio.</div>}
                  </div>

                  {info.parameters.length > 0 && (
                    <section className="flex flex-col gap-3">
                      <h3 className="text-small font-semibold">Parámetros</h3>
                      {info.parameters.map((p) => {
                        const label = p.displayName || p.name
                        const val = params[p.name] ?? ''
                        if (p.type === 'boolean')
                          return <Switch key={p.name} size="sm" isSelected={val === 'true'} onValueChange={(v) => setParams({ ...params, [p.name]: String(v) })}>{label}</Switch>
                        if (p.values.length)
                          return (
                            <Select key={p.name} size="sm" label={label} labelPlacement="outside" selectedKeys={val ? [val] : []} disallowEmptySelection
                              onSelectionChange={(k) => setParams({ ...params, [p.name]: String(Array.from(k)[0] ?? '') })}>
                              {p.values.map((v) => <SelectItem key={v}>{v}</SelectItem>)}
                            </Select>
                          )
                        return <Input key={p.name} size="sm" label={label} labelPlacement="outside" type={p.type === 'number' ? 'number' : 'text'}
                          placeholder={p.default || 'vacío'} value={val} onValueChange={(v) => setParams({ ...params, [p.name]: v })} />
                      })}
                    </section>
                  )}
                  {info.complexParameters.length > 0 && (
                    <div className="text-tiny text-default-500">
                      Se usarán los valores por defecto de los parámetros complejos ({info.complexParameters.join(', ')}).
                    </div>
                  )}

                  {info.variables.length > 0 && (
                    <section className="flex flex-col gap-2">
                      <button type="button" className="w-fit text-small font-semibold hover:text-primary" onClick={() => setShowVars(!showVars)}>
                        {showVars ? '▾' : '▸'} Variables modificables al lanzar ({info.variables.length})
                      </button>
                      {showVars && info.variables.map((v) => (
                        <Input key={v.name} size="sm" label={v.name} labelPlacement="outside-left" classNames={{ label: 'w-48 shrink-0 font-mono text-tiny' }}
                          placeholder={v.isSecret ? '(secreto: vacío = no cambiar)' : `${v.value ?? ''} (vacío = no cambiar)`}
                          type={v.isSecret ? 'password' : 'text'} value={vars[v.name] ?? ''} onValueChange={(x) => setVars({ ...vars, [v.name]: x })}
                          endContent={v.isSecret ? <Lock size={13} className="text-default-400" /> : null} />
                      ))}
                    </section>
                  )}

                  <section className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <h3 className="text-small font-semibold">{info.kind === 'yaml' ? 'Otros parámetros' : 'Otras variables'}</h3>
                      <span className="text-tiny text-default-500">
                        {info.kind === 'yaml' ? 'Si la pipeline tiene parámetros que no se han detectado.' : 'Sólo las que permitan cambiarse al encolar.'}
                      </span>
                    </div>
                    {extras.map((e, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <Input size="sm" aria-label="Nombre" placeholder="nombre" className="max-w-48 font-mono" value={e.key}
                          onValueChange={(v) => setExtras(extras.map((x, j) => (j === i ? { ...x, key: v } : x)))} />
                        <Input size="sm" aria-label="Valor" placeholder="valor" value={e.value}
                          onValueChange={(v) => setExtras(extras.map((x, j) => (j === i ? { ...x, value: v } : x)))} />
                        <Button size="sm" isIconOnly variant="light" aria-label="Quitar" onPress={() => setExtras(extras.filter((_, j) => j !== i))}><Trash2 size={14} /></Button>
                      </div>
                    ))}
                    <Button size="sm" variant="flat" className="w-fit" startContent={<Plus size={14} />} onPress={() => setExtras([...extras, { key: '', value: '' }])}>Añadir</Button>
                  </section>

                  {launch.error && <Alert color="danger" variant="faded" title="No se pudo lanzar" description={(launch.error as Error).message} />}
                </>
              )}
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={close}>Cancelar</Button>
              <Button color="primary" startContent={!launch.isPending && <Play size={15} />} isLoading={launch.isPending}
                isDisabled={!info || disabled} onPress={() => launch.mutate()}>
                Ejecutar
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  )
}
