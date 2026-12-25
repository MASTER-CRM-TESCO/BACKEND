const Employee = require('../models/hrms/Employee');
const Attendance = require('../models/hrms/Attendance');
const LeaveRequest = require('../models/hrms/LeaveRequest');
const Department = require('../models/hrms/Department');
const Designation = require('../models/hrms/Designation');
const Announcement = require('../models/hrms/Announcement');

const today = new Date().toISOString().slice(0, 10);

const DEPARTMENTS = [
  { name: 'Sales', manager: 'Praga', status: 'Active', color: '#6366F1', count: 8 },
  { name: 'Design', manager: 'Karthick M', status: 'Active', color: '#10B981', count: 5 },
  { name: 'Execution', manager: 'Sathish', status: 'Active', color: '#F59E0B', count: 6 },
  { name: 'Procurement', manager: 'Purchase Head', status: 'Active', color: '#EF4444', count: 3 },
  { name: 'Admin & HR', manager: 'HR Admin', status: 'Active', color: '#8B5CF6', count: 2 },
];
const DESIGNATIONS = [
  { title: 'Sales Coordinator', dept: 'Sales', minSalary: 25000, maxSalary: 40000 },
  { title: 'Structural Engineer', dept: 'Design', minSalary: 35000, maxSalary: 60000 },
  { title: 'Site Engineer', dept: 'Execution', minSalary: 30000, maxSalary: 55000 },
  { title: 'Purchase Manager', dept: 'Procurement', minSalary: 40000, maxSalary: 70000 },
];
const EMPLOYEES = [
  { employeeId: 'EMP-1001', firstName: 'Praga', lastName: 'K', email: 'praga@tescostructures.com', phone: '9840100001', departmentName: 'Sales', designationTitle: 'Sales Manager', employmentType: 'Full-time', joiningDate: '2023-04-01', salary: 55000, status: 'Active', role: 'manager' },
  { employeeId: 'EMP-1002', firstName: 'Karthick', lastName: 'M', email: 'karthick@tescostructures.com', phone: '9840100002', departmentName: 'Design', designationTitle: 'Structural Engineer', employmentType: 'Full-time', joiningDate: '2023-06-15', salary: 48000, status: 'Active', role: 'manager' },
  { employeeId: 'EMP-1003', firstName: 'Sathish', lastName: 'R', email: 'sathish@tescostructures.com', phone: '9840100003', departmentName: 'Execution', designationTitle: 'Site Engineer', employmentType: 'Full-time', joiningDate: '2024-01-10', salary: 42000, status: 'Active', role: 'employee' },
  { employeeId: 'EMP-1004', firstName: 'Megana', lastName: 'S', email: 'megana@tescostructures.com', phone: '9840100004', departmentName: 'Sales', designationTitle: 'Sales Coordinator', employmentType: 'Full-time', joiningDate: '2024-08-01', salary: 32000, status: 'On Leave', role: 'employee' },
  { employeeId: 'EMP-1005', firstName: 'Suresh', lastName: 'A', email: 'suresh@tescostructures.com', phone: '9840100005', departmentName: 'Execution', designationTitle: 'Site Engineer', employmentType: 'Full-time', joiningDate: '2024-03-20', salary: 40000, status: 'Active', role: 'employee' },
];
const ATTENDANCE = [
  { employeeId: 'EMP-1001', employeeName: 'Praga K', date: today, checkIn: '09:02', checkOut: '18:30', workHours: '9h', status: 'On Time' },
  { employeeId: 'EMP-1002', employeeName: 'Karthick M', date: today, checkIn: '09:48', checkOut: '18:40', workHours: '8h', status: 'Late' },
  { employeeId: 'EMP-1003', employeeName: 'Sathish R', date: today, checkIn: '--:--', checkOut: '--:--', workHours: '--', status: 'Absent' },
];
const LEAVES = [
  { employeeId: 'EMP-1004', employeeName: 'Megana S', type: 'Annual Leave', fromDate: today, toDate: today, duration: '1 day', reason: 'Family function', status: 'Pending' },
  { employeeId: 'EMP-1005', employeeName: 'Suresh A', type: 'Sick Leave', fromDate: '2026-12-18', toDate: '2026-12-19', duration: '2 days', reason: 'Fever', status: 'Approved' },
];
const ANNOUNCEMENTS = [
  { title: 'Year-End Review Schedule', description: 'Performance reviews for all departments begin 5 January 2027. HR will share slot bookings this week.', category: 'HR', priority: 'High', postedBy: 'HR Admin', isPinned: true },
  { title: 'Office Closed — Pongal', description: 'The office will remain closed 14–16 January 2027 for Pongal. Site teams follow the separate roster.', category: 'Holiday', priority: 'Normal', postedBy: 'HR Admin' },
];

async function up(Model, docs, key) { let n = 0; for (const d of docs) { if (await Model.findOne({ [key]: d[key] })) continue; await Model.create(d); n++; } return n; }
async function seedHrms() {
  return {
    departments: await up(Department, DEPARTMENTS, 'name'),
    designations: await up(Designation, DESIGNATIONS, 'title'),
    employees: await up(Employee, EMPLOYEES, 'employeeId'),
    attendance: (await Attendance.countDocuments({ date: today })) ? 0 : (await Attendance.insertMany(ATTENDANCE)).length,
    leaveRequests: (await LeaveRequest.countDocuments()) ? 0 : (await LeaveRequest.insertMany(LEAVES)).length,
    announcements: await up(Announcement, ANNOUNCEMENTS, 'title'),
  };
}
module.exports = { seedHrms };
