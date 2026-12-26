// Employee documents, kept in GridFS next to the other uploads (master_files). They carry the
// employee they belong to and are reached only through the HRMS routes, not through /api/files.
const mongoose = require('mongoose');
const { pipeline } = require('stream/promises');
const { HttpError } = require('./crud');
const { BUCKET, assertRoom } = require('./storage');

const MAX_MB = 5;
const BLOCKED = /\.(exe|bat|cmd|com|msi|scr|ps1|vbs|js|mjs|jar|sh|html?|xhtml|svg|php|hta)$/i;
const INLINE = /^(application\/pdf|image\/(png|jpe?g|gif|webp|bmp)|text\/plain)$/i;
const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET });
const of = (person) => ({ 'metadata.module': 'hrms', 'metadata.employee': String(person) });

const list = (person) => bucket().find(of(person)).sort({ uploadDate: -1 }).toArray();
const view = (f, employeeId) => ({ id: String(f._id), name: f.filename, size: f.length, type: f.metadata.type, date: f.uploadDate, path: `/hrms/employees/${encodeURIComponent(employeeId)}/documents/${f._id}` });
async function find(person, id) {
  const [f] = mongoose.isValidObjectId(id) ? await bucket().find({ ...of(person), _id: new mongoose.Types.ObjectId(id) }).toArray() : [];
  if (!f) throw new HttpError(404, 'File not found.');
  return f;
}
async function save(person, { name: given, type }, bytes, user) {
  const name = String(given || '').replace(/[\\/\r\n"]/g, '_').trim().slice(0, 200);
  if (!name) throw new HttpError(400, 'The file needs a name.');
  if (BLOCKED.test(name)) throw new HttpError(400, 'This file type is not allowed.');
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new HttpError(400, 'The file is empty.');
  if (bytes.length > MAX_MB * 1048576) throw new HttpError(413, `File too large. The limit is ${MAX_MB} MB.`);
  await assertRoom(bytes.length);
  const out = bucket().openUploadStream(name, { metadata: { module: 'hrms', employee: String(person), type: String(type || 'application/octet-stream').slice(0, 100), uploadedBy: user._id, uploadedByName: user.name } });
  await new Promise((resolve, reject) => { out.on('finish', resolve).on('error', reject); out.end(bytes); });
  return find(person, out.id);
}
async function send(f, res) {
  const inline = INLINE.test(f.metadata.type);
  res.set({ 'Content-Type': inline ? f.metadata.type : 'application/octet-stream', 'Content-Length': f.length, 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.filename)}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
  await pipeline(bucket().openDownloadStream(f._id), res);
}
const remove = (id) => bucket().delete(id);
const removeAll = async (person) => { for (const f of await list(person)) await remove(f._id); };

module.exports = { list, view, find, save, send, remove, removeAll };
