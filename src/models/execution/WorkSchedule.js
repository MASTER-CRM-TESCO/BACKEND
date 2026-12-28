const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
// A work schedule the Execution Head shares with one team member.
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },       // WS-001
  projectId: String, projectName: String, assignee: String, workDetails: String,
  startDate: String, completionDate: String, instructions: String, createdBy: String,
}, { timestamps: true });
module.exports = linkable('ExecWorkSchedule', mongoose.model('ExecWorkSchedule', S, 'exec_work_schedules'));
