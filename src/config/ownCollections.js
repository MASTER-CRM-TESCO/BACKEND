// The database is shared with the original portals. Master CRM may only use collections that
// carry one of its own prefixes; the portals use none of these.
const mongoose = require('mongoose');

const OWN = /^(master|sales|exec|procurement)_[a-z_]+$/;

const foreign = () => mongoose.modelNames().map((n) => mongoose.model(n).collection.name).filter((n) => !OWN.test(n));

function assertOwnCollections() {
  const names = foreign();
  if (names.length) throw new Error(`These collections do not belong to Master CRM: ${names.join(', ')}`);
}

module.exports = { OWN, foreign, assertOwnCollections };
