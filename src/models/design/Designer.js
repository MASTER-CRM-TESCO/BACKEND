const mongoose = require('mongoose');
const S = new mongoose.Schema({
  name: { type: String, required: true }, role: String, employeeId: String,
  phone: String, email: String, department: { type: String, default: 'Design' },
  currentTasks: { type: Number, default: 0 }, pendingReview: { type: Number, default: 0 },
  revisions: { type: Number, default: 0 }, completed: { type: Number, default: 0 },
  status: { type: String, default: 'Active' },
}, { timestamps: true, strict: false });
module.exports = mongoose.model('Designer', S, 'design_designers');
