// The employees a Managing Director has added in Settings > User & Role Management, and what that
// means for a login that an original portal has accepted.
//
// Two things have to agree before a department opens: the portal has confirmed the login and says
// which role the account has there, and the Managing Director has given this person that same role
// here. Neither alone is enough. ERM belongs to every employee. Nothing here ever reaches an
// original portal: adding, changing or deactivating someone is a matter of Master CRM only.
const mongoose = require('mongoose');
const User = require('../models/User');
const Setting = require('../models/master/Setting');
const { MODULES } = require('../config/modules');
const { HttpError } = require('./crud');

const stored = () => mongoose.connection.readyState === 1; // tests run without a database
const lower = (v) => String(v || '').trim().toLowerCase();
const nameOf = (m) => ({ erm: 'ERM', hrms: 'HRMS' }[m] || MODULES[m].name);

// ---- May people log in whom no Managing Director has added? ----
let entry = null; // { registeredOnly, at }
async function registeredOnly() {
  if (!stored()) return false;
  if (!entry || Date.now() - entry.at > 30000) entry = { registeredOnly: !!((await Setting.findById('access')) || { value: {} }).value.registeredOnly, at: Date.now() };
  return entry.registeredOnly;
}
async function setRegisteredOnly(on) {
  await Setting.updateOne({ _id: 'access' }, { $set: { value: { registeredOnly: !!on } } }, { upsert: true });
  entry = null;
}

// ---- Whose login is it? ----
// accounts: [{ doors, id, email }] as the portals gave them. The account that was checked for an
// employee counts most, then the email, then the username that was typed.
async function find(accounts, typed) {
  const ids = accounts.filter((a) => a.id).map((a) => ({ portal: { $elemMatch: { door: { $in: a.doors }, id: String(a.id) } } }));
  const emails = [...new Set([...accounts.map((a) => lower(a.email)), typed && typed.includes('@') ? lower(typed) : ''].filter(Boolean))];
  const known = (ids.length && await User.findOne({ $or: ids })) || (emails.length && await User.findOne({ $or: emails.map((email) => ({ email })) }));
  if (known || !typed) return known || null;
  const named = await User.findOne({ $or: [{ username: lower(typed) }, { employeeId: String(typed).trim() }] });
  if (!named || (named.email && emails.length && !emails.includes(named.email))) return null;
  // The same username can belong to somebody else in another portal.
  return !(named.portal || []).length || accounts.some((a) => a.doors.some((d) => d === 'erm' || linkOf(named, d))) ? named : null;
}

const holds = (user, module, role) => module === 'erm' || user.access.some((g) => g.module === module && g.role === role);
const closed = () => new HttpError(403, 'Your access to Master CRM is deactivated. Please contact a Managing Director.');
const otherRole = (user, module, role) => new HttpError(403, `Your account in ${nameOf(module)} has the role ${role}, but Master CRM has you as ${user.access.filter((g) => g.module === module).map((g) => g.role).join(' and ')}. Please ask a Managing Director to correct it.`);

// What an employee may open out of what the portals have confirmed.
// ins: [{ door, module, id, role }]; those without a module (the Sales Portal) go along with Sales.
function admit(user, ins) {
  if (user.isSuperAdmin) throw new HttpError(401, 'Invalid credentials.'); // MDs use their Master CRM login
  if (!user.isActive) throw closed();
  const right = ins.filter((a) => !a.module || holds(user, a.module, a.role)), other = ins.find((a) => a.module && !right.includes(a) && user.access.some((g) => g.module === a.module));
  const isWork = (a) => a.module && a.module !== 'erm';
  if (other && !right.some(isWork)) throw otherRole(user, other.module, other.role);
  if (!right.length) throw new HttpError(403, `Your login is correct, but Master CRM has you in ${user.access.map((g) => nameOf(g.module)).join(' and ')}. Please log in with your account there, or ask a Managing Director to correct your department.`);
  for (const a of right) {
    const link = linkOf(user, a.door);
    if (link && !link.loose && link.id !== String(a.id)) throw new HttpError(403, `Your login in ${nameOf(a.module)} belongs to another account than the one that was checked for you. Please ask a Managing Director to reset your login.`);
  }
  return right;
}
const linkOf = (user, door) => (user.portal || []).find((l) => l.door === door);

// The first login after a Managing Director added someone without a check, and every later one.
async function loggedIn(user, ins) {
  const fresh = ins.filter((a) => a.module && (a.module !== 'erm' || !user.access.some((g) => g.module !== 'erm')) && (linkOf(user, a.door) || { loose: true }).loose);
  if (fresh.length) user.portal = [...(user.portal || []).filter((l) => !fresh.some((a) => a.door === l.door)), ...fresh.map((a) => ({ door: a.door, id: String(a.id), role: a.role, at: new Date() }))];
  user.lastLoginAt = new Date();
  await user.save({ validateBeforeSave: false }).catch((e) => { if (e.code !== 11000) throw e; });
}

// A sign-in on the login page of one module. It may not bring back someone whose access was
// closed, nor a role that they were not given.
async function assertMayUse(module, { id, email, role }, doors = [module]) {
  const user = await find([{ doors, id, email }]);
  if (!user || user.isSuperAdmin) return;
  if (!user.isActive) throw closed();
  if (role && user.access.some((g) => g.module === module) && !holds(user, module, role)) throw otherRole(user, module, role);
}

const ended = (user, at) => !!user.sessionsFrom && (at || 0) < user.sessionsFrom.getTime();

module.exports = { find, admit, holds, linkOf, loggedIn, assertMayUse, registeredOnly, setRegisteredOnly, ended, nameOf };
