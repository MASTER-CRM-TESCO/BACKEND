const mongoose = require('mongoose');

// The design team roster. Workload is worked out from the requests, not stored here.
const S = new mongoose.Schema({
  name: { type: String, required: true, unique: true, trim: true },
  role: String, employeeId: String, phone: String, email: String,
  exp: String, availability: { type: String, default: 'Full-time' },
  status: { type: String, default: 'Active' }, createdBy: String,
}, { timestamps: true });

module.exports = mongoose.model('Designer', S, 'master_design_designers');
