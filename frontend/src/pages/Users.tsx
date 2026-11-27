import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Accordion, AccordionItem, Alert, Avatar, Chip, Drawer, DrawerBody, DrawerContent, DrawerHeader, Input, Pagination,
  Select, SelectItem, Switch, Table, TableBody, TableCell, TableColumn, TableHeader, TableRow, Tooltip,
} from '@heroui/react'
import { FolderKanban, Search, ShieldCheck, Users as UsersIcon } from 'lucide-react'
import { api, withOrg, type Aggregated, type DevOpsUser, type Group, type UserDetail } from '../lib/api'
import { useOrgFilter } from '../lib/context'
import { dateTime, timeAgo } from '../lib/format'
import { ErrorsBanner, Loading, OrgChip, PageHeader, RefreshButton } from '../components/Shared'

const PAGE = 25
const INACTIVE_DAYS = 90

export default function UsersPage() {
  const { orgId } = useOrgFilter()
  const [q, setQ] = useState('')
  const [level, setLevel] = useState('all')
  const [inactive, setInactive] = useState(false)
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<DevOpsUser | null>(null)

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['users', orgId], queryFn: () => api.get<Aggregated<DevOpsUser>>(withOrg('/api/users', orgId)),
  })
  const users = data?.items ?? []
  const levels = useMemo(() => [...new Set(users.map((u) => u.accessLevel).filter(Boolean))] as string[], [users])
  const isInactive = (u: DevOpsUser) => !u.lastAccessedDate || Date.now() - new Date(u.lastAccessedDate).getTime() > INACTIVE_DAYS * 86400000

  const rows = useMemo(() => {
    const t = q.toLowerCase()
    return users.filter((u) =>
      (level === 'all' || u.accessLevel === level) && (!inactive || isInactive(u)) &&
      (!t || [u.displayName, u.email, u.principalName, u.org.label].some((s) => s?.toLowerCase().includes(t))))
  }, [users, q, level, inactive])
  const pages = Math.max(1, Math.ceil(rows.length / PAGE))

  return (
    <>
      <PageHeader title="Usuarios" subtitle="Selecciona un usuario para ver sus proyectos y permisos"
        actions={<RefreshButton loading={isFetching} onPress={() => refetch()} />} />
      <ErrorsBanner errors={data?.errors} />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input className="max-w-sm" size="sm" placeholder="Nombre, email…" startContent={<Search size={16} />}
          value={q} onValueChange={(v) => { setQ(v); setPage(1) }} isClearable onClear={() => setQ('')} />
        <Select aria-label="Nivel de acceso" size="sm" className="w-56" selectedKeys={[level]}
          items={[{ k: 'all', l: 'Todos los niveles' }, ...levels.map((l) => ({ k: l, l }))]}
          onSelectionChange={(k) => { setLevel((Array.from(k)[0] as string) ?? 'all'); setPage(1) }}>
          {(i) => <SelectItem key={i.k}>{i.l}</SelectItem>}
        </Select>
        <Switch size="sm" isSelected={inactive} onValueChange={(v) => { setInactive(v); setPage(1) }}>
          Sin acceso en {INACTIVE_DAYS}+ días
        </Switch>
        <span className="text-small text-default-500">{rows.length} usuarios</span>
      </div>

      {isLoading ? <Loading /> : (
        <Table aria-label="Usuarios" selectionMode="single" onRowAction={(key) => setSelected(rows.find((u) => `${u.org.id}|${u.id}` === key) ?? null)}
          bottomContent={pages > 1 && <div className="flex justify-center"><Pagination page={page} total={pages} onChange={setPage} showControls size="sm" /></div>}>
          <TableHeader>
            <TableColumn>USUARIO</TableColumn><TableColumn>ORGANIZACIÓN</TableColumn><TableColumn>NIVEL DE ACCESO</TableColumn>
            <TableColumn>ÚLTIMO ACCESO</TableColumn><TableColumn>ORIGEN</TableColumn>
          </TableHeader>
          <TableBody emptyContent="Sin usuarios.">
            {rows.slice((page - 1) * PAGE, page * PAGE).map((u) => (
              <TableRow key={`${u.org.id}|${u.id}`} className="cursor-pointer">
                <TableCell>
                  <div className="flex items-center gap-3">
                    <Avatar size="sm" name={u.displayName} />
                    <div><div className="font-medium">{u.displayName}</div><div className="text-tiny text-default-500">{u.email ?? u.principalName}</div></div>
                  </div>
                </TableCell>
                <TableCell><OrgChip org={u.org} /></TableCell>
                <TableCell><Chip size="sm" variant="flat" color={u.accessLevel?.toLowerCase().includes('stakeholder') ? 'default' : 'primary'}>{u.accessLevel ?? '—'}</Chip></TableCell>
                <TableCell>
                  <Tooltip content={dateTime(u.lastAccessedDate)}>
                    <span className={`text-small ${isInactive(u) ? 'text-warning' : ''}`}>{u.lastAccessedDate ? timeAgo(u.lastAccessedDate) : 'Nunca'}</span>
                  </Tooltip>
                </TableCell>
                <TableCell className="text-small">{u.origin}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Drawer isOpen={!!selected} onClose={() => setSelected(null)} size="xl">
        <DrawerContent>
          {selected && <UserDetailPanel user={selected} />}
        </DrawerContent>
      </Drawer>
    </>
  )
}

function UserDetailPanel({ user }: { user: DevOpsUser }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['user', user.org.id, user.id],
    queryFn: () => api.get<UserDetail>(`/api/users/${user.org.id}/${encodeURIComponent(user.id)}`),
  })
  return (
    <>
      <DrawerHeader className="flex items-center gap-3">
        <Avatar name={user.displayName} />
        <div>
          <div>{user.displayName}</div>
          <div className="text-small font-normal text-default-500">{user.email ?? user.principalName}</div>
        </div>
      </DrawerHeader>
      <DrawerBody className="pb-6">
        <div className="flex flex-wrap gap-2">
          <OrgChip org={user.org} />
          <Chip size="sm" variant="flat" color="primary">{user.accessLevel}</Chip>
          <Chip size="sm" variant="flat">Último acceso: {user.lastAccessedDate ? timeAgo(user.lastAccessedDate) : 'nunca'}</Chip>
          <Chip size="sm" variant="flat">Alta: {dateTime(user.dateCreated).split(' ')[0]}</Chip>
        </div>

        {isLoading && <Loading label="Leyendo permisos…" />}
        {error && <Alert color="danger" title={(error as Error).message} />}
        {data?.warnings.map((w) => <Alert key={w} color="warning" title={w} />)}

        {data && (
          <>
            <h3 className="mt-4 flex items-center gap-2 font-semibold"><FolderKanban size={16} /> Proyectos con acceso ({data.projects.length})</h3>
            {data.projects.length === 0 ? <p className="text-small text-default-500">No pertenece a ningún proyecto.</p> : (
              <Accordion selectionMode="multiple" variant="splitted" isCompact>
                {data.projects.map((p) => (
                  <AccordionItem key={p.projectName} aria-label={p.projectName}
                    title={<div className="flex items-center justify-between gap-2"><span className="font-medium">{p.projectName}</span>
                      <span className="flex gap-1">{summarize(p.groups, p.entitlementGroup).map((s) => <Chip key={s} size="sm" variant="flat" color={roleColor(s)}>{s}</Chip>)}</span></div>}>
                    <GroupList groups={p.groups} />
                    {p.entitlementGroup && <p className="mt-2 text-tiny text-default-500">Entitlement: {p.entitlementGroup}{p.assignmentSource ? ` (${p.assignmentSource})` : ''}</p>}
                  </AccordionItem>
                ))}
              </Accordion>
            )}

            <h3 className="mt-4 flex items-center gap-2 font-semibold"><ShieldCheck size={16} /> Grupos a nivel de organización ({data.orgGroups.length})</h3>
            {data.orgGroups.length === 0 ? <p className="text-small text-default-500">Ninguno.</p> : <GroupList groups={data.orgGroups} />}
          </>
        )}
      </DrawerBody>
    </>
  )
}

function GroupList({ groups }: { groups: Group[] }) {
  if (!groups.length) return <p className="text-small text-default-500">Sin grupos de seguridad explícitos.</p>
  return (
    <ul className="flex flex-col gap-2">
      {groups.map((g) => (
        <li key={g.descriptor} className="rounded-medium bg-default-50 p-2">
          <div className="flex items-center gap-2 text-small font-medium">
            <UsersIcon size={14} /> {g.displayName}
            <Chip size="sm" variant="dot" color={g.direct ? 'primary' : 'default'}>{g.direct ? 'Directo' : `Heredado vía ${g.viaGroup}`}</Chip>
          </div>
          {g.description && <div className="mt-1 text-tiny text-default-500">{g.description}</div>}
        </li>
      ))}
    </ul>
  )
}

/** Resume los grupos estándar en roles legibles. */
function summarize(groups: Group[], entitlement?: string): string[] {
  const names = groups.map((g) => g.displayName.toLowerCase())
  const roles: string[] = []
  if (names.some((n) => n.includes('project administrators'))) roles.push('Administrador')
  if (names.some((n) => n.includes('build administrators'))) roles.push('Build Admin')
  if (names.some((n) => n.includes('release administrators'))) roles.push('Release Admin')
  if (names.some((n) => n.includes('contributors'))) roles.push('Colaborador')
  if (names.some((n) => n.includes('readers'))) roles.push('Lector')
  if (!roles.length && groups.length) roles.push(`${groups.length} grupo(s)`)
  if (!roles.length && entitlement) roles.push(entitlement)
  return roles
}
const roleColor = (r: string) => (r === 'Administrador' ? 'danger' : r.includes('Admin') ? 'warning' : r === 'Colaborador' ? 'primary' : 'default') as 'danger' | 'warning' | 'primary' | 'default'
