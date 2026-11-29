import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, useHref, useNavigate } from 'react-router-dom'
import { HeroUIProvider, ToastProvider } from '@heroui/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuthProvider, OrgFilterProvider } from './lib/context'
import App from './App'
import { RunDetailsProvider } from './components/RunDetails'
import './index.css'

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 20_000, retry: 1, refetchOnWindowFocus: false } },
})

// Aplica el tema guardado antes del primer render para evitar parpadeo.
try {
  const t = localStorage.getItem('adolens.theme')
  const dark = t ? t === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches
  document.documentElement.classList.toggle('dark', dark)
} catch { /* ignore */ }

function Providers() {
  const navigate = useNavigate()
  return (
    <HeroUIProvider navigate={navigate} useHref={useHref} locale="es-ES">
      <ToastProvider placement="bottom-right" />
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <OrgFilterProvider>
            <RunDetailsProvider>
              <App />
            </RunDetailsProvider>
          </OrgFilterProvider>
        </AuthProvider>
      </QueryClientProvider>
    </HeroUIProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Providers />
    </BrowserRouter>
  </StrictMode>,
)
