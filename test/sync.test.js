// Mapping Procore commitments and subcontractor invoices to app contracts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapContracts, mapInvoice, releasedOn, releaseCandidates } from '../server/procore/sync.js';

test('release candidates: only release-type invoices where the retainage held went down', () => {
  const r = (id, c, end, total, type = 'progress_and_retainage_release', status = 'approved') =>
    ({ id, number: id, commitment_id: c, status, requisition_end: end, invoice_type: type, summary: { total_retainage: total } });
  const ids = releaseCandidates([
    r(1, 1, '2025-01-31', '1000'), r(2, 1, '2025-02-28', '2000'), r(3, 1, '2025-03-31', '500'),   // 3: dropped → release
    r(4, 1, '2025-04-30', '900'), r(5, 1, '2025-05-31', '100', 'progress'),                         // 5: plain progress
    r(6, 2, '2025-01-31', '300'), r(7, 2, '2025-02-28', '0', 'retainage_release', 'draft'),          // 7: not approved
    r(8, 3, '2025-01-31', '0')                                                                       // first invoice: no previous
  ]).map(x => x.id);
  assert.deepEqual(ids, [3]);
});

test('released retainage sums work and materials releases over line items', () => {
  assert.equal(releasedOn({ items: [
    { work_completed_retainage_released_this_period: '1000.10', materials_stored_retainage_released_this_period: '0.0' },
    { work_completed_retainage_released_this_period: '200.20', materials_stored_retainage_released_this_period: '50' }] }), '1250.30');
  assert.equal(releasedOn({}), '0.00');
});

test('released amounts are attached to their invoices', () => {
  const [c] = mapContracts([{ id: 1, executed: true, contract_date: '2024-04-01', vendor: { name: 'TEST' } }],
    [{ id: 5, number: 5, commitment_id: 1, status: 'approved', requisition_end: '2025-05-31', invoice_type: 'retainage_release', summary: { total_retainage: '0' } }],
    { 5: '4000.00' });
  assert.equal(c.procoreInvoices[0].retainageReleased, '4000.00');
});

const commitment = (id, extra = {}) => ({
  id, number: 'SC-' + id, title: 'Concrete', executed: true, contract_date: '2024-04-01', execution_date: '2024-04-05',
  retainage_percent: 10, grand_total: '100000.00', vendor: { id: '77', name: 'TEST Concrete Ltd.' }, ...extra
});
const requisition = (id, commitmentId, status, end, total, extra = {}) => ({
  id, number: id, commitment_id: commitmentId, status, requisition_end: end, billing_date: end, invoice_number: 'INV-' + id,
  invoice_type: 'progress', summary: { total_retainage: total }, ...extra
});

test('maps executed commitments with their approved invoices, sorted by billing period', () => {
  const [c] = mapContracts(
    [commitment(1), commitment(2, { executed: false })],
    [requisition(12, 1, 'approved', '2025-02-28', '2000.00'), requisition(11, 1, 'approved_as_noted', '2025-01-31', '1000.00'),
     requisition(13, 1, 'under_review', '2025-03-31', '3000.00'), requisition(14, 2, 'approved', '2025-01-31', '9.00')]
  );
  assert.equal(c.id, 'procore-1');
  assert.equal(c.contractor, 'TEST Concrete Ltd.');
  assert.equal(c.poNumber, 'SC-1');
  assert.equal(c.contractDate, '2024-04-01');
  assert.equal(c.source, 'procore');
  assert.deepEqual(c.procoreInvoices.map(i => i.number), [11, 12]);   // drafts / under review ignored
});

test('contract date falls back to the execution date; contracts without a date are skipped', () => {
  const list = mapContracts([commitment(1, { contract_date: null }), commitment(2, { contract_date: null, execution_date: null })], []);
  assert.deepEqual(list.map(c => [c.id, c.contractDate]), [['procore-1', '2024-04-05']]);
});

test('invoice period end comes from requisition_end, with billing date as fallback', () => {
  assert.equal(mapInvoice(requisition(1, 1, 'approved', '2025-03-31', '1', { billing_date: '2025-04-05' })).periodEnd, '2025-03-31');
  assert.equal(mapInvoice({ id: 2, number: 2, billing_date: '2025-04-05', summary: {} }).periodEnd, '2025-04-05');
  assert.equal(mapInvoice({ id: 3, number: 3, billing_date: '2025-04-05' }).totalRetainage, null);
});
