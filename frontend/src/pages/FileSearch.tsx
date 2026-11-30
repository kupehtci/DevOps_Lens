import { useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Button, Chip, Input, Modal, ModalBody, ModalContent, ModalHeader, Pagination, Switch, Table, TableBody,
  TableCell, TableColumn, TableHeader, TableRow, Tooltip,
} from '@heroui/react'
import { Download, Eye, FileSearch, FolderGit2, RotateCw, Search } from 'lucide-react'
import { api, withOrg, type FileMatch, type FileSearch as FileSearchResult } from '../lib/api'
import { useOrgFilter } from '../lib/context'
import { ErrorsBanner, Loading, OrgChip, PageHeader } from '../components/Shared'

const PRESETS = ['metadatos.json', '*.csproj', 'Dockerfile', 'azure-pipelines*.yml', 'package.json', 'pom.xml', '*.sln']
const PAGE = 50
const MAX_FIELD_COLS = 8

// ---------------------------------------------------------------- extracción de campos

type Fields = Record<string, string>

/** JSON: valores escalares de primer y segundo nivel ("a.b"). Arrays de escalares se unen con comas. */
function jsonFields(text: string): Fields | null {
  let data: unknown
  try { data = JSON.parse(text.replace(/^﻿/, '')) } catch { return null }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const out: Fields = {}
  const put = (k: string, v: unknown) => {
    if (v === null || v === undefined) return
    if (['string', 'number', 'boolean'].includes(typeof v)) out[k] = String(v)
    else if (Array.isArray(v) && v.every((x) => ['string', 'number'].includes(typeof x))) out[k] = v.join(', ')
  }
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k2, v2] of Object.entries(v as Record<string, unknown>)) put(`${k}.${k2}`, v2)
    } else put(k, v)
  }
  return out
}

/** Proyectos MSBuild (.csproj/.vbproj/.fsproj): framework, SDK, tipo de salida y nº de paquetes. */
function msbuildFields(text: string): Fields {
  const tag = (t: string) => new RegExp(`<${t}>([^<]+)</${t}>`, 'i').exec(text)?.[1]?.trim()
  const out: Fields = {}
  const tf = tag('TargetFrameworks') ?? tag('TargetFramework') ?? tag('TargetFrameworkVersion')
  if (tf) out['TargetFramework'] = tf
  const sdk = /<Project[^>]*\sSdk="([^"]+)"/i.exec(text)?.[1]
  out['Formato'] = sdk ? `SDK (${sdk})` : 'Clásico'
  const ot = tag('OutputType'); if (ot) out['OutputType'] = ot
  const an = tag('AssemblyName'); if (an) out['AssemblyName'] = an
  const pk = (text.match(/<PackageReference\b/gi) ?? []).length
  out['Paquetes NuGet'] = String(pk)
  return out
}

function fieldsOf(m: FileMatch): Fields | null {
  if (!m.content) return null
  const p = m.path.toLowerCase()
  if (p.endsWith('.json')) return jsonFields(m.content)
  if (/\.(cs|vb|fs)proj$/.test(p)) return msbuildFields(m.content)
  return null
}

const csvCell = (v: string) => (/[";\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

// ---------------------------------------------------------------- página

export default function FileSearchPage() {
  const { orgId } = useOrgFilter()
  const qc = useQueryClient()
  const [input, setInput] = useState('metadatos.json')
  const [pattern, setPattern] = useState<string | null>(null)
  const [withContent, setWithContent] = useState(true)
  const [filter, setFilter] = useState('')
  const [page, setPage] = useState(1)
  const [viewing, setViewing] = useState<FileMatch | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const key = ['file-search', orgId, pattern, withContent]
  const { data, isFetching, error } = useQuery({
    queryKey: key,
    queryFn: () => api.get<FileSearchResult>(withOrg('/api/files/search', orgId, { pattern: pattern!, content: String(withContent) })),
    enabled: !!pattern,
    staleTime: 5 * 60_000,
  })

  const search = (e?: FormEvent, p = input) => {
    e?.preventDefault()
    const v = p.trim()
    if (!v) return
    setInput(v); setPattern(v); setPage(1)
  }

  const reindex = async () => {
    if (!pattern) return
    setRefreshing(true)
    try {
      const fresh = await api.get<FileSearchResult>(withOrg('/api/files/search', orgId, { pattern, content: String(withContent), refresh: 'true' }))
      qc.setQueryData(key, fresh)
    } finally { setRefreshing(false) }
  }

  // Campos extraídos y columnas dinámicas (las claves más frecuentes).
  const enriched = useMemo(() => (data?.items ?? []).map((m) => ({ m, f: fieldsOf(m) })), [data])
  const fieldCols = useMemo(() => {
    const freq = new Map<string, number>()
    enriched.forEach(({ f }) => f && Object.keys(f).forEach((k) => freq.set(k, (freq.get(k) ?? 0) + 1)))
    return [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_FIELD_COLS).map(([k]) => k)
  }, [enriched])

  const rows = useMemo(() => {
    const t = filter.toLowerCase()
    return enriched.filter(({ m, f }) => !t || [m.org.label, m.projectName, m.repoName, m.path, ...Object.values(f ?? {})]
      .some((s) => s.toLowerCase().includes(t)))
  }, [enriched, filter])
  const pages = Math.max(1, Math.ceil(rows.length / PAGE))
  const repoCount = new Set(rows.map(({ m }) => `${m.org.id}/${m.repoId}`)).size

  const exportCsv = () => {
    const head = ['Organización', 'Proyecto', 'Repositorio', 'Rama', 'Ruta', ...fieldCols, 'URL']
    const lines = rows.map(({ m, f }) => [m.org.label, m.projectName, m.repoName, m.branch ?? '', m.path,
      ...fieldCols.map((k) => f?.[k] ?? ''), m.webUrl ?? ''].map(csvCell).join(';'))
    const blob = new Blob(['﻿' + [head.join(';'), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `ficheros-${(pattern ?? 'busqueda').replace(/[^\w.-]+/g, '_')}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const columns = [
    { key: 'where', label: 'ORGANIZACIÓN / PROYECTO' }, { key: 'repo', label: 'REPOSITORIO' }, { key: 'path', label: 'RUTA' },
    ...fieldCols.map((k) => ({ key: `f:${k}`, label: k })), { key: 'view', label: '' },
  ]
  const cell = ({ m, f }: { m: FileMatch; f: Fields | null }, k: string): ReactNode => {
    if (k.startsWith('f:')) {
      const v = f?.[k.slice(2)]
      return v ? <span className="line-clamp-2 max-w-60 text-small" title={v}>{v}</span> : <span className="text-default-300">—</span>
    }
    switch (k) {
      case 'where': return <div className="flex flex-col items-start gap-1"><OrgChip org={m.org} /><span className="text-tiny text-default-500">{m.projectName}</span></div>
      case 'repo': return <span className="flex items-center gap-1 text-small font-medium"><FolderGit2 size={14} className="text-default-400" />{m.repoName}</span>
      case 'path': return (
        <div className="min-w-52 max-w-md">
          {m.webUrl ? <a href={m.webUrl} target="_blank" rel="noreferrer" className="break-all font-mono text-tiny hover:text-primary">{m.path}</a>
            : <span className="break-all font-mono text-tiny">{m.path}</span>}
          {m.branch && <div className="text-tiny text-default-400">{m.branch}</div>}
        </div>
      )
      case 'view': return m.content != null
        ? <Tooltip content="Ver contenido"><Button isIconOnly size="sm" variant="light" aria-label={`Ver ${m.path}`} onPress={() => setViewing(m)}><Eye size={15} /></Button></Tooltip>
        : m.contentError ? <Tooltip content={m.contentError}><span className="text-tiny text-warning">sin acceso</span></Tooltip> : null
      default: return null
    }
  }

  return (
    <>
      <PageHeader title="Buscar ficheros" subtitle="Localiza un fichero en la rama por defecto de todos los repositorios Git de tus organizaciones" />

      <form onSubmit={search} className="mb-3 flex flex-wrap items-center gap-3">
        <Input className="max-w-md" size="sm" aria-label="Patrón de fichero" placeholder="metadatos.json, *.csproj, src/**/appsettings*.json"
          startContent={<Search size={16} />} value={input} onValueChange={setInput} />
        <Button type="submit" color="primary" size="sm" isLoading={isFetching && !refreshing} startContent={!isFetching && <FileSearch size={16} />}>Buscar</Button>
        <Switch size="sm" isSelected={withContent} onValueChange={setWithContent}>
          <span className="text-small">Leer contenido y extraer campos</span>
        </Switch>
      </form>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className="text-tiny text-default-500">Ejemplos:</span>
        {PRESETS.map((p) => (
          <Chip key={p} size="sm" variant={pattern === p ? 'solid' : 'flat'} color={pattern === p ? 'primary' : 'default'}
            className="cursor-pointer font-mono" onClick={() => search(undefined, p)}>{p}</Chip>
        ))}
        <span className="text-tiny text-default-400">· varios patrones separados por comas · con «/» se compara la ruta completa</span>
      </div>

      {!pattern && (
        <Alert color="default" variant="faded" title="Cómo funciona"
          description="La primera búsqueda indexa las rutas de todos los repositorios (una llamada por repositorio) y puede tardar hasta un minuto. El índice se guarda 30 minutos: las búsquedas siguientes son inmediatas. El contenido sólo se descarga de los ficheros encontrados (máx. 300)." />
      )}

      {error && <Alert color="danger" className="mb-4" title={(error as Error).message} />}
      <ErrorsBanner errors={data?.errors} />

      {pattern && isFetching && !data && <Loading label="Indexando repositorios… la primera vez puede tardar hasta un minuto" />}

      {data && (
        <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-small text-default-600">
              <b>{rows.length}</b> fichero{rows.length === 1 ? '' : 's'} en <b>{repoCount}</b> repositorio{repoCount === 1 ? '' : 's'}
              <span className="text-default-400">· {data.reposScanned} repositorios revisados{data.reposSkipped ? `, ${data.reposSkipped} vacíos o deshabilitados omitidos` : ''}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input size="sm" className="w-64" placeholder="Filtrar resultados…" value={filter} isClearable
                onValueChange={(v) => { setFilter(v); setPage(1) }} onClear={() => setFilter('')} />
              <Button size="sm" variant="flat" startContent={<Download size={14} />} onPress={exportCsv} isDisabled={!rows.length}>CSV</Button>
              <Tooltip content="Vuelve a leer el árbol de todos los repositorios (ignora la caché de 30 min)">
                <Button size="sm" variant="flat" isLoading={refreshing} startContent={!refreshing && <RotateCw size={14} />} onPress={reindex}>Reindexar</Button>
              </Tooltip>
            </div>
          </div>

          {data.truncated && <Alert color="warning" className="mb-3" title="Demasiados resultados: se muestran los 2.000 primeros. Afina el patrón." />}
          {data.contentSkipped && <Alert color="warning" className="mb-3" title="Más de 300 ficheros: no se ha leído su contenido. Afina el patrón o filtra por organización para ver los campos." />}
          {data.repoErrors.length > 0 && (
            <Alert color="warning" className="mb-3" title={`No se pudieron leer ${data.repoErrors.length} repositorio(s)`}
              description={<ul className="max-h-24 list-disc overflow-auto pl-4 text-tiny">{data.repoErrors.map((e) => <li key={e}>{e}</li>)}</ul>} />
          )}

          <Table aria-label="Ficheros encontrados" bottomContent={pages > 1 && (
            <div className="flex justify-center"><Pagination page={page} total={pages} onChange={setPage} showControls size="sm" /></div>
          )}>
            <TableHeader columns={columns}>{(c) => <TableColumn key={c.key}>{c.label}</TableColumn>}</TableHeader>
            <TableBody items={rows.slice((page - 1) * PAGE, page * PAGE).map((r) => ({ ...r, key: `${r.m.org.id}-${r.m.repoId}-${r.m.path}` }))}
              emptyContent={`Ningún repositorio contiene «${pattern}».`}>
              {(r) => <TableRow key={r.key}>{(k) => <TableCell>{cell(r, String(k))}</TableCell>}</TableRow>}
            </TableBody>
          </Table>
        </>
      )}

      <Modal isOpen={!!viewing} onClose={() => setViewing(null)} size="3xl" scrollBehavior="inside">
        <ModalContent>
          {viewing && (
            <>
              <ModalHeader className="flex flex-col gap-1">
                <span className="break-all font-mono text-medium">{viewing.path}</span>
                <span className="text-small font-normal text-default-500">{viewing.org.label} / {viewing.projectName} / {viewing.repoName} · {viewing.branch}</span>
              </ModalHeader>
              <ModalBody className="pb-6">
                {viewing.contentTruncated && <Alert color="warning" title="Fichero grande: se muestran los primeros 20.000 caracteres." />}
                <pre className="overflow-auto rounded-medium bg-default-100 p-3 font-mono text-tiny">{prettify(viewing)}</pre>
                {viewing.webUrl && <Button as="a" href={viewing.webUrl} target="_blank" rel="noreferrer" size="sm" variant="flat" className="self-start">Abrir en Azure DevOps</Button>}
              </ModalBody>
            </>
          )}
        </ModalContent>
      </Modal>
    </>
  )
}

function prettify(m: FileMatch) {
  if (m.path.toLowerCase().endsWith('.json') && !m.contentTruncated) {
    try { return JSON.stringify(JSON.parse(m.content!.replace(/^﻿/, '')), null, 2) } catch { /* tal cual */ }
  }
  return m.content
}
