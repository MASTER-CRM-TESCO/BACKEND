// ERM inside Master CRM, on top of the original ERM. Each request needs a Master CRM login and,
// in X-ERM-Token, the token the original ERM gave when the employee signed in. The original
// decides whose records that token opens; an employee ID sent by the browser is never used.
// Only the calls listed here are passed on.
const express = require('express');
const router = express.Router();
const loginLimiter = require('../../middleware/loginLimiter');
const { handle, HttpError } = require('../../lib/crud');
const { check } = require('../../lib/validate');
const { ymd, daysBetween } = require('../../lib/dates');
const A = require('../../lib/attendance');
const erm = require('../../lib/ermApi');
const direct = require('../../lib/direct');

const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });
const text = (v, max = 500) => String(v == null ? '' : v).trim().slice(0, max);
const need = (b, rules, labels) => { const e = check(b, rules, { labels }); if (e) throw new HttpError(400, e); };
const list = (v) => (Array.isArray(v) ? v : (v && (v.items || v.data)) || []);
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
const cap = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
const id = (req) => { if (!/^[a-f0-9]{24}$/i.test(req.params.id)) throw new HttpError(404, 'Request not found.'); return req.params.id; };
// The mobile app has saved some dates as DD/MM/YYYY.
const iso = (v) => { const s = String(v || ''), m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : s.slice(0, 10); };
const nameOf = (u) => (u && ([u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.name)) || '';

const passwordOnly = (req, res, next) => (req.body && req.body.userId && req.body.password ? next() : res.status(400).json({ success: false, message: 'Enter your Employee ID and password.' }));
router.post('/login', passwordOnly, loginLimiter, handle(async (req, res) => {
  const { token } = await erm.login(req.body.userId, req.body.password);
  ok(res, { token, ...(await session((path, o) => erm.call(token, path, o))) });
}));

// Everything below speaks to the original ERM as the signed-in employee.
// A Managing Director is signed in to their own ERM account by this server (lib/direct.js).
router.use((req, res, next) => {
  const md = direct.has(req.user, 'erm'), as = (fn) => (md ? direct.withToken(req.user, 'erm', fn) : fn(req.get('X-ERM-Token')));
  req.erm = (path, method, body, timeout) => as((token) => erm.call(token, path, { method, body, timeout }));
  next();
});

async function session(call) {
  const [p, m] = await Promise.all([call('/profile'), call('/manager/me')]);
  return { user: { employeeId: p.employeeId || '', name: nameOf(p), email: p.email || '', designation: p.designation || '' }, isManager: !!m.isManager, teamSize: m.teamSize || 0 };
}
router.get('/session', handle(async (req, res) => ok(res, await session(req.erm))));

// ---------------------------------------------------------------- attendance
router.get('/attendance/today', handle(async (req, res) => ok(res, await req.erm('/attendance/today'))));
router.get('/attendance', handle(async (req, res) => {
  const m = A.monthOf(req.query), q = `?month=${m.month}&year=${m.year}`;
  const [history, summary, leaves] = await Promise.all([req.erm(`/attendance/history${q}`), req.erm(`/attendance/summary${q}`), req.erm('/leave/me')]);
  // Approved leave and permission are laid over the days, as the original does for its totals.
  const rows = A.overlay(list(history), list(leaves).map(leaveView), m).sort((a, b) => b.date.localeCompare(a.date));
  const marks = Object.fromEntries(rows.map((r) => [r.date, r.status]));
  if (m.from >= '2026-07') for (const d of A.days(m.from, m.to)) if (d < ymd() && !marks[d]) marks[d] = A.isHoliday(d) ? 'holiday' : 'absent';
  ok(res, { rows, marks, summary: { ...summary, workedHours: A.round2(rows.reduce((s, r) => s + (r.workedHours || 0), 0)) } });
}));
const place = (req) => A.point(req.body) || {};
router.post('/attendance/check-in', handle(async (req, res) => ok(res, (await req.erm('/attendance/checkin', 'POST', { location: 'office', ...place(req) })).record, 201)));
router.post('/attendance/check-out', handle(async (req, res) => ok(res, (await req.erm('/attendance/checkout', 'POST', place(req))).record)));
// The open app reports where a checked-in person is. The original accepts positions at any time,
// so the check that they are still on duty is made here.
router.post('/attendance/ping', handle(async (req, res) => {
  const p = A.point(req.body);
  if (!p) throw new HttpError(400, 'No position was sent.');
  const t = await req.erm('/attendance/today', 'GET', undefined, 20000);
  if (!t.checkIn || t.checkOut) throw new HttpError(409, 'Location is recorded only while you are checked in.');
  await req.erm('/attendance/location-ping', 'POST', p, 20000);
  res.json({ success: true });
}));

// ---------------------------------------------------------------- requests, as the pages show them
const DECISION = ['_id', 'employeeId', 'status', 'managerStatus', 'managerStatusBy', 'hrComment', 'reviewedBy', 'createdAt'];
const person = (r) => (r.user && typeof r.user === 'object' ? { employeeId: r.user.employeeId || r.employeeId, employeeName: nameOf(r.user) } : {});
const leaveView = (r) => ({
  ...pick(r, [...DECISION, 'requestType', 'leaveType', 'isHalfDay', 'daysCount', 'startTime', 'endTime', 'durationHours', 'reason']), ...person(r),
  permissionType: String(r.permissionType || '').replace(/ Permission$/, ''), startDate: iso(r.startDate), endDate: iso(r.endDate), date: iso(r.date),
});
function claimView(r) {
  const whole = r.status === 'approved' && r.managerStatus !== 'Approved' && !r.approvedAmount; // approved by HR without naming an amount
  return {
    ...pick(r, [...DECISION, 'type', 'purpose', 'fromLocation', 'toLocation', 'transport', 'distance', 'distanceSource', 'amount', 'notes', 'amountComment']), ...person(r), date: iso(r.date),
    approvedAmount: whole ? r.amount : r.approvedAmount || 0, rejectedAmount: r.status === 'rejected' ? r.amount : r.rejectedAmount || 0,
    receiptUrl: /^https:\/\//.test(r.receiptUrl || '') ? r.receiptUrl : '',
  };
}
const requestView = (r) => ({ ...pick(r, [...DECISION, 'requestType', 'reason', 'expectedCheckIn', 'expectedCheckOut', 'managerComment']), ...person(r), date: iso(r.date) });

// ---------------------------------------------------------------- leave and permission
router.get('/leaves', handle(async (req, res) => ok(res, list(await req.erm('/leave/me')).map(leaveView))));
router.delete('/leaves/:id', handle(async (req, res) => { await req.erm(`/leave/${id(req)}`, 'DELETE'); res.json({ success: true }); }));
router.post('/leaves', handle(async (req, res) => {
  const b = req.body || {}, perm = b.requestType === 'permission';
  if (perm) {
    need(b, { permissionType: ['required', ['Personal', 'Medical', 'Official', 'Other']], date: ['required'], startTime: ['required'], endTime: ['required'], reason: ['required'] }, { date: 'Permission date' });
    if (!A.isDate(b.date) || !A.isTime(b.startTime) || !A.isTime(b.endTime)) throw new HttpError(400, 'Choose a valid date, start time and end time.');
    if (b.date < ymd()) throw new HttpError(400, 'Permission date must be today or later.');
    const mins = A.minutes(b.endTime) - A.minutes(b.startTime);
    if (mins <= 0) throw new HttpError(400, 'End time must be after start time.');
    if (mins > A.MAX_PERMISSION_HOURS * 60) throw new HttpError(400, `Each permission can be at most ${A.MAX_PERMISSION_HOURS} hours. Apply for a leave (half day) if you need longer.`);
  } else {
    need(b, { leaveType: ['required', ['Casual Leave', 'Sick Leave', 'Earned Leave', 'Unpaid Leave']], startDate: ['required'], endDate: ['required'], reason: ['required'] });
    if (!A.isDate(b.startDate) || !A.isDate(b.endDate)) throw new HttpError(400, 'Choose valid dates.');
    if (b.startDate < ymd()) throw new HttpError(400, 'Start date must be today or later.');
    if (b.endDate < b.startDate) throw new HttpError(400, 'End date cannot be before start date.');
    if (b.isHalfDay && b.endDate !== b.startDate) throw new HttpError(400, 'A half day is for one date. Choose the same start and end date.');
  }
  const [from, to] = perm ? [b.date, b.date] : [b.startDate, b.endDate];
  const clash = list(await req.erm('/leave/me')).map(leaveView).find((l) => ['pending', 'approved'].includes(l.status) && (l.startDate || l.date) <= to && (l.endDate || l.date) >= from);
  if (clash) throw new HttpError(409, `You have already submitted a request for ${(clash.date || clash.startDate).split('-').reverse().join('-')}. Wait for the decision, or cancel it first.`);
  const reason = text(b.reason);
  const saved = perm
    ? (await req.erm('/leave/permission', 'POST', { ...pick(b, ['permissionType', 'date', 'startTime', 'endTime']), reason })).permission
    : (await req.erm('/leave/apply', 'POST', { ...pick(b, ['leaveType', 'startDate', 'endDate']), isHalfDay: !!b.isHalfDay, reason })).leave;
  ok(res, leaveView(saved), 201);
}));

// ---------------------------------------------------------------- allowance
router.get('/allowances', handle(async (req, res) => ok(res, list(await req.erm('/allowance/my')).map(claimView))));
router.delete('/allowances/:id', handle(async (req, res) => { await req.erm(`/allowance/${id(req)}`, 'DELETE'); res.json({ success: true }); }));
router.post('/allowances', handle(async (req, res) => {
  const b = req.body || {};
  need(b, { type: ['required', ['travel', 'petrol']], fromLocation: ['required'], toLocation: ['required'], date: ['required'], amount: ['required', 'positive'], distance: ['amount'] }, { fromLocation: 'From', toLocation: 'To' });
  if (!A.isDate(b.date) || b.date > ymd()) throw new HttpError(400, 'Choose today or an earlier date.');
  if (b.type === 'petrol' && !(Number(b.distance) > 0)) throw new HttpError(400, 'Enter the distance travelled (km).');
  const r = await req.erm('/allowance/submit', 'POST', { type: b.type, fromLocation: text(b.fromLocation, 200), toLocation: text(b.toLocation, 200), date: b.date, distance: Number(b.distance) || 0, amount: Number(b.amount), notes: text(b.notes) });
  ok(res, claimView(r.allowance), 201);
}));

// ---------------------------------------------------------------- attendance corrections
router.get('/attendance-requests', handle(async (req, res) => ok(res, list(await req.erm('/attendance/requests')).map(requestView))));
router.post('/attendance-requests', handle(async (req, res) => {
  const b = req.body || {};
  need(b, { date: ['required'], reason: ['required'], requestType: [['regularize', 'late-justification', 'missing-checkout', 'other']] });
  if (!A.isDate(b.date) || b.date > ymd()) throw new HttpError(400, 'Choose today or an earlier date.');
  const ago = daysBetween(b.date, ymd());
  if (ago > A.REQUEST_DAYS) throw new HttpError(400, `Request window closed for this date (${ago} days ago). Regularization requests can only be filed within ${A.REQUEST_DAYS} days of the attendance date.`);
  for (const k of ['expectedCheckIn', 'expectedCheckOut']) if (b[k] && !A.isTime(b[k])) throw new HttpError(400, 'Choose a valid time.');
  if (list(await req.erm('/attendance/requests')).some((r) => iso(r.date) === b.date && r.status === 'pending')) throw new HttpError(409, 'You have already sent a request for this date.');
  ok(res, requestView(await req.erm('/attendance/request', 'POST', { date: b.date, requestType: b.requestType || 'regularize', reason: text(b.reason), expectedCheckIn: b.expectedCheckIn || '', expectedCheckOut: b.expectedCheckOut || '' })), 201);
}));

// ---------------------------------------------------------------- complaints and payslips
const complaintView = (c) => pick(c, ['_id', 'subject', 'description', 'priority', 'status', 'hrResponse', 'createdAt']);
router.get('/complaints', handle(async (req, res) => ok(res, list(await req.erm('/complaint')).map(complaintView))));
router.post('/complaints', handle(async (req, res) => {
  const b = req.body || {};
  need(b, { subject: ['required'], description: ['required'], priority: [['low', 'medium', 'high', 'critical']] });
  if (text(b.description).length < 10) throw new HttpError(400, 'Please describe the issue (at least 10 characters).');
  if (String(b.subject).length > 200 || String(b.description).length > 500) throw new HttpError(400, 'The subject can have 200 characters and the description 500.');
  ok(res, complaintView((await req.erm('/complaint', 'POST', { subject: text(b.subject, 200), description: text(b.description), priority: b.priority || 'low' })).complaint), 201);
}));
const slipView = (s) => ({ ...pick(s, ['_id', 'month', 'year', 'earnings', 'deductions', 'totalGross', 'totalDeductions', 'netPay', 'status']), monthLabel: s.monthLabel || A.monthLabel(s.month, s.year), requestedAt: s.createdAt });
router.get('/payslips', handle(async (req, res) => {
  const [slips, p] = await Promise.all([req.erm('/payslip/history'), req.erm('/profile')]);
  res.json({ success: true, data: list(slips).map(slipView), employee: { ...pick(p, ['employeeId', 'designation', 'department', 'uan', 'pfAccountNumber']), name: nameOf(p), joiningDate: iso(p.joiningDate) } });
}));
router.post('/payslips/request', handle(async (req, res) => {
  const m = A.monthOf(req.body || {});
  if (m.to >= ymd()) throw new HttpError(400, "This month isn't over yet. Payslips can only be requested after the calendar month ends.");
  const old = list(await req.erm(`/payslip/history?year=${m.year}`)).find((s) => s.month === m.month);
  if (old) throw new HttpError(409, old.status === 'processed' ? 'Payslip already available.' : `You have already requested the payslip for ${m.label}.`);
  ok(res, slipView((await req.erm('/payslip/request', 'POST', { month: m.month, year: m.year })).payslip), 201);
}));

// ---------------------------------------------------------------- announcements and notifications
router.get('/announcements', handle(async (req, res) => ok(res, list(await req.erm('/announcement?limit=50')).map((a) => ({ _id: a._id, title: a.title, description: a.body, category: cap(a.category), postedBy: a.postedBy || 'HR', at: a.createdAt })))));

const PAGE = { leave: '/erm/leave-management', attendance: '/erm/attendance', allowance: '/erm/allowance', payslip: '/erm/payslip', announcement: '/erm/notifications?tab=announcements' };
const noteView = (n) => ({
  _id: n._id, module: 'erm', type: n.type, title: n.title, message: n.body || '', createdAt: n.createdAt, isRead: !!n.isRead,
  link: /^\/manager\//.test(n.link || '') ? '/erm/manager-access?tab=approvals' : PAGE[n.type] || '/erm/notifications',
});
router.get('/notifications', handle(async (req, res) => {
  const r = await req.erm('/notification?limit=100', 'GET', undefined, 20000);
  res.json({ success: true, data: list(r).map(noteView), unreadCount: r.unreadCount || 0 });
}));
router.post('/notifications/read-all', handle(async (req, res) => { await req.erm('/notification/read-all', 'PATCH'); res.json({ success: true }); }));
router.patch('/notifications/:id/read', handle(async (req, res) => ok(res, noteView(await req.erm(`/notification/${id(req)}/read`, 'PATCH')))));

// ---------------------------------------------------------------- profile
const photo = (u) => (/^(https:\/\/|data:image\/(png|jpe?g|webp|gif);base64,)/.test(u || '') ? u : '');
router.get('/profile', handle(async (req, res) => {
  const d = ymd(), [p, assets, month] = await Promise.all([req.erm('/profile'), req.erm('/profile/assets'), req.erm(`/attendance/summary?month=${+d.slice(5, 7)}&year=${+d.slice(0, 4)}`)]);
  const rule = p.policy || {}, use = p.usage || {};
  ok(res, {
    ...pick(p, ['employeeId', 'email', 'phone', 'gender', 'bloodGroup', 'designation', 'department', 'address']), name: nameOf(p), dob: iso(p.dob), joiningDate: iso(p.joiningDate), manager: p.assignedTo || '', photo: photo(p.photoUrl),
    policy: { leaveBalance: p.leaveBalance, leaveAllowed: rule.monthlyLeaveAllowed, permissionBalance: p.permissionBalance, permissionsAllowed: rule.monthlyPermissionAllowed, lateCount: month.late || 0, lopDays: use.lopTotal || 0 },
    assets: list(assets).map((a) => ({ _id: a._id, name: a.assetName, type: a.type, serial: a.serialNo, issuedDate: iso(a.issuedDate), status: a.status || 'Assigned' })),
  });
}));
// Name, email (which is also a login), address and work details stay with HR.
router.patch('/profile', handle(async (req, res) => {
  const b = req.body || {}, set = {};
  for (const k of ['phone', 'dob', 'gender', 'bloodGroup']) if (k in b) set[k] = text(b[k], 40);
  const err = check(set, { phone: ['required', 'phone'], dob: ['date'] }, { partial: true });
  if (err) throw new HttpError(400, err);
  if (!Object.keys(set).length) throw new HttpError(400, 'There is nothing to change.');
  await req.erm('/profile/update', 'PUT', set);
  res.json({ success: true });
}));

// ---------------------------------------------------------------- manager access: the original limits it to the team
router.use('/team', (req, res, next) => handle(async () => {
  if (!(await req.erm('/manager/me')).isManager) throw new HttpError(403, 'Manager access only.');
  next();
})(req, res));
// Whose team a manager looks at: only the direct reports, the team of a manager under them, or
// everyone under them. The original refuses managers outside the caller's own line.
const OID = /^[a-f0-9]{24}$/i;
const scopeOf = (v) => (OID.test(v || '') ? `managerId=${v}` : v === 'direct' ? 'scope=direct' : '');
const scoped = (req, path) => { const s = scopeOf(String(req.query.scope || '')); return req.erm(`/manager/${path}${s ? `${path.includes('?') ? '&' : '?'}${s}` : ''}`); };
router.get('/team/managers', handle(async (req, res) => ok(res, list((await req.erm('/manager/hierarchy')).managers).map((m) => ({ _id: m._id, name: m.name, teamCount: m.teamCount || 0 })))));
router.get('/team', handle(async (req, res) => {
  const [all, direct, day] = await Promise.all([scoped(req, 'team'), req.erm('/manager/team?scope=direct'), req.erm('/manager/attendance')]);
  const first = new Set(list(direct.team).map((u) => String(u._id))), at = new Map(list(day).map((r) => [String((r.user && r.user._id) || r.user), r]));
  ok(res, list(all.team).map((u) => { const r = at.get(String(u._id)) || {}; return { ...pick(u, ['_id', 'employeeId', 'name', 'designation', 'department', 'phone', 'email', 'status']), inactive: u.active === false, level: first.has(String(u._id)) ? 1 : 2, checkIn: r.checkIn || null, checkOut: r.checkOut || null }; }));
}));
const KINDS = { leaves: leaveView, allowances: claimView, 'attendance-requests': requestView };
for (const [kind, view] of Object.entries(KINDS)) {
  const team = async (req) => list(await req.erm(`/manager/${kind}`)).map(view);
  router.get(`/team/${kind}`, handle(async (req, res) => ok(res, list(await scoped(req, kind)).map(view))));
  router.post(`/team/${kind}/:id/decision`, handle(async (req, res) => {
    const b = req.body || {}, comment = text(b.comment), key = id(req);
    if (!['Approved', 'Rejected'].includes(b.decision)) throw new HttpError(400, 'Choose Approved or Rejected.');
    const doc = (await team(req)).find((r) => String(r._id) === key);
    if (!doc) throw new HttpError(404, 'This request is not from your team.');
    if (doc.status !== 'pending' || doc.managerStatus) throw new HttpError(409, 'This request has already been decided.');
    const body = { managerStatus: b.decision };
    if (kind === 'attendance-requests') Object.assign(body, { status: b.decision.toLowerCase(), managerComment: comment });
    if (kind === 'allowances') {
      const v = b.decision === 'Rejected' ? 0 : b.approvedAmount === undefined || b.approvedAmount === '' ? doc.amount : Number(b.approvedAmount);
      if (!(v >= 0 && v <= doc.amount)) throw new HttpError(400, `Approved amount must be between 0 and ₹${doc.amount}.`);
      Object.assign(body, { approvedAmount: v, rejectedAmount: A.round2(doc.amount - v), amountComment: comment });
    }
    ok(res, view((await req.erm(`/manager/${kind}/${key}`, 'PATCH', body)).item));
  }));
}
router.get('/team/summary', handle(async (req, res) => {
  const m = A.monthOf(req.query);
  ok(res, list(await scoped(req, `attendance-summary?month=${m.month}&year=${m.year}`)).map((r) => ({ ...r, workedHours: r.totalWorkedHours || 0 })));
}));
const WHERE = { active: ['active', 'Active'], office: ['active', 'At office'], travelling: ['active', 'Travelling'], idle: ['idle', 'Location off'] };
router.get('/team/live', handle(async (req, res) => {
  const people = list(await scoped(req, 'live-locations')).map((p) => {
    const [state, where] = WHERE[p.status] || ['offline', p.checkOut ? 'Checked out' : p.checkIn ? 'Last known location' : 'Not checked in'], on = p.lat != null && !!p.checkIn;
    return { employeeId: p.employeeId, name: p.name, state, designation: p.designation || '', place: p.status === 'active' && on && A.inOffice(p) ? 'At office' : where, lat: on ? p.lat : null, lng: on ? p.lng : null, route: on && Array.isArray(p.route) ? p.route.filter((x) => x && x.lat != null && x.lng != null).map((x) => ({ lat: x.lat, lng: x.lng })) : [], at: p.lastSeen || null, checkIn: p.checkIn, checkOut: p.checkOut };
  });
  ok(res, { office: A.OFFICE, people });
}));
const teamPost = (a) => ({ _id: a._id, title: a.title, description: a.body, category: cap(a.category), publishDate: a.createdAt, audience: (a.audienceUserIds || []).length });
router.get('/team/announcements', handle(async (req, res) => ok(res, list(await scoped(req, 'announcements')).map(teamPost))));
router.post('/team/announcements', handle(async (req, res) => {
  const b = req.body || {};
  need(b, { title: ['required'], description: ['required'], category: [['Holiday', 'Policy', 'Event', 'General']] }, { description: 'Message' });
  if (b.audience && !['direct', 'all'].includes(b.audience) && !OID.test(b.audience)) throw new HttpError(400, 'Choose an audience.');
  if (String(b.description).trim().length > 800) throw new HttpError(400, 'The message can have 800 characters.');
  const to = scopeOf(b.audience || 'direct');
  ok(res, teamPost((await req.erm(`/manager/announcements${to && `?${to}`}`, 'POST', { title: text(b.title, 200), body: text(b.description, 800), category: String(b.category || 'General').toLowerCase() })).announcement), 201);
}));
router.delete('/team/announcements/:id', handle(async (req, res) => { await req.erm(`/manager/announcements/${id(req)}`, 'DELETE'); res.json({ success: true }); }));

// ---------------------------------------------------------------- figures and search for the rest of Master CRM
// A manager sees the team today, everyone else their own month.
router.get('/stats', handle(async (req, res) => {
  const me = await req.erm('/manager/me'), n = (rows) => String(rows.length);
  if (me.isManager) {
    const [day, ...open] = await Promise.all([req.erm('/manager/attendance'), ...Object.keys(KINDS).map((k) => req.erm(`/manager/${k}?status=pending`))]);
    return ok(res, [[String(me.teamSize || 0), 'Team'], [n(list(day).filter((r) => r.checkIn)), 'Present'], [n(open.flatMap(list).filter((r) => !r.managerStatus)), 'Pending']]);
  }
  const d = ymd(), [s, ...open] = await Promise.all([req.erm(`/attendance/summary?month=${+d.slice(5, 7)}&year=${+d.slice(0, 4)}`), ...['/leave/me', '/allowance/my', '/attendance/requests'].map((p) => req.erm(p))]);
  return ok(res, [[String((s.present || 0) + (s.late || 0)), 'Present'], [String(s.absent || 0), 'Absent'], [n(open.flatMap(list).filter((r) => r.status === 'pending')), 'Pending']]);
}));
router.get('/search', handle(async (req, res) => {
  const q = text(req.query.q, 100).toLowerCase(), has = (...f) => f.some((v) => String(v || '').toLowerCase().includes(q));
  if (q.length < 2) return ok(res, []);
  const [leaves, claims] = await Promise.all([req.erm('/leave/me', 'GET', undefined, 20000), req.erm('/allowance/my', 'GET', undefined, 20000)]);
  return ok(res, [
    ...list(leaves).map(leaveView).filter((r) => has(r.leaveType, r.permissionType, r.reason)).slice(0, 5).map((r) => ({ module: 'erm', kind: 'My leave', link: '/erm/leave-management', id: r._id, title: r.leaveType || 'Permission', sub: `${r.startDate || r.date} · ${r.status}` })),
    ...list(claims).map(claimView).filter((r) => has(r.type, r.fromLocation, r.toLocation)).slice(0, 5).map((r) => ({ module: 'erm', kind: 'My claim', link: '/erm/allowance', id: r._id, title: `${r.fromLocation} to ${r.toLocation}`, sub: `${r.date} · ${r.status}` })),
  ]);
}));

module.exports = router;
