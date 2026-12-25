const mongoose = require('mongoose');
// Procurement's own copy of material requirements (Master CRM collection).
const S = new mongoose.Schema({
  ref: { type: String, required: true, unique: true },   // MR-2026-001
  projectName: String, handoverRef: String, material: String, spec: String,
  qty: { type: Number, default: 0 }, unit: String, neededBy: String, notes: String,
  status: { type: String, default: 'Pending Approval' }, // Pending Approval | Approved | PO Created | Rejected
  rejectReason: { type: String, default: '' }, poRef: { type: String, default: '' },
  requestedBy: String,
}, { timestamps: true, strict: false, collection: 'procurement_material_requests' });
module.exports = mongoose.model('ProcMaterialRequest', S);
