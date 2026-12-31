// A Managing Director opens the original portals without signing in there; nobody else does.
process.env.JWT_SECRET = 'test-secret';
const http = require('http');
const bcrypt = require('bcryptjs');
const request = require('supertest');

const User = require('../src/models/User');
const users = [];
User.findOne = (q) => { const m = JSON.stringify(q).toLowerCase(), u = users.find((x) => m.includes(`"${x.email}"`)) || null, p = Promise.resolve(u); p.select = () => p; return p; };
User.findById = (id) => Promise.resolve(users.find((u) => String(u._id) === String(id)) || null);
User.prototype.save = async function () { return this; };

// ---- stand-in for the original Design CRM
const people = { 'vimal@x.com': { name: 'Vimal', role: 'design_head' }, 'asha@x.com': { name: 'Asha', role: 'design_head' }, 'team@x.com': { name: 'Vimal', role: 'design_team' } };
let logins = 0, live = {};
const server = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  const send = (s, j) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
  if (req.url === '/api/auth/login') {
    logins += 1;
    const b = JSON.parse(raw), p = b.password === 'portal-pass' && people[b.email.toLowerCase()];
    if (!p) return send(401, { message: 'Invalid credentials.' });
    const token = `portal-token-${logins}`; live[token] = b.email.toLowerCase();
    return send(200, { token });
  }
  const me = live[(req.headers.authorization || '').slice(7)];
  if (!me) return send(401, { message: 'Session ended' });
  if (req.url === '/api/auth/me') return send(200, { user: { _id: me, email: me, ...people[me] } });
  return send(200, []);
});

const app = require('../src/app');
const { signToken } = require('../src/middleware/auth');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  ✓', n); pass++; } else { console.log('  ✗', n); fail++; } };
const setMd = (o) => { for (const k of Object.keys(process.env)) if (/^MD_/.test(k)) delete process.env[k]; Object.assign(process.env, o); };

(async () => {
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  process.env.DESIGN_API_URL = `http://127.0.0.1:${server.address().port}`;
  const hash = await bcrypt.hash('x', 4);
  for (const [name, email, md, access] of [['Vimal', 'vimal@x.com', true, []], ['Other MD', 'other@x.com', true, []], ['Asha', 'asha@x.com', false, [{ module: 'design', role: 'Design Head' }, { module: 'execution', role: 'Execution Team' }]], ['Sam', 'sam@x.com', false, [{ module: 'sales', role: 'Sales Head' }]]]) {
    const u = new User({ name, email, password: 'x', access, isSuperAdmin: md }); u.password = hash; u.isActive = true; users.push(u);
  }
  const as = async (email) => { const u = users.find((x) => x.email === email), r = { token: signToken(u), user: u.toSafeJSON() }; return { user: r.user, get: (p, h = {}) => request(app).get(`/api${p}`).set({ Authorization: `Bearer ${r.token}`, ...h }) }; };

  setMd({});
  let md = await as('vimal@x.com');
  ok('without a login set, the MD signs in as before', (await md.get('/design/session')).body.code === 'DESIGN_LOGIN' && md.user.direct.length === 0);

  ok('and is told what is missing', md.user.setup.design.join() === 'MD_1_LOGIN,MD_1_PORTAL_PASSWORD');

  setMd({ MD_1_LOGIN: 'Vimal@x.com', MD_1_PORTAL_PASSWORD: 'portal-pass' });
  md = await as('vimal@x.com');
  const many = await Promise.all([1, 2, 3, 4, 5].map(() => md.get('/design/session')));
  ok('the MD is let in under their own name', many.every((r) => r.status === 200 && r.body.data.user.name === 'Vimal' && r.body.data.user.role === 'Design Head'));
  ok('with one sign-in for all requests', logins === 1);
  ok('and no login or token reaches the browser', !/portal-(pass|token)/.test(JSON.stringify([md.user, ...many.map((r) => r.body)])));
  ok('another MD does not get that login', (await (await as('other@x.com')).get('/design/session')).body.code === 'DESIGN_LOGIN');

  const asha = await as('asha@x.com'), sam = await as('sam@x.com');
  ok('an employee signs in to the portal as before', (await asha.get('/design/session')).body.code === 'DESIGN_LOGIN' && asha.user.direct === undefined);
  ok('an employee of another module is refused', (await sam.get('/design/session')).status === 403 && /No access/.test((await sam.get('/design/session')).body.message));
  ok('what the browser claims changes nothing', (await asha.get('/design/session', { 'X-Design-Token': 'direct:1' })).status === 403);
  const vimal = users[0];
  vimal.isSuperAdmin = false; ok('a former MD loses it at once', (await md.get('/design/session')).status === 403);
  vimal.isSuperAdmin = true; vimal.isActive = false; ok('a deactivated MD too', (await md.get('/design/session')).status === 401); vimal.isActive = true;

  setMd({ MD_1_LOGIN: 'vimal@x.com', MD_1_DESIGN_USER: 'asha@x.com', MD_1_DESIGN_PASSWORD: 'portal-pass' });
  let r = await md.get('/design/session');
  ok("another person's portal login is refused", r.status === 503 && /belongs to Asha/.test(r.body.message));
  setMd({ MD_1_LOGIN: 'vimal@x.com', MD_1_DESIGN_USER: 'team@x.com', MD_1_DESIGN_PASSWORD: 'portal-pass' });
  r = await md.get('/design/session');
  ok('a login without the highest role is refused', r.status === 503 && /not a Design Head account/.test(r.body.message));
  setMd({ MD_1_LOGIN: 'vimal@x.com', MD_1_PORTAL_PASSWORD: 'wrong' });
  const before = logins; r = await md.get('/design/session'); await md.get('/design/session');
  ok('a wrong password names the setting and is tried once', r.status === 503 && /MD_1_PORTAL_PASSWORD/.test(r.body.message) && logins === before + 1);

  // The ERM keeps its own login, also for a Managing Director and whatever is set on the server.
  process.env.ERM_API_URL = process.env.DESIGN_API_URL;
  setMd({ MD_1_LOGIN: 'vimal@x.com', MD_1_PORTAL_PASSWORD: 'portal-pass', MD_1_ERM_USER: 'vimal@x.com', MD_1_ERM_PASSWORD: 'portal-pass' });
  const asked = logins;
  md = await as('vimal@x.com'); r = await md.get('/erm/session');
  ok('the ERM asks a Managing Director for their own login', r.status === 403 && r.body.code === 'ERM_LOGIN' && logins === asked && !md.user.direct.includes('erm') && !('erm' in md.user.setup));

  console.log(`\n${pass} passed, ${fail} failed`);
  server.close(); process.exit(fail ? 1 : 0);
})();
