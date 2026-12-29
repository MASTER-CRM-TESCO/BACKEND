// When a Managing Director gives an employee an email, username, Employee ID, portal login or name
// that another account already has. Nothing is decided here on its own: the request is answered with
// the other account (409, code CONFLICT), and carries on only when it comes back with what to do.
//   resolve: [{ id, fields, action: 'move', values: { email, username, employeeId } }]
//       the other account gives these fields up and gets `values` instead (or none)
//   resolve: [{ id, fields, action: 'merge' }]
//       both accounts are the same person: the other one is removed
// `fields` are the ones the Managing Director was shown. If there is another one by now, they are asked again.
const User = require('../models/User');
const { HttpError } = require('./crud');
const { logged, shot, diff } = require('./userLog');

const LABEL = { email: 'Email', username: 'Username', employeeId: 'Employee ID', portal: 'Portal login', name: 'Name' };
const LOGINS = ['email', 'username', 'employeeId'];
const text = (v) => String(v == null ? '' : v).trim();
const low = (v) => text(v).toLowerCase();
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const holding = (u, v) => LOGINS.filter((k) => u[k] && low(u[k]) === low(v));

// next: the new values of the fields that change. links: portal accounts that were just confirmed.
// People log in with any of the three, so a value counts as used whichever of them it is there.
async function conflictsOf(next, exceptId, links = []) {
  const found = new Map(), not = exceptId ? { _id: { $ne: exceptId } } : {};
  const add = (u, field, value, theirs) => {
    const c = found.get(String(u._id)) || { user: u, fields: [] };
    c.fields.push({ field, label: LABEL[field], value, theirs }); found.set(String(u._id), c);
  };
  for (const k of LOGINS) {
    const v = text(next[k]);
    if (!v || (k === 'username' && low(v) === low(next.email))) continue;
    for (const u of await User.find({ $or: [{ email: v.toLowerCase() }, { username: v.toLowerCase() }, { employeeId: new RegExp(`^${esc(v)}$`, 'i') }], ...not })) add(u, k, v, holding(u, v));
  }
  for (const l of links) for (const u of await User.find({ portal: { $elemMatch: { door: l.door, id: l.id } }, ...not })) add(u, 'portal', '', ['portal']);
  if (next.name) for (const u of await User.find({ name: new RegExp(`^${esc(text(next.name))}$`, 'i'), ...not })) add(u, 'name', text(next.name), ['name']);
  return [...found.values()];
}

function conflict(list, view) {
  const say = ({ user, fields }) => `${fields.map((f) => (f.value ? `${f.label} ${f.value}` : f.label)).join(' and ')} ${fields.length > 1 ? 'are' : 'is'} already used by ${user.name}.`;
  return Object.assign(new HttpError(409, list.map(say).join(' ')), { code: 'CONFLICT', details: { conflicts: list.map((c) => ({ fields: c.fields, other: view(c.user) })) } });
}
const answerTo = (c, resolve) => (Array.isArray(resolve) ? resolve : []).find((r) => r && String(r.id) === String(c.user._id) && ['move', 'merge'].includes(r.action) && Array.isArray(r.fields) && c.fields.every((f) => r.fields.includes(f.field)));

// Turns the answers into steps, or throws what is still open. user: the account being saved, with
// `next` as its login. needsEmail(u): does u log in with a password of Master CRM?
async function settle(list, resolve, { req, user, next, view, needsEmail, mayMerge }) {
  if (list.some((c) => !answerTo(c, resolve))) throw conflict(list, view);
  const steps = [], given = LOGINS.map((k) => low(next[k])).filter(Boolean), ids = list.map((c) => c.user._id);
  for (const c of list) {
    const o = c.user, r = answerTo(c, resolve), before = shot(o), self = String(o._id) === String(req.user._id);
    if (r.action === 'merge') {
      if (!mayMerge) throw new HttpError(400, `Open ${o.name} with Edit to change the account that exists already.`);
      if (self) throw new HttpError(400, 'This is your own account, which cannot be merged into another one. Edit your own account and merge the other one into it.');
      steps.push({ other: o, merge: true, action: `Merged into ${user.name}`, changes: Object.entries(before).filter(([, v]) => v).map(([field, from]) => ({ field, from, to: '' })) });
      continue;
    }
    const theirs = [...new Set(c.fields.flatMap((f) => f.theirs))], lose = theirs.filter((k) => LOGINS.includes(k)), values = r.values || {}, put = {};
    if (!theirs.some((k) => k !== 'name')) continue; // two people with one name
    for (const k of lose) put[k] = k === 'employeeId' ? text(values[k]) : low(values[k]);
    // Who logs in with their email goes on doing so with the new one.
    if (lose.includes('email') && lose.includes('username') && !put.username) put.username = put.email;
    if (put.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(put.email)) throw new HttpError(400, `Enter a valid email address for ${o.name}.`);
    for (const [k, v] of Object.entries(put)) {
      if (!v) continue;
      const other = given.includes(v.toLowerCase()) ? user.name : (await User.find({ $or: [{ email: v.toLowerCase() }, { username: v.toLowerCase() }, { employeeId: new RegExp(`^${esc(v)}$`, 'i') }], _id: { $nin: [o._id, user._id] } }))[0]?.name;
      if (other) throw new HttpError(400, `${LABEL[k]} ${v} cannot be given to ${o.name}: ${other} uses it. Enter another one.`);
    }
    for (const v of Object.values(put)) if (v && steps.some((s) => s.put && Object.values(s.put).some((x) => low(x) === low(v)))) throw new HttpError(400, `${v} cannot be given to two employees.`);
    for (const [k, v] of Object.entries(put)) o.set(k, v || undefined);
    if (!o.email && needsEmail(o)) throw new HttpError(400, `Enter another email for ${o.name}, who logs in with a Master CRM password.`);
    if (!o.email && !o.username && !o.employeeId) throw new HttpError(400, `Enter another email, username or Employee ID for ${o.name}. Without one they could not log in.`);
    // Another login is another portal account, which has not been confirmed yet.
    if (lose.includes('email') || lose.includes('username')) { o.portal = []; if (!self) o.sessionsFrom = new Date(); }
    else if (theirs.includes('portal')) { o.portal = o.portal.filter((l) => !(next.links || []).some((x) => x.door === l.door && x.id === l.id)); o.sessionsFrom = new Date(); }
    steps.push({ other: o, put, unset: [...lose, ...(theirs.includes('portal') || lose.some((k) => k !== 'employeeId') ? ['portal'] : [])], action: `${[...lose, ...(theirs.includes('portal') ? ['portal'] : [])].map((k) => LABEL[k]).join(', ')} given to ${user.name}`, changes: diff(before, shot(o)) });
  }
  return { steps, ids };
}

// Saves the account and what happens to the others as one: when any part fails, all are put back.
async function saveAll(req, user, steps, save) {
  if (!steps.length) return save();
  const C = User.collection, gone = (keys) => ({ $unset: Object.fromEntries(keys.map((k) => [k, 1])) }), all = [...LOGINS, 'portal'];
  const work = async () => {
    const was = await C.find({ _id: { $in: [user._id, ...steps.map((s) => s.other._id)] } }).toArray();
    try {
      for (const s of steps) await C.updateOne({ _id: s.other._id }, s.merge ? { ...gone(all), $set: { isActive: false } } : gone(s.unset));
      const r = await save();
      for (const s of steps) await (s.merge ? C.deleteOne({ _id: s.other._id }) : s.other.save());
      return r;
    } catch (e) {
      const ids = was.map((d) => d._id);
      if (!ids.some((id) => String(id) === String(user._id))) await C.deleteOne({ _id: user._id });
      await C.updateMany({ _id: { $in: ids } }, gone(all));
      for (const d of was) await C.replaceOne({ _id: d._id }, d, { upsert: true });
      throw e;
    }
  };
  return steps.reduceRight((next, s) => () => logged(req, { action: s.action, user: s.other, changes: s.changes }, next), work)();
}

module.exports = { conflictsOf, settle, saveAll };
