# AzureDevOps Lens

Panel único para supervisar muchas organizaciones de Azure DevOps a la vez: qué corre en los agentes, ejecuciones de todos los proyectos, analíticas de fallos, proyectos, usuarios y sus permisos.

| Capa | Tecnología |
|---|---|
| Frontend | React 19 + TypeScript + Vite + HeroUI 2.8 + Tailwind 4 + TanStack Query + Recharts |
| Backend | .NET 10 (ASP.NET Core Minimal APIs) + EF Core |
| Base de datos | PostgreSQL 17 |
| Despliegue | Docker Compose (nginx sirve el SPA y hace proxy de `/api`) |

## Arranque rápido

```bash
cp .env.example .env
# Rellena POSTGRES_PASSWORD y ENCRYPTION_KEY (openssl rand -base64 32)
docker compose up -d --build
```

Abre `http://localhost:8080` (o el `APP_PORT` que pongas), crea tu usuario en **Regístrate** y añade organizaciones en **Organizaciones**.

## Desarrollo local

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build db backend   # API en :5080, Postgres en :5433
cd frontend && npm install && npm run dev                                                 # http://localhost:5173 (proxy /api → :5080)
```

Para ejecutar el backend fuera de Docker: `cd backend/AdoLens.Api && dotnet run` con `ConnectionStrings__Default` y `Security__EncryptionKey` definidos.

## Pestañas

- **Resumen**: KPIs globales y por organización (proyectos, jobs en curso/cola, agentes online/ocupados/offline, fallos 24 h) y avisos de PAT caducados o a punto de caducar.
- **Agentes**: trabajos en ejecución y en cola en todos los pools (incluidos hosted) y estado de los agentes self-hosted. Refresco automático cada 15 s.
- **Ejecuciones**: últimas ejecuciones de pipelines de todos los proyectos, con búsqueda y filtro por resultado.
- **Analíticas**: tasa de éxito, ejecuciones por día, éxito por organización, pipelines *rotos ahora* (última ejecución fallida), los que más fallan y fallos recientes (24 h / 7 / 30 / 90 días).
- **Proyectos**: todos los proyectos de todas las organizaciones.
- **Usuarios**: usuarios con nivel de acceso y último acceso (filtro de inactivos 90+ días). Al seleccionar uno se ven sus proyectos y los grupos de seguridad (directos y heredados) en cada uno, más los grupos de organización.
- **Organizaciones**: alta/edición/baja, rotación de PAT, prueba de conexión, fecha de caducidad y color.

El selector superior filtra todas las vistas por organización.

## PAT

Crea un PAT por organización con estos scopes de **solo lectura**:
`Project and Team (Read)`, `Build (Read)`, `Agent Pools (Read)`, `Member Entitlement Management (Read)`, `Graph (Read)`, `Identity (Read)`.

## Seguridad

- Contraseñas con hash PBKDF2 (`PasswordHasher` de ASP.NET Identity) y política mínima (10+ caracteres, mayúscula, minúscula y número).
- Sesión con cookie `HttpOnly` + `SameSite=Strict`; rate limiting en login/registro.
- PATs cifrados con **AES-256-GCM**; el id del usuario va como dato asociado, así que un PAT sólo se descifra en el contexto de su dueño. Nunca se devuelven al cliente (sólo los 4 últimos caracteres).
- Cada consulta a la base de datos filtra por el usuario autenticado.
- El nombre de la organización se valida para evitar peticiones a hosts arbitrarios.
- **Guarda `ENCRYPTION_KEY`**: si la pierdes, los PAT guardados no se pueden recuperar.
- En producción pon la app detrás de HTTPS.

## Notas

- El esquema se crea al arrancar (`EnsureCreated`). Si el modelo va a evolucionar, conviene pasar a migraciones de EF Core.
- Las llamadas a Azure DevOps se cachean en memoria entre 15 s y 5 min según el recurso.
