const mongoose = require('mongoose');
const Point = { lat: Number, lng: Number, accuracy: Number };
// One row per person and day. hrOverrideStatus, once set by HR, wins over everything else.
const S = new mongoose.Schema({
  employeeId: { type: String, required: true, trim: true, uppercase: true },
  employeeName: { type: String, default: '' },
  date: { type: String, required: true },            // YYYY-MM-DD, India time
  checkIn: Date, checkOut: Date, checkInAt: Point, checkOutAt: Point,
  location: { type: String, enum: ['remote', 'office', ''], default: '' },
  workedHours: { type: Number, default: 0 },
  status: { type: String, enum: ['present', 'leave', 'permission', 'absent', 'late', 'halfday'], default: 'present' },
  shift: { type: String, default: 'General Shift' },
  totalDistanceKm: { type: Number, default: 0 }, distanceSource: { type: String, default: 'none' }, // gps, pins, none
  hrOverrideStatus: { type: String, default: '' }, hrOverrideNote: { type: String, default: '' }, hrOverrideBy: String, hrOverrideAt: Date,
}, { timestamps: true, collection: 'erm_attendance' });
S.index({ employeeId: 1, date: 1 }, { unique: true });
module.exports = mongoose.model('ErmAttendance', S);
