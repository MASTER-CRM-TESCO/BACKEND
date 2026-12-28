const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
const S = new mongoose.Schema({
  leadId: String, title: String, customer: String,
  date: String, timeStart: String, timeEnd: String,        // YYYY-MM-DD, HH:mm
  manager: String, phone: String, location: String,
  status: { type: String, default: 'Waiting' },            // see lib/salesRules.js
  type: { type: String, default: 'Appointment' },          // Appointment / Site Visit
  startedAt: String, completedAt: String, completedBy: String, outcome: String,
  startTime: String, googleLocation: String,               // typed when the meeting is started
  measurement: String, measurementImage: mongoose.Schema.Types.Mixed, designRequest: String, siteImage: mongoose.Schema.Types.Mixed,
  cancelledAt: String, cancelledBy: String,
  rescheduledAt: String, rescheduledBy: String, rescheduleStatus: String, // Pending / Accepted / Declined
  rescheduleHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  createdBy: String,
}, { timestamps: true, strict: false });
module.exports = linkable('SalesAppointment', mongoose.model('SalesAppointment', S, 'sales_appointments'));
