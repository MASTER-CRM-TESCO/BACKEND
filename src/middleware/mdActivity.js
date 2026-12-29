// Writes down every change a Managing Director makes, before it is made. When that cannot be
// written, nothing is changed.
const mongoose = require('mongoose');
const MdActivity = require('../models/master/MdActivity');

// Marking a message as read, positions and sign-ins change no records.
const QUIET = /\/(read|read-all|ping|login|logout|close)$/;

module.exports = async function mdActivity(req, res, next) {
  const path = req.originalUrl.split('?')[0];
  if (!req.user || !req.user.isSuperAdmin || ['GET', 'HEAD', 'OPTIONS'].includes(req.method) || QUIET.test(path)) return next();
  if (mongoose.connection.readyState !== 1) return next(); // tests without a database
  const { user } = req;
  let doc;
  try {
    doc = await MdActivity.create({ userId: String(user._id), name: user.name, email: user.email, module: path.split('/')[2] || '', method: req.method, path, at: new Date(), ip: req.ip });
  } catch (e) {
    console.error('[md activity]', e.message);
    return res.status(503).json({ success: false, message: 'This could not be recorded, so nothing was changed. Please try again.' });
  }
  res.on('finish', () => { MdActivity.updateOne({ _id: doc._id }, { status: res.statusCode }).catch((e) => console.error('[md activity]', e.message)); });
  return next();
};
