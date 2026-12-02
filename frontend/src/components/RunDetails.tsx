import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Alert, Button, Card, CardBody, Chip, Drawer, DrawerBody, DrawerContent, DrawerHeader, Progress, Switch, Tooltip,
} from '@heroui/react'
import {
  AlertTriangle, Ban, CheckCircle2, ChevronDown, ChevronRight, Circle, Copy, ExternalLink, GitBranch, Loader2,
  MinusCircle, ScrollText, Server, User, XCircle,
} from 'lucide-react'
import { api, type LogTail, type OrgRef, type Run, type RunDetails, type RunKind, type StepFocus, type TimelineNode } from '../lib/api'
import { branch, duration, timeAgo } from '../lib/format'
import { Loading, OrgChip, ResultChip } from './Shared'
import { ProjectAdmins } from './ProjectAdmins'
import { CancelRunButton, isActiveRun } from './RunControls'

/** Build (buildId) o despliegue de release (releaseId + environmentId). */
export interface RunTarget { org: OrgRef; projectId: string; buildId?: number; releaseId?: number; environmentId?: number }

const isRelease = (t: RunTarget) => t.releaseId != null
const targetKey = (t: RunTarget) => (isRelease(t) ? `r${t.releaseId}-${t.environmentId}` : `b${t.buildId}`)
const detailsUrl = (t: RunTarget) => isRelease(t)
  ? `/api/releases/${t.org.id}/${t.projectId}/${t.releaseId}/${t.environmentId}`
  : `/api/runs/${t.org.id}/${t.projectId}/${t.buildId}`
const logUrl = (t: RunTarget, ref: number | string, tail: number) => isRelease(t)
  ? `${detailsUrl(t)}/logs?key=${encodeURIComponent(String(ref))}&tail=${tail}`
  : `${detailsUrl(t)}/logs/${ref}?tail=${tail}`
/** En builds se puede enlazar al log de una tarea concreta; en releases, al entorno. */
const adoLogLink = (t: RunTarget, runUrl: string, stepId: string) => (isRelease(t) ? runUrl : `${runUrl}&view=logs&t=${stepId}`)

/** Destino del panel de detalle para una ejecución de la lista (null si faltan datos). */
export function targetOf(r: Pick<Run, 'org' | 'projectId' | 'id' | 'kind' | 'releaseId' | 'environmentId'>): RunTarget | null {
  if (!r.projectId) return null
  if (r.kind === 'release') return r.releaseId && r.environmentId ? { org: r.org, projectId: r.projectId, releaseId: r.releaseId, environmentId: r.environmentId } : null
  return { org: r.org, projectId: r.projectId, buildId: r.id }
}

const KINDS: Record<RunKind, { label: string; cls: string; tip: string }> = {
  yaml: { label: 'YAML', cls: 'bg-primary-50 text-primary-700 dark:text-primary-500', tip: 'Pipeline YAML (CI/CD)' },
  classic: { label: 'Clásica', cls: 'bg-default-100 text-default-600', tip: 'Build clásica (editor visual)' },
  release: { label: 'Release', cls: 'bg-secondary-50 text-secondary-700 dark:text-secondary-500', tip: 'Despliegue de una Release clásica a un entorno' },
}

/** Etiqueta del tipo de pipeline (YAML / Clásica / Release). */
export function KindChip({ kind }: { kind?: RunKind }) {
  const k = KINDS[kind ?? 'yaml']
  return (
    <Tooltip content={k.tip}>
      <span className={`inline-flex h-5 shrink-0 items-center rounded-small px-1.5 text-[10px] font-semibold uppercase tracking-wide ${k.cls}`}>{k.label}</span>
    </Tooltip>
  )
}

const Ctx = createContext<(t: RunTarget) => void>(() => {})
export const useOpenRun = () => useContext(Ctx)

/** Proveedor global: cualquier página puede abrir el detalle de una ejecución en un panel lateral. */
export function RunDetailsProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<RunTarget | null>(null)
  return (
    <Ctx.Provider value={setTarget}>
      {children}
      <Drawer isOpen={!!target} onClose={() => setTarget(null)} size="4xl" scrollBehavior="inside">
        <DrawerContent>{target && <RunDetailsPanel key={`${target.org.id}-${targetKey(target)}`} target={target} />}</DrawerContent>
      </Drawer>
    </Ctx.Provider>
  )
}

/** Nombre de pipeline que abre el detalle + icono para ir a Azure DevOps. */
export function RunLink({ target, label, url, className }: {
  target?: RunTarget | null; label: ReactNode; url?: string | null; className?: string
}) {
  const open = useOpenRun()
  return (
    <span className={`inline-flex items-center gap-1 ${className ?? ''}`}>
      {target
        ? <button type="button" onClick={() => open(target)} className="text-left font-medium hover:text-primary hover:underline">{label}</button>
        : <span className="font-medium">{label}</span>}
      {url && (
        <a href={url} target="_blank" rel="noreferrer" aria-label="Abrir en Azure DevOps" className="text-default-400 hover:text-primary">
          <ExternalLink size={12} />
        </a>
      )}
    </span>
  )
}

// ---------------------------------------------------------------- panel

function RunDetailsPanel({ target }: { target: RunTarget }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['run-details', target.org.id, targetKey(target)],
    queryFn: () => api.get<RunDetails>(detailsUrl(target)),
    // En curso: se refresca cada 5 s; terminada: no cambia.
    refetchInterval: (q) => (q.state.data && q.state.data.run.status !== 'completed' ? 5000 : false),
  })

  if (isLoading) return <DrawerBody><Loading label="Leyendo timeline…" /></DrawerBody>
  if (error || !data) return <DrawerBody><Alert color="danger" title={(error as Error)?.message ?? 'No encontrada'} /></DrawerBody>

  const { run } = data
  const running = run.status !== 'completed'
  const pct = data.totalSteps ? Math.round((100 * data.completedSteps) / data.totalSteps) : 0

  return (
    <>
      <DrawerHeader className="flex flex-col gap-2 pr-12">
        <div className="flex flex-wrap items-center gap-2">
          <KindChip kind={run.kind} />
          <span className="text-large">{run.definitionName}</span>
          {run.environmentName && <Chip size="sm" variant="flat" color="secondary">→ {run.environmentName}</Chip>}
          <span className="font-normal text-default-400">{run.kind === 'release' ? run.buildNumber : `#${run.buildNumber}`}</span>
          <ResultChip status={run.status} result={running ? undefined : run.result} />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-small font-normal text-default-500">
          <OrgChip org={run.org} />
          <span>{run.projectName}</span>
          {run.sourceBranch && <span className="flex items-center gap-1"><GitBranch size={12} />{branch(run.sourceBranch)}</span>}
          {run.requestedFor && <span className="flex items-center gap-1"><User size={12} />{run.requestedFor}</span>}
          <span>{running ? `En curso desde ${timeAgo(run.startTime ?? run.queueTime)}` : `${timeAgo(run.finishTime)} · ${duration(run.startTime, run.finishTime)}`}</span>
          <Button as="a" href={run.url} target="_blank" rel="noreferrer" size="sm" variant="flat" endContent={<ExternalLink size={12} />}>
            Azure DevOps
          </Button>
          {target.buildId && target.projectId && isActiveRun(run.status) && (
            <CancelRunButton org={target.org} projectId={target.projectId} buildId={target.buildId} label={`${run.definitionName} #${run.buildNumber}`} />
          )}
          {target.releaseId && target.environmentId && target.projectId && (isActiveRun(run.status) || run.status === 'waitingApproval') && (
            <CancelRunButton org={target.org} projectId={target.projectId} releaseId={target.releaseId} environmentId={target.environmentId}
              label={`${run.buildNumber} → ${run.environmentName ?? ''}`} />
          )}
        </div>
      </DrawerHeader>

      <DrawerBody className="gap-5 pb-8">
        {data.totalSteps > 0 && (
          <Progress size="sm" aria-label="Progreso" value={pct} color={run.result === 'failed' ? 'danger' : running ? 'primary' : 'success'}
            label={`${data.completedSteps} de ${data.totalSteps} pasos completados`} showValueLabel isStriped={running} />
        )}

        {data.buildIssues.map((i, k) => <Alert key={k} color={i.type === 'error' ? 'danger' : i.type === 'info' ? 'primary' : 'warning'} title={i.message} />)}

        {data.current.length > 0 && (
          <section className="flex flex-col gap-3">
            <h3 className="flex items-center gap-2 font-semibold"><Loader2 size={16} className="animate-spin text-primary" /> Ahora mismo</h3>
            {data.current.map((f) => <FocusCard key={f.step.id} focus={f} target={target} runUrl={run.url} tone="primary" live />)}
          </section>
        )}
        {running && run.status !== 'waitingApproval' && data.current.length === 0 && data.totalSteps === 0 && (
          <Alert color="default" title="Esperando agente" description="La ejecución está en cola; todavía no hay pasos." />
        )}

        {data.failures.length > 0 && (
          <section className="flex flex-col gap-3">
            <h3 className="flex items-center gap-2 font-semibold text-danger"><XCircle size={16} /> Dónde ha fallado</h3>
            {data.failures.map((f) => <FocusCard key={f.step.id} focus={f} target={target} runUrl={run.url} tone="danger" />)}
            {run.projectId && (
              <div className="flex items-center gap-2 text-small text-default-500">
                Responsables del proyecto:
                <ProjectAdmins org={run.org} projectId={run.projectId} projectName={run.projectName}
                  notify={{ pipeline: run.definitionName, url: run.url, when: timeAgo(run.finishTime), requestedFor: run.requestedFor }} />
              </div>
            )}
          </section>
        )}

        {data.stages.length > 0 && (
          <section className="flex flex-col gap-2">
            <h3 className="font-semibold">Pasos</h3>
            <div className="flex flex-col gap-1">
              {data.stages.map((n) => <TreeNode key={n.id} node={n} target={target} runUrl={run.url} depth={0} />)}
            </div>
          </section>
        )}
      </DrawerBody>
    </>
  )
}

function FocusCard({ focus, target, runUrl, tone, live }: {
  focus: StepFocus; target: RunTarget; runUrl: string; tone: 'primary' | 'danger'; live?: boolean
}) {
  const { step } = focus
  const errors = step.issues.filter((i) => i.type === 'error')
  const warnings = step.issues.filter((i) => i.type !== 'error')
  return (
    <Card shadow="none" className={`border ${tone === 'danger' ? 'border-danger-200' : 'border-primary-200'}`}>
      <CardBody className="gap-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            {focus.path && <div className="truncate text-tiny text-default-500">{focus.path}</div>}
            <div className="flex items-center gap-2 font-semibold"><StateIcon node={step} />{step.name}</div>
          </div>
          <div className="flex items-center gap-3 text-tiny text-default-500">
            {step.workerName && <span className="flex items-center gap-1"><Server size={12} />{step.workerName}</span>}
            <span className="tabular-nums">{duration(step.startTime, step.finishTime)}</span>
          </div>
        </div>

        {errors.length > 0 && (
          <ul className="flex flex-col gap-1">
            {errors.slice(0, 5).map((i, k) => (
              <li key={k} className="whitespace-pre-wrap break-words rounded-medium bg-danger-50 px-2 py-1 font-mono text-tiny text-danger-700 dark:text-danger-500">
                {i.message}
              </li>
            ))}
            {errors.length > 5 && <li className="text-tiny text-default-500">… y {errors.length - 5} errores más</li>}
          </ul>
        )}
        {warnings.length > 0 && errors.length === 0 && (
          <div className="text-tiny text-warning-600">{warnings.length} aviso(s): {warnings[0].message}</div>
        )}

        {focus.logNote && <div className="text-tiny text-default-500">{focus.logNote}</div>}
        {focus.log
          ? <LogViewer target={target} logRef={step.logKey ?? focus.log.logId} initial={focus.log} live={live} />
          : (step.logKey ?? step.logId) != null && !focus.logNote && <LogViewer target={target} logRef={(step.logKey ?? step.logId)!} />}
        <a href={adoLogLink(target, runUrl, step.id)} target="_blank" rel="noreferrer"
          className="flex items-center gap-1 self-end text-tiny text-default-500 hover:text-primary">
          Ver log completo en Azure DevOps <ExternalLink size={11} />
        </a>
      </CardBody>
    </Card>
  )
}

// ---------------------------------------------------------------- árbol de pasos

const isOpenByDefault = (n: TimelineNode) =>
  n.state === 'inProgress' || n.result === 'failed' || n.result === 'abandoned'

function TreeNode({ node, target, runUrl, depth }: { node: TimelineNode; target: RunTarget; runUrl: string; depth: number }) {
  const [open, setOpen] = useState(isOpenByDefault(node))
  const [showLog, setShowLog] = useState(false)
  const hasChildren = node.children.length > 0
  const isTask = node.type === 'Task'
  const skipped = node.result === 'skipped' || (node.state === 'pending' && !node.startTime)
  const logRef = node.logKey ?? node.logId
  const canLog = isTask && logRef != null

  return (
    <div style={{ marginLeft: depth * 16 }}>
      <button type="button"
        onClick={() => (hasChildren ? setOpen(!open) : canLog && setShowLog(!showLog))}
        className={`flex w-full items-center gap-2 rounded-medium px-2 py-1 text-left hover:bg-default-100 ${skipped ? 'text-default-400' : ''} ${node.type === 'Stage' ? 'font-semibold' : node.type === 'Job' ? 'font-medium' : 'text-small'}`}>
        {hasChildren ? (open ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : <span className="w-[14px]" />}
        <StateIcon node={node} />
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
        {node.errorCount > 0 && <Chip size="sm" variant="flat" color="danger">{node.errorCount} err</Chip>}
        {node.warningCount > 0 && <Chip size="sm" variant="flat" color="warning">{node.warningCount} avisos</Chip>}
        {canLog && <Tooltip content="Ver final del log"><ScrollText size={14} className="text-default-400" /></Tooltip>}
        <span className="w-24 text-right text-tiny tabular-nums text-default-500">
          {node.startTime && !skipped ? duration(node.startTime, node.finishTime) : ''}
        </span>
      </button>
      {showLog && canLog && (
        <div className="my-2 ml-8 flex flex-col gap-1">
          {node.issues.filter((i) => i.type === 'error').slice(0, 3).map((i, k) => (
            <div key={k} className="whitespace-pre-wrap break-words font-mono text-tiny text-danger">{i.message}</div>
          ))}
          <LogViewer target={target} logRef={logRef!} />
          <a href={adoLogLink(target, runUrl, node.id)} target="_blank" rel="noreferrer"
            className="flex items-center gap-1 self-end text-tiny text-default-500 hover:text-primary">
            Log completo <ExternalLink size={11} />
          </a>
        </div>
      )}
      {open && node.children.map((c) => <TreeNode key={c.id} node={c} target={target} runUrl={runUrl} depth={depth + 1} />)}
    </div>
  )
}

/** Estado de un paso: siempre icono (con forma distinta) + tooltip, nunca sólo color. */
function StateIcon({ node }: { node: TimelineNode }) {
  const r = node.result
  let icon: ReactNode; let label: string
  if (node.state === 'inProgress') { icon = <Loader2 size={15} className="animate-spin text-primary" />; label = 'En curso' }
  else if (node.state !== 'completed') { icon = <Circle size={15} className="text-default-300" />; label = 'Pendiente' }
  else if (r === 'succeeded') { icon = <CheckCircle2 size={15} className="text-success" />; label = 'Correcto' }
  else if (r === 'failed' || r === 'abandoned') { icon = <XCircle size={15} className="text-danger" />; label = 'Fallido' }
  else if (r === 'succeededWithIssues' || r === 'partiallySucceeded') { icon = <AlertTriangle size={15} className="text-warning" />; label = 'Con avisos' }
  else if (r === 'canceled') { icon = <Ban size={15} className="text-default-400" />; label = 'Cancelado' }
  else { icon = <MinusCircle size={15} className="text-default-300" />; label = 'Omitido' }
  return <span role="img" aria-label={label} title={label} className="flex shrink-0">{icon}</span>
}

// ---------------------------------------------------------------- visor de log

const TS = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?Z\s?/
const STEPS = [80, 300, 1000, 2000]

interface Line { n: number; time?: string; text: string; kind: 'error' | 'warning' | 'section' | 'command' | 'group' | 'plain' }

function parse(log: LogTail): Line[] {
  const out: Line[] = []
  log.lines.forEach((raw, i) => {
    let text = raw.replace(/\u001b\[[0-9;]*m/g, '') // códigos de color ANSI
    let time: string | undefined
    const m = TS.exec(text)
    if (m) {
      time = new Date(`${m[1]}Z`).toLocaleTimeString('es-ES')
      text = text.slice(m[0].length)
    }
    let kind: Line['kind'] = 'plain'
    const tag = /^##\[(\w+)\]/.exec(text)
    if (tag) {
      const t = tag[1].toLowerCase()
      if (t === 'endgroup') return
      text = text.slice(tag[0].length)
      kind = t === 'error' ? 'error' : t === 'warning' ? 'warning' : t === 'section' ? 'section'
        : t === 'command' ? 'command' : t === 'group' ? 'group' : 'plain'
    } else if (/\b(error|fatal|exception)\b[:\s]/i.test(text) && !/\b0 error/i.test(text)) {
      kind = 'error'
    }
    out.push({ n: log.startLine + i, time, text, kind })
  })
  return out
}

const KIND_CLASS: Record<Line['kind'], string> = {
  error: 'text-danger-600 dark:text-danger-500 bg-danger-50/60 dark:bg-danger-50/20',
  warning: 'text-warning-700 dark:text-warning-500',
  section: 'font-semibold text-foreground',
  command: 'text-primary-600 dark:text-primary-500',
  group: 'font-semibold text-default-700',
  plain: 'text-default-700',
}

/**
 * Muestra sólo el final del log (80 líneas por defecto) con resaltado de errores; se puede ampliar
 * por pasos o filtrar a errores/avisos. Para el log completo se enlaza a Azure DevOps.
 */
function LogViewer({ target, logRef, initial, live }: { target: RunTarget; logRef: number | string; initial?: LogTail; live?: boolean }) {
  const id = logRef
  const [step, setStep] = useState(0)
  const [onlyIssues, setOnlyIssues] = useState(false)
  const tail = STEPS[step]
  const needFetch = !initial || step > 0
  const { data, isFetching, error } = useQuery({
    queryKey: ['run-log', target.org.id, targetKey(target), id, tail],
    queryFn: () => api.get<LogTail>(logUrl(target, id, tail)),
    enabled: needFetch,
    staleTime: live ? 0 : 10 * 60_000,
  })
  const log = needFetch ? data : initial
  const lines = useMemo(() => (log ? parse(log) : []), [log])
  const shown = onlyIssues ? lines.filter((l) => l.kind === 'error' || l.kind === 'warning') : lines
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight }, [log, onlyIssues])

  if (error) return <div className="text-tiny text-warning">{(error as Error).message}</div>
  if (!log) return <Loading label="Cargando log…" />

  const more = log.startLine > 1 && step < STEPS.length - 1
  const issues = lines.filter((l) => l.kind === 'error' || l.kind === 'warning').length

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-2 text-tiny text-default-500">
        <span>
          {log.startLine > 1 ? `Últimas ${log.lines.length} de ${log.totalLines} líneas` : `${log.totalLines} líneas`}
          {live && ' · se actualiza cada 5 s'}
        </span>
        <div className="flex items-center gap-2">
          {issues > 0 && (
            <Switch size="sm" isSelected={onlyIssues} onValueChange={setOnlyIssues}>
              <span className="text-tiny">Sólo errores/avisos ({issues})</span>
            </Switch>
          )}
          {more && (
            <Button size="sm" variant="light" isLoading={isFetching} onPress={() => setStep(step + 1)}>
              Ver más ({STEPS[step + 1]})
            </Button>
          )}
          <Tooltip content="Copiar">
            <Button size="sm" variant="light" isIconOnly aria-label="Copiar log"
              onPress={() => navigator.clipboard?.writeText(lines.map((l) => l.text).join('\n'))}>
              <Copy size={13} />
            </Button>
          </Tooltip>
        </div>
      </div>
      <div ref={box} className="max-h-80 overflow-auto rounded-medium border border-default-200 bg-default-50 py-1 font-mono text-[11.5px] leading-[1.45]">
        {shown.length === 0 && <div className="px-3 py-2 text-default-400">{onlyIssues ? 'Sin errores ni avisos en este tramo.' : 'Log vacío.'}</div>}
        {shown.map((l) => (
          <div key={l.n} className={`flex gap-3 px-2 ${KIND_CLASS[l.kind]}`}>
            <span className="w-10 shrink-0 select-none text-right text-default-400">{l.n}</span>
            {l.time && <span className="shrink-0 select-none text-default-400">{l.time}</span>}
            <span className="whitespace-pre-wrap break-all">{l.kind === 'group' ? `▸ ${l.text}` : l.text}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
