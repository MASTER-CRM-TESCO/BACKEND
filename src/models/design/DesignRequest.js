const mongoose = require('mongoose');
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },        // REQ-2026-024
  projectName: String, clientName: String, leadId: String,
  projectType: String,                                       // PEB / Other / 3D ...
  designType: String,                                        // Structural / 3D / 2D + 3D
  requestFrom: { type: String, default: 'Sales Team' },      // Sales Team / Project Team
  assignedDesigner: { type: String, default: 'Unassigned' },
  priority: { type: String, default: 'Medium' },
  status: { type: String, default: 'New' },                  // New / Pending Assign / In Progress / Waiting Review / Revision / Completed / Approved
  dueDate: String, notes: String,
}, { timestamps: true, strict: false });
module.exports = mongoose.model('DesignRequest', S, 'design_requests');
