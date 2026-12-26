// Reads the payroll sheet HR prepares each month (.xlsx or .csv) and turns it into payslips to
// review. Two layouts are recognised from their column titles, as in the original HRMS:
//   employee  Name, Designation, Present Days, Salary Advance, … Salary Amount. The payslip
//             comes from the employee's own salary; the sheet's amount is only compared.
//   labour    Employee Name, Working Days, Per Day Salary, OT Amount, Total Amount. Wages are
//             days × rate, overtime is added.
const { totals, payslipFor } = require('./attendance');
const { HttpError } = require('./crud');
const { inr } = require('./money');

const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// "27DAYS" → 27, "2(5,11oct)" → 2, "5,000" → 5000
function firstNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const m = String(v == null ? '' : v).replace(/,(?=\d{2,3}\b)/g, '').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : 0;
}

const isName = (h) => ['name', 'employee name', 'emp name'].includes(h);
const COLUMNS = {
  employee: {
    name: isName, designation: (h) => h.includes('designation'), days: (h) => h.includes('present'),
    remaining: (h) => h.includes('remaining'), amount: (h) => h.includes('salary amount'),
  },
  labour: {
    name: isName, designation: (h) => h.includes('designation'), days: (h) => h.includes('working day'), rate: (h) => h.includes('per day'),
    ot: (h) => h.includes('ot') && h.includes('amount') && !h.includes('total'), amount: (h) => h.includes('total amount') || h === 'total',
  },
};
const SIGNS = {
  employee: [/permission/, /present/, /absent/, /carry forward/, /salary advance/, /remaining/, /salary amount/],
  labour: [/working day/, /per day/, /\bot\b.*amount/, /total amount/, /^lop$/],
};
function layoutOf(cells) {
  const h = cells.map(norm), score = (k) => SIGNS[k].filter((re) => h.some((x) => re.test(x))).length;
  const e = score('employee'), l = score('labour');
  if (l >= 2 && l >= e) return 'labour';
  return e >= 2 ? 'employee' : null;
}

function matchEmployee(employees, name, designation) {
  const n = norm(name), full = (e) => norm(`${e.firstName || ''} ${e.lastName || ''}`);
  const byId = employees.find((e) => norm(e.employeeId) === n);
  if (byId) return byId;
  let hits = employees.filter((e) => full(e) === n);
  if (!hits.length) hits = employees.filter((e) => full(e).startsWith(`${n} `) || n.startsWith(`${full(e)} `));
  if (hits.length < 2) return hits[0] || null;
  const same = hits.filter((e) => norm(e.designationTitle) === norm(designation));
  return same.length === 1 ? same[0] : null; // still two people: HR chooses
}

// The payslip for one line, once the employee is known. Also used when HR assigns a line by hand.
function payslipOf(type, raw, emp) {
  const flags = [];
  if (type === 'labour') {
    const wages = Math.round(raw.days * raw.rate), pay = wages + raw.ot;
    if (raw.rate <= 0) flags.push('Per Day Salary is 0 in the report.');
    if (raw.amount > 0 && Math.abs(raw.amount - pay) > 1) flags.push(`Report total ${inr(raw.amount)} is not days × rate + OT, which is ${inr(pay)}.`);
    return { flags, ...totals({ basicSalary: wages, hraAllowance: raw.ot }, { providentFund: emp.pf, otherDeductions: emp.professionalTax }) };
  }
  const slip = payslipFor(emp);
  if (!slip.totalGross) flags.push('No salary on the employee record.');
  if (raw.amount > 0 && Math.abs(raw.amount - slip.netPay) > 1) flags.push(`Report salary ${inr(raw.amount)} differs from the salary structure, which gives ${inr(slip.netPay)}.`);
  return { flags, ...slip };
}

function parseCsv(text) {
  const rows = [[]]; let cell = '', quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ',') { rows[rows.length - 1].push(cell); cell = ''; }
    else if (c === '\n') { rows[rows.length - 1].push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
    else cell += c;
  }
  rows[rows.length - 1].push(cell);
  return rows;
}
async function readSheetRows(buffer) {
  if (buffer[0] === 0x50 && buffer[1] === 0x4b) { // a zip file, so .xlsx
    try { return await require('read-excel-file/node').readSheet(buffer); } catch { throw new HttpError(400, 'Could not read the file. Save it again as .xlsx or .csv and retry.'); }
  }
  if (buffer.includes(0)) throw new HttpError(400, 'Choose an .xlsx or .csv file. Old .xls files must be saved as .xlsx first.');
  return parseCsv(buffer.toString('utf8'));
}

async function parseReport(buffer, employees) {
  const sheet = (await readSheetRows(buffer)).map((r) => r.map((c) => (c == null ? '' : c)));
  const at = sheet.slice(0, 15).findIndex((r) => layoutOf(r));
  if (at < 0) throw new HttpError(422, 'This report was not recognised. An employee report needs columns such as Present Days and Salary Amount; a labour report needs Working Days, Per Day Salary and Total Amount.');
  const type = layoutOf(sheet[at]), col = {};
  sheet[at].forEach((c, i) => { for (const [k, test] of Object.entries(COLUMNS[type])) if (col[k] === undefined && test(norm(c))) col[k] = i; });
  if (col.name === undefined) throw new HttpError(422, 'The report has no Name column.');
  const get = (r, k) => (col[k] === undefined ? '' : r[col[k]] ?? '');
  const rows = sheet.slice(at + 1)
    .filter((r) => norm(get(r, 'name')) && !/^totals?$/.test(norm(get(r, 'name'))) && Object.values(col).filter((i) => String(r[i] ?? '').trim()).length >= 2)
    .map((r, i) => {
      const name = String(get(r, 'name')).trim(), designation = String(get(r, 'designation')).trim();
      const raw = { days: firstNum(get(r, 'days')), amount: firstNum(get(r, 'amount')), rate: firstNum(get(r, 'rate')), ot: firstNum(get(r, 'ot')), remaining: firstNum(get(r, 'remaining')) };
      const emp = matchEmployee(employees, name, designation);
      return { line: i, name, designation, paidDays: raw.days, raw, employeeId: emp ? emp.employeeId : '', ...(emp ? payslipOf(type, raw, emp) : { flags: [] }) };
    });
  if (!rows.length) throw new HttpError(422, 'The report has column titles but no employees.');
  return { type, rows };
}

module.exports = { parseReport, payslipOf, parseCsv, layoutOf, matchEmployee, firstNum };
