const mongoose = require('mongoose');
// Payments made to vendors against a purchase order.
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },    // PMT-001
  po: { type: String, required: true }, project: { type: String, default: '' }, vid: String,
  amount: { type: Number, default: 0 }, date: String, method: String, refNo: String,
  remarks: String, dueDate: String, createdBy: String,
  events: { type: [mongoose.Schema.Types.Mixed], default: [] }, // { action, by, at }
}, { timestamps: true, collection: 'procurement_payments' });
module.exports = mongoose.model('ProcPayment', S);
