// View Individual Accounts: a Managing Director opens the account of one employee and sees the
// module exactly as that employee does, on the employee's own records, without changing anything.
//
// The browser names the employee in a header. The request then runs as that person instead of as
// the MD, so every rule about who sees what applies unchanged. No login is used or created, and
// the employee's account, password and rights are not touched.
const User = require('../models/User');
const AccountView = require('../models/master/AccountView');
const { portals, linked, linkFor, viewLink, within } = require('../portals/core');
const { handle, HttpError } = require('./crud');

// The roles that several people share. Heads, the Accounts Manager, HRMS and ERM are left out on purpose.
const VIEWABLE = { sales: ['Sales Coordinator', 'Sales Manager'], design: ['Design Team'], execution: ['Execution Team'], procurement: ['Purchase Manager'] };
const HEADER = 'x-view-account';
const SAME_VISIT = 30 * 60000; // a longer pause starts a new record in the log
const mdOf = (req) => req.masterUser || req.user;

function assertAllowed(req, id) {
  if (!mdOf(req).isSuperAdmin) throw new HttpError(403, 'Only a Managing Director can view individual accounts.');
  if (!Object.hasOwn(VIEWABLE, id)) throw new HttpError(403, 'Individual accounts cannot be viewed in this module.');
}

// ---- The employees of a module: its real login accounts ----
const cached = new WeakMap(); // by portal sign-in, which is renewed every minute
async function portalStaff(req, id) {
  const p = portals[id], staff = p.staff || p.team, L = await linkFor(req, id);
  if (!L) throw p.api.ended();
  if (!staff.head(L)) throw new HttpError(403, `Your ${p.name} login is not a head account. Sign in to the ${p.name} with a head account to view individual accounts.`);
  if (!cached.has(L.session)) {
    const rows = within(L, () => staff.list(L));
    cached.set(L.session, rows);
    rows.catch(() => cached.delete(L.session));
  }
  return { L, rows: (await cached.get(L.session)).map((u) => ({ id: String(u._id), name: u.name, email: u.email || '', employeeId: u.employeeId || '', designation: u.designation || '', roles: [u.role], isActive: u.isActive !== false })) };
}
const ownStaff = async (id, filter = {}) => (await User.find({ ...filter, 'access.module': id, isSuperAdmin: { $ne: true } }).sort({ name: 1 }))
  .map((user) => ({ user, id: String(user._id), name: user.name, email: user.email, employeeId: user.employeeId || '', designation: user.designation || '', roles: user.access.filter((g) => g.module === id).map((g) => g.role), isActive: user.isActive }));
// Someone who also holds a head role is a head.
const viewable = (id) => (u) => u.roles.length > 0 && u.roles.every((r) => VIEWABLE[id].includes(r));

async function listAccounts(req, id) {
  assertAllowed(req, id);
  const rows = linked(id) ? (await portalStaff(req, id)).rows : await ownStaff(id);
  return rows.filter(viewable(id)).map(({ user, ...u }) => u).sort((a, b) => a.name.localeCompare(b.name));
}
async function findAccount(req, id, accountId) {
  assertAllowed(req, id);
  let L, rows;
  if (linked(id)) ({ L, rows } = await portalStaff(req, id));
  else rows = /^[a-f0-9]{24}$/i.test(accountId) ? await ownStaff(id, { _id: accountId }) : [];
  const account = rows.filter(viewable(id)).find((u) => u.id === accountId);
  if (!account) throw new HttpError(404, 'This account cannot be viewed. Choose an employee from the list.');
  return { account, L };
}

// ---- The log ----
// A page asks for several things at once, so requests of one visit wait for the same record.
const visits = new Map(); // viewer + module + account → { doc, seen, at }
const visitKey = (req, id, account) => `${mdOf(req)._id}:${id}:${account.id}`;
async function newVisit(req, id, account) {
  const md = mdOf(req), now = new Date(), who = { viewerId: String(md._id), module: id, accountId: account.id };
  const open = await AccountView.findOneAndUpdate({ ...who, endedAt: null, lastAt: { $gte: new Date(now - SAME_VISIT) } }, { lastAt: now }, { new: true, sort: { startedAt: -1 } });
  return open || AccountView.create({
    ...who, viewerName: md.name, viewerEmail: md.email, source: linked(id) ? portals[id].name : 'Master CRM',
    accountName: account.name, employeeId: account.employeeId, role: account.roles.join(', '), startedAt: now, lastAt: now, ip: req.ip,
  });
}
// Nothing is shown when the visit cannot be written down: the error ends the request.
async function record(req, id, account, { page, blocked } = {}) {
  const k = visitKey(req, id, account);
  let v = visits.get(k);
  if (!v || Date.now() - v.at > SAME_VISIT) {
    if (visits.size > 500) visits.clear();
    v = { doc: newVisit(req, id, account), seen: new Set(), at: Date.now() };
    visits.set(k, v);
    v.doc.catch(() => visits.delete(k));
  }
  const doc = await v.doc, fresh = page && !v.seen.has(page);
  if (!fresh && !blocked && Date.now() - v.at < 60000) return doc;
  if (page) v.seen.add(page);
  v.at = Date.now();
  await AccountView.updateOne({ _id: doc._id }, { $set: { lastAt: new Date() }, ...(page ? { $addToSet: { pages: page } } : {}), ...(blocked ? { $inc: { blocked: 1 } } : {}) });
  return doc;
}
async function endVisit(req, id, account) {
  visits.delete(visitKey(req, id, account));
  const now = new Date();
  await AccountView.updateMany({ viewerId: String(mdOf(req)._id), module: id, accountId: account.id, endedAt: null }, { $set: { endedAt: now, lastAt: now } });
}

// ---- Requests made while viewing ----
async function enterView(req, id, accountId, page) {
  const { account, L } = await findAccount(req, id, accountId);
  if (!['GET', 'HEAD'].includes(req.method)) {
    await record(req, id, account, { blocked: true });
    throw new HttpError(403, `You are viewing the account of ${account.name}. It is view only, so nothing was changed.`);
  }
  await record(req, id, account, { page });
  const V = L && viewLink(L, { ...account, role: account.roles[0] });
  req.masterUser = mdOf(req);
  req.user = V ? V.user : account.user;
  req.viewing = { module: id, account, run: (fn) => (V ? within(V, fn) : fn()) };
}
const firstPart = (path) => path.split('/').filter(Boolean)[0] || 'dashboard';
// For a router: with the header, everything behind it runs as the employee. Without it, nothing changes.
const asEmployee = (id) => (req, res, next) => {
  const accountId = String(req.headers[HEADER] || '').trim();
  if (!accountId) return next();
  const m = id || req.params.module;
  return handle(async () => {
    await enterView(req, m, accountId, id ? firstPart(req.path) : firstPart(req.baseUrl.replace(/^\/api/, '')));
    req.viewing.run(() => next());
  })(req, res);
};

module.exports = { VIEWABLE, assertAllowed, listAccounts, findAccount, enterView, record, endVisit, asEmployee };
