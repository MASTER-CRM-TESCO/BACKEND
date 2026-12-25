const mongoose = require('mongoose');
const S = new mongoose.Schema({
  ref: { type: String, required: true, unique: true },      // MR-2026-004
  projectName: String, handoverRef: String, category: String,
  material: String, spec: String, qty: String, unit: String, boq: String,
  requestedBy: String, requestedDate: String, engineerName: String,
  status: { type: String, default: 'Pending Approval' },    // Pending Approval/Approved/Rejected/PO Created
}, { timestamps: true, strict: false });
module.exports = mongoose.model('ExecMaterialRequest', S, 'exec_material_requests');
