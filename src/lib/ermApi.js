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
  if (last.status === 401) throw new HttpError(401, /no password set/i.test(last.json.message) ? 'Your ERM account has no password yet. Please ask HR to set one.' : 'Incorrect Employee ID or password.');
  if (last.status === 429) throw new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.');
  throw new HttpError(502, 'ERM could not sign you in just now. Please try again.');
}

// A Managing Director with an ERM account of their own is signed in to it by this server.
direct.register('erm', { name: 'ERM', configured: () => configured(), login: async (b) => (await login(b.userId, b.password)).token });

module.exports = { call, login };
