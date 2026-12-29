// A Sales handover of the original portals (one record shared by Sales, Execution and
// Procurement) in the words Master CRM uses for it.
const { num } = require('../lib/money');
const name = (v) => (v && typeof v === 'object' ? v.name || '' : v || '');

// How far the site is: Execution writes its tasks and daily updates on the handover, newest first.
function siteOf(h) {
  const tasks = h.executionTasks || [], [last] = h.executionUpdates || [];
  if (!tasks.length && !last) return null;
  return { status: last ? last.projectStatus || '' : '', percent: last && last.progressPercent != null ? last.progressPercent : null, date: last ? String(last.reportDate || '').slice(0, 10) : '', done: tasks.filter((t) => t.status === 'Done').length, total: tasks.length };
}

// `path` is where Master CRM reads the handover's files from.
function handoverOf(h, path) {
  const d = h.details || {}, s = h.scope || {}, t = h.timeline || {}, p = h.pricing || {}, id = String(h._id || h.id);
  return {
    _id: id, ref: h.ref || '', status: h.status || 'Submitted', projectName: h.projectName || s.typeOfProject || h.projectType || d.projectLocation || '', clientName: h.clientName || d.clientName || '', projectType: s.typeOfProject || h.projectType || '',
    value: num(h.projectValue || p.quotedPrice), location: d.projectLocation || '', leadId: d.leadId || '', salespersonName: d.salespersonName || name(h.createdBy), salesManager: '', priority: h.priority || '',
    received: h.submittedAt ? String(h.submittedAt).slice(0, 10) : '', createdAt: h.submittedAt || h.createdAt, updatedAt: h.updatedAt, attachmentCount: h.attachmentCount ?? (h.attachments || []).length,
    details: {
      client: h.clientName || d.clientName || '', leadId: d.leadId || '', location: d.projectLocation || '', contact: d.contactDetails || '', billingName: d.billingName || '', mobile: d.mobileNumber || '', altMobile: d.alternateMobile || '', siteAddress: d.siteAddress || '', billingAddress: d.billingAddress || '',
      gst: d.gstNumber || '', emailWhatsapp: d.emailWhatsapp || '', salesperson: d.salespersonName || '', dateOfOrder: d.dateOfOrder || '', proposalRef: d.proposalRefNo || h.proposalRefNo || '', mapLink: d.mapLink || '',
      type: s.typeOfProject || h.projectType || '', size: s.projectSizeArea || '', length: s.length || 0, width: s.width || 0, unit: s.unit || '', design3d: !!s.design3D, design2d: !!s.design2D, transportClientScope: s.transportationClientScope || '', scaffoldingClientScope: s.scaffoldingClientScope || '',
      startDate: t.tentativeStartDate || '', completionDate: t.tentativeCompletionDate || '', leadTime: t.leadTimePromised || '', value: num(h.projectValue || p.quotedPrice),
      paymentTerms: (p.milestones || []).map((m) => ({ term: m.term || '', percentage: num(m.percentage), value: num(m.value) })), siteEngineerVisit: !!h.siteVisitCompleted, declaration: !!h.declarationAccepted, signature: h.declarationAccepted ? d.salespersonName || name(h.createdBy) : '',
    },
    attachments: (h.attachments || []).map((f) => ({ id: f.fileId, name: f.filename || 'File', type: f.mime || '', size: f.size || 0, path: `${path}/${encodeURIComponent(id)}/attachments/${encodeURIComponent(f.fileId)}` })),
    activity: (h.activity || []).map((a) => ({ by: name(a.by), title: a.type === 'comment' ? 'Comment' : a.message || a.toStatus || a.type || '', text: a.type === 'comment' ? a.message || '' : '', at: a.createdAt })),
    reviewedBy: name(h.reviewedBy), reviewedAt: h.reviewedAt || null, rejectReason: h.rejectReason || '', projectId: h.projectId || '',
    procStatus: h.procStatus || 'pending', procProjectId: h.procProjectId || '', procRejectReason: h.procRejectReason || '', procReviewedBy: name(h.procReviewedBy), procReviewedAt: h.procReviewedAt || null,
    ...(siteOf(h) ? { site: siteOf(h) } : {}),
    procHistory: (h.procHistory || []).map((x) => ({ status: x.status || '', by: name(x.by), note: x.note || '', at: x.at })),
  };
}

const STAGES = ['Ordered', 'Processing', 'Dispatched', 'In Transit', 'Reached Site'];
// The Procurement Portal writes a delivery stage into the log of a request, but its own field for
// the stage is never stored, so the log is what counts.
const stageOf = (m) => { const last = [...(m.statusLog || [])].reverse().find((l) => STAGES.includes(l.to)); return last ? last.to : m.deliveryStage || ''; };

// A material request, shared by Execution and Procurement in the same way.
function materialOf(m, path) {
  const id = String(m._id || m.id);
  return {
    _id: id, ref: m.ref || id, projectId: m.projectId || '', projectName: m.projectName || '', handoverRef: m.handoverRef || '', engineerName: name(m.createdBy), assigneeId: m.assigneeId || '', requesterId: (m.createdBy || {}).id || '',
    category: m.category || '', material: m.material || '', spec: m.spec || '', qty: num(m.qty), unit: m.unit || '', neededBy: m.neededBy || '', notes: m.notes || '',
    boq: (m.boq || []).map((f) => ({ id: f.fileId, name: f.filename || 'File', type: f.mime || '', size: f.size || 0, path: `${path}/${encodeURIComponent(id)}/boq/${encodeURIComponent(f.fileId)}` })),
    requestedBy: name(m.createdBy), requestedDate: m.createdAt ? String(m.createdAt).slice(0, 10) : '', status: m.status || 'Pending Approval', forwarded: m.status !== 'Pending Head Approval', seen: m.requesterSeen !== false,
    rejectReason: m.rejectReason || '', poRef: m.poRef || '', deliveryStage: stageOf(m), statusLog: (m.statusLog || []).map((l) => ({ to: l.to, by: l.by, portal: l.portal, note: l.note || '', at: l.at })), createdAt: m.createdAt, updatedAt: m.updatedAt,
  };
}

module.exports = { handoverOf, materialOf };
