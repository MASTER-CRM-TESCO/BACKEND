// One login for everyone: the email and password a person already has in their Tesco portal.
//
// The original portals check the password; Master CRM never stores it. The account that a portal
// answers with decides the role, and with it the module that opens. A sign-in gives access to
// nothing but the portals that accepted this very password, whatever else is known about the email.
// Nobody becomes a Managing Director here: those accounts exist in Master CRM only (models/User).
// For people whom a Managing Director has added, the role given there has to be the same one
// (lib/employees.js).
//
// What each portal answered goes to the browser as after a sign-in on that portal's own login page,
// so the person is not asked a second time.
const crypto = require('crypto');
const { portals, linked, identify, forget } = require('../portals/core');
const erm = require('./ermApi');
const hrms = require('./hrmsApi');
const { HttpError } = require('./crud');
const { MODULES, MD_ROLE, moduleOfRole } = require('../config/modules');
const employees = require('./employees');
const PortalPerson = require('../models/master/PortalPerson');
const User = require('../models/User');

const lower = (v) => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
const same = (a, b) => !!lower(a) && lower(a) === lower(b);

// ---- The accounts of the portals, in one form: { id, name, email, employeeId, role } ----
const LEFT = /^(inactive|terminated)$/i;
const personOf = {
  // The ERM lets former employees sign in too; Master CRM does not.
  async erm(token) {
    const p = await erm.call(token, '/profile');
    if (p.isActive === false || LEFT.test(p.status || '')) throw new HttpError(403, 'This employee account is not active. Contact HR.');
    return { id: String(p._id || p.employeeId), name: [p.firstName, p.lastName].filter(Boolean).join(' ').trim() || p.name || p.email, email: p.email || '', employeeId: p.employeeId || '', title: typeof p.designation === 'string' ? p.designation : '', role: 'ERM' };
  },
  async hrms(token) {
    const u = await hrms.account(token);
    return { id: u.email, name: u.name, email: u.email, employeeId: '', role: 'HR Admin' };
  },
};
const connectedTo = (id) => (id === 'erm' ? erm.configured() : id === 'hrms' ? hrms.configured() : linked(id));
const account = (id, token) => (personOf[id] ? personOf[id](token) : identify(id, token));

// ---- The doors: every login page of the originals, highest role of a portal first ----
// `limited` portals take 20 sign-ins in 15 minutes from the whole of Master CRM.
const count = (door, login, known) => asked.push({ door, login, known, at: Date.now() });
const portalDoor = (id, module, role, more) => ({ id: more?.id || id, portal: id, module, limited: false, async open(userId, password, as) { // as: the role this login had last time
  const p = portals[id], roles = role ? [role] : more?.roles ? [as, ...more.roles].filter((r, i, all) => r && all.indexOf(r) === i) : [undefined];
  for (const r0 of roles) {
    const { token, r } = await p.login({ userId, password, role: r0 });
    if (token) return { token };
    // Right password, other role: the portal says which one to choose. It says so to nobody else.
    if (r.status === 403 && r0 !== roles[roles.length - 1] && /select/i.test((r.json || {}).error || '')) { count(id, userId.toLowerCase(), true); continue; }
    return { status: r.status, message: (r.json || {}).message || (r.json || {}).error };
  }
  return { status: 401 };
}, ...more });
const refusal = async (fn) => { try { return await fn(); } catch (e) { if (e.status) return { status: e.status, message: e.message }; throw e; } };
const DOORS = [
  { id: 'hrms', portal: 'hrms', module: 'hrms', open: (u, p) => refusal(async () => {
    if (!u.includes('@')) return { status: 401 };
    // The HRMS answers 403 to every address but its own few: not a login, rather than a blocked one.
    try { return { token: (await hrms.login(u, p)).token }; } catch (e) { if (e.status === 403) return { status: 401 }; throw e; }
  }) },
  ...['Sales Head', 'Sales Manager', 'Sales Coordinator'].map((role) => portalDoor('sales', 'sales', role, { id: `sales-${role.split(' ')[1].toLowerCase()}` })),
  portalDoor('design', 'design'),
  portalDoor('procurement', 'procurement'),
  portalDoor('execution', 'execution', null, { limited: true, roles: ['Execution Team', 'Execution Head'] }),
  { id: 'erm', portal: 'erm', module: 'erm', open: (u, p) => refusal(async () => ({ token: (await erm.login(u, p)).token })) },
  // Not a module: where Sales sends its orders. Asked only for people of Sales.
  portalDoor('handover', null, null, { limited: true, roles: ['Sales Team', 'Sales Head'] }),
];
const doorOf = Object.fromEntries(DOORS.map((d) => [d.id, d]));
const departments = (module) => module && module !== 'erm';

// ---- The sign-ins that the limited portals have left ----
// People known there are always let through to the portal. Logins it has not taken before share a
// part of the 20, so mistyped or invented ones cannot keep the others out.
const WINDOW = 15 * 60000, STRANGERS = 12, TRIES = { known: 7, stranger: 5 };
let asked = []; // { door, login, known, at }
function mayAsk(door, login, known, most = STRANGERS) {
  if (!door.limited) return true;
  asked = asked.filter((a) => a.at > Date.now() - WINDOW);
  const here = asked.filter((a) => a.door === door.id);
  if (here.filter((a) => a.login === login).length >= TRIES[known ? 'known' : 'stranger']) return false;
  if (!known && here.filter((a) => !a.known).length >= most) return false;
  count(door.id, login, known);
  return true;
}

// ---- Asking ----
// state: in (with token and person), no (not this login), blocked, busy (too many sign-ins), down.
async function ask(door, login, password, link) {
  const got = (state, x) => ({ door, state, ...x });
  try {
    const r = await door.open(login, password, link && link.role);
    if (!r.token) {
      if (r.status === 403) return got('blocked', { message: r.message });
      if (r.status === 429) return got('busy');
      return got(r.status >= 500 ? 'down' : 'no');
    }
    // The portal has to confirm its own token, and says whose it is.
    const person = await account(door.portal, r.token);
    // The session is tied to this id, so an answer without one opens nothing.
    if (!person.id || person.id === 'undefined') throw new Error(`${door.id}: the account has no id`);
    return got('in', { token: r.token, person });
  } catch (e) {
    if (!e.status) console.error('[login]', door.id, e.message);
    return got(e.status === 403 && !e.code ? 'blocked' : 'down', { message: e.message });
  }
}
// Waits for all answers, or a few seconds more once a department has let the person in: a server
// that is still starting up must not hold up someone who does not need it.
const PATIENCE = 5000, LONGEST = 40000;
function gather(jobs, longest = LONGEST) { // jobs: [door, promise of its answer]
  return new Promise((resolve) => {
    const done = [];
    const end = () => { clearTimeout(timer); resolve(jobs.map(([door]) => done.find((a) => a.door === door) || { door, state: 'down' })); };
    let timer = setTimeout(end, longest), hurried = false;
    if (!jobs.length) end();
    for (const [, answer] of jobs) answer.then((a) => {
      done.push(a);
      if (done.length === jobs.length) end();
      else if (!hurried && a.state === 'in' && departments(a.door.module)) { hurried = true; clearTimeout(timer); timer = setTimeout(end, PATIENCE); }
    });
  });
}

const MONTH = 30 * 86400000;
const fresh = (at, age) => !!at && Date.now() - new Date(at).getTime() < age;
const nameOf = (door) => ({ erm: 'ERM', hrms: 'HRMS' }[door.portal] || portals[door.portal].name);
const names = (answers) => [...new Set(answers.map((a) => nameOf(a.door)))].join(' and ');

// Signs a person in. Returns { person, via, grants, sessions, unchecked, other } or throws the reason why not.
// `added`: the account that a Managing Director made for this login, if any.
// `role`: the one chosen on the login page, if any. It has to be one that the portals confirm.
async function signIn(typed, password, added, role) {
  const wanted = role ? moduleOfRole(role) : undefined;
  const login = String(typed).trim(), key = login.toLowerCase();
  // The email of an employee who was added is asked about in their own departments only.
  const theirs = (d) => !!added && added.access.some((g) => g.module === d.module), only = added && key.includes('@');
  const open = DOORS.filter((d) => d.module && connectedTo(d.portal) && (!only || theirs(d) || d.module === 'erm'));
  if (!open.length) return null;
  const before = await PortalPerson.findOne({ logins: key }).sort({ lastLoginAt: -1 }), links = before?.links || {}, absent = before?.absent || {};
  const answers = [];
  const run = async (doors, most) => {
    const now = doors.map((d) => [d, mayAsk(d, key, !!links[d.id] || theirs(d), most) ? ask(d, login, password, d.module === wanted ? { role } : links[d.id]) : Promise.resolve({ door: d, state: 'busy' })]);
    answers.push(...await gather(now));
  };
  const into = (test) => answers.some((a) => a.state === 'in' && test(a.door.module)), left = () => open.filter((d) => !answers.some((a) => a.door === d));

  await run(open.filter((d) => links[d.id] || theirs(d) || d.module === wanted || (!d.limited && !fresh(absent[d.id], MONTH))));
  if (!into(() => true)) await run(left().filter((d) => !d.limited));
  // The portals with a limit come last, when nobody else knew the login, or while there is room.
  if (!into(departments)) await run(left().filter((d) => d.limited && !(into(() => true) && fresh(absent[d.id], MONTH))));
  else await run(left().filter((d) => d.limited && !fresh(absent[d.id], MONTH)), 4);

  let ins = DOORS.map((d) => answers.find((a) => a.door === d && a.state === 'in')).filter(Boolean);
  // All other portals match a login exactly. The ERM also takes one that only resembles the account's,
  // so it has to be the very same email or ID, or the person that another portal has just confirmed.
  const email = key.includes('@'), known = ins.filter((a) => a.door.id !== 'erm').sort((a, b) => theirs(b.door) - theirs(a.door));
  const alike = (a, b) => same(a.email, b.email) || same(a.name, b.name);
  const loose = ins.find((a) => a.door.id === 'erm' && !(email ? same(a.person.email, key) : same(a.person.employeeId, key)) && !(known[0] && alike(a.person, known[0].person)));
  // An Employee ID or username may belong to somebody else in another portal; an email does not.
  if (!email && known.length) ins = ins.filter((a) => alike(a.person, known[0].person) || a === known[0]);
  ins = ins.filter((a) => a !== loose);

  if (!ins.length) {
    if (loose) throw new HttpError(401, 'Please sign in with the exact email or Employee ID of your ERM profile.');
    const of = (s) => answers.filter((a) => a.state === s), blocked = of('blocked')[0], down = of('down'), busy = of('busy');
    if (blocked) throw new HttpError(403, blocked.message || `This account is not active in ${nameOf(blocked.door)}.`);
    // Say "wrong password" only when every portal that could know this login has said so.
    const waiting = (list) => list.filter((a) => links[a.door.id] || !Object.keys(links).length);
    if (waiting(busy).length) throw new HttpError(429, `Your login could not be checked: ${names(waiting(busy))} has had too many sign-ins. Please try again in 15 minutes.`);
    if (waiting(down).length) throw new HttpError(503, `Your login could not be checked: ${names(waiting(down))} did not answer. It may be starting up. Please try again in a minute.`);
    throw new HttpError(401, 'Invalid email or password. Use the login of your own Tesco portal.');
  }

  // What the Managing Director has given this person limits what the portals have confirmed.
  const as = (a) => ({ door: a.door.id, module: a.door.module, id: a.person.id, role: a.person.role });
  const user = await employees.find(ins.map((a) => ({ doors: [a.door.id], id: a.person.id, email: a.person.email })), login);
  if (!user && await employees.registeredOnly()) throw new HttpError(403, 'Your login is correct, but you have not been added to Master CRM yet. Please ask a Managing Director to add you.');
  if (user) { const right = employees.admit(user, ins.map(as)).map((a) => a.door); ins = ins.filter((a) => right.includes(a.door.id)); }

  // One login has to open the person's own department. The ERM often knows the same email with another
  // password, and that alone would lead to a module that asks for a login again. So this is said here.
  const theirDepartments = user ? user.access.map((g) => g.module) : Object.entries(links).filter(([id, l]) => doorOf[id] && fresh(l.at, 2 * MONTH)).map(([id]) => doorOf[id].module);
  const missing = [...new Set(theirDepartments)].filter((m) => departments(m) && connectedTo(m) && !ins.some((a) => a.door.module === m)).map((m) => {
    const of = answers.filter((a) => a.door.module === m), at = ['blocked', 'down', 'busy'].map((s) => of.find((a) => a.state === s)).find(Boolean);
    return { name: nameOf(DOORS.find((d) => d.module === m)), state: at ? at.state : 'no', message: at && at.message };
  });
  const list = (...states) => missing.filter((m) => states.includes(m.state)).map((m) => m.name);
  if (role) assertRole(role, wanted, ins, answers);
  // Someone who chose ERM wants just that.
  if (missing.length && wanted !== 'erm' && !ins.some((a) => departments(a.door.module))) {
    const down = list('down'), busy = list('busy'), no = list('no'), blocked = missing.find((m) => m.state === 'blocked');
    if (down.length) throw new HttpError(503, `${down.join(' and ')} did not answer, so your department could not be opened. It may be starting up. Please try again in a minute.`);
    if (busy.length) throw new HttpError(429, `${busy.join(' and ')} has had too many sign-ins, so your department could not be opened. Please try again in 15 minutes.`);
    if (user && blocked) throw new HttpError(403, blocked.message || `Your account is not active in ${blocked.name}.`);
    if (user && no.length) throw new HttpError(401, `This is your ERM password. To open your department, log in with your ${no.join(' or ')} password.`);
  }
  // Departments that today's login does not open. They are not in the menu, and the person is told.
  const other = list('no'), later = list('down', 'busy');

  // Sales hands its orders over through the Sales Portal, which has logins of its own.
  const sales = ins.find((a) => a.door.module === 'sales'), hand = doorOf.handover;
  let handover;
  if (sales && connectedTo('handover') && (links.handover || !fresh(absent.handover, MONTH)) && mayAsk(hand, key, !!links.handover, 6)) {
    [handover] = await gather([[hand, ask(hand, login, password, links.handover || { role: sales.person.role === 'Sales Head' ? 'Sales Head' : 'Sales Team' })]], PATIENCE);
    answers.push(handover);
    if (handover.state === 'in') ins.push(handover);
  }

  const main = ins[0], { person } = main, via = main.door.portal, sessions = await sessionsFor(ins);
  if (!sessions[via]) throw new HttpError(503, `${nameOf(main.door)} did not answer, so it could not be opened. Please try again in a minute.`);
  const saved = await remember(key, person, main, ins, answers);
  if (user) await employees.loggedIn(user, ins.map(as));
  const held = ins.filter((a) => a.door.module), has = (m) => held.some((a) => a.door.module === m);
  return {
    person: saved,
    via: { portal: via, ids: held.filter((a) => a.door.portal === via).map((a) => a.person.id) },
    user: user ? String(user._id) : undefined,
    account: { name: person.name, email: person.email || (email ? key : '') || (user && user.email) || '', employeeId: person.employeeId || (user && user.employeeId) || '', title: person.title || '' },
    grants: held.map((a) => ({ module: a.door.module, role: a.person.role })),
    other,
    sessions,
    unchecked: [...new Set([...later, ...(has('erm') && held.length === 1 ? answers.filter((a) => ['busy', 'down'].includes(a.state)).map((a) => nameOf(a.door)) : [])])],
  };
}

// The role chosen on the login page gives no rights: it has to be one that this login has.
function assertRole(role, wanted, ins, answers) {
  const held = [...new Set(ins.filter((a) => a.door.module).map((a) => a.person.role))].join(' or ');
  if (role === MD_ROLE) throw new HttpError(403, `This login is not one of a Managing Director. Choose ${held}.`);
  if (wanted && ins.some((a) => a.door.module === wanted && a.person.role === role)) return;
  const of = answers.filter((a) => a.door.module === wanted), at = (s) => of.find((a) => a.state === s), name = of.length && nameOf(of[0].door);
  if (!ins.some((a) => a.door.module === wanted)) {
    if (at('down')) throw new HttpError(503, `${name} did not answer, so you could not be logged in as ${role}. It may be starting up. Please try again in a minute.`);
    if (at('busy')) throw new HttpError(429, `${name} has had too many sign-ins, so you could not be logged in as ${role}. Please try again in 15 minutes.`);
    if (of.length) throw new HttpError(403, `This password does not open ${name}. Use your ${name} password for the ${role} role, or choose ${held}.`);
  }
  throw new HttpError(403, `This login does not have the ${String(role).slice(0, 40)} role. Choose ${held}.`);
}

// What the browser keeps of each portal, as its own login page would have given it.
async function sessionsFor(ins) {
  const out = {};
  for (const a of ins) {
    const id = a.door.portal, { person: p, token } = a;
    let one = { token, user: { id: p.id, name: p.name, email: p.email || '', employeeId: p.employeeId || '', role: p.role } };
    if (id === 'erm') one = await erm.session((path, o) => erm.call(token, path, o)).then((s) => ({ token, ...s })).catch(() => null);
    if (!one) continue;
    // Someone with several roles in Sales works in one at a time and can change between them.
    if (out[id]) (out[id].also ||= []).push(one); else out[id] = one;
  }
  return out;
}

async function remember(login, person, main, ins, answers) {
  const at = new Date(), key = login.includes('@') ? login : lower(person.email) || `${main.door.portal}:${person.id}`;
  const set = { name: person.name, email: lower(person.email), lastLoginAt: at }, unset = {};
  for (const a of ins) { set[`links.${a.door.id}`] = { role: a.person.role, at, id: String(a.person.id) }; unset[`absent.${a.door.id}`] = 1; }
  // This password is right somewhere, so a plain "no" means: no such login, or another password.
  for (const a of answers) if (a.state === 'no') { set[`absent.${a.door.id}`] = at; }
  const save = () => PortalPerson.findOneAndUpdate({ key }, { $set: set, $unset: unset, $addToSet: { logins: login }, $setOnInsert: { preferences: {} } }, { new: true, upsert: true });
  try { return await save(); } catch (e) { if (e.code !== 11000) throw e; return save(); }
}

// ---- The signed-in person on every later request ----
// The session belongs to the sign-in at the person's own portal. That portal is asked again once a
// minute, so a deactivated account loses Master CRM as well, and a changed role applies.
const seen = new Map(), AGE = 60000; // for the ERM: the others keep their own answers
async function accountNow(id, token) {
  if (id !== 'erm') return account(id, token);
  const k = crypto.createHash('sha256').update(token).digest('hex'), had = seen.get(k);
  if (had && Date.now() - had.at < AGE) return had.person;
  seen.delete(k);
  const person = await account(id, token);
  if (seen.size > 2000) seen.clear();
  seen.set(k, { at: Date.now(), person });
  return person;
}

const ended = () => new HttpError(401, 'Session expired or invalid. Please login again.');
async function userOf(s, req) {
  const { portal, ids } = s.via, token = String(req.get(`x-${portal}-token`) || '').trim();
  if (!token || !connectedTo(portal)) throw ended();
  const [saved, now] = await Promise.all([PortalPerson.findById(s.id), accountNow(portal, token).catch((e) => {
    if (e.status >= 500) return null; // not answering: the session goes on, and the module says so itself
    if (e.status) throw ended();
    throw e;
  })]);
  if (!saved || (now && !ids.includes(now.id))) throw ended();
  let grants = s.grants.filter((g) => connectedTo(g.module)).map((g) => (now && g.module === portal && ids.length === 1 ? { module: g.module, role: now.role } : g));
  if (s.more && s.more.length) throw ended(); // a login of before, which would ask for another one
  // Added, changed or deactivated in Master CRM meanwhile: that applies at once.
  const user = s.user ? await User.findById(s.user) : await employees.find([{ doors: DOORS.filter((d) => d.portal === portal).map((d) => d.id), id: ids[0], email: s.account.email }]);
  if (s.user && !user) throw ended();
  if (!user && await employees.registeredOnly()) throw ended();
  if (user) {
    if (user.isSuperAdmin || !user.isActive || employees.ended(user, s.at)) throw ended();
    const had = grants.some((g) => departments(g.module));
    grants = grants.filter((g) => employees.holds(user, g.module, g.role));
    if (!grants.length || (had && !grants.some((g) => departments(g.module)))) throw ended();
  }
  return new PortalUser(saved, { ...s, grants });
}

// Has the same methods as an account of Master CRM (models/User), and never more than its grants.
class PortalUser {
  constructor(saved, { account: a, grants, via }) {
    Object.assign(this, { _id: saved._id, ...a, access: grants, via: via.portal, isSuperAdmin: false, isActive: true, preferences: saved.preferences || {}, lastLoginAt: saved.lastLoginAt, saved });
  }

  canAccess(moduleId, role) {
    if (moduleId === 'erm' && !role) return true;
    return this.access.some((g) => g.module === moduleId && (!role || g.role === role));
  }

  allowedModules() { return [...new Set(this.access.map((g) => g.module).concat('erm'))]; }

  rolesIn(moduleId) { return this.access.filter((g) => g.module === moduleId).map((g) => g.role); }

  homeModule(role) {
    if (role) return moduleOfRole(role);
    const mine = [...new Set(this.access.map((g) => g.module))].filter(departments);
    return mine.length > 1 ? null : mine[0] || 'erm';
  }

  // Only their own settings are kept in Master CRM.
  async save() { await PortalPerson.updateOne({ _id: this._id }, { $set: { preferences: this.preferences } }); return this; }

  toSafeJSON() {
    const { via } = this;
    return {
      id: this._id, name: this.name, email: this.email, employeeId: this.employeeId, designation: this.title || this.access[0].role, isSuperAdmin: false,
      access: this.access, modules: this.allowedModules(), connected: require('../portals').connected(), home: this.homeModule(),
      via, viaName: nameOf({ portal: via }), isActive: true, preferences: this.preferences, lastLoginAt: this.lastLoginAt,
    };
  }
}

// After a logout the portal's token is not taken from memory any more.
function leave(user, req) {
  const token = String(req.get(`x-${user.via}-token`) || '').trim();
  if (!token) return;
  if (user.via === 'hrms') hrms.forget(token); else if (user.via === 'erm') seen.clear(); else forget(user.via, token);
}

// ---- When a Managing Director adds someone or resets their login ----
// Asks the portals of `access` whether this login is right and has the role that is being given.
// Returns { links, person, warning }, or throws what is wrong. The password goes no further.
async function check(typed, password, access, { lenient } = {}) {
  const login = String(typed).trim(), key = login.toLowerCase(), work = access.filter((g) => departments(g.module));
  const roles = (work.length ? work : access).filter((g) => connectedTo(g.module));
  const doorFor = (g) => DOORS.find((d) => d.module === g.module && (g.module !== 'sales' || d.id === `sales-${g.role.split(' ')[1].toLowerCase()}`));
  const one = (door, role) => [door, mayAsk(door, key, true) ? ask(door, login, password, { role }) : Promise.resolve({ door, state: 'busy' })];
  const answers = await gather(roles.map((g) => one(doorFor(g), g.role)));
  const links = [], open = [], notes = [];
  // Why this login cannot be saved like this, or, when it is saved anyway, what that means.
  const stop = (status, why, note) => { if (!lenient) throw new HttpError(status, why); notes.push(note || why); };
  let person = null;
  for (const [i, g] of roles.entries()) {
    const a = answers[i], name = nameOf(a.door);
    if (a.state === 'in') {
      const p = a.person;
      if (p.role !== g.role) stop(400, `This login is correct, but its role in ${name} is ${p.role}, not ${g.role}. Choose ${p.role} here, or have the role changed in ${name} first.`, otherRole(name, p.role, g.role));
      if (a.door.id === 'erm' && !(key.includes('@') ? same(p.email, key) : same(p.employeeId, key))) { stop(400, `Enter the exact email or Employee ID of this person's ERM profile as the username.`, 'The ERM did not confirm this login: the username is not the exact email or Employee ID of their ERM profile.'); continue; }
      links.push({ door: a.door.id, id: String(p.id), role: p.role, at: new Date() });
      person ||= { ...p, portalName: name };
      continue;
    }
    if (a.state === 'blocked') { stop(400, a.message ? `${name}: ${a.message}` : `This account is not active in ${name}.`, `This account is not active in ${name}, so it does not open until it is activated there.`); continue; }
    if (a.state === 'no' && g.module === 'sales') {
      // The three Sales portals only know their own people, so the others can tell which role it is.
      const others = await gather(DOORS.filter((d) => d.module === 'sales' && d !== a.door).map((d) => one(d))), at = others.find((x) => x.state === 'in');
      if (at && !roles.some((r) => r.role === at.person.role)) { stop(400, `This login is correct, but its role in ${name} is ${at.person.role}, not ${g.role}. Choose ${at.person.role} here, or have the role changed in ${name} first.`, otherRole(name, at.person.role, g.role)); continue; }
    }
    if (i > 0) { open.push(name); continue; }
    const later = `could not be checked now. It is checked when the employee next logs in.`;
    if (a.state === 'busy') { stop(429, `${name} has had too many sign-ins, so this login could not be checked. Nothing was saved. Please try again in 15 minutes.`, `${name} has had too many sign-ins, so the login ${later}`); continue; }
    if (a.state === 'down') { stop(503, `${name} did not answer, so this login could not be checked. Nothing was saved. It may be starting up. Please try again in a minute.`, `${name} did not answer, so the login ${later}`); continue; }
    stop(400, `${name} did not accept this username and password. Enter the login this person uses in ${name}. Nothing was saved.`, `${name} did not accept this username and password, so the login is not confirmed. The employee can log in only with the username and password they have in ${name}.`);
  }
  if (open.length) notes.push(`${[...new Set(open)].join(' and ')} did not confirm this login yet, so it opens only when the employee logs in with the password they have there.`);
  return { links, person, warning: notes.length ? `Saved. ${notes.join('\n')}` : '' };
}
const otherRole = (name, there, here, has = 'has') => `In ${name} this person ${has} the role ${there}, and now ${here} in Master CRM. Both have to be the same: until the role is changed in ${name} too, or back here, Master CRM does not open ${name} for them.`;

// What the portals said at this person's earlier logins, against the roles they have here now.
// before: the grants and links from before the change.
async function roleNotes(user, before, links) {
  const { email, username, portal } = user, who = [...(email ? [{ email }] : []), ...(username ? [{ logins: username }] : []), ...portal.map((l) => ({ [`links.${l.door}.id`]: l.id }))];
  const linked = (p) => portal.some((l) => (p.links[l.door] || {}).id === l.id), people = who.length ? (await PortalPerson.find({ $or: who })).filter((p) => linked(p) || !email || !p.email || p.email === email) : [];
  const out = [], waiting = [];
  for (const g of user.access.filter((x) => departments(x.module) && connectedTo(x.module))) {
    const name = nameOf(DOORS.find((d) => d.module === g.module)), there = [...new Set([...links.map((l) => [l.door, l]), ...people.flatMap((p) => Object.entries(p.links))].filter(([id, l]) => l && l.role && doorOf[id] && doorOf[id].module === g.module).map(([, l]) => l.role))];
    if (there.length && !there.includes(g.role)) out.push(otherRole(name, there.join(' and '), g.role, 'had'));
    else if (!there.length && !before.some((b) => b.module === g.module && b.role === g.role)) waiting.push(`${name} opens at their next login, if their account there has the role ${g.role}.`);
  }
  return [...out, ...waiting];
}

// A Master CRM password of someone who is not a Managing Director is needed only while one of
// their modules works on records of its own. Where all are connected, the portal's login counts.
const modulesOf = (user) => (user.access.length ? user.access.map((g) => g.module) : ['erm']);
const needsOwnPassword = (user) => user.isSuperAdmin || modulesOf(user).some((m) => !connectedTo(m));
const portalNames = (user) => [...new Set(modulesOf(user))].map((m) => (m === 'erm' || m === 'hrms' ? MODULES[m].id.toUpperCase() : portals[m].name)).join(' or ');

module.exports = { roleNotes, check, DOORS, signIn, userOf, PortalUser, leave, needsOwnPassword, portalNames, connectedTo, reset: () => { asked = []; seen.clear(); } };
