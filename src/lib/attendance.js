// Attendance, leave and payslip rules, taken from the original HRMS and ERM. Everything here
// is plain calculation on records, so the figures an employee, a manager and HR see agree.
const { ymd, hm } = require('./dates');
const { HttpError } = require('./crud');

const START = '2026-07'; // attendance before the ERM went live is not counted
const HOLIDAYS = new Set((process.env.HOLIDAYS
  || '2026-01-01,2026-01-14,2026-01-15,2026-01-26,2026-03-14,2026-04-02,2026-04-14,2026-05-01,2026-08-15,2026-10-02,2026-10-20,2026-11-04,2026-12-25').split(',').map((s) => s.trim()));
const SHORT_DAY = 6.5;                  // leaving with fewer hours than this is a half day
const PETROL_RATE = 3.5;                // ₹ per km for employees on automatic petrol allowance
const FREE_LEAVES = 1, FREE_PERMISSIONS = 2, MAX_PERMISSION_HOURS = 2, HOURS_PER_LOP = 8;
const REQUEST_DAYS = 2;                 // attendance corrections: within two days of the date
const OFFICE = { lat: 13.0412, lng: 80.2127, radius: 200 };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const round2 = (n) => Math.round(n * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');
const minutes = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
const isTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s));
const isHoliday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay() === 0 || HOLIDAYS.has(iso);
const monthLabel = (m, y) => `${MONTHS[m - 1]} ${y}`;
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10);
function days(from, to) { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; }

// Month and year of a request, checked.
function monthOf(q) {
  const m = Number(q.month), y = Number(q.year);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y) || y < 2020 || y > 2100) throw new HttpError(400, 'Choose a month and year.');
  const from = `${y}-${pad(m)}-01`, last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { month: m, year: y, from, to: `${y}-${pad(m)}-${pad(last)}`, label: monthLabel(m, y) };
}

// Up to 10:00 is on time, up to 10:10 is late, after that the day counts as absent.
function checkInStatus(at) { const t = minutes(hm(at)); return t <= 600 ? 'present' : t <= 610 ? 'late' : 'absent'; }
const isLate = (at) => !!at && minutes(hm(new Date(at))) > 600;

function dayStatusAtCheckout(status, hours, hasPermission) { return hours < SHORT_DAY && !hasPermission ? 'halfday' : status; }

const isApproved = (l) => l.managerStatus === 'Approved' && l.status === 'approved';

// Attendance rows as they count: approved leave and permission laid over the day, and HR's
// own decision over both. Days on approved leave without a row get one.
function overlay(records, leaves, { from, to, now = new Date() }) {
  const rows = records.map((r) => {
    const o = r.toObject ? r.toObject() : { ...r };
    if (o.hrOverrideStatus) o.status = o.hrOverrideStatus === 'present' && isLate(o.checkIn) ? 'late' : o.hrOverrideStatus;
    return o;
  });
  const by = new Map(rows.map((r) => [`${r.employeeId}|${r.date}`, r]));
  const add = (l, date, status) => { const r = { _id: `${l._id}-${date}`, employeeId: l.employeeId, employeeName: l.employeeName, date, status, workedHours: 0, fromLeave: true }; rows.push(r); by.set(`${l.employeeId}|${date}`, r); return r; };
  for (const l of leaves.filter(isApproved)) {
    if (l.requestType === 'permission') {
      if (!l.date || l.date < from || l.date > to) continue;
      const open = now < new Date(`${l.date}T${l.endTime}:00+05:30`);
      const r = by.get(`${l.employeeId}|${l.date}`) || add(l, l.date, 'absent');
      r.hasPermission = true;
      if (!r.hrOverrideStatus && r.status !== 'leave') r.status = open ? 'permission' : r.checkIn ? 'present' : 'absent';
    } else {
      for (const date of days(l.startDate < from ? from : l.startDate, l.endDate > to ? to : l.endDate)) {
        const r = by.get(`${l.employeeId}|${date}`);
        if (!r) add(l, date, 'leave').leaveType = l.leaveType;
        else if (!r.hrOverrideStatus) { r.status = 'leave'; r.leaveType = l.leaveType; }
      }
    }
  }
  return rows;
}

// One person's month. Sundays and holidays count as present; a working day that has passed
// without any entry counts as absent.
function summarise(rows, leaves, { month, year, from, to }, today = ymd()) {
  const s = { present: 0, absent: 0, late: 0, permission: 0, halfday: 0, leave: 0, holiday: 0, workdaysElapsed: 0, workedHours: 0 };
  if (from.slice(0, 7) < START) return s;
  for (const r of rows) { if (s[r.status] !== undefined) s[r.status] += 1; s.workedHours += r.workedHours || 0; }
  if (from <= today) for (const d of days(from, to < today ? to : today)) s[isHoliday(d) ? 'holiday' : 'workdaysElapsed'] += 1;
  s.absent = Math.max(0, s.workdaysElapsed - (s.present + s.late + s.halfday + s.permission + s.leave));
  s.present += s.holiday;
  s.permission = leaves.filter((l) => l.requestType === 'permission' && l.status === 'approved' && l.date >= from && l.date <= to).length;
  s.workedHours = round2(s.workedHours);
  return { ...s, month, year };
}

// Loss of pay for the HR report: one leave day and two permissions a month are free, six late
// arrivals are a day (three are half), and absent and half days count.
const lossOfPay = (s) => ({
  lop: Math.max(0, s.leave - 1) + s.absent + Math.floor(s.late / 6) + s.halfday,
  halfLop: Math.max(0, s.permission - 2) + (s.late % 6 >= 3 ? 1 : 0),
});

// What an employee has used of this month's allowance, counting requests still waiting.
function policy(leaves, lateCount, { from, to }) {
  let leaveUsed = 0, permissionsUsed = 0, excess = 0;
  for (const l of leaves.filter((x) => ['pending', 'approved'].includes(x.status))) {
    if (l.requestType === 'permission') {
      if (l.date < from || l.date > to) continue;
      permissionsUsed += 1; excess += Math.max(0, (l.durationHours || 0) - MAX_PERMISSION_HOURS);
    } else leaveUsed += days(l.startDate, l.endDate).filter((d) => d >= from && d <= to).length * (l.isHalfDay ? 0.5 : 1);
  }
  return {
    leaveUsed, permissionsUsed, lateCount, leaveAllowed: FREE_LEAVES, permissionsAllowed: FREE_PERMISSIONS,
    leaveBalance: Math.max(0, FREE_LEAVES - leaveUsed), permissionBalance: Math.max(0, FREE_PERMISSIONS - permissionsUsed),
    lopDays: round2(Math.max(0, leaveUsed - FREE_LEAVES) + Math.max(0, permissionsUsed - FREE_PERMISSIONS) * 0.5 + excess / HOURS_PER_LOP + Math.floor(lateCount / 3) * 0.5),
  };
}

const EARNINGS = ['basicSalary', 'hraAllowance', 'performanceBonus', 'otherEarnings'];
const DEDUCTIONS = ['incomeTax', 'providentFund', 'healthInsurance', 'lopDeduction', 'otherDeductions'];
function totals(earnings = {}, deductions = {}) {
  const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, Number(o[k]) || 0]));
  const e = pick(earnings, EARNINGS), d = pick(deductions, DEDUCTIONS), sum = (o) => round2(Object.values(o).reduce((a, b) => a + b, 0));
  return { earnings: e, deductions: d, totalGross: sum(e), totalDeductions: sum(d), netPay: round2(sum(e) - sum(d)) };
}
// The official payslip: salary split evenly into Basic + DA and HRA, less PF and Professional
// Tax. Loss of pay is reported, not deducted.
function payslipFor(emp) {
  const salary = Number(emp.salary) || 0, basic = Math.round(salary / 2);
  return totals({ basicSalary: basic, hraAllowance: salary - basic }, { providentFund: emp.pf, otherDeductions: emp.professionalTax });
}

function km(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
// Distance of a day: along the recorded positions, else straight from check-in to check-out.
function distance(pings, rec = {}) {
  if (pings.length >= 2) return { km: round2(pings.slice(1).reduce((s, p, i) => s + km(pings[i], p), 0)), source: 'gps' };
  if (rec.checkInAt && rec.checkInAt.lat && rec.checkOutAt && rec.checkOutAt.lat) return { km: round2(km(rec.checkInAt, rec.checkOutAt)), source: 'pins' };
  return { km: 0, source: 'none' };
}
const inOffice = (p) => km(p, OFFICE) * 1000 <= OFFICE.radius;
function point(b) {
  const lat = Number(b && b.lat), lng = Number(b && b.lng);
  if (!b || b.lat == null || b.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng, accuracy: Number(b.accuracy) || undefined };
}

module.exports = {
  PETROL_RATE, MAX_PERMISSION_HOURS, REQUEST_DAYS, OFFICE, MONTHS, round2, minutes, isDate, isTime, isHoliday, monthLabel, addDays, days, monthOf,
  checkInStatus, isLate, dayStatusAtCheckout, isApproved, overlay, summarise, lossOfPay, policy, totals, payslipFor, distance, inOffice, point,
};
