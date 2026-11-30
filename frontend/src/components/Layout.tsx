import { useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { Avatar, Button, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, Tooltip } from '@heroui/react'
import { Activity, BarChart3, Building2, ChevronDown, FileSearch, FolderKanban, GitMerge, List, Network, Plug, LayoutDashboard, LogOut, Moon, PlayCircle, Server, Sun, UserCog, Users } from 'lucide-react'
import { useAuth, useTheme } from '../lib/context'
import { OrgSelect } from './Shared'

type NavItem = { to: string; label: string; icon: typeof Server; children?: NavItem[] }
const nav: NavItem[] = [
  { to: '/', label: 'Resumen', icon: LayoutDashboard },
  { to: '/agents', label: 'Agentes', icon: Server },
  { to: '/runs', label: 'Ejecuciones', icon: PlayCircle },
  { to: '/analytics', label: 'Analíticas', icon: BarChart3 },
  {
    to: '/projects', label: 'Proyectos', icon: FolderKanban, children: [
      { to: '/projects', label: 'Listado', icon: List },
      { to: '/projects/pipelines', label: 'Pipelines', icon: GitMerge },
      { to: '/projects/topology', label: 'Topología', icon: Network },
      { to: '/projects/files', label: 'Buscar ficheros', icon: FileSearch },
      { to: '/projects/service-connections', label: 'Service connections', icon: Plug },
      { to: '/projects/access', label: 'Accesos', icon: UserCog },
    ],
  },
  { to: '/users', label: 'Usuarios', icon: Users },
  { to: '/organizations', label: 'Organizaciones', icon: Building2 },
]

const linkClass = (sub = false) => ({ isActive }: { isActive: boolean }) =>
  `flex items-center gap-3 rounded-medium py-2 text-small transition-colors ${sub ? 'px-3 md:pl-9' : 'px-3'} ${
    isActive ? 'bg-primary/10 font-medium text-primary' : 'text-default-600 hover:bg-default-100'
  }`

function NavEntry({ item }: { item: NavItem }) {
  const { pathname } = useLocation()
  const inside = pathname === item.to || pathname.startsWith(item.to + '/')
  const [open, setOpen] = useState(inside)
  const Icon = item.icon
  if (!item.children) {
    return (
      <Tooltip content={item.label} placement="right" className="md:hidden">
        <NavLink to={item.to} end={item.to === '/'} className={linkClass()}>
          <Icon size={18} /><span className="hidden md:inline">{item.label}</span>
        </NavLink>
      </Tooltip>
    )
  }
  const expanded = open || inside
  return (
    <div className="flex flex-col gap-1">
      <button type="button" onClick={() => setOpen(!expanded)} aria-expanded={expanded}
        className={`hidden items-center gap-3 rounded-medium px-3 py-2 text-small transition-colors hover:bg-default-100 md:flex ${inside ? 'font-medium text-foreground' : 'text-default-600'}`}>
        <Icon size={18} /><span className="flex-1 text-left">{item.label}</span>
        <ChevronDown size={14} className={`transition-transform ${expanded ? '' : '-rotate-90'}`} />
      </button>
      {/* En la barra estrecha (móvil) los hijos se muestran siempre como iconos. */}
      {item.children.map((c) => {
        const CIcon = c.icon
        return (
          <Tooltip key={c.to} content={`${item.label} · ${c.label}`} placement="right" className="md:hidden">
            <NavLink to={c.to} end className={(a) => `${linkClass(true)(a)} ${expanded ? '' : 'md:hidden'}`}>
              <CIcon size={c.to === item.to ? 18 : 16} /><span className="hidden md:inline">{c.label}</span>
            </NavLink>
          </Tooltip>
        )
      })}
    </div>
  )
}

export default function Layout() {
  const { user, logout } = useAuth()
  const { dark, toggle } = useTheme()
  const { pathname } = useLocation()
  const showOrgFilter = pathname !== '/organizations'

  return (
    <div className="flex h-dvh">
      <aside className="flex w-16 shrink-0 flex-col border-r border-divider bg-content1 md:w-60">
        <div className="flex h-16 items-center gap-2 px-4">
          <Activity className="text-primary" />
          <span className="hidden text-lg font-semibold md:inline">DevOps Lens</span>
        </div>
        <nav className="flex flex-1 flex-col gap-1 px-2">
          {nav.map((item) => <NavEntry key={item.label} item={item} />)}
        </nav>
        <div className="border-t border-divider p-2">
          <Dropdown placement="top-start">
            <DropdownTrigger>
              <button className="flex w-full items-center gap-2 rounded-medium p-2 text-left hover:bg-default-100">
                <Avatar size="sm" name={user?.displayName} />
                <div className="hidden min-w-0 md:block">
                  <div className="truncate text-small font-medium">{user?.displayName}</div>
                  <div className="truncate text-tiny text-default-500">{user?.email}</div>
                </div>
              </button>
            </DropdownTrigger>
            <DropdownMenu aria-label="Cuenta">
              <DropdownItem key="logout" color="danger" startContent={<LogOut size={16} />} onPress={logout}>
                Cerrar sesión
              </DropdownItem>
            </DropdownMenu>
          </Dropdown>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 shrink-0 items-center justify-end gap-3 border-b border-divider px-6">
          {showOrgFilter && <OrgSelect />}
          <Button isIconOnly size="sm" variant="light" aria-label="Cambiar tema" onPress={toggle}>
            {dark ? <Sun size={18} /> : <Moon size={18} />}
          </Button>
        </header>
        <main className="flex-1 overflow-auto p-6">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
