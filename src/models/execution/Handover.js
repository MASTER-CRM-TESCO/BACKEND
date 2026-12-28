const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
const Mixed = mongoose.Schema.Types.Mixed;
// A confirmed Sales order, waiting for the Execution Head to accept or reject it.
const S = new mongoose.Schema({
  ref: { type: String, required: true, unique: true },      // HO-2026-010, the sales order id
  projectName: String, clientName: String, value: { type: Number, default: 0 },
  salespersonName: String, salesManager: String, received: String, location: String, leadId: String,
  status: { type: String, default: 'Submitted' },           // Submitted/Accepted/Rejected
  details: Mixed,                                           // the order as Sales confirmed it
  attachments: { type: [Mixed], default: [] },
  activity: { type: [Mixed], default: [] },                 // { by, title, text, at }
  reviewedBy: String, reviewedAt: Date, rejectReason: String, projectId: String,
  // Procurement reviews the same handover on its own: pending/accepted/rejected
  procStatus: { type: String, default: 'pending' }, procProjectId: String, procRejectReason: String, procReviewedBy: String, procReviewedAt: Date,
  procHistory: { type: [Mixed], default: [] },              // { status, by, note, at }
}, { timestamps: true });
module.exports = linkable('ExecHandover', mongoose.model('ExecHandover', S, 'exec_handovers'));
