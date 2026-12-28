const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
const Mixed = mongoose.Schema.Types.Mixed;
// One material request, shared by Execution (who raises and approves it) and Procurement
// (who buys it). Procurement sees it once the Execution Head has forwarded it.
const S = new mongoose.Schema({
  ref: { type: String, required: true, unique: true },      // MR-2026-004
  projectId: String, projectName: String, handoverRef: String, engineerName: String,
  category: String, material: { type: String, required: true }, spec: String, qty: { type: Number, default: 0 }, unit: String,
  neededBy: String, notes: String, boq: { type: [Mixed], default: [] },
  requestedBy: String, requestedDate: String,
  status: { type: String, default: 'Pending Head Approval' }, // Pending Head Approval/Pending Approval/Approved/PO Created/Rejected
  forwarded: { type: Boolean, default: false },
  rejectReason: String, poRef: String, deliveryStage: String,
  statusLog: { type: [Mixed], default: [] },                // { to, by, portal, note, at }
}, { timestamps: true });
module.exports = linkable('ExecMaterialRequest', mongoose.model('ExecMaterialRequest', S, 'exec_material_requests'));
