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

## Original department portals
Sales, Design, Procurement and Execution can work on the records of their original portals, as ERM
and HRMS do. Set the addresses in `.env.example` (section "The original department portals")
to the servers of those portals. People then sign in to each module with the login they already
have there, and everything is read from and saved to that portal through its own API, as that
person. Nothing is copied, no password is kept, and no database of a portal is opened.

**The main login.** People sign in to Master CRM with the email (or username, or Employee ID) and
password of their own portal. `src/lib/portalLogin.js` asks the connected portals, HRMS and ERM; the
account that accepts the password decides the role and the module that opens. Passwords are passed on
and never stored, and no Master CRM account is made: `master_portal_people` only remembers which
portals took a login, so the next sign-in is quicker. The session ends when that portal no longer
accepts the person (checked once a minute). Passwords of Master CRM accounts work for Managing
Directors, and for others only while a module of theirs is not connected.
Nobody is asked for a second login: a password that only the ERM takes, or a department that does not
answer, is said on the main login page, and a session without a portal sign-in ends.
Execution and the Sales Portal take 20 sign-ins in 15 minutes from this server, so they are asked last.

A Managing Director signs in to Master CRM, and to the ERM with their own ERM login; nothing else
opens the ERM for them. For the other modules `src/lib/direct.js` signs this server in to each
portal with the logins set in `MD_…` (see `.env.example`), for accounts that the database says are
Managing Directors. Neither the logins nor the portals' tokens reach the browser. What an MD changes
is written to `master_md_activity` under their own account.

- `src/portals/<id>.js` translates between a portal's records and the module; `core.js` holds the
  sign-in and the connection, `remoteModel.js` gives the records the interface of a model.
- An empty address leaves that module on Master CRM's own collections, as before. Records already
  in those collections are not shown while the module is connected, and are not changed.
- Sales may keep its own records while the others are connected (its three CRM addresses empty).
  Execution and Procurement read the handovers of the Sales Portal, so `HANDOVER_API_URL` is needed
  then too: `src/portals/ownSales.js` sends confirmed orders there and writes their answers back.
  An order with 2D or 3D design in its scope also raises a design request for the Design Head
  (`src/portals/salesDesign.js`), through the Sales Portal while Design is connected. What the three
  departments decide is written back on the order (Order Confirmation > Departments).
- `npm run check:portals` signs in with logins you type and compares the number of records in each
  portal with what Master CRM shows. It only reads.

## Employees (Settings > User & Role Management)
A Managing Director adds employees with their department and role (`src/routes/users.routes.js`).
A department opens only when the portal confirms the login **and** the role there is the one given
here (`src/lib/employees.js`), and this is checked again on every request. Portal passwords are
checked when entered and never stored; Managing Directors and people of a department without a portal
have a hashed Master CRM password. A Managing Director can change every detail at any time. When an
email, username, Employee ID or portal login already belongs to another account, the answer is 409
`CONFLICT` with that account, and `resolve` says whether to move, swap or merge
(`src/lib/conflicts.js`). A role that the portal does not confirm is saved with a `warning`. Nothing here changes an account in an original portal. Collections:
`master_users`, `master_user_log` (audit log) and `master_settings`.

## API (foundation)
| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | — | liveness |
| GET | `/api/modules` | — | module + role catalog (for the home grid) |
| POST | `/api/auth/login` | — | `{ email\|employeeId, password, role? }` → `{ token, home, user, sessions }` |
| POST | `/api/auth/logout` | JWT | ends the session on the server |
| GET | `/api/auth/me` | JWT | current user (+ allowed `modules`) |
| PATCH | `/api/auth/profile` | JWT | update name/phone/designation/department |
| POST | `/api/auth/change-password` | JWT | `{ currentPassword, newPassword }` |
| GET | `/api/users?module=` | MD | list users |
| POST | `/api/users` | MD | add an employee; a portal login is checked with the portal |
| PATCH | `/api/users/:id` | MD | details, department, role, access |
| POST | `/api/users/:id/password` | MD | new Master CRM password (accounts that have one) |
| POST | `/api/users/:id/check` | MD | reset a portal login, checked now or at the next login |
| DELETE | `/api/users/:id` | MD | delete an account of Master CRM (not one's own, nor the last active MD) |
| GET | `/api/users/people` | MD | who logged in without having been added |
| GET, PUT | `/api/users/entry` | MD | `{ registeredOnly }`: may only added employees log in |
| GET | `/api/users/log` | MD | audit log of accounts, roles and access |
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
