const mongoose = require('mongoose');
const S = new mongoose.Schema({
  employeeId: { type: String, default: '' }, name: { type: String, default: '' },
  subject: { type: String, required: true, trim: true }, priority: { type: String, default: 'Medium' },
  description: { type: String, default: '' }, status: { type: String, default: 'Open' },
}, { timestamps: true, strict: false, collection: 'hrms_complaints' });
module.exports = mongoose.model('HrComplaint', S);
