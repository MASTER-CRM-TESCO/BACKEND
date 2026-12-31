// Settings > User & Role Management. Only Managing Directors get here, checked on every request.
//
// An employee of a department that works on an original portal keeps the login they have there: it is
// checked with that portal when it is entered, and never stored. Managing Directors, and people of a
// department that is not connected, get a password of Master CRM, stored as a hash. Nothing on this
// page changes an account in an original portal.
const express = require('express');
const router = express.Router();
const User = require('../models/User');
const PortalPerson = require('../models/master/PortalPerson');
const UserLog = require('../models/master/UserLog');
const { protect } = require('../middleware/auth');
const { MODULES, isValidAccess } = require('../config/modules');
const { handle, HttpError } = require('../lib/crud');
const portalLogin = require('../lib/portalLogin');
const employees = require('../lib/employees');
const { logged, savedWithLog, shot, diff } = require('../lib/userLog');
const { conflictsOf, settle, saveAll } = require('../lib/conflicts');
const { renameEverywhere, assertAccount, assertPassword, assertLoginFree } = require('../lib/accounts');

router.use(protect, (req, res, next) => (req.user.isSuperAdmin ? next() : res.status(403).json({ success: false, message: 'Only a Managing Director can manage users.' })));

const { needsOwnPassword, portalNames } = portalLogin;
const text = (v) => String(v == null ? '' : v).trim();
const work = (access) => access.filter((g) => g.module !== 'erm');
const departmentOf = (u) => (u.isSuperAdmin ? 'Management' : [...new Set((work(u.access).length ? work(u.access) : u.access).map((g) => (g.module === 'erm' ? 'ERM' : MODULES[g.module].name.replace(/ CRM$/, ''))))].join(', '));
const taken = (e) => (e.code === 11000 ? new HttpError(409, /portal/.test(e.message) ? 'This portal login already belongs to another employee in Master CRM.' : 'An employee with this email, username or Employee ID already exists.') : e);

// `login`: who checks this person's password. `checked`: whether their portal has confirmed it yet.
const view = (u) => {
  const own = needsOwnPassword(u);
  return { ...u.toSafeJSON(), login: own ? 'master' : 'portal', portalName: own ? '' : portalNames(u), checked: own || (u.portal || []).length > 0 };
};

function readAccess(b) {
  if (b.isSuperAdmin) return [];
  if (!Array.isArray(b.access)) throw new HttpError(400, 'Choose a department and a role.');
  for (const g of b.access) if (!g || !isValidAccess(g.module, g.role)) throw new HttpError(400, 'Choose a valid department and role.');
  const seen = new Set(), list = b.access.filter((g) => { const k = `${g.module}/${g.role}`; return !seen.has(k) && seen.add(k); }).map(({ module, role }) => ({ module, role }));
  return list.length ? list : [{ module: 'erm', role: 'ERM' }];
}
const same = (a, b) => JSON.stringify([...a].map((g) => `${g.module}/${g.role}`).sort()) === JSON.stringify([...b].map((g) => `${g.module}/${g.role}`).sort());

// The email that the portal has for this login is the person's email, unless it has none.
const otherPerson = (person, email) => (person && person.email && email && person.email.toLowerCase() !== email.toLowerCase() ? `In ${person.portalName} this login belongs to ${person.name} (${person.email}).` : '');
function assertSamePerson(person, email) {
  const other = otherPerson(person, email);
  if (other) throw new HttpError(400, `${other} Enter that email, or the login of the right person.`);
}
async function assertLinksFree(links, exceptId) {
  for (const l of links) {
    const other = await User.findOne({ portal: { $elemMatch: { door: l.door, id: l.id } }, ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
    if (other) throw new HttpError(409, `This portal login already belongs to ${other.name} in Master CRM.`);
  }
}

// There must always be a Managing Director who can log in. One change at a time, so that two
// Managing Directors cannot close each other's access in the same moment.
let queue = Promise.resolve();
const oneAtATime = (fn) => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };
async function assertStillMd(req) {
  const me = await User.findById(req.user._id);
  if (!me || !me.isActive || !me.isSuperAdmin) throw new HttpError(403, 'Only a Managing Director can manage users.');
}
// user: the account as it will be. removed: accounts that are merged into it.
async function assertMdRemains(user, removed = []) {
  if (user.isSuperAdmin && user.isActive) return;
  if (!(await User.countDocuments({ isSuperAdmin: true, isActive: true, _id: { $nin: [user._id, ...removed] } }))) throw new HttpError(400, 'This is the last active Managing Director. Add or activate another one first.');
}

// GET /api/users?module=sales  — all registered users (optionally of one module), and the modules
// whose people log in with their portal login
router.get('/', handle(async (req, res) => {
  const { module } = req.query;
  const users = await User.find(MODULES[module] ? { 'access.module': module } : {}).sort({ createdAt: -1 });
  res.json({ success: true, users: users.map(view), connected: Object.keys(MODULES).filter(portalLogin.connectedTo) });
}));

// GET /api/users/people  — who has logged in with a portal login without having been added
router.get('/people', handle(async (req, res) => {
  const [people, users] = await Promise.all([PortalPerson.find({}).sort({ lastLoginAt: -1 }).limit(500), User.find({})]);
  const emails = new Set(users.map((u) => u.email).filter(Boolean)), ids = new Set(users.flatMap((u) => u.portal.map((l) => `${l.door}/${l.id}`)));
  const known = (p) => (p.email && emails.has(p.email)) || Object.entries(p.links).some(([d, l]) => l.id && ids.has(`${d}/${l.id}`));
  const accessOf = (p) => Object.entries(p.links).map(([d, l]) => ({ module: (portalLogin.DOORS.find((x) => x.id === d) || {}).module, role: l.role })).filter((g) => g.module && isValidAccess(g.module, g.role));
  const rows = people.filter((p) => !known(p)).map((p) => ({ id: String(p._id), name: p.name, email: p.email || '', username: p.logins[0] || p.email, access: accessOf(p), lastLoginAt: p.lastLoginAt }));
  res.json({ success: true, data: rows.filter((p) => p.access.length) });
}));

// GET /api/users/log  — the audit log, newest first
router.get('/log', handle(async (req, res) => {
  const rows = await UserLog.find({}).sort({ at: -1 }).limit(500);
  res.json({ success: true, data: rows.map((r) => ({ id: String(r._id), at: r.at, action: r.action, by: r.byName, userName: r.userName, userLogin: r.userLogin, changes: r.changes, done: r.state === 'done' })) });
}));

// GET, PUT /api/users/entry  — { registeredOnly }: may only people who were added here log in?
router.get('/entry', handle(async (req, res) => res.json({ success: true, data: { registeredOnly: await employees.registeredOnly() } })));
router.put('/entry', handle(async (req, res) => {
  const on = (req.body || {}).registeredOnly;
  if (typeof on !== 'boolean') throw new HttpError(400, 'registeredOnly must be true or false.');
  const word = (v) => (v ? 'Only employees added here' : 'Everyone with a portal login');
  const was = await employees.registeredOnly();
  if (was !== on) await logged(req, { action: 'Login rule changed', changes: [{ field: 'Who can log in', from: word(was), to: word(on) }] }, () => employees.setRegisteredOnly(on));
  res.json({ success: true, data: { registeredOnly: on } });
}));

// POST /api/users  — { name, employeeId, email, username, password, access | isSuperAdmin, isActive,
//   phone, designation, person, resolve }. `resolve`: see lib/conflicts.js. `person`: an entry of /people, whose login a portal has confirmed.
router.post('/', handle(async (req, res) => {
  const b = req.body || {}, isSuperAdmin = b.isSuperAdmin === true, access = readAccess({ ...b, isSuperAdmin }), isActive = b.isActive !== false;
  const own = needsOwnPassword({ access, isSuperAdmin });
  const email = text(b.email).toLowerCase(), username = text(b.username) || email, employeeId = text(b.employeeId);
  assertAccount({ name: b.name, email, phone: b.phone }, false, { email: own });
  if (!employeeId) throw new HttpError(400, 'Employee ID is required.');
  if (!username) throw new HttpError(400, 'Username is required.');
  const next = { email, username, employeeId, ...(own ? { name: b.name } : {}) };
  const user = new User({ name: b.name, email, username, employeeId, phone: b.phone, designation: b.designation, access, isSuperAdmin, isActive, department: departmentOf({ isSuperAdmin, access }), ...(own ? { password: b.password } : {}) });
  const settled = async (links = []) => settle(await conflictsOf(next, null, links), b.resolve, { req, user, next: { ...next, links }, view, needsEmail: needsOwnPassword });
  if (own) assertPassword(b.password);
  await settled(); // before the portal is asked

  let links = [], warning = '';
  if (!own) {
    const person = b.person ? await PortalPerson.findById(text(b.person)) : null;
    if (b.person && !person) throw new HttpError(404, 'This login is no longer in the list. Reload the page.');
    if (b.password) {
      const r = await portalLogin.check(b.username || email, String(b.password), access);
      assertSamePerson(r.person, email);
      ({ links, warning } = r);
    } else if (person) {
      // The role is the one the portal gave at that login; another one has to be checked again.
      const held = Object.entries(person.links).map(([door, l]) => ({ door, ...l, module: (portalLogin.DOORS.find((d) => d.id === door) || {}).module }));
      const need = work(access).length ? work(access) : access, found = need.map((g) => held.find((l) => l.id && l.module === g.module && l.role === g.role));
      if (found.includes(undefined)) throw new HttpError(400, 'Their portal has not confirmed this department and role. Enter their portal password to check it.');
      if (person.email && email !== person.email) throw new HttpError(400, `The email of this login is ${person.email}.`);
      if (!person.logins.includes(username.toLowerCase())) throw new HttpError(400, `The username of this login is ${person.logins[0]}.`);
      links = found.map((l) => ({ door: l.door, id: l.id, role: l.role, at: l.at }));
    } else if (isActive) throw new HttpError(400, `Enter the password this person uses in ${portalNames({ access })}. It is checked there and not stored.`);
  }
  user.portal = links;
  const changes = diff({}, shot(user)).filter((c) => c.to);
  await oneAtATime(async () => {
    await assertStillMd(req);
    const { steps } = await settled(links);
    await logged(req, { action: 'Employee added', user, changes }, () => saveAll(req, user, steps, () => user.save()).catch((e) => { throw taken(e); }));
  });
  res.status(201).json({ success: true, user: view(user), ...(warning ? { warning } : {}) });
}));

const load = async (req) => {
  const user = /^[a-f0-9]{24}$/i.test(req.params.id) && await User.findById(req.params.id);
  if (!user) throw new HttpError(404, 'User not found.');
  return user;
};

// PATCH /api/users/:id  — details, department, role, access. A Managing Director can change all of
// it at any time. A detail that another account has is answered with that account, and `resolve`
// says what to do with it (lib/conflicts.js). `password` is needed only when the person changes from
// a portal login to a password of Master CRM; for a portal login it is optional and has the login
// checked at once. What the portal answers does not keep the change from being saved: `warning` says
// what it means for their next login.
router.patch('/:id', handle(async (req, res) => {
  const b = req.body || {}, user = await load(req), before = shot(user), old = user.name;
  const self = String(user._id) === String(req.user._id), wasOwn = needsOwnPassword(user), wasMd = user.isSuperAdmin, wasActive = user.isActive, wasAccess = [...user.access], wasLinks = [...user.portal];
  const isSuperAdmin = 'isSuperAdmin' in b ? b.isSuperAdmin === true : wasMd;
  const access = isSuperAdmin ? [] : 'access' in b || wasMd ? readAccess({ ...b, isSuperAdmin }) : wasAccess;
  if (self && (b.isActive === false || !isSuperAdmin)) throw new HttpError(400, 'You cannot remove your own access.');
  const own = needsOwnPassword({ access, isSuperAdmin });
  const next = { name: 'name' in b ? text(b.name) : user.name, email: 'email' in b ? text(b.email).toLowerCase() : user.email || '', phone: 'phone' in b ? b.phone : user.phone };
  assertAccount({ ...next, phone: next.phone === user.phone ? '' : next.phone }, false, { email: own });
  const oldLogin = user.username || user.email || '', oldEmail = user.email || '';
  // Who has always logged in with their email goes on doing so when it is corrected.
  const username = text(b.username).toLowerCase() || (oldLogin === oldEmail ? next.email : oldLogin);
  const employeeId = 'employeeId' in b ? text(b.employeeId) : user.employeeId || '';
  if (!username && !employeeId) throw new HttpError(400, 'Username is required.');
  // Only what changes is compared with the other accounts.
  const changed = { ...(next.email !== oldEmail ? { email: next.email } : {}), ...(username !== oldLogin ? { username } : {}), ...(employeeId !== (user.employeeId || '') ? { employeeId } : {}), ...(own && next.name !== old ? { name: next.name } : {}) };
  const settled = async (links = []) => settle(await conflictsOf(changed, user._id, links), b.resolve, { req, user: { _id: user._id, name: next.name }, next: { email: next.email, username, employeeId, links }, view, needsEmail: needsOwnPassword, mayMerge: true });
  await settled(); // before the portal is asked

  Object.assign(user, next, { username, employeeId, isSuperAdmin });
  if ('designation' in b) user.designation = b.designation;
  if ('isActive' in b) user.isActive = b.isActive !== false;
  if (!same(access, wasAccess) || isSuperAdmin !== wasMd) { user.access = access; user.department = departmentOf({ isSuperAdmin, access }); }

  let checked = [], signOut = wasMd !== isSuperAdmin || wasOwn !== own || (wasActive && !user.isActive);
  const notes = [], warnings = [], newGrant = access.some((g) => !wasAccess.some((x) => x.module === g.module && x.role === g.role));
  if (own) {
    if (!wasOwn || b.password) {
      if (!b.password) throw new HttpError(400, `Set a Master CRM password for ${user.name}: this role does not use a portal login.`);
      if (self) throw new HttpError(400, 'Change your own password in Settings > Security.');
      assertPassword(b.password);
      user.password = b.password; notes.push('Password set'); signOut = true;
    }
    if (!wasOwn) user.portal = [];
  } else {
    const doors = portalLogin.DOORS.filter((d) => access.some((g) => g.module === d.module && (g.module !== 'sales' || d.id === `sales-${g.role.split(' ')[1].toLowerCase()}`))).map((d) => d.id);
    // Another username is another portal account, which has not been confirmed yet.
    const kept = username !== oldLogin ? [] : user.portal.filter((l) => doors.includes(l.door));
    if (kept.length !== user.portal.length) user.portal = kept;
    if (next.email !== oldEmail) user.portal = user.portal.map(({ door, id, role, at }) => ({ door, id, role, at, loose: true }));
    // What they may open is fixed when they log in, so a department that was added needs a new login.
    if (username !== oldLogin || newGrant) signOut = true;
    if (b.password) {
      const r = await portalLogin.check(text(b.username) || username, String(b.password), access, { lenient: true }), other = otherPerson(r.person, next.email);
      checked = r.links;
      user.portal = [...user.portal.filter((l) => !r.links.some((x) => x.door === l.door)), ...r.links];
      if (r.warning) warnings.push(r.warning.replace(/^Saved\. /, ''));
      if (other) warnings.push(`${other} Check that it is the right one.`);
      if (r.links.length) notes.push('Portal login checked');
    } else if (newGrant || username !== oldLogin || next.email !== oldEmail) warnings.push(...await portalLogin.roleNotes(user, wasAccess, username === oldLogin ? wasLinks : []));
  }
  if (signOut) user.sessionsFrom = new Date();
  let merged = [];
  await oneAtATime(async () => {
    await assertStillMd(req);
    const { steps } = await settled(checked);
    merged = steps.filter((x) => x.merge).map((x) => x.other);
    await assertMdRemains(user, merged.map((x) => x._id));
    // The same person: what their portals have confirmed for the other account counts here too.
    for (const o of merged) if (!own) user.portal = [...user.portal, ...o.portal.filter((l) => !user.portal.some((x) => x.door === l.door) && portalLogin.DOORS.some((d) => d.id === l.door && access.some((g) => g.module === d.module)))];
    if (merged.length) notes.push(`Merged with ${merged.map((x) => x.name).join(', ')}`);
    await savedWithLog(req, user, before, () => saveAll(req, user, steps, () => user.save()).catch((e) => { throw taken(e); }), notes);
  });
  // The password of Master CRM would no longer open anything.
  if (wasOwn && !own) await User.updateOne({ _id: user._id }, { $unset: { password: 1, passwordSetAt: 1 } });
  if (own) await renameEverywhere(old, user.name);
  for (const o of merged) if (own || needsOwnPassword(o)) await renameEverywhere(o.name, user.name);
  res.json({ success: true, user: view(user), ...(warnings.length ? { warning: `Saved. ${warnings.join('\n')}` } : {}) });
}));

// POST /api/users/:id/password  — a new Master CRM password, for accounts that have one
router.post('/:id/password', handle(async (req, res) => {
  const user = await load(req);
  if (!needsOwnPassword(user)) throw new HttpError(400, `${user.name} logs in with their ${portalNames(user)} password, which is changed there.`);
  if (String(user._id) === String(req.user._id)) throw new HttpError(400, 'Change your own password in Settings > Security.');
  assertPassword(req.body && req.body.newPassword);
  user.password = req.body.newPassword;
  user.sessionsFrom = new Date();
  await logged(req, { action: 'Password reset', user }, () => user.save());
  res.json({ success: true });
}));

// POST /api/users/:id/check  — { username?, password? }: resets the login of someone with a portal
// login. They are signed out. With a password the portal is asked now, without one at their next login.
router.post('/:id/check', handle(async (req, res) => {
  const b = req.body || {}, user = await load(req), before = shot(user);
  if (needsOwnPassword(user)) throw new HttpError(400, `${user.name} logs in with a Master CRM password. Reset that instead.`);
  const typed = text(b.username) || user.username || user.email;
  await assertLoginFree({ username: typed }, user._id).catch(() => { throw new HttpError(409, `Username ${typed} is already used by another employee. Use Edit, where you can move it or merge both accounts.`); });
  user.username = typed;
  let warning = '', links = [];
  if (b.password) {
    const r = await portalLogin.check(typed, String(b.password), user.access);
    assertSamePerson(r.person, user.email);
    await assertLinksFree(r.links, user._id);
    ({ links, warning } = r);
  }
  user.portal = links;
  user.sessionsFrom = new Date();
  await savedWithLog(req, user, before, () => user.save().catch((e) => { throw taken(e); }), [b.password ? 'Login reset and checked' : 'Login reset']);
  res.json({ success: true, user: view(user), ...(warning ? { warning } : {}) });
}));

// DELETE /api/users/:id  — removes the account from Master CRM for good. Its details stay in the
// audit log; records the person worked on and their accounts in the original portals stay as they are.
router.delete('/:id', handle(async (req, res) => {
  await oneAtATime(async () => {
    await assertStillMd(req);
    const user = await load(req);
    if (String(user._id) === String(req.user._id)) throw new HttpError(400, 'You cannot delete your own account.');
    if (user.isSuperAdmin && user.isActive) await assertMdRemains({ _id: user._id });
    const changes = Object.entries(shot(user)).filter(([, v]) => v).map(([field, from]) => ({ field, from, to: '' }));
    await logged(req, { action: 'Employee deleted', user, changes }, () => User.deleteOne({ _id: user._id }));
  });
  res.json({ success: true });
}));

module.exports = router;
