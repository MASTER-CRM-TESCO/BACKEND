const mongoose = require('mongoose');
const S = new mongoose.Schema({
  name: { type: String, required: true, trim: true }, manager: { type: String, default: '' },
  budget: { type: String, default: '' }, color: { type: String, default: '#A0AEC0' },
  status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' }, count: { type: Number, default: 0 },
}, { timestamps: true, strict: false, collection: 'hrms_departments' });
module.exports = mongoose.model('HrDepartment', S);
