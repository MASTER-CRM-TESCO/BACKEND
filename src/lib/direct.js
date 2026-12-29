// A Managing Director signs in to Master CRM once and opens every module from there. For the
// modules that work on an original portal, this server signs in to the portal itself, with a login
// that was made there in the MD's name and is set on this server (see .env.example).
//
// Only an account that protect() has just read from our own database as a Managing Director gets
// this; nothing the browser sends can ask for it. Neither these logins nor the portal's tokens are
// ever sent to the browser. Everyone else signs in to each portal as before.
const crypto = require('crypto');
const { HttpError } = require('./crud');

const doors = {}; // id → { name, configured(), login({ userId, password }) → token }
const register = (id, door) => { doors[id] = door; };

const MAX_MDS = 9;
const env = (k) => String(process.env[k] || '').trim();
const pair = (user, password, userKey, passwordKey) => (user && password ? { userId: user, password, keys: `${userKey} and ${passwordKey}` } : null);
// The login one MD has in a portal. It is in the MD's own name, because the portals record the
// name of the account with everything it does. MD_1_LOGIN names the MD by the email of their
// Master CRM account; their portal logins use that email and MD_1_PORTAL_PASSWORD, unless
// MD_1_DESIGN_USER and so on say otherwise. ERM accounts exist already, so they are always named.
// HRMS lets in only its fixed HR addresses and keeps no account with a change, so all MDs use one.
function loginOf(user, id) {
  if (!user || user.isSuperAdmin !== true || !doors[id] || !doors[id].configured()) return null;
  if (id === 'hrms') return pair(env('MD_HRMS_USER'), process.env.MD_HRMS_PASSWORD, 'MD_HRMS_USER', 'MD_HRMS_PASSWORD');
  for (let n = 1; n <= MAX_MDS; n++) {
    const me = `MD_${n}`, email = env(`${me}_LOGIN`), key = `${me}_${id.toUpperCase()}`;
    if (!email || email.toLowerCase() !== String(user.email || '').toLowerCase()) continue;
    return pair(env(`${key}_USER`), process.env[`${key}_PASSWORD`], `${key}_USER`, `${key}_PASSWORD`)
      || (id === 'erm' ? null : pair(email, process.env[`${me}_PORTAL_PASSWORD`], `${me}_LOGIN`, `${me}_PORTAL_PASSWORD`));
  }
  return null;
}
const has = (user, id) => !!loginOf(user, id);
// What still has to be set on this server before a module opens for this MD: { module: [names] }.
function missingFor(user) {
  const out = {}, all = [...Array(MAX_MDS)].map((_, i) => `MD_${i + 1}`), login = (me) => env(`${me}_LOGIN`).toLowerCase();
  const mine = all.find((me) => login(me) && login(me) === String(user.email || '').toLowerCase()), me = mine || all.find((x) => !login(x));
  if (!user.isSuperAdmin || !me) return out;
  for (const id of Object.keys(doors)) {
    if (!doors[id].configured() || loginOf(user, id)) continue;
    const keys = id === 'hrms' ? ['MD_HRMS_USER', 'MD_HRMS_PASSWORD'] : [`${me}_LOGIN`, ...(id === 'erm' ? [`${me}_ERM_USER`, `${me}_ERM_PASSWORD`] : [`${me}_PORTAL_PASSWORD`])];
    out[id] = keys.filter((k) => !env(k));
  }
  return out;
}
const listFor = (user) => Object.keys(doors).filter((id) => has(user, id));

// ---- One sign-in per login, kept until the portal ends it ----
// Some portals allow 20 sign-ins in 15 minutes for the whole of Master CRM, so requests that arrive
// together share one, and after a refusal the portal is left alone for a while.
const kept = new Map(); // hash of the login → { token (a promise), at, until }
const REFUSED = 5 * 60000, DOWN = 10000, YOUNG = 60000;
const keyOf = (id, l) => crypto.createHash('sha256').update(JSON.stringify([id, l.userId, l.password])).digest('hex');

// The portal's own refusal would read as "your password is wrong" (or end the Master CRM session).
function explain(id, l, e) {
  const { name } = doors[id];
  if (e.status === 429) return new HttpError(503, `${name} has had too many sign-ins. Please try again in 15 minutes.`);
  if (e.status >= 400 && e.status < 500) return new HttpError(503, `${name} did not accept the login set for this Managing Director. Ask the administrator to check ${l.keys} on the server.`);
  return e.status ? new HttpError(503, e.message) : e;
}
function tokenFor(id, l) {
  const k = keyOf(id, l), had = kept.get(k);
  if (had && !(had.until && had.until < Date.now())) return had.token;
  const now = { at: Date.now() };
  now.token = (async () => {
    try {
      const token = await doors[id].login({ userId: l.userId, password: l.password });
      if (!token) throw new HttpError(502, `${doors[id].name} did not return a valid sign-in.`);
      now.at = Date.now();
      return token;
    } catch (e) {
      now.until = Date.now() + (e.status >= 400 && e.status < 500 ? REFUSED : DOWN);
      throw explain(id, l, e);
    }
  })();
  now.token.catch(() => {});
  kept.set(k, now);
  return now.token;
}
// The portal no longer takes this token. A new one it refuses at once is not asked for again and again.
async function drop(id, l, token) {
  const k = keyOf(id, l), had = kept.get(k);
  if (!had || (await had.token.catch(() => null)) !== token || kept.get(k) !== had) return;
  if (Date.now() - had.at > YOUNG) { kept.delete(k); return; }
  had.until = Date.now() + YOUNG;
  had.token = Promise.reject(new HttpError(503, `${doors[id].name} ended the sign-in. Please try again in a minute.`));
  had.token.catch(() => {});
}

// Runs fn(token) with the MD's sign-in at a portal. When the portal has ended it, signs in again
// once: a request refused for its sign-in has not been carried out, so repeating it is safe.
async function withToken(user, id, fn) {
  const l = loginOf(user, id), ended = (e) => e.code === `${id.toUpperCase()}_LOGIN`;
  if (!l) throw new HttpError(403, 'Only a Managing Director can open this directly.');
  const token = await tokenFor(id, l);
  try { return await fn(token); } catch (e) { if (!ended(e)) throw e; }
  await drop(id, l, token);
  const again = await tokenFor(id, l);
  try { return await fn(again); } catch (e) {
    if (!ended(e)) throw e;
    await drop(id, l, again);
    throw new HttpError(503, `${doors[id].name} ended the sign-in. Please try again in a minute.`);
  }
}

module.exports = { register, has, listFor, missingFor, withToken };
