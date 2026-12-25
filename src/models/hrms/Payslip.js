const mongoose = require('mongoose');
const S = new mongoose.Schema({
  name: { type: String, default: '' }, employeeId: { type: String, default: '' },
  department: { type: String, default: '' }, period: { type: String, default: '' },
  salary: { type: Number, default: 0 }, payable: { type: Number, default: 0 },
  status: { type: String, default: 'Pending' },
}, { timestamps: true, strict: false, collection: 'hrms_payslips' });
module.exports = mongoose.model('HrPayslip', S);
