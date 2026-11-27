import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Chip, Input, Pagination, Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@heroui/react'
import { ExternalLink, Globe, Lock, Search } from 'lucide-react'
import { api, withOrg, type Aggregated, type Project } from '../lib/api'
import { useOrgFilter } from '../lib/context'
import { timeAgo } from '../lib/format'
import { ErrorsBanner, Loading, OrgChip, PageHeader, RefreshButton } from '../components/Shared'
import { ProjectAdmins } from '../components/ProjectAdmins'

const PAGE = 25

export default function ProjectsPage() {
  const { orgId } = useOrgFilter()
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['projects', orgId], queryFn: () => api.get<Aggregated<Project>>(withOrg('/api/projects', orgId)),
  })
  const rows = useMemo(() => {
    const t = q.toLowerCase()
    return (data?.items ?? []).filter((p) => !t || [p.name, p.description, p.org.label].some((s) => s?.toLowerCase().includes(t)))
  }, [data, q])
  const pages = Math.max(1, Math.ceil(rows.length / PAGE))

  return (
    <>
      <PageHeader title="Proyectos" subtitle={`${data?.items.length ?? 0} proyectos en total · pulsa en los administradores para contactarles`}
        actions={<RefreshButton loading={isFetching} onPress={() => refetch()} />} />
      <ErrorsBanner errors={data?.errors} />
      <Input className="mb-4 max-w-sm" size="sm" placeholder="Buscar proyecto…" startContent={<Search size={16} />}
        value={q} onValueChange={(v) => { setQ(v); setPage(1) }} isClearable onClear={() => setQ('')} />
      {isLoading ? <Loading /> : (
        <Table aria-label="Proyectos" bottomContent={pages > 1 && <div className="flex justify-center"><Pagination page={page} total={pages} onChange={setPage} showControls size="sm" /></div>}>
          <TableHeader>
            <TableColumn>PROYECTO</TableColumn><TableColumn>ORGANIZACIÓN</TableColumn><TableColumn>ADMINISTRADORES</TableColumn><TableColumn>VISIBILIDAD</TableColumn><TableColumn>ÚLTIMA ACTUALIZACIÓN</TableColumn>
          </TableHeader>
          <TableBody emptyContent="Sin proyectos.">
            {rows.slice((page - 1) * PAGE, page * PAGE).map((p) => (
              <TableRow key={`${p.org.id}-${p.id}`}>
                <TableCell>
                  <a href={p.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 font-medium hover:text-primary">{p.name} <ExternalLink size={12} /></a>
                  {p.description && <div className="line-clamp-1 max-w-xl text-tiny text-default-500">{p.description}</div>}
                </TableCell>
                <TableCell><OrgChip org={p.org} /></TableCell>
                <TableCell><ProjectAdmins org={p.org} projectId={p.id} projectName={p.name} /></TableCell>
                <TableCell>
                  <Chip size="sm" variant="flat" startContent={p.visibility === 'public' ? <Globe size={12} className="ml-1" /> : <Lock size={12} className="ml-1" />}>
                    {p.visibility === 'public' ? 'Público' : 'Privado'}
                  </Chip>
                </TableCell>
                <TableCell className="text-small">{timeAgo(p.lastUpdateTime)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  )
}
