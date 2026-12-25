const mongoose = require('mongoose');
const S = new mongoose.Schema({
  employeeId: { type: String, default: '' }, employeeName: { type: String, required: true, trim: true },
  avatar: String, color: { type: String, default: '#4299E1' },
  type: { type: String, required: true },            // Sick / Annual / Casual / Permission (2h) / Maternity / Other
  fromDate: { type: String, required: true }, toDate: { type: String, required: true },
  duration: { type: String, default: '1 day' }, reason: { type: String, default: '' },
  status: { type: String, enum: ['Pending', 'Approved', 'Rejected'], default: 'Pending' },
}, { timestamps: true, strict: false, collection: 'hrms_leave_requests' });
module.exports = mongoose.model('HrLeaveRequest', S);
