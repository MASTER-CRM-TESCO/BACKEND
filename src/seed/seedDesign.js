const DesignRequest = require('../models/design/DesignRequest');
const Designer = require('../models/design/Designer');
const Document = require('../models/design/Document');

const REQUESTS = [
  { id: 'REQ-2026-024', projectName: 'Balakumar Polycarbonate Canopy 56×8 ft', clientName: 'Mr. Balakumar · Tirupati', leadId: 'LD-PR2711-14', projectType: 'Other', designType: '2D + 3D', status: 'Revision', assignedDesigner: 'Parthiban A', priority: 'High', requestFrom: 'Sales Team' },
  { id: 'REQ-2026-023', projectName: 'Comfort Modulars PEB Factory + Mezzanine', clientName: 'M/s Comfort Modulars · Mr. Dwarakesh', leadId: 'LD-PR0611-14', projectType: 'PEB', designType: 'Structural', status: 'In Progress', assignedDesigner: 'Karthick M', priority: 'High', requestFrom: 'Sales Team' },
  { id: 'REQ-2026-022', projectName: 'Comfort Modulars PEB Factory', clientName: 'M/s Comfort Modulars & Interiors', leadId: 'N/A', projectType: 'PEB', designType: 'Structural', status: 'Waiting Review', assignedDesigner: 'Karthick M', priority: 'Medium', requestFrom: 'Project Team' },
  { id: 'REQ-2026-021', projectName: 'Tensile Canopy', clientName: 'Sidharth', leadId: 'SA-14-3', projectType: 'Other', designType: '3D', status: 'In Progress', assignedDesigner: 'Yasar Arafath A', priority: 'Urgent', requestFrom: 'Sales Team' },
  { id: 'REQ-2026-020', projectName: 'Tensile Canopy', clientName: 'Sidharth', leadId: 'SA-14-2', projectType: 'Other', designType: '3D', status: 'Completed', assignedDesigner: 'Yasar Arafath A', priority: 'Medium', requestFrom: 'Sales Team' },
  { id: 'REQ-2026-019', projectName: 'Tensile Canopy', clientName: 'Sidharth', leadId: 'SA-14-1', projectType: 'Other', designType: '2D + 3D', status: 'Pending Assign', assignedDesigner: 'Unassigned', priority: 'Medium', requestFrom: 'Sales Team' },
];
const DESIGNERS = [
  { name: 'Sathya', role: 'PEB Detailer', employeeId: 'TES069', currentTasks: 0, completed: 0 },
  { name: 'Karthick M', role: 'Structural Engineer', employeeId: 'TES054', currentTasks: 0, completed: 0 },
  { name: 'Parthiban A', role: 'Structural Design Engineer', employeeId: 'TES014', currentTasks: 4, completed: 4 },
  { name: 'Yasar Arafath A', role: 'Design Engineer', employeeId: 'TES007', currentTasks: 3, completed: 5 },
];
const DOCUMENTS = [
  { name: 'Comfort_Modulars_2D_GA.pdf', projectName: 'Comfort Modulars PEB', uploadedBy: 'Karthick M', version: 'v1', uploadDate: '09 Dec 2026', category: '2D Requirements' },
  { name: 'Tensile_Canopy_3D_Brief.pdf', projectName: 'Tensile Canopy · BSH', uploadedBy: 'Yasar Arafath', version: 'v2', uploadDate: '06 Dec 2026', category: '3D Briefs' },
  { name: 'Warehouse_BOQ.xlsx', projectName: 'Warehouse · Krishnan Moorthy', uploadedBy: 'Parthiban A', version: 'v1', uploadDate: '02 Dec 2026', category: 'BOQ Files' },
];

async function up(Model, docs, key) { let n = 0; for (const d of docs) { if (await Model.findOne({ [key]: d[key] })) continue; await Model.create(d); n++; } return n; }
async function seedDesign() {
  return {
    requests: await up(DesignRequest, REQUESTS, 'id'),
    designers: await up(Designer, DESIGNERS, 'name'),
    documents: (await Document.countDocuments()) ? 0 : (await Document.insertMany(DOCUMENTS)).length,
  };
}
module.exports = { seedDesign };
