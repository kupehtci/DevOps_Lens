import { useState, type FormEvent } from 'react'
import { Link as RouterLink, useNavigate } from 'react-router-dom'
import { Alert, Button, Card, CardBody, CardHeader, Input } from '@heroui/react'
import { Activity, Eye, EyeOff } from 'lucide-react'
import { api, ApiError, type User } from '../lib/api'
import { useAuth } from '../lib/context'

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-gradient-to-br from-primary/10 via-background to-background p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="flex flex-col items-start gap-1 px-6 pt-6">
          <div className="flex items-center gap-2 text-primary"><Activity /> <span className="font-semibold">AzureDevOps Lens</span></div>
          <h1 className="text-xl font-semibold">{title}</h1>
        </CardHeader>
        <CardBody className="px-6 pb-6">{children}</CardBody>
      </Card>
    </div>
  )
}

function PasswordInput(props: { label: string; value: string; onValueChange: (v: string) => void; errorMessage?: string; autoComplete: string }) {
  const [show, setShow] = useState(false)
  return (
    <Input {...props} isRequired type={show ? 'text' : 'password'} isInvalid={!!props.errorMessage}
      endContent={<button type="button" aria-label="Mostrar contraseña" onClick={() => setShow(!show)}>{show ? <EyeOff size={16} /> : <Eye size={16} />}</button>} />
  )
}

export function LoginPage() {
  const { setUser } = useAuth()
  const nav = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setLoading(true); setError(undefined)
    try { setUser(await api.post<User>('/api/auth/login', { email, password })); nav('/') }
    catch (err) { setError(err instanceof Error ? err.message : 'Error') }
    finally { setLoading(false) }
  }

  return (
    <Shell title="Iniciar sesión">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {error && <Alert color="danger" title={error} />}
        <Input label="Email" type="email" autoComplete="email" isRequired value={email} onValueChange={setEmail} />
        <PasswordInput label="Contraseña" autoComplete="current-password" value={password} onValueChange={setPassword} />
        <Button type="submit" color="primary" isLoading={loading}>Entrar</Button>
        <p className="text-center text-small text-default-500">
          ¿No tienes cuenta? <RouterLink className="text-primary" to="/register">Regístrate</RouterLink>
        </p>
      </form>
    </Shell>
  )
}

export function RegisterPage() {
  const { setUser } = useAuth()
  const nav = useNavigate()
  const [form, setForm] = useState({ email: '', displayName: '', password: '', confirm: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setErrors({}); setError(undefined)
    if (form.password !== form.confirm) { setErrors({ confirm: 'Las contraseñas no coinciden.' }); return }
    setLoading(true)
    try {
      setUser(await api.post<User>('/api/auth/register', { email: form.email, displayName: form.displayName, password: form.password }))
      nav('/organizations')
    } catch (err) {
      if (err instanceof ApiError && err.errors) {
        setErrors(Object.fromEntries(Object.entries(err.errors).map(([k, v]) => [k, v.join(' ')])))
      } else setError(err instanceof Error ? err.message : 'Error')
    } finally { setLoading(false) }
  }

  return (
    <Shell title="Crear cuenta">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {error && <Alert color="danger" title={error} />}
        <Input label="Nombre" isRequired autoComplete="name" value={form.displayName} onValueChange={set('displayName')}
          isInvalid={!!errors.displayName} errorMessage={errors.displayName} />
        <Input label="Email" type="email" isRequired autoComplete="email" value={form.email} onValueChange={set('email')}
          isInvalid={!!errors.email} errorMessage={errors.email} />
        <PasswordInput label="Contraseña" autoComplete="new-password" value={form.password} onValueChange={set('password')} errorMessage={errors.password} />
        <PasswordInput label="Repite la contraseña" autoComplete="new-password" value={form.confirm} onValueChange={set('confirm')} errorMessage={errors.confirm} />
        <p className="text-tiny text-default-500">Mínimo 10 caracteres con mayúscula, minúscula y número.</p>
        <Button type="submit" color="primary" isLoading={loading}>Crear cuenta</Button>
        <p className="text-center text-small text-default-500">
          ¿Ya tienes cuenta? <RouterLink className="text-primary" to="/login">Inicia sesión</RouterLink>
        </p>
      </form>
    </Shell>
  )
}
