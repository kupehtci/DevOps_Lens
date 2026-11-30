import { Navigate, Route, Routes } from 'react-router-dom'
import { Spinner } from '@heroui/react'
import { useAuth } from './lib/context'
import Layout from './components/Layout'
import { LoginPage, RegisterPage } from './pages/Auth'
import DashboardPage from './pages/Dashboard'
import AgentsPage from './pages/Agents'
import RunsPage from './pages/Runs'
import AnalyticsPage from './pages/Analytics'
import ProjectsPage from './pages/Projects'
import FileSearchPage from './pages/FileSearch'
import ServiceConnectionsPage from './pages/ServiceConnections'
import TopologyPage from './pages/Topology'
import PipelinesPage from './pages/Pipelines'
import AccessPage from './pages/Access'
import UsersPage from './pages/Users'
import OrganizationsPage from './pages/Organizations'

export default function App() {
  const { user } = useAuth()
  if (user === undefined) return <div className="flex h-dvh items-center justify-center"><Spinner /></div>

  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    )
  }

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<DashboardPage />} />
        <Route path="agents" element={<AgentsPage />} />
        <Route path="runs" element={<RunsPage />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        <Route path="projects" element={<ProjectsPage />} />
        <Route path="projects/files" element={<FileSearchPage />} />
        <Route path="projects/service-connections" element={<ServiceConnectionsPage />} />
        <Route path="projects/topology" element={<TopologyPage />} />
        <Route path="projects/pipelines" element={<PipelinesPage />} />
        <Route path="projects/access" element={<AccessPage />} />
        <Route path="users" element={<UsersPage />} />
        <Route path="organizations" element={<OrganizationsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
