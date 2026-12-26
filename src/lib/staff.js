// The people behind HRMS and ERM: who is signed in, who manages whom, and the login account
// that belongs to an employee.
const Employee = require('../models/hrms/Employee');
const Attendance = require('../models/erm/Attendance');
const Leave = require('../models/erm/Leave');
const LocationPing = require('../models/erm/LocationPing');
const User = require('../models/User');
const { HttpError } = require('./crud');
const { holds } = require('./access');
const { notify } = require('./notify');
const { assertNameFree, assertPassword, renameEverywhere } = require('./accounts');
const A = require('./attendance');
const { ymd } = require('./dates');

const HR = ['HR Admin', 'HR Manager'];
const nameOf = (e) => `${e.firstName || ''} ${e.lastName || ''}`.trim();
const isWorking = (e) => !['Terminated', 'Inactive'].includes(e.status);
// "Suresh Kumar - Sales Head" and "suresh kumar" are the same manager.
const key = (n) => String(n || '').split(' - ')[0].trim().toLowerCase();
const idOf = (v) => String(v || '').trim().toUpperCase();

// The employee behind a login.
async function me(user) {
  const emp = (user.employeeId && await Employee.findOne({ employeeId: idOf(user.employeeId) })) || await Employee.findOne({ email: user.email });
  const employeeId = emp ? emp.employeeId : idOf(user.employeeId);
  if (!employeeId) throw new HttpError(400, 'Your account has no employee ID yet. Ask HR to add you as an employee.');
  return { employeeId, name: emp ? nameOf(emp) : user.name, emp };
}

// Everyone below a manager, at any level, with their level.
function downline(all, managerName) {
  const out = [], seen = new Set([key(managerName)]);
  let names = [key(managerName)];
  for (let level = 1; names.length; level++) {
    const next = all.filter((e) => names.includes(key(e.assignedTo)) && !seen.has(key(nameOf(e))));
    next.forEach((e) => { seen.add(key(nameOf(e))); out.push({ emp: e, level }); });
    names = next.map((e) => key(nameOf(e)));
  }
  return out;
}

// The people a manager may see and decide for. MDs see the whole company.
async function team(user) {
  const all = (await Employee.find({})).filter(isWorking);
  if (user.isSuperAdmin) return all.map((emp) => ({ emp, level: 1 }));
  const self = await me(user);
  const t = downline(all, self.name);
  if (!t.length && !holds(user, 'erm', 'Manager')) throw new HttpError(403, 'Manager access only.');
  return t;
}
const manages = async (user, employeeId) => (await team(user)).some((t) => t.emp.employeeId === idOf(employeeId));

async function managerOf(emp) {
  if (!emp || !emp.assignedTo) return null;
  const m = (await Employee.find({})).find((e) => key(nameOf(e)) === key(emp.assignedTo));
  return { name: emp.assignedTo.split(' - ')[0].trim(), employeeId: m ? m.employeeId : '' };
}
// Tell the employee's manager; with no manager set, HR hears about it instead.
async function notifyManager(emp, n) {
  const m = await managerOf(emp);
  if (m) return notify('erm', { ...n, ...(m.employeeId ? { employeeId: m.employeeId } : { userName: m.name }), link: n.type === 'info' ? '/erm/manager-access' : '/erm/manager-access?tab=approvals' });
  return notify('hrms', { ...n, roles: HR, link: n.hrLink || '/hrms/approvals' });
}
const notifyHR = (n) => notify('hrms', { ...n, roles: HR });
const notifyEmployee = (employeeId, n) => notify('erm', { ...n, employeeId: idOf(employeeId) });

// Attendance as it counts, for a range and optionally some people.
async function attendanceFor(from, to, ids) {
  const who = ids ? { employeeId: { $in: ids } } : {};
  const [rows, leaves] = await Promise.all([
    Attendance.find({ ...who, date: { $gte: from, $lte: to } }),
    Leave.find({ ...who, status: 'approved', $or: [{ requestType: 'permission', date: { $gte: from, $lte: to } }, { requestType: 'leave', startDate: { $lte: to }, endDate: { $gte: from } }] }),
  ]);
  return { rows: A.overlay(rows, leaves, { from, to }), leaves };
}
async function summaries(ids, m) {
  const { rows, leaves } = await attendanceFor(m.from, m.to, ids);
  const of = (list, id) => list.filter((r) => r.employeeId === id);
  return Object.fromEntries(ids.map((id) => [id, A.summarise(of(rows, id), of(leaves, id), m)]));
}

// Where checked-in people are now. Without a position in the last 25 minutes they are idle.
async function liveLocations(emps) {
  const today = await Attendance.find({ date: ymd(), employeeId: { $in: emps.map((e) => e.employeeId) } });
  return emps.map((e) => {
    const r = today.find((x) => x.employeeId === e.employeeId), at = e.lastLocation && e.lastLocation.lat ? e.lastLocation : null;
    const on = !!(r && r.checkIn && !r.checkOut), here = on && at && ymd(new Date(at.at)) === ymd() ? at : null;
    const fresh = here && Date.now() - new Date(here.at) < 25 * 60000;
    return {
      employeeId: e.employeeId, name: nameOf(e), role: e.designationTitle, department: e.departmentName, phone: e.phone,
      state: !on ? 'offline' : fresh ? 'active' : 'idle', place: !on ? (r && r.checkOut ? 'Checked out' : 'Not checked in') : !here ? 'Location off' : A.inOffice(here) ? 'Office' : 'Travelling',
      lat: here ? here.lat : null, lng: here ? here.lng : null, at: here ? here.at : null, checkIn: r ? r.checkIn : null, checkOut: r ? r.checkOut : null,
    };
  });
}
async function pingsOf(employeeId, date) {
  return [...await LocationPing.find({ employeeId, date }).sort({ at: 1 })].sort((a, b) => new Date(a.at) - new Date(b.at));
}

// --- login accounts -------------------------------------------------------------------
const loginOf = (emp) => (emp.employeeId ? User.findOne({ employeeId: emp.employeeId }) : null);
const onlyErm = (u) => !u.isSuperAdmin && u.access.every((g) => g.module === 'erm');
const isManagerRole = (role) => ['manager', 'hr', 'admin'].includes(role);
function setErmRoles(user, manager) {
  if (user.isSuperAdmin) return;
  user.access = [...user.access.filter((g) => g.module !== 'erm'), { module: 'erm', role: 'Employee' }, ...(manager ? [{ module: 'erm', role: 'Manager' }] : [])];
}
const taken = (e) => (e.code === 11000 ? new HttpError(409, 'A login with this email or employee ID already exists for someone else.') : e);

// Someone who already signs in to Master CRM keeps that login and password; HR's new record
// is linked to it only when both the ID and the email are theirs.
async function findLogin(b) {
  const id = idOf(b.employeeId), email = String(b.email || '').trim().toLowerCase();
  const [byId, byEmail] = [id ? await User.findOne({ employeeId: id }) : null, await User.findOne({ email })];
  if (!byId && !byEmail) return null;
  if (byId && byEmail && String(byId._id) === String(byEmail._id)) return byId;
  throw new HttpError(409, byId ? `Employee ID ${id} belongs to a login with another email address.` : 'This email address belongs to a login with another employee ID.');
}
async function createLogin(emp, password) {
  const user = new User({ name: nameOf(emp), email: emp.email, employeeId: emp.employeeId, phone: emp.phone, designation: emp.designationTitle, department: emp.departmentName, password, access: [] });
  setErmRoles(user, isManagerRole(emp.role));
  return user.save().catch((e) => { throw taken(e); });
}
async function linkLogin(user, emp) { setErmRoles(user, isManagerRole(emp.role)); return user.save(); }

// Carry a change of the employee record into the login. The email of an account that opens
// other modules can only be changed by an MD.
async function syncLogin(emp, old, by) {
  const user = await loginOf({ employeeId: old.employeeId });
  if (!user) return;
  const was = user.name, name = nameOf(emp);
  if (emp.email !== old.email) {
    if (!onlyErm(user) && !by.isSuperAdmin) throw new HttpError(403, 'This person also signs in to other modules. Ask a Managing Director to change the email address.');
    user.email = emp.email;
  }
  if (name !== nameOf(old)) { await assertNameFree(name, user._id); user.name = name; }
  user.employeeId = emp.employeeId;
  for (const [k, v] of [['phone', emp.phone], ['designation', emp.designationTitle], ['department', emp.departmentName]]) if (v) user[k] = v;
  if (emp.role !== old.role) setErmRoles(user, isManagerRole(emp.role));
  if (isWorking(emp) !== isWorking(old) && !user.isSuperAdmin && String(user._id) !== String(by._id)) user.isActive = isWorking(emp);
  await user.save().catch((e) => { throw taken(e); });
  if (user.name !== was) await renameEverywhere(was, user.name);
}
async function setPassword(emp, password, by) {
  assertPassword(password);
  const user = await loginOf(emp);
  if (!user) return createLogin(emp, password);
  if (!onlyErm(user) && !by.isSuperAdmin) throw new HttpError(403, 'This person also signs in to other modules. Ask a Managing Director to reset the password.');
  user.password = password;
  return user.save();
}

module.exports = { HR, nameOf, isWorking, key, idOf, me, downline, team, manages, managerOf, notifyManager, notifyHR, notifyEmployee, attendanceFor, summaries, liveLocations, pingsOf, loginOf, onlyErm, findLogin, createLogin, linkLogin, syncLogin, setPassword };
