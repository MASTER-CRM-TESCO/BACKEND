const mongoose = require('mongoose');
const Mixed = mongoose.Schema.Types.Mixed;
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },       // DR-1001
  engineerName: String, projectId: String, projectName: String, siteName: String, clientName: String, location: String,
  date: String,                                             // YYYY-MM-DD
  todaysWork: { type: [String], default: [] }, notes: String, workCompleted: String,
  tomorrowPlan: { type: [String], default: [] }, tomorrowNotes: String,
  materialRequired: String, materialStatus: String, materialHistory: { type: [Mixed], default: [] },
  issues: String, remarks: String, status: String,          // project status on that day
  photos: { type: [Mixed], default: [] },
}, { timestamps: true });
S.index({ projectId: 1, date: -1 });
module.exports = mongoose.model('ExecDailyReport', S, 'exec_daily_reports');
