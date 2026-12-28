const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');

// The design team roster. Workload is worked out from the requests, not stored here.
const S = new mongoose.Schema({
  name: { type: String, required: true, unique: true, trim: true },
  role: String, employeeId: String, phone: String, email: String,
  exp: String, availability: { type: String, default: 'Full-time' },
  status: { type: String, default: 'Active' }, createdBy: String,
}, { timestamps: true });

module.exports = linkable('Designer', mongoose.model('Designer', S, 'master_design_designers'));
