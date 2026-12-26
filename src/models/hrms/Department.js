const mongoose = require('mongoose');
// The headcount is worked out from the staff directory, not stored.
const S = new mongoose.Schema({
  name: { type: String, required: true, trim: true }, manager: { type: String, default: '' },
  status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
}, { timestamps: true, collection: 'hrms_departments' });
module.exports = mongoose.model('HrDepartment', S);
