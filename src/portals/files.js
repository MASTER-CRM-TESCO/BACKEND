// Files chosen in a form of a connected module. The browser uploads them to Master CRM first; when
// the record is saved they are handed to the original portal's own file store and removed here, so
// the portal keeps the only copy.
const mongoose = require('mongoose');
const { HttpError } = require('../lib/crud');
const { BUCKET } = require('../lib/storage');

const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET });

// `kept`: a file of a record this person may already see, not one just uploaded.
async function waiting(L, ref, kept = false) {
  const id = ref && ref.id;
  const [f] = mongoose.isValidObjectId(id) ? await bucket().find({ _id: new mongoose.Types.ObjectId(id) }).toArray() : [];
  if (!f || (!kept && String((f.metadata || {}).uploadedBy) !== String(L.user._id) && !(f.metadata || {}).share)) throw new HttpError(400, `“${(ref && ref.name) || 'The file'}” is no longer available. Please choose it again.`);
  const name = String((ref && ref.name) || f.filename).replace(/[\\/\r\n"]/g, '_').slice(0, 200);
  return {
    id, name, size: f.length, type: f.metadata.type || 'application/octet-stream',
    stream: () => bucket().openDownloadStream(f._id),
    async buffer() { const parts = []; for await (const c of bucket().openDownloadStream(f._id)) parts.push(c); return Buffer.concat(parts); },
    async base64() { return (await this.buffer()).toString('base64'); },
    // Handed over; a copy left behind by a failed clean-up does no harm.
    done: async () => !f.metadata.share && bucket().delete(f._id).catch((e) => console.error('[files]', e.message)),
  };
}

// The files of a record before and after an edit: which are new, which were taken off.
function fileChanges(before, after) {
  const old = new Set((before || []).map((f) => String(f.id))), now = new Set((after || []).map((f) => String(f.id)));
  return { added: (after || []).filter((f) => f && f.id && !old.has(String(f.id))), removed: (before || []).filter((f) => f.id && !now.has(String(f.id))) };
}

// Sends files to a portal the way its own page does, as a form.
async function sendForm(L, path, field, files, fields = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v ?? ''));
  for (const f of files) form.append(field, new Blob([await f.buffer()], { type: f.type }), f.name);
  L.fresh();
  const r = await L.raw(path, { method: 'POST', body: form }), json = await r.json().catch(() => null);
  L.fresh();
  if (r.status === 401) throw L.portal.api.ended();
  return L.portal.api.answer({ status: r.status, json }, 'POST', path);
}

const MB = 1048576;
// Some portals keep a size as text, e.g. "1.2 MB".
const bytes = (v) => { if (typeof v === 'number') return v; const m = /([\d.]+)\s*(kb|mb|gb|b)?/i.exec(String(v || '')); return m ? Math.round(Number(m[1]) * ({ kb: 1024, mb: MB, gb: MB * 1024 }[(m[2] || 'b').toLowerCase()] || 1)) || 0 : 0; };
const inMb = (n, digits = 1) => `${(n / MB).toFixed(digits)} MB`;

module.exports = { waiting, fileChanges, sendForm, bytes, inMb };
