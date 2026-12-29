// The original Tesco ERM, as the employee who signed in to it. See portalApi.js.
const { HttpError } = require('./crud');
const direct = require('./direct');
const { ended, send, answer, configured } = require('./portalApi')({ name: 'ERM', env: 'ERM_API_URL', code: 'ERM_LOGIN', records: 'your ERM records' });

// One call as the signed-in employee.
async function call(token, path, opts = {}) {
  if (!token) throw ended();
  const r = await send(path, { ...opts, token });
  if (r.status === 401) throw ended();
  return answer(r, opts.method, path);
}

// The original ERM's own login. Employee IDs are matched there exactly as stored, so an ID typed
// in small letters is tried once more in capitals.
async function login(userId, password) {
  const typed = String(userId).trim(), upper = typed.toUpperCase();
  let last;
  for (const id of typed.includes('@') || upper === typed ? [typed] : [typed, upper]) {
    last = await send('/auth/login', { method: 'POST', body: { userId: id, password: String(password) }, safe: true });
    if (last.status === 200 && last.json && last.json.token) return last.json;
    if (last.status !== 401) break;
  }
  // The login page shows the original's own words.
  if ([400, 401, 403].includes(last.status)) throw new HttpError(last.status, (last.json && last.json.message) || 'Invalid credentials');
  if (last.status === 429) throw new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.');
  throw new HttpError(502, 'ERM could not sign you in just now. Please try again.');
}

// A Managing Director with an ERM account of their own is signed in to it by this server.
direct.register('erm', { name: 'ERM', configured: () => configured(), login: async (b) => (await login(b.userId, b.password)).token });

// Who the signed-in employee is, and whether the ERM gives them Manager Access.
const nameOf = (u) => (u && ([u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.name)) || '';
async function session(as) {
  const [p, m] = await Promise.all([as('/profile'), as('/manager/me')]);
  return { user: { employeeId: p.employeeId || '', name: nameOf(p), email: p.email || '', designation: p.designation || '' }, isManager: !!m.isManager, teamSize: m.teamSize || 0 };
}

module.exports = { call, login, session, nameOf, configured: () => configured() };
