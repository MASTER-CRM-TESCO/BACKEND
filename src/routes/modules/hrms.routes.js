const express = require('express');
const router = express.Router();
const Employee = require('../../models/hrms/Employee');
const Attendance = require('../../models/hrms/Attendance');
const LeaveRequest = require('../../models/hrms/LeaveRequest');
const Department = require('../../models/hrms/Department');
const Designation = require('../../models/hrms/Designation');
const Announcement = require('../../models/hrms/Announcement');
const Asset = require('../../models/hrms/Asset');
const Allowance = require('../../models/hrms/Allowance');
const Complaint = require('../../models/hrms/Complaint');
const Payslip = require('../../models/hrms/Payslip');
const { nextId } = require('../../models/sales/Counter');

router.get('/context', (req, res) => res.json({ success: true, module: 'hrms', roles: req.user.rolesIn('hrms'), isSuperAdmin: req.user.isSuperAdmin }));
router.get('/health', (req, res) => res.json({ success: true, module: 'hrms', status: 'ok' }));

function crud(path, Model, opts = {}) {
  const { idPrefix, idStart, idField = '_id' } = opts;
  router.get(`/${path}`, async (req, res) => {
    try { res.json({ success: true, data: await Model.find({}).sort({ createdAt: -1 }).limit(5000) }); }
    catch (e) { res.status(500).json({ success: false, message: e.message }); }
  });
  router.post(`/${path}`, async (req, res) => {
    try {
      const body = { ...req.body };
      if (idPrefix && !body[idField]) body[idField] = await nextId(`hrms_${path}`, idPrefix, idStart);
      res.status(201).json({ success: true, data: await Model.create(body) });
    } catch (e) { res.status(e.code === 11000 ? 409 : 400).json({ success: false, message: e.message }); }
  });
  router.patch(`/${path}/:id`, async (req, res) => {
    try {
      const key = idField === '_id' ? { _id: req.params.id } : { [idField]: req.params.id };
      const doc = await Model.findOneAndUpdate(key, req.body, { new: true, runValidators: true });
      if (!doc) return res.status(404).json({ success: false, message: 'Not found' });
      res.json({ success: true, data: doc });
    } catch (e) { res.status(400).json({ success: false, message: e.message }); }
  });
  router.delete(`/${path}/:id`, async (req, res) => {
    const key = idField === '_id' ? { _id: req.params.id } : { [idField]: req.params.id };
    const d = await Model.findOneAndDelete(key); res.json({ success: !!d });
  });
}

crud('employees', Employee, { idPrefix: 'EMP', idStart: 1000, idField: 'employeeId' });
crud('attendance', Attendance);
crud('leave-requests', LeaveRequest);
crud('departments', Department);
crud('designations', Designation);
crud('announcements', Announcement);
crud('assets', Asset, { idPrefix: 'AST', idStart: 1000, idField: 'assetId' });
crud('allowances', Allowance, { idPrefix: 'ALW', idStart: 2000, idField: 'reqId' });
crud('complaints', Complaint);
crud('payslips', Payslip);

// Approve / reject a leave request
router.post('/leave-requests/:id/decision', async (req, res) => {
  const { decision } = req.body || {};   // Approved | Rejected
  const doc = await LeaveRequest.findByIdAndUpdate(req.params.id, { status: decision }, { new: true });
  if (!doc) return res.status(404).json({ success: false, message: 'Not found' });
  res.json({ success: true, data: doc });
});

// Approve / reject an allowance claim (sets status + approved/rejected amount)
router.post('/allowances/:id/decision', async (req, res) => {
  const { decision } = req.body || {};   // Approved | Rejected
  const a = await Allowance.findById(req.params.id);
  if (!a) return res.status(404).json({ success: false, message: 'Not found' });
  const update = decision === 'Approved'
    ? { status: 'Approved', approvedAmt: a.claim || 0, rejectedAmt: 0 }
    : { status: 'Rejected', approvedAmt: 0, rejectedAmt: a.claim || 0 };
  const doc = await Allowance.findByIdAndUpdate(req.params.id, update, { new: true });
  res.json({ success: true, data: doc });
});

// Update complaint status (Open / In Progress / Resolved)
router.post('/complaints/:id/status', async (req, res) => {
  const { status } = req.body || {};
  const doc = await Complaint.findByIdAndUpdate(req.params.id, { status }, { new: true });
  if (!doc) return res.status(404).json({ success: false, message: 'Not found' });
  res.json({ success: true, data: doc });
});

// Generate a payslip from a payroll row (creates/updates a Payslip marked Paid)
router.post('/payslips/generate', async (req, res) => {
  try {
    const b = req.body || {};
    const doc = await Payslip.create({ name: b.name, employeeId: b.employeeId, department: b.department, period: b.period || 'December 2026', salary: b.salary || 0, payable: b.payable || b.salary || 0, status: 'Paid' });
    res.status(201).json({ success: true, data: doc });
  } catch (e) { res.status(400).json({ success: false, message: e.message }); }
});

// Run payroll — mark all pending payslips Paid for a period
router.post('/payroll/run', async (req, res) => {
  const period = (req.body && req.body.period) || 'December 2026';
  const r = await Payslip.updateMany({ period, status: { $ne: 'Paid' } }, { status: 'Paid' });
  res.json({ success: true, period, modified: r.modifiedCount ?? r.nModified ?? 0 });
});

const has = (s, kw) => String(s || '').toLowerCase().includes(kw);
router.get('/dashboard', async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const [emps, depts, leaves, att] = await Promise.all([
      Employee.find({}), Department.find({}), LeaveRequest.find({}), Attendance.find({ date: today }),
    ]);
    res.json({
      success: true,
      employees: {
        total: emps.length,
        active: emps.filter((e) => has(e.status, 'active')).length,
        onLeave: emps.filter((e) => has(e.status, 'leave')).length,
      },
      departments: { total: depts.length },
      leaveRequests: { pending: leaves.filter((l) => has(l.status, 'pending')).length, total: leaves.length },
      attendanceToday: {
        present: att.filter((a) => has(a.status, 'time') || has(a.status, 'late')).length,
        late: att.filter((a) => has(a.status, 'late')).length,
        absent: att.filter((a) => has(a.status, 'absent')).length,
      },
    });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

module.exports = router;
