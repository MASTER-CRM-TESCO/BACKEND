const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
const Mixed = mongoose.Schema.Types.Mixed;
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },      // INV-1024
  leadId: String, customer: String,
  orderValue: { type: Number, default: 0 }, amountCollected: { type: Number, default: 0 },
  pendingPayments: { type: Number, default: 0 }, upcomingDues: { type: Number, default: 0 },
  overduePayments: { type: Number, default: 0 }, invoiceValue: { type: Number, default: 0 },
  dueDate: String, manager: String, method: String, transactionId: String, cashPaidBy: String,
  notes: String, paymentDate: String, status: String,      // Paid / Partial / Pending / Overdue
  invoiceFile: Mixed, reminderSentAt: String,
  log: { type: [Mixed], default: [] },                     // { at, by, amount, method, transactionId, note }
  billing: { type: Mixed, default: undefined },            // client and project details, when typed on the payment
  notesLog: { type: [Mixed], default: [] },                // { at, by, text }
  createdBy: String,
}, { timestamps: true, strict: false });
module.exports = linkable('SalesPayment', mongoose.model('SalesPayment', S, 'sales_payments'));
