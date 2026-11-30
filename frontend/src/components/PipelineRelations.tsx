import { useMemo, useState } from 'react'
import { Tooltip } from '@heroui/react'
import { Box, GitBranch, Rocket } from 'lucide-react'
import type { BuildPipeline, OrgRef, ReleaseArtifact, ReleasePipeline } from '../lib/api'
import { ResultChip } from './Shared'
import { KindChip, useOpenRun } from './RunDetails'

const ROW = 50 // alto de cada fila del mapa (px); las curvas se calculan con él, sin medir el DOM

interface SourceNode {
  id: string
  label: string
  sub?: string
  kind: 'yaml' | 'classic' | 'external' | 'other'
  build?: BuildPipeline
}
interface Edge { from: string; to: number; primary: boolean; alias: string; branch?: string | null }

/** Clave de un origen: pipelines del proyecto por id; el resto por tipo + nombre. */
function sourceKey(a: ReleaseArtifact, projectId: string) {
  if (a.type.toLowerCase() === 'build' && a.sourceDefinitionId != null)
    return !a.sourceProjectId || a.sourceProjectId === projectId ? `b:${a.sourceDefinitionId}` : `x:${a.sourceProjectId}:${a.sourceDefinitionId}`
  return `o:${a.type}:${a.sourceName ?? a.alias}`
}

const TYPE_LABEL: Record<string, string> = {
  git: 'Repo Git', github: 'GitHub', tfvc: 'TFVC', packagemanagement: 'Azure Artifacts', dockerhub: 'Docker Hub',
  azurecontainerrepository: 'ACR', jenkins: 'Jenkins', externaltfsbuild: 'Build externa', custom: 'Otro',
}

/**
 * Mapa de qué pipeline (normalmente YAML) produce el artefacto que despliega cada Release.
 * Izquierda: orígenes; derecha: Releases; al pasar el ratón por un nodo se resaltan sus conexiones.
 */
export function RelationsMap({ org, projectId, builds, releases }: {
  org: OrgRef; projectId: string; builds: BuildPipeline[]; releases: ReleasePipeline[]
}) {
  const openRun = useOpenRun()
  const [hover, setHover] = useState<string | null>(null)

  const { sources, edges, orphanBuilds, orphanReleases } = useMemo(() => {
    const byId = new Map(builds.map((b) => [b.id, b]))
    const src = new Map<string, SourceNode>()
    const es: Edge[] = []
    releases.forEach((r, i) => {
      for (const a of r.artifacts ?? []) {
        const k = sourceKey(a, projectId)
        if (!src.has(k)) {
          const local = k.startsWith('b:') ? byId.get(a.sourceDefinitionId!) : undefined
          src.set(k, local
            ? { id: k, label: local.name, sub: local.yamlPath ?? local.folder ?? undefined, kind: local.kind, build: local }
            : k.startsWith('x:')
              ? { id: k, label: a.sourceName ?? `Pipeline ${a.sourceDefinitionId}`, sub: `Proyecto ${a.sourceProjectName ?? '?'}`, kind: 'external' }
              : k.startsWith('b:')
                ? { id: k, label: a.sourceName ?? `Pipeline ${a.sourceDefinitionId}`, sub: 'Pipeline eliminada o sin acceso', kind: 'external' }
                : { id: k, label: a.sourceName ?? a.alias, sub: TYPE_LABEL[a.type.toLowerCase()] ?? a.type, kind: 'other' })
        }
        es.push({ from: k, to: i, primary: a.isPrimary, alias: a.alias, branch: a.branch })
      }
    })
    // Orden: pipelines YAML primero, luego clásicas, de otros proyectos y otros orígenes; dentro, por la primera release que alimentan.
    const rank = { yaml: 0, classic: 1, external: 2, other: 3 }
    const firstTo = (k: string) => Math.min(...es.filter((e) => e.from === k).map((e) => e.to))
    const ordered = [...src.values()].sort((a, b) => rank[a.kind] - rank[b.kind] || firstTo(a.id) - firstTo(b.id))
    const used = new Set([...src.values()].filter((s) => s.build).map((s) => s.build!.id))
    return {
      sources: ordered, edges: es,
      orphanBuilds: builds.filter((b) => b.kind === 'yaml' && !used.has(b.id)),
      orphanReleases: releases.filter((r) => !(r.artifacts ?? []).length),
    }
  }, [builds, releases, projectId])

  if (releases.length === 0) return <div className="text-small text-default-500">Este proyecto no tiene Releases.</div>
  if (edges.length === 0) return <div className="text-small text-default-500">Ninguna Release de este proyecto declara artefactos.</div>

  const rows = Math.max(sources.length, releases.length)
  const height = rows * ROW
  const yOf = (i: number, n: number) => (i + 0.5) * ROW + ((rows - n) * ROW) / 2 // centra la columna más corta
  const srcIndex = new Map(sources.map((s, i) => [s.id, i]))
  const active = (e: Edge) => !hover || hover === e.from || hover === `r:${e.to}`
  const nodeActive = (id: string) => !hover || hover === id || edges.some((e) => active(e) && (e.from === id || `r:${e.to}` === id))

  return (
    <div className="flex flex-col gap-3">
      <div className="relative overflow-x-auto">
        <div className="relative grid min-w-[720px] grid-cols-[minmax(0,2fr)_minmax(80px,1fr)_minmax(0,2fr)]" style={{ height }}>
          {/* Orígenes */}
          <div className="relative">
            {sources.map((s, i) => (
              <div key={s.id} onMouseEnter={() => setHover(s.id)} onMouseLeave={() => setHover(null)}
                className={`absolute inset-x-0 flex items-center gap-2 rounded-medium border border-default-200 bg-content1 px-2 transition-opacity ${nodeActive(s.id) ? '' : 'opacity-30'}`}
                style={{ top: yOf(i, sources.length) - 19, height: 38 }}>
                {s.build ? <KindChip kind={s.build.kind} /> : s.kind === 'external'
                  ? <span className="rounded-small bg-default-100 px-1.5 text-[10px] font-semibold uppercase text-default-600">Otro proy.</span>
                  : <Box size={14} className="shrink-0 text-default-400" />}
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="truncate text-small font-medium">{s.label}</div>
                  {s.sub && <div className="truncate font-mono text-[10.5px] text-default-400">{s.sub}</div>}
                </div>
                {s.build?.latestRun && (
                  <button type="button" className="shrink-0" aria-label={`Última ejecución de ${s.label}`}
                    onClick={() => openRun({ org, projectId, buildId: s.build!.latestRun!.id })}>
                    <ResultChip status={s.build.latestRun.status} result={s.build.latestRun.status === 'completed' ? s.build.latestRun.result : undefined} />
                  </button>
                )}
              </div>
            ))}
          </div>

          {/* Conexiones */}
          <svg className="h-full w-full" viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" aria-hidden>
            {edges.map((e, k) => {
              const y1 = yOf(srcIndex.get(e.from)!, sources.length)
              const y2 = yOf(e.to, releases.length)
              const on = active(e)
              return (
                <path key={k} d={`M0 ${y1} C50 ${y1} 50 ${y2} 100 ${y2}`} fill="none" vectorEffect="non-scaling-stroke"
                  stroke={on ? 'var(--series-1)' : 'hsl(var(--heroui-default-300))'} strokeWidth={on && hover ? 2.5 : 1.5}
                  strokeDasharray={e.primary ? undefined : '4 3'} opacity={on ? 1 : 0.35} />
              )
            })}
          </svg>

          {/* Releases */}
          <div className="relative">
            {releases.map((r, i) => {
              const id = `r:${i}`
              const failed = r.environments.filter((e) => e.status === 'rejected').map((e) => e.name)
              return (
                <div key={r.id} onMouseEnter={() => setHover(id)} onMouseLeave={() => setHover(null)}
                  className={`absolute inset-x-0 flex items-center gap-2 rounded-medium border border-default-200 bg-content1 px-2 transition-opacity ${nodeActive(id) ? '' : 'opacity-30'}`}
                  style={{ top: yOf(i, releases.length) - 19, height: 38 }}>
                  <Rocket size={14} className="shrink-0 text-secondary" />
                  <span className="min-w-0 flex-1 truncate text-small font-medium">{r.name}</span>
                  <span className="shrink-0 text-tiny text-default-400">{r.environments.map((e) => e.name).join(' › ')}</span>
                  {failed.length > 0 && <span className="shrink-0 text-tiny text-danger">✕ {failed.join(', ')}</span>}
                </div>
              )
            })}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-tiny text-default-500">
        <span className="flex items-center gap-1"><svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke="var(--series-1)" strokeWidth="2" /></svg>artefacto principal</span>
        <span className="flex items-center gap-1"><svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke="var(--series-1)" strokeWidth="2" strokeDasharray="4 3" /></svg>artefacto adicional</span>
        <span>Pasa el ratón por un nodo para resaltar sus relaciones.</span>
      </div>

      {(orphanBuilds.length > 0 || orphanReleases.length > 0) && (
        <div className="flex flex-col gap-1 text-tiny text-default-500">
          {orphanBuilds.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <GitBranch size={12} /> Pipelines YAML que no alimentan ninguna Release:
              {orphanBuilds.map((b) => <Tooltip key={b.id} content={b.yamlPath ?? b.name}><span className="rounded-small bg-default-100 px-1.5">{b.name}</span></Tooltip>)}
            </div>
          )}
          {orphanReleases.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <Rocket size={12} /> Releases sin artefactos:
              {orphanReleases.map((r) => <span key={r.id} className="rounded-small bg-default-100 px-1.5">{r.name}</span>)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
