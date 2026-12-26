const mongoose = require('mongoose');
const Earn = new mongoose.Schema({ basicSalary: Number, hraAllowance: Number, performanceBonus: Number, otherEarnings: Number }, { _id: false });
const Ded = new mongoose.Schema({ incomeTax: Number, providentFund: Number, healthInsurance: Number, lopDeduction: Number, otherDeductions: Number }, { _id: false });
const S = new mongoose.Schema({
  employeeId: { type: String, default: '', index: true, trim: true, uppercase: true },
  employeeName: { type: String, default: '' },
  month: { type: Number, required: true }, year: { type: Number, required: true }, monthLabel: String,
  earnings: { type: Earn, default: () => ({}) }, deductions: { type: Ded, default: () => ({}) },
  totalGross: { type: Number, default: 0 }, totalDeductions: { type: Number, default: 0 }, netPay: { type: Number, default: 0 },
  status: { type: String, enum: ['processed', 'pending'], default: 'processed' }, paidVia: { type: String, default: 'HDFC Bank' }, requestedAt: Date, source: { type: String, default: '' },
}, { timestamps: true, collection: 'erm_payslips' });
S.index({ employeeId: 1, month: 1, year: 1 }, { unique: true });
module.exports = mongoose.model('ErmPayslip', S);
