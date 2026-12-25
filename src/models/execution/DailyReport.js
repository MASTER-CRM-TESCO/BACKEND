const mongoose = require('mongoose');
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },       // DR-1001
  engineerName: String, siteName: String, projectName: String, date: String,
  todaysWork: { type: [String], default: [] }, notes: String,
  workCompleted: String, tomorrowPlan: { type: [String], default: [] },
  status: { type: String, default: 'Submitted' },
}, { timestamps: true, strict: false });
module.exports = mongoose.model('ExecDailyReport', S, 'exec_daily_reports');
