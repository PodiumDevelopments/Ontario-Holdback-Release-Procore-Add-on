// Maps Procore companies, projects, commitment contracts and subcontractor invoices to the app model (src/core/model.js).
// Decisions and endpoint notes: docs/procore-integration.md.
//
//   Companies   GET /rest/v1.0/companies
//   Projects    GET /rest/v1.1/projects?company_id=                                                     (GA)
//   Contracts   GET /rest/v2.0/companies/{company_id}/projects/{project_id}/commitment_contracts       (beta, view=extended)
//   Invoices    GET /rest/v1.1/requisitions?project_id=                                                 (GA)
//
// Holdback is not stored on a commitment (only retainage_percent). Each contract carries its approved invoices, trimmed
// to what the holdback calculation needs; the pages pick the right one for each anniversary (Form6Model.holdbackFor).

export async function listCompanies(client) {
  const rows = await client.getAll('/rest/v1.0/companies', {});
  return rows.filter(c => c.is_active !== false).map(c => ({ id: c.id, name: c.name }));
}

export async function listProjects(client, companyId) {
  const rows = await client.getAll('/rest/v1.1/projects', { company_id: companyId, 'filters[by_status]': 'All' }, companyId);
  return rows.map(mapProject);
}

export function mapProject(p) {
  return {
    procoreId: p.id,
    name: p.name || p.display_name,            // plain name for the letters ("283 Queen")
    label: p.display_name || p.name,           // with the project number, for the picker
    active: p.active !== false,
    address: [p.address, p.city, p.state_code, p.zip].filter(Boolean).join(', ')
  };
}

const APPROVED = new Set(['approved', 'approved_as_noted']);

/** Fetch and map one project's contracts with their approved invoices. About 2 + pages calls. */
export async function syncProject(client, companyId, procoreProjectId) {
  let [commitments, requisitions] = await Promise.all([
    client.getAll(`/rest/v2.0/companies/${companyId}/projects/${procoreProjectId}/commitment_contracts`, { view: 'extended' }, companyId),
    client.getAll('/rest/v1.1/requisitions', { project_id: procoreProjectId }, companyId)
  ]);
  // The G702 summary (holdback) should be in the default view; if this company's API leaves it out, ask for the
  // heavier extended view once rather than showing contracts without holdback.
  if (requisitions.some(r => APPROVED.has(r.status) && !r.summary)) {
    requisitions = await client.getAll('/rest/v1.1/requisitions', { project_id: procoreProjectId, view: 'extended' }, companyId);
  }
  // Released retainage is only on an invoice's line items. Fetch them only for invoices that look like they released
  // holdback (see releaseCandidates), one at a time to stay gentle on the rate limit.
  const released = {};
  for (const r of releaseCandidates(requisitions)) {
    const { body } = await client.get(`/rest/v1.1/requisitions/${r.id}`, { project_id: procoreProjectId, view: 'items' }, companyId);
    released[r.id] = releasedOn(body);
  }
  return mapContracts(commitments, requisitions, released);
}

/**
 * Approved invoices that probably released retainage: not plain progress invoices, and the retainage held went down
 * from the contract's previous approved invoice. Some companies set every invoice to "progress and retainage release",
 * so the type alone would mean fetching line items for almost every invoice. A release that is smaller than the
 * retainage withheld on the same invoice doesn't lower the total and is not caught – annual releases normally are.
 */
export function releaseCandidates(requisitions) {
  const byCommitment = {};
  requisitions.filter(r => APPROVED.has(r.status)).forEach(r => (byCommitment[r.commitment_id] ||= []).push(r));
  const out = [];
  for (const list of Object.values(byCommitment)) {
    list.sort((a, b) => String(a.requisition_end || a.billing_date).localeCompare(String(b.requisition_end || b.billing_date)) || a.number - b.number);
    let prev = null;
    for (const r of list) {
      const held = r.summary && r.summary.total_retainage != null ? Number(r.summary.total_retainage) : null;
      if (r.invoice_type && r.invoice_type !== 'progress' && prev != null && held != null && held < prev - 0.005) out.push(r);
      if (held != null) prev = held;
    }
  }
  return out;
}

/** Retainage released on one invoice: work completed + stored materials, summed over its line items (decimal string). */
export function releasedOn(requisition) {
  const cents = (requisition.items || []).reduce((s, i) =>
    s + Math.round((Number(i.work_completed_retainage_released_this_period) || 0) * 100)
      + Math.round((Number(i.materials_stored_retainage_released_this_period) || 0) * 100), 0);
  return (cents / 100).toFixed(2);
}

export function mapContracts(commitments, requisitions, releasedById = {}) {
  const invoices = {};
  for (const r of requisitions) {
    if (!APPROVED.has(r.status)) continue;
    (invoices[r.commitment_id] ||= []).push({ ...mapInvoice(r), retainageReleased: releasedById[r.id] || null });
  }
  for (const list of Object.values(invoices)) list.sort((a, b) => a.periodEnd.localeCompare(b.periodEnd) || a.number - b.number);

  return commitments
    .filter(c => c.executed && !c.deleted_at)
    .map(c => ({
      id: 'procore-' + c.id,
      contractor: (c.vendor && c.vendor.name) || '',
      poNumber: c.number || '',
      title: c.title || '',
      contractDate: c.contract_date || c.execution_date || '',   // open question 1 in docs/procore-integration.md
      status: c.status || '',
      commitmentType: c.type || '',          // WorkOrderContract | PurchaseOrderContract (for the Procore link)
      retainagePercent: c.retainage_percent ?? null,
      contractValue: c.revised_contract_amount ?? c.grand_total ?? null,
      holdbackAmount: 0,                                          // per anniversary: Form6Model.holdbackFor
      procoreInvoices: invoices[c.id] || [],
      source: 'procore',
      externalIds: { procoreCommitmentId: c.id, procoreVendorId: c.vendor ? c.vendor.id : null }
    }))
    .filter(c => c.contractDate);
}

/** The parts of an invoice the holdback calculation and the UI need. */
export function mapInvoice(r) {
  const s = r.summary || {};
  return {
    id: r.id,
    number: r.number,
    invoiceNumber: r.invoice_number || '',
    periodEnd: r.requisition_end || r.billing_date,   // holdback "up to the anniversary" is about when the work was done
    billingDate: r.billing_date,
    invoiceType: r.invoice_type || 'progress',
    totalRetainage: s.total_retainage == null ? null : String(s.total_retainage)
  };
}
