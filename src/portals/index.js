// The original portals whose records the modules of Master CRM work on, and their sign-in.
const express = require('express');
const loginLimiter = require('../middleware/loginLimiter'), { guessLimiter } = loginLimiter;
const { handle, HttpError } = require('../lib/crud');
const { portals, linked, linkFor, identify, enter } = require('./core');
const { VIEWABLE, asEmployee } = require('../lib/viewing');
const direct = require('../lib/direct');
const { assertMayUse } = require('../lib/employees');

const { sales, handover } = require('./sales');
for (const p of [require('./design'), require('./procurement'), require('./execution'), sales, handover]) portals[p.id] = p;

// `head`: the portal role that sees and may do everything there, which a Managing Director needs.
const HEAD = { design: 'Design Head', procurement: 'Accounts Manager', execution: 'Execution Head', sales: 'Sales Head', handover: 'Sales Head' };
for (const [id, p] of Object.entries(portals)) {
  p.head = HEAD[id];
  direct.register(id, {
    name: p.name, configured: () => linked(id),
    async login(b) { const { token, r } = await p.login({ ...b, role: p.head }); if (!token) p.api.answer(r, 'POST', '/login'); return token; },
  });
}

const view = (p, s) => ({ user: { id: s.id, name: s.name, email: s.email || '', employeeId: s.employeeId || '', role: s.role }, portal: p.name });

// Everyone signs in with the login they already have in the portal; Master CRM stores neither
// the password nor the token. These routes stand before enter(), as nobody is signed in yet.
function signIn(id) {
  const router = express.Router(), p = portals[id];
  const need = () => { if (!linked(id)) throw new HttpError(503, `${p.name} is not connected to Master CRM yet.`); };
  const typed = (req, res, next) => (req.body && String(req.body.userId || '').trim() && req.body.password ? next() : res.status(400).json({ success: false, message: 'Enter your login and password.' }));
  router.post('/login', typed, loginLimiter, handle(async (req, res) => {
    need();
    const { token, r } = await p.login(req.body);
    if (!token) { p.api.answer(r, 'POST', '/login'); throw new HttpError(502, `${p.name} did not return a valid sign-in.`); }
    const who = await identify(id, token);
    await assertMayUse(id === 'handover' ? 'sales' : id, id === 'handover' ? { ...who, role: '' } : who, id === 'sales' ? ['sales-head', 'sales-manager', 'sales-coordinator'] : [id]);
    res.json({ success: true, data: { token, ...view(p, who) } });
  }));
  if (p.forgot) for (const [name, run] of Object.entries(p.forgot)) router.post(`/forgot/${name}`, ...(name === 'send' ? [] : [guessLimiter]), handle(async (req, res) => { need(); res.json({ success: true, data: await run(req.body || {}) }); }));
  router.get('/session', handle(async (req, res) => {
    need();
    const L = await linkFor(req, id);
    if (!L) throw p.api.ended();
    res.json({ success: true, data: view(p, L.session) });
  }));
  return router;
}

// The portal's own routes come first; whatever they do not answer goes to the module's routes,
// which then read and write the portal's records through the models.
const onlyLinked = (id, router) => (req, res, next) => (linked(id) ? router(req, res, next) : next());
const mount = (id) => (portals[id] ? [signIn(id), enter(id), ...(VIEWABLE[id] ? [asEmployee(id)] : []), ...(portals[id].router ? [onlyLinked(id, portals[id].router)] : [])] : []);

// The modules that work on an original portal, for the browser: it shows their sign-in first.
const connected = () => Object.keys(portals).filter(linked);

// Those that open for this person without a sign-in of their own: a Managing Director's.
const opensFor = (user) => direct.listFor(user);
const missingFor = (user) => direct.missingFor(user);

module.exports = { opensFor, missingFor, mount, connected, signIn };
