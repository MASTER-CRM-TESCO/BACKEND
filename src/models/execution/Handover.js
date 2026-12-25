const mongoose = require('mongoose');
const S = new mongoose.Schema({
  ref: { type: String, required: true, unique: true },      // HO-2026-010
  projectName: String, clientName: String, value: { type: Number, default: 0 },
  salespersonName: String, received: String, location: String, leadId: String,
  status: { type: String, default: 'Pending' },             // Pending/Accepted/Assigned
}, { timestamps: true, strict: false });
module.exports = mongoose.model('ExecHandover', S, 'exec_handovers');
