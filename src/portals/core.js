// Modules that work on an original portal's own records. When a portal's address is set, its
// module reads and writes through that portal's API with the person's own sign-in there, so both
// systems show the same record and neither keeps a copy. Without an address the module uses
// Master CRM's own collections, as before.
//
// Each request to such a module runs inside a "link": who is signed in there and how to call it.
// Models wrapped with linkable() answer from the portal inside a link, and from our own
// collection outside it.
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { HttpError, handle } = require('../lib/crud');
const direct = require('../lib/direct');

const scope = new AsyncLocalStorage();
const portals = {}; // filled by portals/index.js: { design: { id, name, api, login, me, models, … } }

const linked = (id) => !!portals[id] && portals[id].configured();
const link = () => scope.getStore() || null;

// ---- One person's connection to one portal ----
// `renew` signs in again, for a Managing Director whose sign-in this server holds (lib/direct.js).
function connect(portal, session, user, req, renew) {
  const { api } = portal;
  const cache = new Map();
  // `server` names another server of the same portal; the sign-in belongs to one server only.
  const auth = (opts, server = opts.server || session.server) => ({ ...opts, token: server === session.server ? session.token : undefined, base: server });
  const again = async () => {
    forget(portal.id, session.raw);
    const { token, raw, server } = await renew();
    L.session = session = { ...session, token, raw, server };
  };
  const L = {
    id: portal.id, portal, session, user, req, renew, models: portal.models || {},
    async call(path, opts = {}) {
      let r = await api.send(path, auth(opts));
      if (r.status === 401 && !opts.server && renew) { await again(); r = await api.send(path, auth(opts)); }
      if (r.status === 401 && !opts.server) { forget(portal.id, session.raw); throw api.ended(); }
      return api.answer(r, opts.method, path);
    },
    // Reads are shared within one request; any write starts afresh.
    get(path, server) { if (!cache.has(path)) { const p = L.call(path, { server }); p.catch(() => cache.delete(path)); cache.set(path, p); } return cache.get(path); },
    async write(method, path, body, server) { cache.clear(); try { return await L.call(path, { method, body: body || {}, server }); } finally { cache.clear(); } },
    async raw(path, opts = {}) {
      const r = await api.raw(path, auth(opts));
      if (r.status !== 401 || opts.server || !renew) return r;
      await again();
      // A file on its way to the portal cannot be sent twice.
      if (opts.body) throw new HttpError(503, `${portal.name} did not take the file. Please try again.`);
      return api.raw(path, auth(opts));
    },
    fresh: () => cache.clear(),
  };
  return L;
}

// ---- Who is signed in at a portal ----
// The portal is asked again after a minute, so a deactivated account or a changed role applies.
const known = new Map();
const AGE = 60000;
const keyOf = (id, raw) => crypto.createHash('sha256').update(`${id}:${raw}`).digest('hex');
const forget = (id, raw) => known.delete(keyOf(id, raw));
async function identify(id, raw) {
  const portal = portals[id], k = keyOf(id, raw), had = known.get(k);
  if (had && Date.now() - had.at < AGE) return had.session;
  const session = { ...(portal.parse ? portal.parse(raw) : { token: raw }), raw };
  const r = await portal.api.send(portal.mePath || '/auth/me', { token: session.token, base: session.server });
  if (r.status === 401 || r.status === 403 || r.status === 404) { known.delete(k); throw portal.api.ended(); }
  Object.assign(session, portal.who(portal.api.answer(r, 'GET', '/auth/me'), session));
  if (!session.role) throw new HttpError(403, `This ${portal.name} account has no access here.`);
  if (known.size > 2000) known.clear();
  known.set(k, { at: Date.now(), session });
  return session;
}

// The signed-in person as the portal knows them: its name and role, and nothing more. A higher
// role in Master CRM gives no extra rights in a connected module.
function personIn(id, user, session) {
  return {
    _id: user._id, name: session.name, email: session.email || user.email, employeeId: session.employeeId || user.employeeId, designation: session.role,
    isSuperAdmin: false, preferences: user.preferences, portalId: session.id, masterUser: user,
    rolesIn: (m) => (m === id ? [session.role] : user.rolesIn(m)),
    canAccess: (m, role) => (m === id ? !role || role === session.role : user.canAccess(m, role)),
  };
}

// A head's link that answers as one member of the department, for View Individual Accounts: the
// sign-in stays the head's, while name, role and rights are the member's. The person has no other
// rights at all, and lib/viewing.js lets only reading through.
function viewLink(L, person) {
  const { portal } = L;
  const session = { ...L.session, id: person.id, name: person.name, email: person.email, employeeId: person.employeeId, role: person.role, viewedBy: L.session, home: portal.serverOf && portal.serverOf(person.role) };
  const member = { _id: person.id, email: '', employeeId: '', preferences: {}, rolesIn: () => [], canAccess: () => false };
  return connect(portal, session, personIn(L.id, member, session), L.req, L.renew);
}

const tokenOf = (req, id) => String(req.headers[`x-${id}-token`] || '').trim();
const plain = (v) => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
const samePerson = (md, s) => plain(md.name) === plain(s.name) || (!!s.email && plain(md.email) === plain(s.email));
// This person's link to a connected module, or null when they are not signed in there.
async function linkFor(req, id) {
  const md = req.masterUser || req.user;
  if (direct.has(md, id)) {
    const open = () => direct.withToken(md, id, (raw) => identify(id, raw));
    const session = await open(), { head } = portals[id];
    // The portal writes the account's name on every change, so another person's account is refused.
    if (!samePerson(md, session)) throw new HttpError(503, `The ${portals[id].name} login set for ${md.name} belongs to ${session.name}. Ask the administrator to set a login in the name or with the email of ${md.name}.`);
    if (session.role !== head) throw new HttpError(503, `The login of ${md.name} in ${portals[id].name} is not ${/^[AEIOU]/.test(head) ? 'an' : 'a'} ${head} account. Ask the administrator to change it on the server.`);
    return connect(portals[id], session, personIn(id, md, session), req, open);
  }
  const raw = tokenOf(req, id);
  if (!raw) return null;
  const session = await identify(id, raw);
  return connect(portals[id], session, personIn(id, req.masterUser || req.user, session), req);
}
const within = (L, fn) => scope.run(L, fn);
// For work that arrives without a person, such as an enquiry from the website.
const asService = (id, session, req) => connect(portals[id], session, { name: session.name, rolesIn: () => [session.role] }, req);

// For a module's router: every route behind it runs as the person signed in to the portal.
const enter = (id) => (req, res, next) => {
  if (!linked(id)) return next();
  return handle(async () => {
    const L = await linkFor(req, id);
    if (!L) throw portals[id].api.ended();
    req.masterUser = req.user;
    req.user = L.user;
    within(L, () => next());
  })(req, res);
};

// For pages that show several modules at once. Runs fn(user) as the right person in each module;
// a connected module where nobody is signed in, or whose server is down, is left out.
async function inModule(req, id, fn, missing = null) {
  if (req.viewing && req.viewing.module === id) return req.viewing.run(() => fn(req.user));
  if (!linked(id)) return fn(req.user);
  try {
    const L = await linkFor(req, id);
    return L ? await within(L, () => fn(L.user)) : missing;
  } catch (e) { if (e.status) return missing; throw e; }
}

// ---- Models ----
const CALLS = new Set(['remote', 'find', 'findOne', 'findById', 'create', 'findOneAndUpdate', 'findByIdAndUpdate', 'findOneAndDelete', 'deleteOne', 'countDocuments', 'updateMany', 'deleteMany', 'nextId', 'saveLines', 'checkFiles', 'saveFiles', 'removeOrder', 'relink', 'assertMember']);
function linkable(name, Model) {
  return new Proxy(Model, {
    get(target, key) {
      const L = link();
      if (L && CALLS.has(key)) {
        // Never mix our own records into a connected module.
        if (!L.models[name]) throw new HttpError(501, `This is not available in Master CRM while it works with ${L.portal.name}.`);
        return L.models[name].bound(L)[key];
      }
      return target[key];
    },
  });
}

// ---- Files ----
const INLINE = /^(application\/pdf|image\/(png|jpe?g|gif|webp|bmp)|text\/plain)$/i;
function fileHeaders(res, { name, type, size }) {
  const inline = INLINE.test(type || '');
  res.set({
    'Content-Type': inline ? type : 'application/octet-stream', ...(size ? { 'Content-Length': size } : {}),
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name || 'file')}`,
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
  });
}
// Passes a stored file on to the browser. The portal checks whether this person may read it.
async function sendFile(res, path, { name, L = link(), or } = {}) {
  let r = await L.raw(path);
  if (r.status === 404 && or) r = await or();
  if (r.status === 401) throw L.portal.api.ended();
  if (!r.ok || !r.body) throw new HttpError(r.status === 403 ? 403 : r.status === 404 ? 404 : 502, r.status === 404 ? `The file is no longer stored in ${L.portal.name}.` : `${L.portal.name} could not send this file.`);
  const said = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(r.headers.get('content-disposition') || '');
  let own = 'file';
  try { own = decodeURIComponent((said && said[1]) || 'file'); } catch { own = said[1]; }
  fileHeaders(res, { name: name || own, type: (r.headers.get('content-type') || '').split(';')[0] });
  await pipeline(Readable.fromWeb(r.body), res);
}

// Newer design files are stored where only the Design CRM can read them. People who are signed in
// to the Design module as well still get them from there.
async function viaDesign(req, id) {
  const D = linked('design') ? await linkFor(req, 'design').catch(() => null) : null;
  if (!D) throw new HttpError(404, `This file is stored in the Design CRM and ${link().portal.name} cannot open it. Sign in to the Design module, or ask the Design team for the file.`);
  return D.raw(`/files/${encodeURIComponent(id)}`);
}

module.exports = { portals, linked, link, linkFor, viewLink, identify, within, asService, enter, inModule, linkable, forget, sendFile, fileHeaders, viaDesign };
