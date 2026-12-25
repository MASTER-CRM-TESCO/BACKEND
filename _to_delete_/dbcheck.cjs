const fs = require('fs');
const envTxt = fs.readFileSync(process.argv[2], 'utf8');
const m = envTxt.match(/^\s*(?:MASTER_)?MONGO_URI\s*=\s*(.+)$/m);
if (!m) { console.log('NO_URI_FOUND'); process.exit(1); }
const uri = m[1].trim();
const mongoose = require('mongoose');
mongoose.connect(uri, { serverSelectionTimeoutMS: 9000 })
  .then(async (c) => {
    console.log('CONNECT_OK host=' + c.connection.host + ' db=' + c.connection.name);
    const cols = await c.connection.db.listCollections().toArray();
    console.log('collections=' + cols.length + ' :: ' + cols.map(x => x.name).slice(0, 15).join(', '));
    await mongoose.disconnect(); process.exit(0);
  })
  .catch((e) => { console.log('CONNECT_FAIL: ' + e.message); process.exit(2); });
