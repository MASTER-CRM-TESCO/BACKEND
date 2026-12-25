const mongoose = require('mongoose');
const S = new mongoose.Schema({
  entityType: { type: String, default: 'lead' },           // lead/quotation/payment/appointment/project
  title: String, message: String,
  recipientRole: String,                                   // Sales Head/Manager/Coordinator (optional target)
  manager: String,                                         // owning manager (for scoping)
  isRead: { type: Boolean, default: false }, eventAt: String,
}, { timestamps: true });
module.exports = mongoose.model('SalesNotification', S, 'sales_notifications');
