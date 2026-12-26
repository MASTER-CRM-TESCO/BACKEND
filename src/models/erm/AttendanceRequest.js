const mongoose = require('mongoose');
const S = new mongoose.Schema({
  employeeId: { type: String, default: '', index: true, trim: true, uppercase: true },
  employeeName: { type: String, default: '' },
  date: { type: String, required: true },
  requestType: { type: String, enum: ['regularize', 'late-justification', 'missing-checkout', 'other'], default: 'regularize' },
  reason: { type: String, default: '' }, expectedCheckIn: { type: String, default: '' }, expectedCheckOut: { type: String, default: '' },
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'expired'], default: 'pending' },
  managerStatus: { type: String, enum: ['', 'Approved', 'Rejected'], default: '' },
  managerStatusBy: { type: String, default: '' }, managerStatusAt: { type: Date, default: null }, managerComment: { type: String, default: '' }, hrComment: { type: String, default: '' }, reviewedBy: { type: String, default: '' }, reviewedAt: { type: Date, default: null },
}, { timestamps: true, collection: 'erm_attendance_requests' });
module.exports = mongoose.model('ErmAttendanceRequest', S);
