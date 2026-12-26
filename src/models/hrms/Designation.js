const mongoose = require('mongoose');
const S = new mongoose.Schema({
  title: { type: String, required: true, trim: true }, dept: { type: String, default: '' },
  minSalary: { type: Number, default: 0 }, maxSalary: { type: Number, default: 0 },
}, { timestamps: true, collection: 'hrms_designations' });
module.exports = mongoose.model('HrDesignation', S);
