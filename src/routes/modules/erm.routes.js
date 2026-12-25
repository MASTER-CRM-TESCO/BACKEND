const express = require('express');
const router = express.Router();
const Attendance = require('../../models/erm/Attendance');
const Leave = require('../../models/erm/Leave');
const Allowance = require('../../models/erm/Allowance');
const Complaint = require('../../models/erm/Complaint');
const Payslip = require('../../models/erm/Payslip');
const AttendanceRequest = require('../../models/erm/AttendanceRequest');

// Employees see only their OWN records; Managers (and MDs) see everyone's.
function isManager(user) {
  if (user.isSuperAdmin) return true;
  return user.rolesIn('erm').includes('Manager');
}
function scope(req) {
  if (isManager(req.user)) return {};
  return { employeeId: (req.user.employeeId || '').toUpperCase() };
}

router.get('/context', (req, res) => res.json({ success: true, module: 'erm', roles: req.user.rolesIn('erm'), isManager: isManager(req.user), isSuperAdmin: req.user.isSuperAdmin }));
router.get('/health', (req, res) => res.json({ success: true, module: 'erm', status: 'ok' }));

function crud(path, Model) {
  router.get(`/${path}`, async (req, res) => {
    try { res.json({ success: true, data: await Model.find(scope(req)).sort({ createdAt: -1 }).limit(5000) }); }
    catch (e) { res.status(500).json({ success: false, message: e.message }); }
  });
  router.post(`/${path}`, async (req, res) => {
    try {
      // An employee's submission is always stamped to themselves, never spoofed.
      const body = { ...req.body };
      if (!isManager(req.user) || !body.employeeId) body.employeeId = (req.user.employeeId || '').toUpperCase();
      if (!body.employeeName) body.employeeName = req.user.name;
      res.status(201).json({ success: true, data: await Model.create(body) });
    } catch (e) { res.status(400).json({ success: false, message: e.message }); }
  });
  router.patch(`/${path}/:id`, async (req, res) => {
    try {
      const doc = await Model.findOneAndUpdate({ _id: req.params.id, ...scope(req) }, req.body, { new: true, runValidators: true });
      if (!doc) return res.status(404).json({ success: false, message: 'Not found' });
      res.json({ success: true, data: doc });
    } catch (e) { res.status(400).json({ success: false, message: e.message }); }
  });
  router.delete(`/${path}/:id`, async (req, res) => { const d = await Model.findOneAndDelete({ _id: req.params.id, ...scope(req) }); res.json({ success: !!d }); });
}

crud('attendance', Attendance);
crud('leaves', Leave);
crud('allowances', Allowance);
crud('complaints', Complaint);
crud('payslips', Payslip);
crud('attendance-requests', AttendanceRequest);

// Manager-tier approval on leaves / allowances / attendance-requests.
function decision(path, Model) {
  router.post(`/${path}/:id/decision`, async (req, res) => {
    if (!isManager(req.user)) return res.status(403).json({ success: false, message: 'Manager role required' });
    const { decision } = req.body || {};  // Approved | Rejected
    const doc = await Model.findByIdAndUpdate(req.params.id, {
      managerStatus: decision, managerStatusBy: req.user.name, managerStatusAt: new Date(),
    }, { new: true });
    if (!doc) return res.status(404).json({ success: false, message: 'Not found' });
    res.json({ success: true, data: doc });
  });
}
decision('leaves', Leave);
decision('allowances', Allowance);
decision('attendance-requests', AttendanceRequest);

const has = (s, kw) => String(s || '').toLowerCase().includes(kw);
router.get('/dashboard', async (req, res) => {
  try {
    const f = scope(req);
    const month = new Date().toISOString().slice(0, 7); // YYYY-MM
    const [att, leaves, allowances, complaints] = await Promise.all([
      Attendance.find(f), Leave.find(f), Allowance.find(f), Complaint.find(f),
    ]);
    const body = {
      success: true,
      scope: isManager(req.user) ? 'team' : 'self',
      attendance: {
        presentThisMonth: att.filter((a) => (a.date || '').startsWith(month) && has(a.status, 'present')).length,
      },
      leaves: { pending: leaves.filter((l) => has(l.status, 'pending')).length, total: leaves.length },
      allowances: { pending: allowances.filter((a) => has(a.status, 'pending')).length, total: allowances.length },
      complaints: { open: complaints.filter((c) => has(c.status, 'open') || has(c.status, 'progress')).length, total: complaints.length },
    };
    if (isManager(req.user)) {
      body.awaitingManager = {
        leaves: leaves.filter((l) => !l.managerStatus).length,
        allowances: allowances.filter((a) => !a.managerStatus).length,
      };
    }
    res.json(body);
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

module.exports = router;
