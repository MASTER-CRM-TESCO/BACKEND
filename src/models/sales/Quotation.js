const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },      // QT-5001
  leadId: String, client: String, project: String, services: String, description: String, quotationType: String, roofingType: String,
  amount: String, gst: String, priority: { type: String, default: 'Medium' }, manager: String,
  approvalStatus: { type: String, default: 'Pending' },    // Pending / Approved / Rejected / Changes Requested
  quotationStatus: { type: String, default: 'In Preparation' }, // In Preparation / Prepared / Sent
  rejectionReason: String, reviewedAt: String, reviewedBy: String,
  revision: { type: String, default: 'Rev 0' },
  file: { type: mongoose.Schema.Types.Mixed, default: null }, // { id, name, size } from /api/files
  attachments: { type: [mongoose.Schema.Types.Mixed], default: [] },
  fileName: { type: String, default: null }, fileData: { type: String, default: null }, // older records
  createdBy: String,
}, { timestamps: true });
module.exports = linkable('SalesQuotation', mongoose.model('SalesQuotation', S, 'sales_quotations'));
