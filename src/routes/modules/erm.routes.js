// ERM: every employee's own attendance, requests, payslips and profile, and for managers the
// people who report to them. HR works on the same records in HRMS.
const express = require('express');
const router = express.Router();
const Employee = require('../../models/hrms/Employee');
const Announcement = require('../../models/hrms/Announcement');
const Asset = require('../../models/hrms/Asset');
const Attendance = require('../../models/erm/Attendance');
const AttendanceRequest = require('../../models/erm/AttendanceRequest');
const Leave = require('../../models/erm/Leave');
const Allowance = require('../../models/erm/Allowance');
const Complaint = require('../../models/erm/Complaint');
const Payslip = require('../../models/erm/Payslip');
const LocationPing = require('../../models/erm/LocationPing');
const User = require('../../models/User');
const { handle, HttpError, byId } = require('../../lib/crud');
const { check } = require('../../lib/validate');
const { assertNameFree } = require('../../lib/accounts');
const { ymd, daysBetween } = require('../../lib/dates');
const { inr } = require('../../lib/money');
const A = require('../../lib/attendance');
const S = require('../../lib/staff');
const R = require('../../lib/requests');

const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });
const text = (v, max = 500) => String(v == null ? '' : v).trim().slice(0, max);
const need = (b, rules, labels) => { const e = check(b, rules, { labels }); if (e) throw new HttpError(400, e); };
// Every route below knows who is asking.
router.get('/context', (req, res) => res.json({ success: true, module: 'erm', roles: req.user.rolesIn('erm'), isSuperAdmin: req.user.isSuperAdmin }));
router.use((req, res, next) => handle(async () => { req.me = await S.me(req.user); next(); })(req, res));

// ---------------------------------------------------------------- attendance
const today = (req) => Attendance.findOne({ employeeId: req.me.employeeId, date: ymd() });
const ownDay = async (id, date) => (await S.attendanceFor(date, date, [id])).rows[0] || null;

async function remember(req, p, date) {
  if (!p) return;
  await LocationPing.create({ employeeId: req.me.employeeId, date, at: new Date(), ...p });
  if (req.me.emp) await Employee.findOneAndUpdate({ _id: req.me.emp._id }, { lastLocation: { ...p, at: new Date() } }, { new: true });
}

router.get('/attendance/today', handle(async (req, res) => ok(res, await ownDay(req.me.employeeId, ymd()))));
router.get('/attendance', handle(async (req, res) => {
  const m = A.monthOf(req.query), { rows, leaves } = await S.attendanceFor(m.from, m.to, [req.me.employeeId]);
  const marks = Object.fromEntries(rows.map((r) => [r.date, r.status]));
  const joined = (req.me.emp && req.me.emp.joiningDate) || '';
  // Past working days without any entry are absences, and show as such in the calendar.
  if (m.from >= '2026-07') for (const d of A.days(m.from, m.to)) if (d < ymd() && !marks[d] && d >= joined) marks[d] = A.isHoliday(d) ? 'holiday' : 'absent';
  ok(res, { rows: rows.sort((a, b) => b.date.localeCompare(a.date)), marks, summary: A.summarise(rows, leaves, m) });
}));

router.post('/attendance/check-in', handle(async (req, res) => {
  if (!req.me.emp) throw new HttpError(409, 'HR has not added your employee record yet, so attendance cannot be recorded.');
  if (!S.isWorking(req.me.emp)) throw new HttpError(403, 'Your employee record is not active. Ask HR.');
  if (await today(req).then((r) => r && r.checkIn)) throw new HttpError(409, 'You have already checked in today.');
  const now = new Date(), date = ymd(now), p = A.point(req.body);
  const set = { checkIn: now, status: A.checkInStatus(now), location: p ? (A.inOffice(p) ? 'office' : 'remote') : '', ...(p ? { checkInAt: p } : {}) };
  const row = await today(req); // HR may have marked the day before the employee arrived
  try {
    if (row) await Attendance.findOneAndUpdate({ _id: row._id }, set, { new: true });
    else await Attendance.create({ employeeId: req.me.employeeId, employeeName: req.me.name, date, ...set });
  } catch (e) { if (e.code === 11000) throw new HttpError(409, 'You have already checked in today.'); throw e; }
  await remember(req, p, date);
  ok(res, await ownDay(req.me.employeeId, date), 201);
}));

router.post('/attendance/check-out', handle(async (req, res) => {
  const row = await today(req);
  if (!row || !row.checkIn) throw new HttpError(409, 'Check in first.');
  if (row.checkOut) throw new HttpError(409, 'You have already checked out today.');
  const now = new Date(), date = row.date, p = A.point(req.body), hours = A.round2((now - new Date(row.checkIn)) / 36e5);
  const covered = await Leave.findOne({ employeeId: req.me.employeeId, requestType: 'permission', date, managerStatus: 'Approved', status: 'approved' });
  await remember(req, p, date);
  const set = { checkOut: now, workedHours: hours, status: A.dayStatusAtCheckout(row.status, hours, !!covered), ...(p ? { checkOutAt: p } : {}) };
  const d = A.distance(await S.pingsOf(req.me.employeeId, date), { checkInAt: row.checkInAt, checkOutAt: p });
  Object.assign(set, { totalDistanceKm: d.km, distanceSource: d.source });
  const saved = await Attendance.findOneAndUpdate({ _id: row._id, checkOut: { $exists: false } }, set, { new: true });
  if (!saved) throw new HttpError(409, 'You have already checked out today.');
  // Employees on automatic petrol allowance get the day's claim from the recorded distance.
  if (req.me.emp && req.me.emp.petrolEligible && d.source === 'gps' && d.km > 0 && !(await Allowance.findOne({ employeeId: req.me.employeeId, type: 'petrol', date }))) {
    const claim = await Allowance.create({ employeeId: req.me.employeeId, employeeName: req.me.name, type: 'petrol', purpose: 'Daily Commute', fromLocation: 'Check-in', toLocation: 'Check-out', date, transport: 'Bike', distance: d.km, distanceSource: 'gps', amount: Math.round(d.km * A.PETROL_RATE), notes: `Recorded automatically: ${d.km} km at ₹${A.PETROL_RATE}.` });
    S.notifyManager(req.me.emp, { type: 'allowance', title: 'New petrol claim', message: `${req.me.name}: ${d.km} km, ${inr(claim.amount)}.`, hrLink: '/hrms/allowance' });
  }
  ok(res, await ownDay(req.me.employeeId, date));
}));

// The open app reports where a checked-in person is, about every two minutes.
router.post('/attendance/ping', handle(async (req, res) => {
  const p = A.point(req.body), row = await today(req);
  if (!p) throw new HttpError(400, 'No position was sent.');
  if (!row || !row.checkIn || row.checkOut) throw new HttpError(409, 'Location is recorded only while you are checked in.');
  await remember(req, p, row.date);
  res.json({ success: true });
}));

// ---------------------------------------------------------------- my requests
const mine = (req) => ({ employeeId: req.me.employeeId });
const inMonth = (rows, q) => { if (!q.month) return rows; const m = A.monthOf(q); return rows.filter((r) => (r.startDate || r.date) <= m.to && (r.endDate || r.date) >= m.from); };
for (const [path, { Model }] of Object.entries(R.KINDS)) {
  router.get(`/${path}`, handle(async (req, res) => {
    if (path === 'attendance-requests') await Model.updateMany({ ...mine(req), status: 'pending', managerStatus: '', date: { $lte: A.addDays(ymd(), -A.REQUEST_DAYS - 1) } }, { status: 'expired' });
    ok(res, inMonth(await Model.find(mine(req)).sort({ createdAt: -1 }).limit(2000), req.query));
  }));
  // Cancelling is possible until someone has decided.
  router.delete(`/${path}/:id`, handle(async (req, res) => {
    const doc = await Model.findOne({ $and: [byId(req.params.id, '_id'), mine(req)] });
    if (!doc) throw new HttpError(404, 'Request not found.');
    if (doc.status !== 'pending' || doc.managerStatus) throw new HttpError(409, 'This request has already been reviewed and cannot be cancelled.');
    await Model.findOneAndDelete({ _id: doc._id });
    res.json({ success: true });
  }));
}
const file = (kind, req, doc) => {
  const k = R.KINDS[kind];
  S.notifyManager(req.me.emp, { type: k.type, title: `New ${k.label(doc).toLowerCase()} request`, message: `${req.me.name} (${req.me.employeeId}): ${k.when(doc)}.${doc.reason ? ` ${doc.reason}` : ''}`, hrLink: k.hrLink });
  return doc;
};

const LEAVE_TYPES = ['Casual Leave', 'Sick Leave', 'Earned Leave', 'Unpaid Leave'], PERMISSION_TYPES = ['Personal', 'Medical', 'Official', 'Other'];
router.post('/leaves', handle(async (req, res) => {
  const b = req.body || {}, base = { employeeId: req.me.employeeId, employeeName: req.me.name, reason: text(b.reason) };
  const open = (await Leave.find({ ...mine(req), status: { $in: ['pending', 'approved'] } }));
  let doc;
  if (b.requestType === 'permission') {
    need(b, { permissionType: ['required', PERMISSION_TYPES], date: ['required'], startTime: ['required'], endTime: ['required'], reason: ['required'] }, { date: 'Permission date' });
    if (!A.isDate(b.date)) throw new HttpError(400, 'Choose a valid permission date.');
    if (!A.isTime(b.startTime) || !A.isTime(b.endTime)) throw new HttpError(400, 'Choose a valid start and end time.');
    if (b.date < ymd()) throw new HttpError(400, 'Permission date must be today or later.');
    const hours = (A.minutes(b.endTime) - A.minutes(b.startTime)) / 60;
    if (hours <= 0) throw new HttpError(400, 'End time must be after start time.');
    if (hours > A.MAX_PERMISSION_HOURS) throw new HttpError(400, `Each permission can be at most ${A.MAX_PERMISSION_HOURS} hours. Apply for a leave (half day) if you need longer.`);
    if (open.some((l) => (l.requestType === 'permission' ? l.date === b.date : l.startDate <= b.date && l.endDate >= b.date))) throw new HttpError(409, `You have already submitted a request for ${R.dmy(b.date)}.`);
    doc = { ...base, requestType: 'permission', permissionType: b.permissionType, date: b.date, startTime: b.startTime, endTime: b.endTime, durationHours: A.round2(hours) };
  } else {
    need(b, { leaveType: ['required', LEAVE_TYPES], startDate: ['required'], endDate: ['required'], reason: ['required'] });
    if (!A.isDate(b.startDate) || !A.isDate(b.endDate)) throw new HttpError(400, 'Choose valid dates.');
    if (b.startDate < ymd()) throw new HttpError(400, 'Start date must be today or later.');
    if (b.endDate < b.startDate) throw new HttpError(400, 'End date cannot be before start date.');
    const n = daysBetween(b.startDate, b.endDate) + 1;
    if (n > 365) throw new HttpError(400, 'A leave can be at most one year.');
    if (b.isHalfDay && n > 1) throw new HttpError(400, 'A half day is for one date. Choose the same start and end date.');
    const clash = open.find((l) => (l.requestType === 'permission' ? l.date >= b.startDate && l.date <= b.endDate : l.startDate <= b.endDate && l.endDate >= b.startDate));
    if (clash) throw new HttpError(409, `You have already submitted a request for ${R.dmy(clash.date || clash.startDate)}. Cancel it first, or wait for the decision.`);
    doc = { ...base, requestType: 'leave', leaveType: b.leaveType, startDate: b.startDate, endDate: b.endDate, isHalfDay: !!b.isHalfDay, daysCount: b.isHalfDay ? 0.5 : n };
  }
  ok(res, file('leaves', req, await Leave.create(doc)), 201);
}));

router.post('/allowances', handle(async (req, res) => {
  const b = req.body || {};
  need(b, { type: ['required', ['travel', 'petrol']], fromLocation: ['required'], toLocation: ['required'], date: ['required'], amount: ['required', 'positive'], distance: ['amount'] }, { fromLocation: 'From', toLocation: 'To' });
  if (!A.isDate(b.date) || b.date > ymd()) throw new HttpError(400, 'Choose today or an earlier date.');
  // The day's recorded positions, when there are any, replace the typed distance.
  const gps = A.distance(await S.pingsOf(req.me.employeeId, b.date));
  const km = gps.source === 'gps' && gps.km > 0 ? gps.km : Number(b.distance) || 0;
  if (b.type === 'petrol' && km <= 0) throw new HttpError(400, 'Enter the distance travelled (km).');
  if (await Allowance.findOne({ ...mine(req), type: b.type, date: b.date, fromLocation: text(b.fromLocation, 200), toLocation: text(b.toLocation, 200), amount: Number(b.amount), status: 'pending' })) throw new HttpError(409, 'You have already sent this claim.');
  const doc = await Allowance.create({
    employeeId: req.me.employeeId, employeeName: req.me.name, type: b.type, purpose: b.type === 'petrol' ? 'Daily Commute' : 'Client Meeting', transport: b.type === 'petrol' ? 'Bike' : 'Car',
    fromLocation: text(b.fromLocation, 200), toLocation: text(b.toLocation, 200), date: b.date, distance: km, distanceSource: km === gps.km && km > 0 ? 'gps' : 'manual', amount: Number(b.amount), notes: text(b.notes),
    ...(b.receipt && b.receipt.id ? { receipt: { id: text(b.receipt.id, 30), name: text(b.receipt.name, 200) } } : {}),
  });
  ok(res, file('allowances', req, doc), 201);
}));

router.post('/attendance-requests', handle(async (req, res) => {
  const b = req.body || {};
  need(b, { date: ['required'], reason: ['required'], requestType: [['regularize', 'late-justification', 'missing-checkout', 'other']] });
  if (!A.isDate(b.date) || b.date > ymd()) throw new HttpError(400, 'Choose today or an earlier date.');
  const ago = daysBetween(b.date, ymd());
  if (ago > A.REQUEST_DAYS) throw new HttpError(400, `Request window closed for this date (${ago} days ago). Regularization requests can only be filed within ${A.REQUEST_DAYS} days of the attendance date.`);
  for (const k of ['expectedCheckIn', 'expectedCheckOut']) if (b[k] && !A.isTime(b[k])) throw new HttpError(400, 'Choose a valid time.');
  if (await AttendanceRequest.findOne({ ...mine(req), date: b.date, status: 'pending' })) throw new HttpError(409, 'You have already sent a request for this date.');
  ok(res, file('attendance-requests', req, await AttendanceRequest.create({ employeeId: req.me.employeeId, employeeName: req.me.name, date: b.date, requestType: b.requestType || 'regularize', reason: text(b.reason), expectedCheckIn: b.expectedCheckIn || '', expectedCheckOut: b.expectedCheckOut || '' })), 201);
}));

router.get('/complaints', handle(async (req, res) => ok(res, await Complaint.find(mine(req)).sort({ createdAt: -1 }).limit(500))));
router.post('/complaints', handle(async (req, res) => {
  const b = req.body || {};
  need(b, { subject: ['required'], description: ['required'], priority: [['low', 'medium', 'high', 'critical']] });
  if (String(b.description).trim().length < 10) throw new HttpError(400, 'Please describe the issue (at least 10 characters).');
  if (String(b.subject).length > 200 || String(b.description).length > 500) throw new HttpError(400, 'The subject can have 200 characters and the description 500.');
  const doc = await Complaint.create({ employeeId: req.me.employeeId, employeeName: req.me.name, subject: text(b.subject, 200), description: text(b.description), priority: b.priority || 'low' });
  S.notifyHR({ type: 'complaint', title: 'New complaint', message: `${req.me.name}: ${doc.subject} (${doc.priority})`, link: '/hrms/complaint-register' });
  ok(res, doc, 201);
}));

router.get('/payslips', handle(async (req, res) => {
  const emp = req.me.emp;
  res.json({ success: true, data: await Payslip.find(mine(req)).sort({ createdAt: -1 }).limit(500), employee: { employeeId: req.me.employeeId, name: req.me.name, designation: emp ? emp.designationTitle : req.user.designation, department: emp ? emp.departmentName : req.user.department, joiningDate: emp ? emp.joiningDate : '', uan: emp ? emp.uan : '', pfAccountNumber: emp ? emp.pfAccountNumber : '' } });
}));
router.post('/payslips/request', handle(async (req, res) => {
  const m = A.monthOf(req.body || {});
  if (m.from > ymd()) throw new HttpError(400, 'This month has not started yet.');
  const old = await Payslip.findOne({ ...mine(req), month: m.month, year: m.year });
  if (old) throw new HttpError(409, old.status === 'processed' ? 'Payslip already available.' : `You have already requested the payslip for ${m.label}.`);
  const doc = await Payslip.create({ employeeId: req.me.employeeId, employeeName: req.me.name, month: m.month, year: m.year, monthLabel: m.label, status: 'pending', requestedAt: new Date() });
  S.notifyHR({ type: 'payslip', title: 'Payslip requested', message: `${req.me.name} (${req.me.employeeId}): ${m.label}`, link: '/hrms/payroll' });
  ok(res, doc, 201);
}));

// ---------------------------------------------------------------- announcements
const audience = (req) => ({ $or: [{ scope: { $ne: 'team' } }, { audienceIds: { $in: [req.me.employeeId] } }, { postedById: req.me.employeeId }] });
router.get('/announcements', handle(async (req, res) => {
  const rows = [...await Announcement.find(audience(req)).sort({ createdAt: -1 }).limit(200)].sort((a, b) => (b.isPinned ? 1 : 0) - (a.isPinned ? 1 : 0));
  ok(res, rows.map((a) => ({ _id: a._id, title: a.title, description: a.description, category: a.category, priority: a.priority, scope: a.scope || 'company', isPinned: a.isPinned, postedBy: a.postedBy, attachments: a.attachments || [], at: a.publishDate || a.createdAt })));
}));

// ---------------------------------------------------------------- profile
router.get('/profile', handle(async (req, res) => {
  const { emp, employeeId, name } = req.me, d = ymd(), m = A.monthOf({ month: +d.slice(5, 7), year: +d.slice(0, 4) });
  const [leaves, late, assets, team] = await Promise.all([Leave.find(mine(req)), Attendance.find({ ...mine(req), status: 'late', date: { $gte: m.from, $lte: m.to } }), Asset.find({ ...mine(req), status: { $nin: ['Retired', 'Lost'] } }), S.team(req.user).catch(() => [])]);
  const e = emp || {};
  ok(res, {
    employeeId, name, linked: !!emp, firstName: e.firstName || '', lastName: e.lastName || '', email: e.email || req.user.email, phone: e.phone || req.user.phone || '', dob: e.dob || '', gender: e.gender || '', bloodGroup: e.bloodGroup || '', photo: e.photo || null,
    address: e.address || {}, designation: e.designationTitle || req.user.designation || '', department: e.departmentName || req.user.department || '', manager: e.assignedTo || '', joiningDate: e.joiningDate || '', teamSize: team.length,
    policy: A.policy(leaves, late.length, m), assets: assets.map((a) => ({ _id: a._id, assetId: a.assetId, name: a.name, type: a.type, serial: a.serial, issuedDate: a.issuedDate, status: a.status, condition: a.condition })),
  });
}));
router.patch('/profile', handle(async (req, res) => {
  const { emp } = req.me, b = req.body || {}, set = {};
  if (!emp) throw new HttpError(409, 'HR has not added your employee record yet, so there is nothing to edit.');
  for (const k of ['firstName', 'lastName', 'email', 'phone', 'dob', 'gender', 'bloodGroup']) if (k in b) set[k] = text(b[k], 200);
  if ('address' in b && b.address) set.address = Object.fromEntries(['street', 'city', 'state', 'zipCode', 'country'].map((k) => [k, text(b.address[k], 200)]));
  if ('photo' in b) set.photo = b.photo && b.photo.id ? { id: text(b.photo.id, 30), name: text(b.photo.name, 200) } : null;
  const err = check(set, { firstName: ['required'], email: ['required', 'email'], phone: ['required', 'phone'], dob: ['date'] }, { partial: true });
  if (err) throw new HttpError(400, err);
  if (set.email) { set.email = set.email.toLowerCase(); if (await Employee.findOne({ _id: { $ne: emp._id }, email: set.email }) || await User.findOne({ email: set.email, _id: { $ne: req.user._id } })) throw new HttpError(409, 'This email address is already in use.'); }
  const old = emp.toObject ? emp.toObject() : { ...emp }, next = { ...old, ...set }, name = S.nameOf(next);
  if (name !== S.nameOf(old)) await assertNameFree(name, req.user._id);
  // People may change their own login email, so this passes them as the one who decides.
  await S.syncLogin(next, old, { ...req.user, _id: req.user._id, isSuperAdmin: true });
  const doc = await Employee.findOneAndUpdate({ _id: emp._id }, set, { new: true });
  if (name !== S.nameOf(old)) {
    for (const M of [Attendance, AttendanceRequest, Leave, Allowance, Complaint, Payslip]) await M.updateMany(mine(req), { employeeName: name });
    await Asset.updateMany(mine(req), { emp: name });
  }
  ok(res, doc);
}));

// ---------------------------------------------------------------- manager access
const teamOnly = async (req) => S.team(req.user);
const ids = (team) => team.map((t) => t.emp.employeeId);
router.get('/team', handle(async (req, res) => {
  const team = await teamOnly(req), live = await S.liveLocations(team.map((t) => t.emp));
  ok(res, team.map(({ emp, level }, i) => ({ _id: emp._id, employeeId: emp.employeeId, name: S.nameOf(emp), designation: emp.designationTitle, department: emp.departmentName, phone: emp.phone || '', email: emp.email || '', manager: emp.assignedTo, level, status: emp.status, state: live[i].state, checkIn: live[i].checkIn, checkOut: live[i].checkOut })));
}));
for (const [kind, { Model }] of Object.entries(R.KINDS)) {
  router.get(`/team/${kind}`, handle(async (req, res) => ok(res, await Model.find({ employeeId: { $in: ids(await teamOnly(req)) } }).sort({ createdAt: -1 }).limit(1000))));
  router.post(`/team/${kind}/:id/decision`, handle(async (req, res) => {
    const doc = await R.load(kind, req.params.id);
    if (!(await S.manages(req.user, doc.employeeId))) throw new HttpError(403, 'This person does not report to you.');
    if (doc.employeeId === req.me.employeeId) throw new HttpError(403, 'You cannot decide on your own request.');
    ok(res, await R.managerDecision(kind, doc, req.body || {}, req.me.name));
  }));
}
router.get('/team/summary', handle(async (req, res) => {
  const team = await teamOnly(req), m = A.monthOf(req.query), s = await S.summaries(ids(team), m);
  ok(res, team.map(({ emp }) => ({ employeeId: emp.employeeId, name: S.nameOf(emp), designation: emp.designationTitle, ...s[emp.employeeId] })));
}));
router.get('/team/live', handle(async (req, res) => ok(res, { office: A.OFFICE, people: await S.liveLocations((await teamOnly(req)).map((t) => t.emp)) })));

router.get('/team/announcements', handle(async (req, res) => { await teamOnly(req); ok(res, await Announcement.find({ scope: 'team', postedById: req.me.employeeId }).sort({ createdAt: -1 }).limit(200)); }));
router.post('/team/announcements', handle(async (req, res) => {
  const b = req.body || {}, team = await teamOnly(req);
  need(b, { title: ['required'], description: ['required'], category: [['Holiday', 'Policy', 'Event', 'General']], audience: [['direct', 'all']] }, { description: 'Message' });
  const to = ids(team.filter((t) => b.audience === 'all' || t.level === 1)).filter((id) => id !== req.me.employeeId);
  if (!to.length) throw new HttpError(400, 'Nobody reports to you yet, so there is no one to announce this to.');
  const doc = await Announcement.create({ title: text(b.title, 200), description: text(b.description, 5000), category: b.category || 'General', priority: 'Normal', scope: 'team', audienceIds: to, postedBy: req.me.name, postedById: req.me.employeeId, publishDate: new Date() });
  for (const id of to) S.notifyEmployee(id, { type: 'announcement', title: doc.title, message: doc.description.slice(0, 200), link: '/erm/notifications?tab=announcements' });
  ok(res, doc, 201);
}));
router.delete('/team/announcements/:id', handle(async (req, res) => {
  const doc = await Announcement.findOne({ $and: [byId(req.params.id, '_id'), { scope: 'team', postedById: req.me.employeeId }] });
  if (!doc) throw new HttpError(404, 'Announcement not found.');
  await Announcement.findOneAndDelete({ _id: doc._id });
  res.json({ success: true });
}));

module.exports = router;
