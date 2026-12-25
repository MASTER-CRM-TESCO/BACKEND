const mongoose = require('mongoose');
// HR directory record. Central auth lives in the shared User model; this is the
// HR master data only. Master CRM's OWN collection.
const Address = new mongoose.Schema({ street: String, city: String, state: String, zipCode: String, country: String }, { _id: false });
const S = new mongoose.Schema({
  employeeId: { type: String, unique: true, sparse: true, trim: true, uppercase: true }, // EMP-1001
  firstName: { type: String, required: true, trim: true },
  lastName: { type: String, default: '', trim: true },
  email: { type: String, lowercase: true, trim: true },
  phone: String, address: { type: Address, default: () => ({}) },
  departmentName: { type: String, default: '' }, designationTitle: { type: String, default: '' },
  employmentType: { type: String, default: '' }, joiningDate: String,
  salary: { type: Number, default: 0 }, pf: { type: Number, default: 0 }, professionalTax: { type: Number, default: 0 },
  assignedTo: { type: String, default: '' },
  status: { type: String, enum: ['Active', 'Inactive', 'On Leave', 'Terminated'], default: 'Active' },
  role: { type: String, enum: ['employee', 'manager', 'hr', 'admin'], default: 'employee' },
  dob: String, gender: String, bloodGroup: String,
}, { timestamps: true, strict: false, collection: 'hrms_employees' });
S.virtual('fullName').get(function () { return `${this.firstName} ${this.lastName}`.trim(); });
S.set('toJSON', { virtuals: true });
module.exports = mongoose.model('HrEmployee', S);
