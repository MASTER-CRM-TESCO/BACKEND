const mongoose = require('mongoose');
const S = new mongoose.Schema({
  name: { type: String, required: true }, role: String, phone: String, email: String,
  employeeId: String, currentTasks: { type: Number, default: 0 },
  status: { type: String, default: 'Active' },
}, { timestamps: true, strict: false });
module.exports = mongoose.model('ExecEngineer', S, 'exec_engineers');
