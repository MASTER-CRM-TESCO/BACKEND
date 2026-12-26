const mongoose = require('mongoose');
const S = new mongoose.Schema({
  employeeId: { type: String, default: '', index: true, trim: true, uppercase: true },
  employeeName: { type: String, default: '' },
  requestType: { type: String, enum: ['leave', 'permission'], required: true },
  leaveType: { type: String },                       // Casual/Sick/Earned/Unpaid Leave
  startDate: String, endDate: String, isHalfDay: { type: Boolean, default: false }, daysCount: { type: Number, default: 0 },
  permissionType: String, date: String, startTime: String, endTime: String, durationHours: { type: Number, default: 0 },
  reason: { type: String, required: true },
  managerStatus: { type: String, enum: ['', 'Approved', 'Rejected'], default: '' },
  managerStatusBy: { type: String, default: '' }, managerStatusAt: { type: Date, default: null },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  managerComment: { type: String, default: '' }, hrComment: { type: String, default: '' }, reviewedBy: { type: String, default: '' }, reviewedAt: { type: Date, default: null },
}, { timestamps: true, collection: 'erm_leaves' });
module.exports = mongoose.model('ErmLeave', S);
