const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
// Client payments RECEIVED (separate from vendor payments).
const Line = new mongoose.Schema({ amount: Number, date: String, method: String, refNo: String, remarks: String, dueDate: String, by: String }, { _id: false });
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },    // PPM-001
  project: String, customerName: { type: String, required: true }, clientName: String,
  condition: { type: String, default: 'Payment Pending' }, // Payment Pending/Ongoing/Completed
  totalOrderValue: { type: Number, default: 0 }, collectionSoFar: { type: Number, default: 0 },
  afterBudgetOutstanding: { type: Number, default: 0 }, dueDate: String, update: String,
  collectionAmount: Number, collectionDate: String, collectionMethod: String,
  paymentTerms: String, payments: [Line], notes: String, createdBy: String,
}, { timestamps: true, strict: false, collection: 'procurement_project_payments' });
module.exports = linkable('ProcProjectPayment', mongoose.model('ProcProjectPayment', S));
