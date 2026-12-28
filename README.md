# Tesco Master CRM — Backend

Unified Node/Express + MongoDB backend for the Tesco Master CRM. Provides **central authentication**, **module/role-based access control**, and **per-module APIs** for the six modules: Sales, Design, Execution, HRMS, ERM, Procurement.

> This backend uses its **own** database. It never connects to or modifies the existing portal databases.

## Stack
Express 4 · Mongoose 8 (MongoDB) · JWT (jsonwebtoken) · bcryptjs · CORS · dotenv

## Layout
```
src/
  server.js            # boot: connect DB, listen
  app.js               # express app, CORS, JSON, mount /api, error handlers
  config/
    db.js              # Mongo connection (MASTER_MONGO_URI)
    modules.js         # module + role registry (single source of truth)
  models/
    User.js            # central identity + access grants + helpers
  middleware/
    auth.js            # protect, requireModule, requireRole, signToken
  routes/
    index.js           # mounts /auth, /users, and the 6 guarded module routers
    auth.routes.js     # login, logout, me, profile, change-password
    users.routes.js    # admin user directory (super-admin only)
    modules/<id>.routes.js   # per-module API (sales, design, execution, hrms, erm, procurement)
  seed/seed.js         # idempotent seed: 3 MDs + representative module users
test/                  # foundation + HTTP tests (run without a live DB)
```

## Access model
- **Super admin** (`isSuperAdmin: true`) — the MD accounts; full access to every module.
- **Access grants** (`access: [{ module, role }]`) — everyone else; one grant per module/role.
- Roles per module are defined in `config/modules.js` and mirror the real portals
  (e.g. Sales: Head / Manager / Coordinator; Design: Head / Team; Execution: Head / Team).

Each module router is mounted behind `protect` (valid JWT) + `requireModule(id)` (user has access).
Endpoints can further restrict by role with `requireRole(id, 'Role A', 'Role B')`.

## API (foundation)
| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | — | liveness |
| GET | `/api/modules` | — | module + role catalog (for the home grid) |
| POST | `/api/auth/login` | — | `{ email\|employeeId, password, role? }` → `{ token, home, user }` |
| POST | `/api/auth/logout` | JWT | audit hook |
| GET | `/api/auth/me` | JWT | current user (+ allowed `modules`) |
| PATCH | `/api/auth/profile` | JWT | update name/phone/designation/department |
| POST | `/api/auth/change-password` | JWT | `{ currentPassword, newPassword }` |
| GET | `/api/users?module=` | MD | list users |
| POST | `/api/users` | MD | create user + grants |
| PATCH | `/api/users/:id` | MD | update user / grants / active |
| GET | `/api/:module/context` | JWT + module | user's roles in the module |
| GET | `/api/:module/health` | JWT + module | module liveness |

Module APIs (`sales`, `design`, `execution`, `hrms`, `erm`, `procurement`) are built out module by module.

## Run locally
```bash
cp .env.example .env         # set MASTER_MONGO_URI + JWT_SECRET
npm install
npm run seed                 # development only: users + sample records for every module
npm run seed:users           # login accounts only (needs SEED_PASSWORD)
npm start                    # http://localhost:5000
```

## Test (no DB required)
```bash
node test/foundation.test.js # RBAC/model/middleware logic
node test/http.test.js       # full HTTP flow via in-memory user store
```

## Seeded logins (dev password `tesco123`)
- MD (all modules): `vimal.md@tescostructures.com`
- Sales Head: `salestescostructures@gmail.com` · Coordinator: `indhumathi@tescostructures.com` · Manager: `praveenraja@tescostructures.com`
- Design Head: `karthick@tescostructures.com` · Team: `yasar@tescostructures.com`
- Execution Head: `exec.head@tescostructures.com` · Team: `mugesh@tescostructures.com`
- HRMS: `hr@tescostructures.com` · ERM: `monica.tescodigitals@gmail.com` · Procurement: `purchase@tescostructures.com`
