const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
// Vendors AND fabricators (type field). Master CRM's OWN collection.
const S = new mongoose.Schema({
  vid: { type: String, required: true, unique: true },   // VEN-001 / FAB-001
  name: { type: String, required: true },
  contact: String, mobile: String, email: String, address: String, gst: String,
  material: String, creditLimit: { type: Number, default: 0 }, terms: String,
  status: { type: String, default: 'Ongoing' },            // Ongoing/Inactive/Blocked
  type: { type: String, default: 'Supplier' },           // Supplier | Fabricator
}, { timestamps: true, strict: false, collection: 'procurement_suppliers' });
module.exports = linkable('ProcSupplier', mongoose.model('ProcSupplier', S));
