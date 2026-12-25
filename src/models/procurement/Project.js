const mongoose = require('mongoose');
const Budget = new mongoose.Schema({ head: String, performa: Number, approved: Number, poValue: Number, actual: Number, remarks: String }, { _id: false });
const Term = new mongoose.Schema({ term: String, percentage: Number, value: Number }, { _id: false });
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },    // PRJ-001
  name: { type: String, required: true }, code: String, client: String,
  budget: { type: Number, default: 0 }, status: { type: String, default: 'Active' },
  startDate: String, materialDescription: String, budgetHeads: [Budget], notes: String,
  leadRef: String, projectLocation: String, billingName: String, mobileNumber: String,
  siteAddress: String, gstNumber: String, salespersonName: String, dateOfOrder: String,
  typeOfProject: String, projectSize: String, quotedPrice: Number, paymentTerms: [Term],
}, { timestamps: true, strict: false, collection: 'procurement_projects' });
module.exports = mongoose.model('ProcProject', S);
