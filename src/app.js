const express = require('express');
const cors = require('cors');
const routes = require('./routes');

const app = express();
app.set('trust proxy', 1); // Render puts one proxy in front; req.ip is the visitor's address

// Allowed browser origins. CLIENT_URL may be a comma-separated list
// (e.g. "https://app.vercel.app,https://crm.tescostructures.in"). Any
// *.vercel.app origin is allowed too, so Vercel preview deployments work.
const allowList = (process.env.CLIENT_URL || 'http://localhost:5173')
  .split(',')
  .map((o) => o.trim().replace(/\/$/, ''))
  .filter(Boolean);

function isAllowedOrigin(origin) {
  if (!origin) return true; // non-browser clients (curl, health checks, server-to-server)
  const clean = origin.replace(/\/$/, '');
  if (allowList.includes(clean)) return true;
  try { if (/\.vercel\.app$/.test(new URL(clean).hostname)) return true; } catch { /* ignore */ }
  return false;
}

app.use(
  cors({
    origin: (origin, cb) => (isAllowedOrigin(origin) ? cb(null, true) : cb(new Error(`CORS blocked: ${origin}`))),
    credentials: true,
  })
);
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ limit: '25mb', extended: true }));

app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, routes);

app.use((req, res) => {
  res.status(404).json({ success: false, message: `Route not found: ${req.originalUrl}` });
});

app.use((err, req, res, next) => {
  console.error('[error]', err.message);
  res.status(500).json({ success: false, message: 'Internal server error' });
});

module.exports = app;
