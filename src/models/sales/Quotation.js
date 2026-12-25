const mongoose = require('mongoose');
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },      // QT-5001
  leadId: String, client: String, project: String, description: String,
  amount: String, gst: String, priority: { type: String, default: 'Medium' },
  approvalStatus: { type: String, default: 'Pending' },    // Pending/Approved/Rejected
  quotationStatus: { type: String, default: 'In Preparation' }, // In Preparation/Prepared/Sent
  revision: { type: String, default: 'Rev 0' },
  fileName: { type: String, default: null }, fileData: { type: String, default: null },
}, { timestamps: true });
module.exports = mongoose.model('SalesQuotation', S, 'sales_quotations');
