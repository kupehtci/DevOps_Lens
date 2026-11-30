import { useQuery } from '@tanstack/react-query'
import { Avatar, AvatarGroup, Button, Popover, PopoverContent, PopoverTrigger, Spinner, Tooltip } from '@heroui/react'
import { Mail, ShieldAlert, Users } from 'lucide-react'
import { api, type OrgRef, type ProjectAdmin } from '../lib/api'

export interface NotifyContext {
  pipeline: string
  url?: string
  when?: string
  requestedFor?: string
}

export function useProjectAdmins(org: OrgRef, projectId?: string) {
  return useQuery({
    queryKey: ['project-admins', org.id, projectId],
    queryFn: () => api.get<ProjectAdmin[]>(`/api/projects/${org.id}/${projectId}/admins`),
    enabled: !!projectId,
    staleTime: 30 * 60_000,
  })
}

function mailto(admins: ProjectAdmin[], projectName: string, org: OrgRef, notify?: NotifyContext) {
  const to = admins.filter((a) => a.kind === 'user' && a.email).map((a) => a.email).join(',')
  const subject = notify
    ? `[${org.label}] Fallo en el pipeline "${notify.pipeline}" (${projectName})`
    : `[${org.label}] Proyecto ${projectName}`
  const body = notify
    ? [
        'Hola,',
        '',
        `La última ejecución del pipeline "${notify.pipeline}" del proyecto ${projectName} (${org.label}) ha fallado${notify.when ? ` (${notify.when})` : ''}.`,
        notify.requestedFor ? `Lanzada por: ${notify.requestedFor}` : '',
        notify.url ? `Detalle: ${notify.url}` : '',
        '',
        '¿Podéis revisarlo?',
        '',
        'Gracias.',
      ].filter((l, i, arr) => l !== '' || arr[i - 1] !== '').join('\n')
    : ''
  return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

/**
 * Administradores del proyecto (miembros de "Project Administrators", con grupos anidados expandidos).
 * Se carga bajo demanda y se cachea 30 min.
 */
export function ProjectAdmins({ org, projectId, projectName, notify }: {
  org: OrgRef; projectId?: string; projectName: string; notify?: NotifyContext
}) {
  const { data, isLoading, error } = useProjectAdmins(org, projectId)

  if (!projectId) return <span className="text-default-400">—</span>
  if (isLoading) return <Spinner size="sm" />
  if (error) {
    return (
      <Tooltip content={(error as Error).message} className="max-w-xs">
        <span className="flex items-center gap-1 text-tiny text-warning"><ShieldAlert size={14} /> Sin acceso</span>
      </Tooltip>
    )
  }
  const admins = Array.isArray(data) ? data : []
  if (admins.length === 0) return <span className="text-tiny text-default-400">Sin administradores</span>
  const users = admins.filter((a) => a.kind === 'user')
  const withEmail = users.filter((a) => a.email)

  return (
    <Popover placement="bottom-start" showArrow>
      <PopoverTrigger>
        <button type="button" className="flex items-center gap-2 rounded-medium p-1 text-left hover:bg-default-100"
          aria-label={`Administradores de ${projectName}`}>
          <AvatarGroup max={3} size="sm" isBordered={false}>
            {admins.map((a) => <Avatar key={a.principalName ?? a.displayName} name={a.displayName} size="sm"
              icon={a.kind === 'group' ? <Users size={14} /> : undefined} />)}
          </AvatarGroup>
          <span className="hidden max-w-40 truncate text-tiny text-default-600 lg:inline">
            {users[0]?.displayName ?? admins[0].displayName}{admins.length > 1 && ` +${admins.length - 1}`}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-3">
        <div className="mb-2 w-full text-small font-semibold">Administradores de {projectName}</div>
        <ul className="flex max-h-72 w-full flex-col gap-1 overflow-auto">
          {admins.map((a) => (
            <li key={a.principalName ?? a.displayName} className="flex items-center justify-between gap-2 rounded-medium p-1 hover:bg-default-100">
              <div className="flex min-w-0 items-center gap-2">
                <Avatar size="sm" name={a.displayName} icon={a.kind === 'group' ? <Users size={14} /> : undefined} />
                <div className="min-w-0">
                  <div className="truncate text-small">{a.displayName}</div>
                  <div className="truncate text-tiny text-default-500">
                    {a.kind === 'group' ? 'Grupo (no expandible)' : a.email ?? a.principalName}
                    {a.viaGroup && ` · vía ${a.viaGroup}`}
                  </div>
                </div>
              </div>
              {a.email && (
                <Tooltip content={`Escribir a ${a.email}`}>
                  <Button as="a" href={mailto([a], projectName, org, notify)} isIconOnly size="sm" variant="light" aria-label={`Escribir a ${a.displayName}`}>
                    <Mail size={14} />
                  </Button>
                </Tooltip>
              )}
            </li>
          ))}
        </ul>
        {withEmail.length > 0 && (
          <Button as="a" href={mailto(withEmail, projectName, org, notify)} size="sm" color={notify ? 'danger' : 'primary'}
            variant="flat" className="mt-2 w-full" startContent={<Mail size={14} />}>
            {notify ? `Avisar del fallo (${withEmail.length})` : `Escribir a todos (${withEmail.length})`}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}
