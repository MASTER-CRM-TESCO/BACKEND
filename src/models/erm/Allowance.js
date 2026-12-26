const mongoose = require('mongoose');
const S = new mongoose.Schema({
  employeeId: { type: String, default: '', index: true, trim: true, uppercase: true },
  employeeName: { type: String, default: '' },
  type: { type: String, enum: ['travel', 'petrol'], required: true },
  purpose: { type: String, default: 'Client Meeting' },
  fromLocation: { type: String, required: true }, toLocation: { type: String, required: true },
  date: { type: String, required: true }, transport: { type: String, default: 'Car' },
  distance: { type: Number, default: 0 }, amount: { type: Number, required: true }, notes: { type: String, default: '' },
  managerStatus: { type: String, enum: ['', 'Approved', 'Rejected'], default: '' },
  managerStatusBy: { type: String, default: '' }, managerStatusAt: { type: Date, default: null },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  approvedAmount: { type: Number, default: 0 }, rejectedAmount: { type: Number, default: 0 }, hrComment: { type: String, default: '' }, amountComment: { type: String, default: '' }, receipt: mongoose.Schema.Types.Mixed,
  distanceSource: { type: String, default: 'manual' }, reviewedBy: { type: String, default: '' }, reviewedAt: { type: Date, default: null },
}, { timestamps: true, collection: 'erm_allowances' });
module.exports = mongoose.model('ErmAllowance', S);
