const mongoose = require('mongoose');
const S = new mongoose.Schema({
  reqId: { type: String, default: '' }, employee: { type: String, default: '' },
  type: { type: String, default: 'petrol' }, route: { type: String, default: '' },
  distance: { type: String, default: '' }, claim: { type: Number, default: 0 },
  approvedAmt: { type: Number, default: 0 }, rejectedAmt: { type: Number, default: 0 },
  manager: { type: String, default: '' }, status: { type: String, default: 'Pending' },
}, { timestamps: true, strict: false, collection: 'hrms_allowances' });
module.exports = mongoose.model('HrAllowance', S);
