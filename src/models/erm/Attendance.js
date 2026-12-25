const mongoose = require('mongoose');
// Employee self-service attendance. Master CRM's OWN collection.
const S = new mongoose.Schema({
  employeeId: { type: String, default: '', index: true, trim: true, uppercase: true },
  employeeName: { type: String, default: '' },
  date: { type: String, required: true },            // YYYY-MM-DD
  checkIn: Date, checkOut: Date,
  location: { type: String, enum: ['remote', 'office', ''], default: '' },
  workedHours: { type: Number, default: 0 },
  status: { type: String, enum: ['present', 'leave', 'permission', 'absent', 'late', 'halfday'], default: 'present' },
  shift: { type: String, default: 'General Shift' },
  totalDistanceKm: { type: Number, default: 0 },
}, { timestamps: true, strict: false, collection: 'erm_attendance' });
module.exports = mongoose.model('ErmAttendance', S);
