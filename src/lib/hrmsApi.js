// The original Tesco HRMS, as the HR account that signed in to it. See portalApi.js.
const crypto = require('crypto');
const { HttpError } = require('./crud');
const direct = require('./direct');
const { ended, send, answer, configured } = require('./portalApi')({ name: 'HRMS', env: 'HRMS_API_URL', code: 'HRMS_LOGIN', records: 'the HRMS records' });

// The original HRMS answers most requests without looking at the token, so Master CRM has the
// token confirmed there first. A confirmed one is trusted for a minute.
const known = new Map(); // hash of the token → { user, until }
const keyOf = (token) => crypto.createHash('sha256').update(token).digest('hex');
async function account(token) {
  if (!token) throw ended();
  const key = keyOf(token), hit = known.get(key);
  if (hit && hit.until > Date.now()) return hit.user;
  known.delete(key);
  const r = await send('/auth/me', { token });
  if ([401, 403, 404].includes(r.status) && r.json) throw ended();
  const u = answer(r, 'GET', '/auth/me').user;
  if (!u || !u.email) throw ended();
  const user = { name: u.name || u.email, email: String(u.email).toLowerCase(), role: u.role || '' };
  if (known.size > 500) known.clear();
  known.set(key, { user, until: Date.now() + 60000 });
  return user;
}

// The staff list is needed by nearly every page, so an answer is shared for a few seconds and
// dropped after any change. Only calls whose token has been confirmed get here.
const KEEP = 10000, recent = new Map(); // path → { at, answer }

// One call as the signed-in HR account. The original recognises who may change things by the
// account's own email; ours comes from the confirmed token, never from the browser.
async function call(token, path, { method = 'GET', body, timeout, fresh } = {}) {
  const user = await account(token);
  const run = async () => answer(refused(await send(path, { method, body, timeout, token, headers: { 'x-admin-email': user.email } })), method, path);
  if (method !== 'GET') { try { return await run(); } finally { recent.clear(); } }
  const hit = recent.get(path);
  if (!fresh && hit && Date.now() - hit.at < KEEP) return hit.answer;
  const reply = run();
  recent.set(path, { at: Date.now(), answer: reply });
  reply.catch(() => { if (recent.get(path)?.answer === reply) recent.delete(path); });
  if (recent.size > 200) recent.delete(recent.keys().next().value);
  return reply;
}
// A 401 here is between the HRMS and ERM servers: the person's own sign-in was just confirmed.
const refused = (r) => {
  if (r.status === 401) throw new HttpError(502, 'HRMS could not get this from the ERM server. Ask the administrator to check the connection between HRMS and ERM.');
  if (r.status === 403 && r.json && r.json.code === 'READ_ONLY') throw new HttpError(403, 'This HRMS account can view records but not change them.');
  return r;
};

// ---- the original HRMS login screen: sign in, and the emailed code for a forgotten password
const post = (path, body) => send(path, { method: 'POST', body, safe: true });
const signedIn = ({ token, user }) => ({ token, user: { name: user.name || user.email, email: user.email, role: user.role || '' } });
async function login(email, password) {
  const { status, json } = await post('/auth/authenticate', { email: String(email).trim(), password: String(password) });
  if (status === 200 && json && json.token) return signedIn(json);
  if (status === 401 || status === 403) throw new HttpError(status, (json && json.message) || 'Incorrect email or password.');
  if (status === 429) throw new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.');
  throw new HttpError(502, 'HRMS could not sign you in just now. Please try again.');
}
// Refusals such as "Incorrect OTP." are the original's own words.
const step = (path) => async (body) => answer(await post(path, body), 'POST', path);
const sendOtp = step('/auth/send-otp'), verifyOtp = step('/auth/verify-otp'), resetPassword = step('/auth/reset-password');
async function changePassword(token, oldPassword, newPassword) {
  await account(token);
  const r = await send('/auth/change-password', { method: 'POST', token, body: { oldPassword, newPassword } });
  if (r.status === 401 && /current password/i.test((r.json && r.json.message) || '')) throw new HttpError(400, 'Current password is incorrect.');
  if (r.status === 401) throw ended();
  return answer(r, 'POST', '/auth/change-password');
}
const forget = (token) => { if (token) known.delete(keyOf(token)); };

// The HR account that this server uses for the Managing Directors.
direct.register('hrms', { name: 'HRMS', configured: () => configured(), login: async (b) => (await login(b.userId, b.password)).token });

module.exports = { configured: () => configured(), account, call, login, signedIn, sendOtp, verifyOtp, resetPassword, changePassword, forget };
