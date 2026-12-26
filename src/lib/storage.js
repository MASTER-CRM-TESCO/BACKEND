// Uploads share the database's space with the original portals, so Master CRM keeps to a limit
// of its own. A full database would stop saving in every portal.
const mongoose = require('mongoose');
const { HttpError } = require('./crud');

const BUCKET = 'master_files';
const LIMIT_MB = Number(process.env.MAX_STORAGE_MB) || 2048;

async function assertRoom(bytes = 0) {
  const [sum] = await mongoose.connection.db.collection(`${BUCKET}.files`).aggregate([{ $group: { _id: null, bytes: { $sum: '$length' } } }]).toArray();
  if ((sum ? sum.bytes : 0) + bytes > LIMIT_MB * 1048576) throw new HttpError(507, 'The file storage of Master CRM is full. Ask the administrator to remove old files or raise the limit.');
}

module.exports = { BUCKET, assertRoom };
