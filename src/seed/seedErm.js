const Attendance = require('../models/erm/Attendance');
const Leave = require('../models/erm/Leave');
const Allowance = require('../models/erm/Allowance');
const Complaint = require('../models/erm/Complaint');
const Payslip = require('../models/erm/Payslip');
const AttendanceRequest = require('../models/erm/AttendanceRequest');

const today = new Date().toISOString().slice(0, 10);
const month = new Date().toISOString().slice(0, 7);

const ATTENDANCE = [
  { employeeId: 'EMP-1003', employeeName: 'Sathish R', date: `${month}-01`, location: 'office', workedHours: 9, status: 'present' },
  { employeeId: 'EMP-1003', employeeName: 'Sathish R', date: `${month}-02`, location: 'remote', workedHours: 8, status: 'present' },
  { employeeId: 'EMP-1005', employeeName: 'Suresh A', date: today, location: 'office', workedHours: 8.5, status: 'late' },
];
const LEAVES = [
  { employeeId: 'EMP-1003', employeeName: 'Sathish R', requestType: 'leave', leaveType: 'Casual Leave', startDate: today, endDate: today, daysCount: 1, reason: 'Personal work', managerStatus: '', status: 'pending' },
  { employeeId: 'EMP-1005', employeeName: 'Suresh A', requestType: 'permission', permissionType: 'Medical', date: today, startTime: '14:00', endTime: '16:00', durationHours: 2, reason: 'Doctor appointment', managerStatus: 'Approved', status: 'pending' },
];
const ALLOWANCES = [
  { employeeId: 'EMP-1003', employeeName: 'Sathish R', type: 'travel', purpose: 'Client Meeting', fromLocation: 'Coimbatore Office', toLocation: 'Krishnan Moorthy Site', date: today, transport: 'Car', distance: 42, amount: 630, managerStatus: '', status: 'pending' },
  { employeeId: 'EMP-1005', employeeName: 'Suresh A', type: 'petrol', purpose: 'Site Visit', fromLocation: 'Madurai Office', toLocation: 'API Dome Site', date: today, transport: 'Bike', distance: 18, amount: 90, managerStatus: 'Approved', status: 'pending' },
];
const COMPLAINTS = [
  { employeeId: 'EMP-1003', employeeName: 'Sathish R', subject: 'Laptop running slow', description: 'Site laptop needs an upgrade or servicing.', priority: 'medium', status: 'open' },
];
const PAYSLIPS = [
  { employeeId: 'EMP-1003', employeeName: 'Sathish R', month: 11, year: 2026, monthLabel: 'November 2026', earnings: { basicSalary: 30000, hraAllowance: 8000, performanceBonus: 2000, otherEarnings: 2000 }, deductions: { incomeTax: 1500, providentFund: 0, healthInsurance: 500, lopDeduction: 0, otherDeductions: 0 }, totalGross: 42000, totalDeductions: 2000, netPay: 40000, status: 'processed' },
];
const ATT_REQUESTS = [
  { employeeId: 'EMP-1005', employeeName: 'Suresh A', date: `${month}-03`, requestType: 'missing-checkout', reason: 'Forgot to check out after site work', expectedCheckOut: '18:30', status: 'pending', managerStatus: '' },
];

async function up(Model, docs, match) { let n = 0; for (const d of docs) { if (await Model.findOne(match(d))) continue; await Model.create(d); n++; } return n; }
async function seedErm() {
  return {
    attendance: await up(Attendance, ATTENDANCE, (d) => ({ employeeId: d.employeeId, date: d.date })),
    leaves: (await Leave.countDocuments()) ? 0 : (await Leave.insertMany(LEAVES)).length,
    allowances: (await Allowance.countDocuments()) ? 0 : (await Allowance.insertMany(ALLOWANCES)).length,
    complaints: (await Complaint.countDocuments()) ? 0 : (await Complaint.insertMany(COMPLAINTS)).length,
    payslips: await up(Payslip, PAYSLIPS, (d) => ({ employeeId: d.employeeId, month: d.month, year: d.year })),
    attendanceRequests: (await AttendanceRequest.countDocuments()) ? 0 : (await AttendanceRequest.insertMany(ATT_REQUESTS)).length,
  };
}
module.exports = { seedErm };
