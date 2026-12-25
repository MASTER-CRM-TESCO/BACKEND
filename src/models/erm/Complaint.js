const mongoose = require('mongoose');
const S = new mongoose.Schema({
  employeeId: { type: String, default: '', index: true, trim: true, uppercase: true },
  employeeName: { type: String, default: '' },
  subject: { type: String, required: true, trim: true }, description: { type: String, default: '' },
  priority: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'low' },
  status: { type: String, enum: ['open', 'in-progress', 'resolved', 'closed'], default: 'open' },
  hrResponse: { type: String, default: '' }, respondedAt: Date,
}, { timestamps: true, strict: false, collection: 'erm_complaints' });
module.exports = mongoose.model('ErmComplaint', S);
