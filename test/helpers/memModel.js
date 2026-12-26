// Minimal in-memory stand-in for a Mongoose model, enough to exercise the routes
// (find().sort().limit(), findOne, create, findOneAndUpdate, findOneAndDelete,
// findByIdAndUpdate, updateMany) without a live MongoDB.
let _id = 0;
const oid = () => (++_id).toString(16).padStart(24, '0');
const str = (v) => String(v ?? '');

function matches(doc, filter) {
  return Object.entries(filter || {}).every(([k, v]) => {
    if (k === '$or') return v.some((f) => matches(doc, f));
    if (k === '$and') return v.every((f) => matches(doc, f));
    if (k.includes('.')) { const [a, b] = k.split('.'); return (doc[a] || []).some((x) => matches(x, { [b]: v })); }
    const vals = (Array.isArray(doc[k]) ? doc[k] : [doc[k]]).map(str);
    if (v instanceof RegExp) return vals.some((x) => v.test(x));
    if (v && typeof v === 'object' && Object.keys(v).some((o) => o[0] === '$')) {
      return Object.entries(v).every(([op, x]) => {
        if (op === '$ne') return !vals.includes(str(x));
        if (op === '$in') return vals.some((y) => x.map(str).includes(y));
        if (op === '$nin') return !vals.some((y) => x.map(str).includes(y));
        if (op === '$gte') return vals[0] >= str(x);
        if (op === '$lte') return vals[0] <= str(x);
        if (op === '$exists') return (doc[k] !== undefined) === x;
        throw new Error(`memModel: ${op} is not supported`);
      });
    }
    return vals.includes(str(v));
  });
}

function query(list) {
  const p = Promise.resolve(list);
  p.sort = () => query(list);
  p.limit = () => query(list);
  return p;
}

function memModel(seed = []) {
  const store = seed.map((d) => ({ _id: oid(), createdAt: new Date(), ...d }));
  return {
    _store: store,
    find: (f) => query(store.filter((d) => matches(d, f))),
    findOne: (f) => Promise.resolve(store.find((d) => matches(d, f)) || null),
    create: (doc) => { const d = { _id: oid(), createdAt: new Date(), ...doc }; store.push(d); return Promise.resolve(d); },
    findOneAndUpdate: (f, upd) => { const d = store.find((x) => matches(x, f)); if (d) Object.assign(d, upd); return Promise.resolve(d || null); },
    findOneAndDelete: (f) => { const i = store.findIndex((x) => matches(x, f)); if (i < 0) return Promise.resolve(null); return Promise.resolve(store.splice(i, 1)[0]); },
    findByIdAndUpdate: (id, upd) => { const d = store.find((x) => String(x._id) === String(id)); if (d) Object.assign(d, upd); return Promise.resolve(d || null); },
    countDocuments: (f) => Promise.resolve(store.filter((d) => matches(d, f)).length),
    deleteMany: (f) => { const keep = store.filter((d) => !matches(d, f)); store.length = 0; store.push(...keep); return Promise.resolve({}); },
    updateMany: (f, upd) => { const m = store.filter((d) => matches(d, f)); m.forEach((d) => Object.assign(d, upd)); return Promise.resolve({ modifiedCount: m.length }); },
  };
}

// Put an in-memory model behind a Mongoose one.
const patch = (M, seed) => { const m = memModel(seed); for (const k of Object.keys(m)) if (k !== '_store') M[k] = m[k]; return m; };

module.exports = { memModel, patch };
