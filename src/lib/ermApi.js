// Bridge to the original Tesco ERM. People sign in there with the Employee ID and password they
// already have, and everything ERM shows or saves goes through that server as that employee.
// Master CRM keeps no ERM passwords, accounts or copies, and never touches the ERM database.
const { HttpError } = require('./crud');

const TIMEOUT = 60000; // the server may be asleep and need most of a minute to start
const ended = () => Object.assign(new HttpError(403, 'Please sign in to ERM.'), { code: 'ERM_LOGIN' });

// ERM_API_URL with or without a trailing slash or /api.
function base() {
  const url = String(process.env.ERM_API_URL || '').trim().replace(/\/+$/, '').replace(/\/api$/, '');
  if (!/^https?:\/\/[^/]+/.test(url)) throw new HttpError(503, 'ERM is not connected to Master CRM yet. Ask the administrator to set ERM_API_URL on the server.');
  return `${url}/api`;
}

async function send(path, { method = 'GET', body, token, timeout = TIMEOUT } = {}) {
  const url = base() + path;
  let res, json;
  try {
    res = await fetch(url, {
      method, signal: AbortSignal.timeout(timeout), redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    json = await res.json();
  } catch (e) {
    if (res && res.status === 404) throw new HttpError(503, 'The ERM server did not recognise the request. Ask the administrator to check ERM_API_URL.');
    // A write may have been saved although no answer came back, so do not invite a blind repeat.
    throw new HttpError(503, method === 'GET' || path === '/auth/login' ? 'The ERM server is not answering. It may be starting up. Please try again in a minute.' : 'The ERM server did not confirm this. Check your ERM records before trying again.');
  }
  return { status: res.status, json };
}

// One call as the signed-in employee.
async function call(token, path, opts = {}) {
  if (!token) throw ended();
  const { status, json } = await send(path, { ...opts, token });
  if (status === 401) throw ended();
  if (status >= 500) { console.error('[erm]', opts.method || 'GET', path.split('?')[0], status); throw new HttpError(502, 'ERM could not complete this. Please try again.'); }
  if (status >= 400) throw new HttpError(status, (json && json.message) || 'ERM refused this request.');
  return json;
}

// The original ERM's own login. Employee IDs are matched there exactly as stored, so an ID typed
// in small letters is tried once more in capitals.
async function login(userId, password) {
  const typed = String(userId).trim(), upper = typed.toUpperCase();
  let last;
  for (const id of typed.includes('@') || upper === typed ? [typed] : [typed, upper]) {
    last = await send('/auth/login', { method: 'POST', body: { userId: id, password: String(password) } });
    if (last.status === 200 && last.json && last.json.token) return last.json;
    if (last.status !== 401) break;
  }
  if (last.status === 401) throw new HttpError(401, /no password set/i.test(last.json.message) ? 'Your ERM account has no password yet. Please ask HR to set one.' : 'Incorrect Employee ID or password.');
  if (last.status === 429) throw new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.');
  throw new HttpError(502, 'ERM could not sign you in just now. Please try again.');
}

module.exports = { call, login };
