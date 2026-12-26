// Sample staff records for development. They belong to the accounts in seed.js.
const Employee = require('../models/hrms/Employee');
const Department = require('../models/hrms/Department');
const Designation = require('../models/hrms/Designation');
const Announcement = require('../models/hrms/Announcement');
const User = require('../models/User');
const { linkLogin } = require('../lib/staff');

const DEPARTMENTS = [
  { name: 'Sales', manager: 'Saleem Khan' }, { name: 'Design', manager: 'Karthick M' }, { name: 'Execution', manager: '' },
  { name: 'Purchase', manager: '' }, { name: 'HRM', manager: '' }, { name: 'Software Development', manager: 'Praveenraja P' },
];
const DESIGNATIONS = [
  { title: 'Sales Head', dept: 'Sales' }, { title: 'BD Manager', dept: 'Sales' }, { title: 'Sales Coordinator', dept: 'Sales', minSalary: 25000, maxSalary: 40000 },
  { title: 'Senior Structural Engineer', dept: 'Design' }, { title: 'Design Engineer', dept: 'Design' }, { title: 'Site Engineer', dept: 'Execution' },
  { title: 'Purchase Manager', dept: 'Purchase' }, { title: 'HR Administrator', dept: 'HRM' }, { title: 'Web Developer', dept: 'Software Development' },
];
const E = (employeeId, firstName, lastName, email, departmentName, designationTitle, salary, more) => ({
  employeeId, firstName, lastName, email, departmentName, designationTitle, salary, username: email.split('@')[0], phone: `98401${employeeId.replace(/\D/g, '').padStart(5, '0')}`, joiningDate: '2025-06-02', employmentType: 'Full-time', ...more,
});
const EMPLOYEES = [
  E('TES010', 'Saleem', 'Khan', 'salestescostructures@gmail.com', 'Sales', 'Sales Head', 70000, { role: 'manager' }),
  E('TES011', 'Praveenraja', 'P', 'praveenraja@tescostructures.com', 'Sales', 'BD Manager', 55000, { role: 'manager', assignedTo: 'Saleem Khan' }),
  E('TES012', 'Indhumathi', 'T', 'indhumathi@tescostructures.com', 'Sales', 'Sales Coordinator', 32000, { assignedTo: 'Praveenraja P' }),
  E('TES054', 'Karthick', 'M', 'karthick@tescostructures.com', 'Design', 'Senior Structural Engineer', 60000, { role: 'manager' }),
  E('TES007', 'Yasar Arafath', 'A', 'yasar@tescostructures.com', 'Design', 'Design Engineer', 38000, { assignedTo: 'Karthick M' }),
  E('TES021', 'Mugesh', '', 'mugesh@tescostructures.com', 'Execution', 'Site Engineer', 36000),
  E('TES030', 'HR', 'Admin', 'hr@tescostructures.com', 'HRM', 'HR Administrator', 40000),
  E('TES047', 'Monica', 'R', 'monica.tescodigitals@gmail.com', 'Software Development', 'Web Developer', 30000, { assignedTo: 'Praveenraja P', pf: 1800, professionalTax: 200 }),
];
const ANNOUNCEMENTS = [
  { title: 'Year-End Review Schedule', description: 'Performance reviews for all departments begin in January. HR will share the slots this week.', category: 'General', priority: 'High', postedBy: 'HR Admin', isPinned: true, publishDate: new Date() },
];

async function up(Model, docs, key) { let n = 0; for (const d of docs) { if (await Model.findOne({ [key]: d[key] })) continue; await Model.create(d); n++; } return n; }
async function seedHrms() {
  const made = { departments: await up(Department, DEPARTMENTS, 'name'), designations: await up(Designation, DESIGNATIONS, 'title'), employees: await up(Employee, EMPLOYEES, 'employeeId'), announcements: await up(Announcement, ANNOUNCEMENTS, 'title') };
  // One manager and one employee can sign in to ERM.
  for (const id of ['TES011', 'TES047']) {
    const user = await User.findOne({ employeeId: id }), emp = await Employee.findOne({ employeeId: id });
    if (user && emp) await linkLogin(user, emp);
  }
  return made;
}
module.exports = { seedHrms };
