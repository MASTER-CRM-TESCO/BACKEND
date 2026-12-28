// Uploads share the database's space with the original portals, so Master CRM keeps to a limit
// of its own. A full database would stop saving in every portal.
const crypto = require('crypto');
const mongoose = require('mongoose');
const { HttpError } = require('./crud');

const BUCKET = 'master_files';
const LIMIT_MB = Number(process.env.MAX_STORAGE_MB) || 2048;

async function assertRoom(bytes = 0) {
  const [sum] = await mongoose.connection.db.collection(`${BUCKET}.files`).aggregate([{ $group: { _id: null, bytes: { $sum: '$length' } } }]).toArray();
  if ((sum ? sum.bytes : 0) + bytes > LIMIT_MB * 1048576) throw new HttpError(507, 'The file storage of Master CRM is full. Ask the administrator to remove old files or raise the limit.');
}

// A file of ours that is written into a record of an original portal gets a link that opens
// without a Master CRM sign-in, as the people there have none. The address holds a random key.
async function shareFile(id, req) {
  const files = mongoose.connection.db.collection(`${BUCKET}.files`), _id = new mongoose.Types.ObjectId(String(id));
  await files.updateOne({ _id, 'metadata.share': { $exists: false } }, { $set: { 'metadata.share': crypto.randomBytes(24).toString('hex') } });
  const f = await files.findOne({ _id });
  if (!f) throw new HttpError(400, 'The file is no longer available. Please choose it again.');
  const server = String(process.env.RENDER_EXTERNAL_URL || (req ? `${req.protocol}://${req.get('host')}` : '')).replace(/\/+$/, '');
  return `${server}/api/files/shared/${_id}/${f.metadata.share}`;
}

module.exports = { BUCKET, assertRoom, shareFile };
