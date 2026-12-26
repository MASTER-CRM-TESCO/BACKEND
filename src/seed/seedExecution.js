const Project = require('../models/execution/Project');
const Handover = require('../models/execution/Handover');
const Material = require('../models/execution/MaterialRequest');
const DailyReport = require('../models/execution/DailyReport');
const { ymd } = require('../lib/dates');

const PROJECTS = [
  { id: 'PRJ-1001', projectName: 'PEB', clientName: 'SAMPLE', location: 'CHENNAI', engineerName: 'Sathish', priority: 'Urgent', status: 'Work In Progress', dueDate: '2026-11-30' },
  { id: 'PRJ-1002', projectName: 'tensile', clientName: 'suresh', location: 'ecr', engineerName: 'Suresh', priority: 'High', status: 'Work In Progress', dueDate: '2027-01-31' },
  { id: 'PRJ-1003', projectName: 'TENSILE', clientName: 'EXAMPLE', location: 'TRICHY', engineerName: 'Sathish', priority: 'High', status: 'Work In Progress', dueDate: '2026-11-30' },
  { id: 'PRJ-1004', projectName: 'fghj', clientName: 'wertyu', location: 'fghj', engineerName: 'Mugesh', priority: 'Medium', status: 'Work In Progress', dueDate: '2027-01-29' },
];
const HANDOVERS = [
  { ref: 'HO-2026-010', projectName: 'Tensile fabric structure — add-on', clientName: 'Mr. John Prabhakaran', value: 90000, salespersonName: 'Saleem Khan A', received: '2026-12-18', location: 'Sholinghur', status: 'Submitted' },
  { ref: 'HO-2026-009', projectName: 'Tensile fabric roofing with GI gutter', clientName: 'Mr. Saravanan', value: 105022, salespersonName: 'Saleem Khan A', received: '2026-12-18', location: 'Chennai', status: 'Submitted' },
  { ref: 'HO-2026-008', projectName: '8mm polycarbonate roofing (canopy)', clientName: 'Mr. Balakumar', value: 346684, salespersonName: 'Saleem Khan A', received: '2026-12-17', location: 'Tirupati', status: 'Submitted' },
];
const MATERIALS = [
  { ref: 'MR-2026-004', projectId: 'PRJ-1001', projectName: 'PEB', handoverRef: 'HO-2026-005', category: 'Sheet Material', material: 'Tensile', spec: '3mm', qty: 11, requestedBy: 'Sathish', requestedDate: '2026-12-17', engineerName: 'Sathish', status: 'Pending Head Approval' },
  { ref: 'MR-2026-003', projectId: 'PRJ-1002', projectName: 'tensile', handoverRef: 'HO-2026-003', material: '90dia', spec: '3mm', qty: 1, requestedBy: 'Vimal', requestedDate: '2026-11-19', status: 'Approved', forwarded: true },
  { ref: 'MR-2026-002', projectId: 'PRJ-1002', projectName: 'tensile', handoverRef: 'HO-2026-003', material: '80*40', spec: '3mm', qty: 3, requestedBy: 'Suresh', requestedDate: '2026-11-19', engineerName: 'Suresh', status: 'Rejected', rejectReason: 'Not available' },
  { ref: 'MR-2026-001', projectId: 'PRJ-1001', projectName: 'PEB', handoverRef: 'HO-2026-001', material: 'roof sheet', spec: '40mm', qty: 40, requestedBy: 'Vimal', requestedDate: '2026-11-19', status: 'Rejected', rejectReason: 'Not available' },
  { ref: 'MR-2026-005', projectName: 'Krishnan Moorthy Warehouse', handoverRef: 'HO-2026-014', material: 'Anchor Bolts M24', spec: 'Grade 8.8', qty: 240, unit: 'Nos', neededBy: '2026-12-26', status: 'Pending Approval', forwarded: true, requestedBy: 'Sathish', requestedDate: '2026-12-20' },
  { ref: 'MR-2026-006', projectName: 'Comfort Modulars PEB Factory', handoverRef: 'HO-2026-011', material: 'Z-Purlin 200', spec: '2.0mm', qty: 180, unit: 'Nos', neededBy: '2026-12-30', status: 'Approved', forwarded: true, requestedBy: 'Suresh', requestedDate: '2026-12-21' },
];
const REPORTS = [
  { id: 'DR-1001', engineerName: 'Mugesh', projectId: 'PRJ-1004', projectName: 'fghj', siteName: 'fghj', clientName: 'wertyu', location: 'fghj', date: ymd(new Date(Date.now() - 2 * 864e5)), todaysWork: ['Fabrication Work'], notes: 'Construction work', tomorrowPlan: ['Erection Work'], materialRequired: 'Cement', materialStatus: 'Required', status: 'Work In Progress' },
];

async function up(Model, docs, key) { let n = 0; for (const d of docs) { if (await Model.findOne({ [key]: d[key] })) continue; await Model.create(d); n++; } return n; }
async function seedExecution() {
  return {
    projects: await up(Project, PROJECTS, 'id'),
    handovers: await up(Handover, HANDOVERS, 'ref'),
    materials: await up(Material, MATERIALS, 'ref'),
    reports: await up(DailyReport, REPORTS, 'id'),
  };
}
module.exports = { seedExecution };
