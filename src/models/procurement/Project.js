const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
const Mixed = mongoose.Schema.Types.Mixed;
const Budget = new mongoose.Schema({ head: String, performa: Number, approved: Number, poValue: Number, actual: Number, remarks: String }, { _id: false });
const Term = new mongoose.Schema({ term: String, percentage: Number, value: Number }, { _id: false });
const Section = new mongoose.Schema({ name: String, length: Number, width: Number, area: Number }, { _id: false });
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },    // PRJ-001
  name: { type: String, required: true }, code: String, client: String,
  budget: { type: Number, default: 0 }, status: { type: String, default: 'Ongoing' }, creationDate: String,
  handoverRef: String, leadRef: String, proposalRefNo: String, projectLocation: String, contactDetails: String, billingName: String, mobileNumber: String, altMobile: String,
  emailWhatsapp: String, siteAddress: String, billingAddress: String, gstNumber: String, salespersonName: String, dateOfOrder: String,
  typeOfProject: String, projectSize: String, sizeSections: [Section], design3D: Boolean, design2D: Boolean, transportationScope: String, scaffoldingScope: String,
  startDate: String, tentativeCompletionDate: String, leadTimePromised: String,
  quotedPrice: Number, paymentTerms: [Term], budgetHeads: [Budget], materialDescription: String, notes: String, createdBy: String,
  history: { type: [Mixed], default: [] },               // { action, by, at, changes: [{ field, from, to }] }
}, { timestamps: true, strict: false, collection: 'procurement_projects' });
module.exports = linkable('ProcProject', mongoose.model('ProcProject', S));
