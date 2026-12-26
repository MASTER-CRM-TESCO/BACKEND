// Payslip and attendance rules, and reading an uploaded payroll report. Nothing here needs a server.
const A = require('../src/lib/attendance');
const { parseReport } = require('../src/lib/payrollReport');

const staff = [
  { employeeId: 'T1', firstName: 'Mala', lastName: 'M', salary: 50000 },
  { employeeId: 'T2', firstName: 'Ravi', lastName: 'K', salary: 30000, pf: 1800, professionalTax: 200, designationTitle: 'Clerk' },
];
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  ✓', n); pass++; } else { console.log('  ✗', n); fail++; } };

(async () => {
  const L = { _id: 'l', employeeId: 'T2', requestType: 'leave', startDate: '2026-12-22', endDate: '2026-12-23', managerStatus: 'Approved' }, range = { from: '2026-12-01', to: '2026-12-31' };
  ok('leave counts only after both approvals', A.overlay([], [{ ...L, status: 'pending' }], range).length === 0 && A.overlay([], [{ ...L, status: 'approved' }], range).length === 2);
  ok('HR mark wins over leave', A.overlay([{ employeeId: 'T2', date: '2026-12-22', status: 'absent', hrOverrideStatus: 'present' }], [{ ...L, status: 'approved' }], range)[0].status === 'present');
  ok('payslip: half basic, half HRA, less PF and tax', A.payslipFor({ salary: 30000, pf: 1800, professionalTax: 200 }).netPay === 28000);
  const csv = await parseReport(Buffer.from('Tesco,,\nName,Designation,Present Days,Salary Advance,Salary Amount\nRavi K,Clerk,27DAYS,0,"28,000"\nUnknown,Clerk,20,0,5\nTotal,,,,1\n'), staff);
  ok('employee report read, unknown name left for HR', csv.type === 'employee' && csv.rows.length === 2 && csv.rows[0].employeeId === 'T2' && csv.rows[0].flags.length === 0 && !csv.rows[1].employeeId);
  const lab = await parseReport(Buffer.from('Employee Name,Working Days,Per Day Salary,OT Amount,Total Amount\nRavi K,10,500,250,5250\n'), staff);
  ok('labour report: days × rate + overtime', lab.type === 'labour' && lab.rows[0].totalGross === 5250 && lab.rows[0].flags.length === 0);

  console.log(`\n[payroll_rules.test] ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
