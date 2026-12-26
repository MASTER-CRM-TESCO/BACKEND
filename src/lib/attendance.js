// Attendance and payslip rules shared by the HRMS and ERM pages, taken from the originals.
// Plain calculation on records that the original servers send.
const { ymd, hm } = require('./dates');
const { HttpError } = require('./crud');

const HOLIDAYS = new Set((process.env.HOLIDAYS
  || '2026-01-01,2026-01-14,2026-01-15,2026-01-26,2026-03-14,2026-04-02,2026-04-14,2026-05-01,2026-08-15,2026-10-02,2026-10-20,2026-11-04,2026-12-25').split(',').map((s) => s.trim()));
const MAX_PERMISSION_HOURS = 2;         // longest permission in one request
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

const isLate = (at) => !!at && minutes(hm(new Date(at))) > 600;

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
const inOffice = (p) => km(p, OFFICE) * 1000 <= OFFICE.radius;
function point(b) {
  const lat = Number(b && b.lat), lng = Number(b && b.lng);
  if (!b || b.lat == null || b.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng, accuracy: Number(b.accuracy) || undefined };
}

module.exports = { MAX_PERMISSION_HOURS, REQUEST_DAYS, OFFICE, round2, minutes, isDate, isTime, isHoliday, monthLabel, days, monthOf, overlay, totals, payslipFor, inOffice, point };
