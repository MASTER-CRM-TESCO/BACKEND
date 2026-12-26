// The original HRMS answers in the words and layouts of its own pages. These turn its records
// into the shape Master CRM's HRMS pages use. Plain conversions, no requests.
const { ymd } = require('./dates');
const A = require('./attendance');

const list = (v) => (Array.isArray(v) ? v : (v && (v.items || v.data)) || []);
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
const low = (s) => String(s || '').trim().toLowerCase();
const same = (a, b) => low(a) === low(b);
const idOf = (v) => String(v || '').trim().toUpperCase();
// Dates arrive as 2026-08-05, as 05/08/2026 or 05-08-2026, or as a full timestamp.
function iso(v) {
  const s = String(v || ''), m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/.exec(s);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : s.slice(0, 10);
}
const fullName = (e) => [e.firstName, e.lastName].filter(Boolean).join(' ').trim() || e.name || '';
const isWorking = (e) => !['terminated', 'inactive', 'resigned'].includes(low(e.status));
// The name of a linked department or designation; the copy kept on the person may be out of date.
const label = (ref, key, copy) => { const v = ref && typeof ref === 'object' ? ref[key] : ''; return (v && v !== '—' ? v : copy) || ''; };

// ---- people. Only these fields leave the server: never a password or bank details.
const employee = (e) => ({
  ...pick(e, ['_id', 'employeeId', 'firstName', 'lastName', 'username', 'email', 'phone', 'dob', 'gender', 'bloodGroup', 'assignedTo', 'employmentType', 'pfAccountNumber', 'uan', 'petrolEligible']),
  address: pick(e.address || {}, ['street', 'city', 'state', 'country', 'zipCode']), education: pick(e.education || {}, ['degree', 'university', 'fieldOfStudy', 'graduationYear']),
  departmentName: label(e.department, 'name', e.departmentName), designationTitle: label(e.designation, 'title', e.designationTitle),
  role: e.role || 'employee', status: e.status || 'Active', joiningDate: iso(e.joiningDate), salary: Number(e.salary) || 0, pf: Number(e.pf) || 0, professionalTax: Number(e.professionalTax) || 0,
});
const asset = (a) => ({ ...pick(a, ['_id', 'assetId', 'type', 'employeeId', 'condition', 'status', 'notes']), name: a.assetName, serial: a.serialNo, emp: a.employeeName, issuedDate: a.issuedDate ? ymd(new Date(a.issuedDate)) : '', returnedDate: a.returnedDate ? ymd(new Date(a.returnedDate)) : '' });
// Announcements written in ERM have their category in small letters.
const title = (s) => (same(s, 'hr') ? 'HR' : String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1));
const announcement = (a) => ({
  ...pick(a, ['_id', 'title', 'isPinned', 'publishDate', 'createdAt']), category: title(a.category) || 'General', priority: title(a.priority) || 'Normal', description: a.description || a.body || '', postedBy: a.postedBy || a.createdByName || 'HR',
  attachments: list(a.attachments).map((f, i) => ({ id: `${a._id}-${i}`, name: f.name || `File ${i + 1}`, size: f.size, type: f.mimeType, path: `/hrms/announcements/${a._id}/files/${i}` })),
});

// ---- attendance
const STATUS = { 'on time': 'present', present: 'present', late: 'late', absent: 'absent', leave: 'leave', permission: 'permission', 'half day': 'halfday', halfday: 'halfday' };
const clockMinutes = (s) => { const m = /^(\d{1,2}):(\d{2})\s*([AP])M$/i.exec(String(s || '')); return m ? (Number(m[1]) % 12 + (m[3].toUpperCase() === 'P' ? 12 : 0)) * 60 + Number(m[2]) : null; };
const pad = (n) => String(n).padStart(2, '0');
const DAY = 1440, INDIA = 330;
// The original writes times in its server's own time zone. Comparing one written time with the
// exact time of the same check-in gives that server's distance from UTC in minutes.
function clockOffset(written, exact) {
  const w = clockMinutes(written), d = new Date(exact);
  if (w == null || !exact || Number.isNaN(d.getTime())) return null;
  const off = (w - (d.getUTCHours() * 60 + d.getUTCMinutes()) + DAY) % DAY;
  return off % 15 ? null : off;
}
function exactTime(written, date, offset) {
  const w = clockMinutes(written);
  if (w == null || offset == null) return null;
  const t = (w - offset + INDIA + 2 * DAY) % DAY;
  return `${date}T${pad(Math.floor(t / 60))}:${pad(t % 60)}:00+05:30`;
}
const hours = (s) => { const m = /(\d+)h(?:\s*(\d+)m)?/.exec(String(s || '')); return m ? A.round2(Number(m[1]) + Number(m[2] || 0) / 60) : 0; };
const day = (offset) => (r) => ({
  _id: r._id, employeeId: r.employeeId, name: r.employeeName, date: r.date, checkedIn: clockMinutes(r.checkIn) != null,
  checkIn: exactTime(r.checkIn, r.date, offset), checkOut: exactTime(r.checkOut, r.date, offset), workedHours: hours(r.workHours),
  status: STATUS[low(r.status)] || 'present', hasPermission: !!r.hasPermission, hrOverride: !!r._hrOverridden,
});
// The original writes approved leave as "Absent"; HR's own mark and a check-in both count more.
function withLeave(row, leaves) {
  if (row.status !== 'absent' || row.checkedIn || row.hrOverride) return row;
  const l = leaves.find((x) => x.requestType === 'leave' && x.status === 'approved' && x.employeeId === row.employeeId && x.startDate <= row.date && x.endDate >= row.date);
  return l ? { ...row, status: 'leave', leaveType: l.leaveType } : row;
}

// ---- requests from employees
const decided = (r) => ({ _id: r._id, employeeId: r.employeeId, employeeName: r.employeeName || r.empName || (r.employee && r.employee.name) || '', designation: r.designation || (r.employee && r.employee.designation) || '', department: r.department || (r.employee && r.employee.department) || '', status: low(r.status) || 'pending', managerStatus: r.managerStatus || '', managerStatusBy: r.managerStatusBy || '', managerComment: r.managerComment || '', hrComment: r.hrComment || '', reviewedBy: r.reviewedBy || '', createdAt: r.createdAt });
function leave(r) {
  const permission = r.kind === 'permission' || r.requestType === 'permission', half = low(r.duration) === 'half day', n = parseFloat(r.duration) || 0;
  const [, startTime = '', endTime = ''] = /\(([\d:]+|--) - ([\d:]+|--)\)/.exec(r.date || '') || [];
  return {
    ...decided(r), requestType: permission ? 'permission' : 'leave', reason: r.reason || '',
    ...(permission ? { permissionType: String(r.leaveType || 'Permission').replace(/ Permission$/, ''), date: iso(r.permissionDate), startTime, endTime, durationHours: n }
      : { leaveType: r.leaveType || 'Leave', startDate: iso(r.startDate), endDate: iso(r.endDate || r.startDate), isHalfDay: half, daysCount: half ? 0.5 : n }),
  };
}
function claim(r, kind) {
  const amount = Number(r.amount) || 0, status = low(r.status) || 'pending';
  return {
    ...decided(r), type: kind, date: iso(r.date), fromLocation: r.from || '', toLocation: r.to || '', distance: Number(r.distance) || 0, distanceSource: r.distanceSource || '', notes: r.notes || '', amountComment: r.amountComment || '', amount,
    approvedAmount: Number(r.approvedAmount) || (status === 'approved' && !Number(r.rejectedAmount) ? amount : 0), rejectedAmount: status === 'rejected' ? amount : Number(r.rejectedAmount) || 0,
  };
}
const correction = (r) => ({ ...decided(r), requestType: r.requestType || 'regularize', date: iso(r.date), reason: r.reason || '' });
const complaint = (r) => ({ ...decided(r), subject: r.subject || '', description: r.description || '', status: low(r.status).replace(/\s+/g, '-') || 'open', priority: low(r.priority) || 'medium', hrResponse: r.hrResponse || '', respondedAt: r.respondedAt });

const payslip = (p) => ({ ...pick(p, ['_id', 'month', 'year', 'monthLabel', 'totalGross', 'totalDeductions', 'netPay', 'createdAt']), status: low(p.status) || 'processed', earnings: p.earnings || {}, deductions: p.deductions || {}, employeeId: (p.user && p.user.employeeId) || p.employeeId || '', employeeName: (p.user && fullName(p.user)) || '' });

module.exports = { list, pick, low, same, idOf, iso, fullName, isWorking, employee, asset, announcement, clockOffset, day, withLeave, leave, claim, correction, complaint, payslip };
