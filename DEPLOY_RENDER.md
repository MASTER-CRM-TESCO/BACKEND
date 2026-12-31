# Deploying the Tesco Master CRM backend on Render

The frontend is on Vercel. This guide puts the Express/Mongoose API on Render and
connects the two. ~20 minutes.

---

## 0. Prerequisites

1. **MongoDB Atlas** cluster (Render has no built-in database).
   - Create a free M0 cluster at https://cloud.mongodb.com
   - Database Access → add a user (username + password).
   - Network Access → add IP `0.0.0.0/0` (Render uses dynamic outbound IPs).
   - Copy the connection string (Drivers → Node), e.g.
     `mongodb+srv://USER:PASS@cluster0.xxxx.mongodb.net/tesco_master_crm?retryWrites=true&w=majority`
2. The code pushed to **GitHub** (this folder is its own repository, `MASTER-CRM-TESCO/BACKEND`).

---

## 1. Create the Render web service

### Option A — Blueprint (uses `render.yaml`, recommended)
1. Render dashboard → **New → Blueprint**.
2. Connect the GitHub repo. Render detects `render.yaml`.
3. It creates a web service with build `npm install`, start `npm start`,
   health check `/api/health`. Click **Apply**.

### Option B — Manual
1. **New → Web Service** → connect the repo.
2. Settings:
   - **Root Directory:** leave blank
   - **Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/api/health`

---

## 2. Environment variables (Render → your service → Environment)

| Key | Value |
|-----|-------|
| `MASTER_MONGO_URI` | your Atlas connection string (include `/tesco_master_crm` before the `?`) |
| `JWT_SECRET` | a long random string (Blueprint generates one; otherwise paste your own) |
| `JWT_EXPIRES_IN` | `1d` |
| `CLIENT_URL` | your Vercel URL(s), comma-separated, **no trailing slash** — e.g. `https://tesco-master-crm.vercel.app,https://crm.tescostructures.in` |
| `ERM_API_URL` | address of the original ERM's server, the same value as `VITE_API_URL` in the ERM website's settings. Without it ERM shows "not connected" |
| `HRMS_API_URL` | address of the original HRMS's server, the same value as `VITE_API_URL` in the HRMS website's settings. Without it HRMS shows "not connected" |
| `DESIGN_API_URL`, `PROCUREMENT_API_URL`, `EXECUTION_API_URL`, `SALES_COORDINATOR_API_URL`, `SALES_MANAGER_API_URL`, `SALES_HEAD_API_URL`, `HANDOVER_API_URL` | addresses of the original department portals' servers, the same value as `VITE_API_URL` in each website's settings. Set Design, Procurement, Execution and `HANDOVER_API_URL` (the Sales Portal) together. The three Sales CRM addresses are only for working on the old Sales CRM; left empty, Sales keeps its own records in Master CRM |
| `MD_1_LOGIN`, `MD_1_PORTAL_PASSWORD` (then `MD_2_…`, `MD_3_…`) | one set for each Managing Director account of Master CRM (one in all where the MDs share it), so that it opens every module except the ERM, which always asks for the person's own ERM login. `LOGIN` is the email of their Master CRM account and of their login in the original portals, which is in their own name and has the highest role there. See `.env.example` |
| `MD_HRMS_USER`, `MD_HRMS_PASSWORD` | the HRMS admin login with which this server opens HRMS for the Managing Directors |
| `MAX_STORAGE_MB` | optional, total space for uploads (2048 when not set) |
| `SEED_PASSWORD` | optional, only used by `npm run seed` |

Managing Directors add employees in Settings > User & Role Management. Nothing has to be set here for it.

People sign in to Master CRM with the login of their own portal. A portal whose address is missing here
cannot check anybody, so its people cannot sign in that way.

Do **not** set `PORT` — Render provides it automatically and the server reads `process.env.PORT`.

Click **Save, rebuild, deploy**. When it's live you'll get a URL like
`https://tesco-master-crm-api.onrender.com`.

---

## 3. Verify the API

```
https://<your-service>.onrender.com/api/health     → {"status":"ok", ...}
https://<your-service>.onrender.com/api/modules    → module catalog
```

If `/api/health` works but the browser app gets CORS errors, re-check `CLIENT_URL`
matches the exact Vercel origin (scheme + host, no trailing slash).

---

## 4. Seed the first users (optional, once)

The app needs at least a Super Admin to log in. In Render → your service → **Shell**:

```bash
npm run seed:users
```

Set `SEED_PASSWORD` (8+ characters) in the environment first. This creates only the login accounts listed in
`src/seed/seed.js`, in the `master_users` collection. `npm run seed` also adds sample records to every module,
so use it only on a development database.

---

## 5. Point the Vercel frontend at Render

In **Vercel → your project → Settings → Environment Variables**:

| Key | Value |
|-----|-------|
| `VITE_API_URL` | `https://<your-service>.onrender.com/api` |

Then **redeploy** the frontend (Vercel → Deployments → ⋯ → Redeploy) so the new
value is baked into the build. Vite env vars are read at **build time**, so a redeploy
is required — changing the var alone does nothing until you rebuild.

---

## 6. Final check

1. Open the Vercel site, log in.
2. Confirm a live read (e.g. a list page loads data) and a write (add a record) succeed.
3. Open DevTools → Network: requests should go to `…onrender.com/api/*` and return 200.

---

## Notes & gotchas

- **Free plan cold starts:** a free Render service sleeps after ~15 min idle; the first
  request then takes ~30–50 s to wake. Upgrade to a paid instance to avoid this, or accept
  the first-hit delay.
- **Atlas IP allowlist:** must include `0.0.0.0/0` or Render can't connect (you'll see
  `connection error` in the logs and the service will exit).
- **Logs:** Render → your service → **Logs**. `[DB] MongoDB connected: …` confirms Atlas is reachable;
  `[server] … listening on port …` confirms the API is up.
- **Secrets:** never commit `.env`. `.gitignore` already excludes it; set everything in Render's dashboard.
