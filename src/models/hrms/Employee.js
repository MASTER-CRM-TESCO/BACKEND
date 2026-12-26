const mongoose = require('mongoose');
const Address = new mongoose.Schema({ street: String, city: String, state: String, zipCode: String, country: String }, { _id: false });
const Education = new mongoose.Schema({ degree: String, university: String, fieldOfStudy: String, graduationYear: String }, { _id: false });
// The staff directory, shared by HRMS (which maintains it) and ERM (self-service). A person's
// login is in master_users and carries the same employeeId.
const S = new mongoose.Schema({
  employeeId: { type: String, unique: true, sparse: true, trim: true, uppercase: true }, // TES047
  firstName: { type: String, required: true, trim: true },
  lastName: { type: String, default: '', trim: true },
  username: { type: String, trim: true, lowercase: true },
  email: { type: String, lowercase: true, trim: true },
  phone: String, address: { type: Address, default: () => ({}) }, photo: mongoose.Schema.Types.Mixed,
  departmentName: { type: String, default: '' }, designationTitle: { type: String, default: '' },
  employmentType: { type: String, default: '' }, workLocation: { type: String, default: '' }, joiningDate: String,
  salary: { type: Number, default: 0 }, pf: { type: Number, default: 0 }, professionalTax: { type: Number, default: 0 },
  pfAccountNumber: { type: String, default: '' }, uan: { type: String, default: '' }, petrolEligible: { type: Boolean, default: false },
  assignedTo: { type: String, default: '' },          // the manager's name
  status: { type: String, enum: ['Active', 'Inactive', 'On Leave', 'Terminated'], default: 'Active' },
  role: { type: String, enum: ['employee', 'manager', 'hr', 'admin'], default: 'employee' },
  education: { type: Education, default: () => ({}) },
  dob: String, gender: String, bloodGroup: String,
  lastLocation: { lat: Number, lng: Number, accuracy: Number, at: Date },
}, { timestamps: true, collection: 'hrms_employees' });
S.virtual('fullName').get(function () { return `${this.firstName} ${this.lastName}`.trim(); });
S.set('toJSON', { virtuals: true });
module.exports = mongoose.model('HrEmployee', S);
