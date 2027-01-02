// File storage for every module. Bytes are streamed into GridFS (collections
// master_files.files and master_files.chunks), so large drawings never load into memory.
const express = require('express');
const mongoose = require('mongoose');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const router = express.Router();
const { MODULE_IDS } = require('../config/modules');
const { handle, HttpError } = require('../lib/crud');
const { BUCKET, assertRoom } = require('../lib/storage');

const MAX_MB = Number(process.env.MAX_UPLOAD_MB) || 100;
const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET });
// Program files and web pages are refused; documents, images and CAD files are accepted.
const BLOCKED = /\.(exe|bat|cmd|com|msi|scr|ps1|vbs|js|mjs|jar|sh|html?|xhtml|svg|php|hta)$/i;
// Only these are ever shown inside the browser; everything else downloads.
const INLINE = /^(application\/pdf|image\/(png|jpe?g|gif|webp|bmp)|text\/plain)$/i;

const ref = (f) => ({ id: String(f._id), name: f.filename, size: f.length, type: f.metadata.type });

// The records of each module that hold files. An order, a handover, a design request and a material
// request pass between departments, so the files on them open for all four; a file that is only on
// a lead, a quotation, a vendor's order and the like stays in its own module.
const HOLDS = {
  passed: { sales_orders: ['attachments', 'designFiles'], exec_handovers: ['attachments'], exec_projects: ['handoverAttachments'], exec_material_requests: ['boq'], master_design_requests: ['attachments', 'approvedFiles'] },
  design: { master_design_submittals: ['file'], master_design_documents: ['file'] },
  execution: { exec_daily_reports: ['photos'] },
  procurement: { procurement_orders: ['invoice', 'attachments'], procurement_forms: ['files'], procurement_challans: ['document'] },
  sales: { sales_leads: ['attachments'], sales_quotations: ['file', 'attachments'] },
};
const holds = (group, id) => Promise.all(Object.entries(HOLDS[group]).map(([name, paths]) =>
  mongoose.connection.db.collection(name).findOne({ $or: paths.map((p) => ({ [`${p}.id`]: id })) }, { projection: { _id: 1 } }))).then((r) => r.some(Boolean));

// Work files are open to everyone in the module they belong to, and to the departments they were
// passed on to. ERM and HRMS keep their files on the original portals' servers; an older file
// stored here for them opens for its owner only.
const WORK = ['sales', 'design', 'execution', 'procurement'];
async function canRead(user, f) {
  const m = f.metadata || {};
  if (user.isSuperAdmin || String(m.uploadedBy) === String(user._id)) return true;
  if (!WORK.includes(m.module)) return false;
  const mine = WORK.filter((id) => user.canAccess(id));
  if (!mine.length) return false;
  if (mine.includes(m.module) || m.share) return true;
  for (const group of ['passed', ...mine]) if (await holds(group, String(f._id))) return true;
  return false;
}

async function load(req) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'File not found.');
  const [f] = await bucket().find({ _id: new mongoose.Types.ObjectId(req.params.id) }).toArray();
  if (!f) throw new HttpError(404, 'File not found.');
  if (!(await canRead(req.user, f))) throw new HttpError(403, 'You do not have permission to open this file.');
  return f;
}

// POST /api/files?module=sales&name=quote.pdf   body: the raw file
router.post('/', handle(async (req, res) => {
  const moduleId = String(req.query.module || '');
  const name = String(req.query.name || '').replace(/[\\/\r\n"]/g, '_').trim().slice(0, 200);
  if (!MODULE_IDS.includes(moduleId) || ['hrms', 'erm'].includes(moduleId) || !req.user.canAccess(moduleId)) throw new HttpError(403, 'You cannot upload files here.');
  if (!name) throw new HttpError(400, 'The file needs a name.');
  if (BLOCKED.test(name)) throw new HttpError(400, 'This file type is not allowed.');
  const tooBig = new HttpError(413, `The file is larger than ${MAX_MB} MB.`);
  if (Number(req.headers['content-length']) > MAX_MB * 1048576) throw tooBig;
  await assertRoom(Number(req.headers['content-length']) || 0);

  let size = 0;
  const meter = new Transform({
    transform(chunk, _enc, cb) { size += chunk.length; cb(size > MAX_MB * 1048576 ? tooBig : null, chunk); },
  });
  const type = String(req.query.type || 'application/octet-stream').slice(0, 100);
  const out = bucket().openUploadStream(name, { metadata: { module: moduleId, type, uploadedBy: req.user._id, uploadedByName: req.user.name } });
  await pipeline(req, meter, out);
  if (!size) { await bucket().delete(out.id); throw new HttpError(400, 'The file is empty.'); }
  res.status(201).json({ success: true, data: { id: String(out.id), name, size, type } });
}));

async function send(f, res) {
  const inline = INLINE.test(f.metadata.type);
  res.set({
    'Content-Type': inline ? f.metadata.type : 'application/octet-stream', 'Content-Length': f.length,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
  });
  await pipeline(bucket().openDownloadStream(f._id), res);
}

// GET /api/files/:id   the bytes
router.get('/:id', handle(async (req, res) => send(await load(req), res)));

router.get('/:id/info', handle(async (req, res) => res.json({ success: true, data: ref(await load(req)) })));

// GET /api/files/shared/:id/:key   a file written into a record of an original portal
const shared = handle(async (req, res) => {
  const { id, key } = req.params;
  const [f] = mongoose.isValidObjectId(id) && /^[a-f0-9]{48}$/.test(key) ? await bucket().find({ _id: new mongoose.Types.ObjectId(id), 'metadata.share': key }).toArray() : [];
  if (!f) throw new HttpError(404, 'File not found.');
  res.set('X-Robots-Tag', 'noindex');
  await send(f, res);
});

module.exports = Object.assign(router, { shared });
