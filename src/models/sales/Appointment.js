const mongoose = require('mongoose');
const S = new mongoose.Schema({
  leadId: String, title: String, customer: String,
  date: String, timeStart: String, timeEnd: String,
  manager: String, phone: String, location: String,
  status: { type: String, default: 'Upcoming' },           // Upcoming/Completed/Started/Waiting
  type: { type: String, default: 'Appointment' },          // Appointment/Visit
  rescheduledAt: String, rescheduledBy: String,
}, { timestamps: true, strict: false });
module.exports = mongoose.model('SalesAppointment', S, 'sales_appointments');
