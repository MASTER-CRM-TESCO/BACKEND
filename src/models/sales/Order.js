const mongoose = require('mongoose');
// Order Confirmation / Project handover
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },      // HO-2026-010 / PF-1001
  leadId: String, client: String, type: String, location: String,
  salesperson: String, value: { type: Number, default: 0 },
  status: { type: String, default: 'Order Confirmed' }, files: { type: Number, default: 0 },
}, { timestamps: true, strict: false });
module.exports = mongoose.model('SalesOrder', S, 'sales_orders');
