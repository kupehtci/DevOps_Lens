import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, type Organization, type User } from './api'

// ---------------- Auth ----------------
interface AuthState {
  user: User | null | undefined // undefined = cargando
  setUser: (u: User | null) => void
  logout: () => Promise<void>
}
const AuthCtx = createContext<AuthState>(null!)

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [user, setUser] = useState<User | null | undefined>(undefined)

  useEffect(() => {
    api.get<User>('/api/auth/me').then(setUser).catch((e) => {
      if (e instanceof ApiError) setUser(null)
      else setUser(null)
    })
    const onUnauthorized = () => { setUser(null); qc.clear() }
    window.addEventListener('adolens:unauthorized', onUnauthorized)
    return () => window.removeEventListener('adolens:unauthorized', onUnauthorized)
  }, [qc])

  const logout = async () => {
    await api.post('/api/auth/logout').catch(() => {})
    qc.clear()
    setUser(null)
  }

  return <AuthCtx.Provider value={{ user, setUser, logout }}>{children}</AuthCtx.Provider>
}
export const useAuth = () => useContext(AuthCtx)

// ---------------- Filtro global de organización ----------------
interface OrgFilterState { orgId: string | null; setOrgId: (id: string | null) => void }
const OrgFilterCtx = createContext<OrgFilterState>(null!)
const KEY = 'adolens.orgFilter'

export function OrgFilterProvider({ children }: { children: ReactNode }) {
  const [orgId, setOrgIdState] = useState<string | null>(() => {
    try { return localStorage.getItem(KEY) } catch { return null }
  })
  const setOrgId = (id: string | null) => {
    setOrgIdState(id)
    try { if (id) localStorage.setItem(KEY, id); else localStorage.removeItem(KEY) } catch { /* ignore */ }
  }
  return <OrgFilterCtx.Provider value={{ orgId, setOrgId }}>{children}</OrgFilterCtx.Provider>
}
export const useOrgFilter = () => useContext(OrgFilterCtx)

export function useOrganizations() {
  return useQuery({ queryKey: ['organizations'], queryFn: () => api.get<Organization[]>('/api/organizations') })
}

// ---------------- Tema ----------------
export function useTheme() {
  const [dark, setDark] = useState(() => {
    try {
      const s = localStorage.getItem('adolens.theme')
      if (s) return s === 'dark'
    } catch { /* ignore */ }
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  })
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    try { localStorage.setItem('adolens.theme', dark ? 'dark' : 'light') } catch { /* ignore */ }
  }, [dark])
  return { dark, toggle: () => setDark((d) => !d) }
}
