const Project = require('../models/execution/Project');
const Handover = require('../models/execution/Handover');
const Material = require('../models/execution/MaterialRequest');
const Engineer = require('../models/execution/Engineer');

const PROJECTS = [
  { id: 'PRJ-1001', projectName: 'PEB', clientName: 'SAMPLE', location: 'CHENNAI', engineerName: 'SATHISH', priority: 'Urgent', status: 'Work In Progress', lastUpdate: '18-11-2026', dueDate: '30-11-2026' },
  { id: 'PRJ-1002', projectName: 'tensile', clientName: 'suresh', location: 'ecr', engineerName: 'SURESH', priority: 'High', status: 'Work In Progress', lastUpdate: '19-11-2026', dueDate: '31-01-2027' },
  { id: 'PRJ-1003', projectName: 'TENSILE', clientName: 'EXAMPLE', location: 'TRICHY', engineerName: 'SATHISH', priority: 'High', status: 'Work In Progress', lastUpdate: '02-12-2026', dueDate: '30-11-2026' },
  { id: 'PRJ-1004', projectName: 'fghj', clientName: 'wertyu', location: 'fghj', engineerName: 'MUGESH', priority: 'Medium', status: 'Work In Progress', lastUpdate: '17-12-2026', dueDate: '29-01-2027' },
];
const HANDOVERS = [
  { ref: 'HO-2026-010', projectName: 'Tensile fabric structure — add-on', clientName: 'Mr. John Prabhakaran', value: 90000, salespersonName: 'Saleem Khan A', received: '18 Dec 2026', location: 'Sholinghur', status: 'Pending' },
  { ref: 'HO-2026-009', projectName: 'Tensile fabric roofing with GI gutter', clientName: 'Mr. Saravanan', value: 105022, salespersonName: 'Saleem Khan A', received: '18 Dec 2026', location: 'Chennai', status: 'Pending' },
  { ref: 'HO-2026-008', projectName: '8mm polycarbonate roofing (canopy)', clientName: 'Mr. Balakumar', value: 346684, salespersonName: 'Saleem Khan A', received: '17 Dec 2026', location: 'Tirupati', status: 'Pending' },
];
const MATERIALS = [
  { ref: 'MR-2026-004', projectName: 'PEB', handoverRef: 'HO-2026-005', category: 'Sheet Material', material: 'Tensile', spec: '3mm', qty: '11', requestedBy: 'SATHISH', requestedDate: '17-12-2026', engineerName: 'SATHISH', status: 'Pending Approval' },
  { ref: 'MR-2026-003', projectName: 'tensile', handoverRef: 'HO-2026-003', material: '90dia', spec: '3mm', qty: '1', requestedBy: 'Vimal', requestedDate: '19-11-2026', status: 'Approved' },
  { ref: 'MR-2026-002', projectName: 'tensile', handoverRef: 'HO-2026-003', material: '80*40', spec: '3mm', qty: '3', requestedBy: 'SURESH', requestedDate: '19-11-2026', engineerName: 'SURESH', status: 'Rejected' },
  { ref: 'MR-2026-001', projectName: 'PEB', handoverRef: 'HO-2026-001', material: 'roof sheet', spec: '40mm', qty: '40', requestedBy: 'Vimal', requestedDate: '19-11-2026', status: 'Rejected' },
];
const ENGINEERS = [
  { name: 'SATHISH', role: 'Site Engineer', phone: '9000000011', email: 'sathish@tescostructures.com', employeeId: 'TES060', currentTasks: 2, status: 'Active' },
  { name: 'SURESH', role: 'Site Engineer', phone: '9000000012', email: 'suresh@tescostructures.com', employeeId: 'TES061', currentTasks: 1, status: 'Active' },
  { name: 'MUGESH', role: 'Site Engineer', phone: '9000000013', email: 'mugesh@tescostructures.com', employeeId: 'TES062', currentTasks: 1, status: 'Active' },
];

async function up(Model, docs, key) { let n = 0; for (const d of docs) { if (await Model.findOne({ [key]: d[key] })) continue; await Model.create(d); n++; } return n; }
async function seedExecution() {
  return {
    projects: await up(Project, PROJECTS, 'id'),
    handovers: await up(Handover, HANDOVERS, 'ref'),
    materials: await up(Material, MATERIALS, 'ref'),
    engineers: (await Engineer.countDocuments()) ? 0 : (await Engineer.insertMany(ENGINEERS)).length,
  };
}
module.exports = { seedExecution };
