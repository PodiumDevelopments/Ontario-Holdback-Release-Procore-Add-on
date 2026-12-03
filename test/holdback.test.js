// Form6Model.holdbackFor – the Form 6 holdback is what was held up to the anniversary date.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// model.js is a browser script; load it with format.js into a sandbox.
const ctx = vm.createContext({});
for (const f of ['src/core/format.js', 'src/core/model.js']) vm.runInContext(readFileSync(f, 'utf8') + '\nthis.Fmt = typeof Fmt !== "undefined" ? Fmt : this.Fmt; this.Form6Model = typeof Form6Model !== "undefined" ? Form6Model : undefined;', ctx);
const { Form6Model } = ctx;

const inv = (number, periodEnd, totalRetainage) => ({ id: number, number, invoiceNumber: String(number), periodEnd, totalRetainage });
const contract = invoices => ({ id: 'c1', contractDate: '2024-04-01', procoreInvoices: invoices });

test('uses the last invoice whose billing period ended on or before the anniversary', () => {
  const c = contract([inv(1, '2025-01-31', '1000.00'), inv(2, '2025-03-31', '2500.50'), inv(3, '2025-04-30', '4000.00')]);
  const h = Form6Model.holdbackFor(c, '2025-04-01');
  assert.equal(h.source, 'invoice');
  assert.equal(h.amount, 2500.5);
  assert.equal(h.invoice.number, 2);
});

test('an invoice whose period ends on the anniversary counts', () => {
  assert.equal(Form6Model.holdbackFor(contract([inv(1, '2025-04-01', '700')]), '2025-04-01').amount, 700);
});

test('releases already reduce the running total (net of earlier releases)', () => {
  const c = contract([inv(1, '2025-03-31', '5000'), inv(2, '2025-06-30', '1200')]);   // retainage released in June
  assert.equal(Form6Model.holdbackFor(c, '2026-04-01').amount, 1200);
});

test('no approved invoices before the anniversary → 0, flagged', () => {
  const h = Form6Model.holdbackFor(contract([inv(1, '2025-05-31', '900')]), '2025-04-01');
  assert.deepEqual([h.amount, h.source], [0, 'none']);
});

test('missing retainage total is flagged, not silently zero', () => {
  assert.equal(Form6Model.holdbackFor(contract([inv(1, '2025-03-31', null)]), '2025-04-01').source, 'unknown');
});

test('letter totals: released to date from release invoices, retained = net + released', () => {
  const c = contract([inv(1, '2025-03-31', '5000'), { ...inv(2, '2025-06-30', '1200'), retainageReleased: '3800.00' }, { ...inv(3, '2026-06-30', '0'), retainageReleased: '1200.00' }]);
  assert.deepEqual({ ...Form6Model.holdbackTotals(c, '2026-04-01') }, { net: 1200, released: 3800, retained: 5000, source: 'invoice' });
  assert.deepEqual({ ...Form6Model.holdbackTotals(c, '2025-04-01') }, { net: 5000, released: 0, retained: 5000, source: 'invoice' });
});

test('anniversary in a month: only after the first year, Feb 29 falls on Feb 28', () => {
  assert.equal(Form6Model.anniversaryInMonth({ contractDate: '2024-11-14' }, '2026-11'), '2026-11-14');
  assert.equal(Form6Model.anniversaryInMonth({ contractDate: '2024-11-14' }, '2024-11'), null);
  assert.equal(Form6Model.anniversaryInMonth({ contractDate: '2024-11-14' }, '2026-12'), null);
  assert.equal(Form6Model.anniversaryInMonth({ contractDate: '2024-02-29' }, '2025-02'), '2025-02-28');
});

test('anniversary from a month: that month first, then the following months, never the signing year', () => {
  const c = d => ({ contractDate: d });
  assert.equal(Form6Model.anniversaryFrom(c('2024-11-16'), '2026-11'), '2026-11-16');   // in the month
  assert.equal(Form6Model.anniversaryFrom(c('2024-11-16'), '2026-12'), '2027-11-16');   // passed → next year
  assert.equal(Form6Model.anniversaryFrom(c('2025-01-23'), '2026-11'), '2027-01-23');   // following months
  assert.equal(Form6Model.anniversaryFrom(c('2026-11-20'), '2026-11'), '2027-11-20');   // signed this month: first anniversary next year
  assert.equal(Form6Model.anniversaryFrom(c('2024-02-29'), '2027-02'), '2027-02-28');
});

test('retainage enabled: % on the contract, or retainage held on invoices; unknown for typed-in contracts', () => {
  const r = c => { const x = Form6Model.retainage(c); return [x.enabled, x.percent]; };
  assert.deepEqual(r({ source: 'procore', retainagePercent: 10, procoreInvoices: [] }), [true, 10]);
  assert.deepEqual(r({ source: 'procore', retainagePercent: 0, procoreInvoices: [{ totalRetainage: '500.00' }] }), [true, 0]);
  assert.deepEqual(r({ source: 'procore', retainagePercent: 0, procoreInvoices: [{ totalRetainage: '0' }] }), [false, 0]);
  assert.deepEqual(r({ source: 'procore', retainagePercent: null }), [false, null]);
  assert.deepEqual(r({ source: 'local', holdbackAmount: 100 }), [null, null]);
});

test('an override wins; typed-in contracts keep their amount', () => {
  assert.equal(Form6Model.holdbackFor({ ...contract([inv(1, '2025-03-31', '10')]), holdbackOverride: 42 }, '2025-04-01').amount, 42);
  assert.deepEqual({ ...Form6Model.holdbackFor({ holdbackAmount: 125000 }, '2025-04-01') }, { amount: 125000, source: 'manual' });
});

// Form6Model.cycle with "today" pinned, for a contract signed on `signed`.
function cycleOn(todayISO, signed) {
  const { Fmt } = ctx, realToday = Fmt.today;
  Fmt.today = () => Fmt.parseISO(todayISO);
  try { return Form6Model.cycle({ id: 'c', contractDate: signed }, {}); } finally { Fmt.today = realToday; }
}
const iso = d => ctx.Fmt.toISO(d);

test('status: soon before the anniversary, publish for 14 days after, then overdue', () => {
  const signed = '2026-03-10';   // first anniversary 2027-03-10, after the rule starts
  assert.equal(cycleOn('2027-03-05', signed).status, 'soon');
  assert.equal(cycleOn('2027-03-10', signed).status, 'publish');
  assert.equal(cycleOn('2027-03-10', signed).publishDaysLeft, 14);
  assert.equal(iso(cycleOn('2027-03-10', signed).publishBy), '2027-03-24');
  assert.equal(cycleOn('2027-03-24', signed).status, 'publish', 'the 14th day after the anniversary is the last day');
  assert.equal(cycleOn('2027-03-24', signed).publishDaysLeft, 0);
  assert.equal(cycleOn('2027-03-25', signed).status, 'overdue');
  assert.equal(cycleOn('2027-03-25', signed).publishDaysLeft, -1);
});

test('anniversaries before the rule starts (Jan 1, 2027) are skipped: the first one that counts is in 2027', () => {
  assert.equal(Form6Model.PUBLISH_START, '2027-01-01');
  // April contract, today Nov 2026: its April 2026 anniversary is not released; April 2027 is the one
  const april = cycleOn('2026-11-26', '2022-04-06');
  assert.deepEqual([april.dueISO, april.status, iso(april.publishBy)], ['2027-04-06', 'upcoming', '2027-04-20']);
  // Anniversary still ahead but before the rule (Dec 4, 2026): next year's counts
  assert.equal(cycleOn('2026-11-26', '2025-12-04').dueISO, '2027-12-04');
  // January 2027 anniversaries are the first ones due
  const jan = cycleOn('2027-01-10', '2025-01-05');
  assert.deepEqual([jan.dueISO, jan.status, jan.publishDaysLeft], ['2027-01-05', 'publish', 9]);
  assert.equal(cycleOn('2027-01-20', '2025-01-05').status, 'overdue');
  // Once 2027 has started, last year's unreleased anniversary is overdue as usual
  assert.equal(cycleOn('2028-02-01', '2025-01-05').dueISO, '2028-01-05');
});

test('Form 6 per contract: that contract only, its own date, holdback and payment date for one anniversary', () => {
  const c = { ...contract([inv(1, '2027-03-31', '1250.00'), inv(2, '2027-05-31', '9999')]), contractor: 'TEST Concrete Ltd.', poNumber: 'PO-1' };
  const v = Form6Model.formValues({ contract: c, project: { owner: 'TEST Owner', lienPremises: 'A', lienOffice: 'B' }, profile: { firstName: 'T' },
                                    settings: { paymentDays: 60 }, releases: {}, dueISO: '2027-04-01', noticeDate: new Date(2027, 3, 5) });
  assert.deepEqual([v.contractor, v.poNumber, v.owner, v.firstName], ['TEST Concrete Ltd.', 'PO-1', 'TEST Owner', 'T']);
  assert.equal(v.contractDate, ctx.Fmt.longDate(new Date(2024, 3, 1)));
  assert.equal(v.holdbackAmount, ctx.Fmt.money(1250));
  assert.equal(v.paymentDate, ctx.Fmt.longDate(new Date(2027, 4, 31)), 'anniversary + payment days');
  assert.equal(v.additionalInfo, 'Annual release of holdback for the contract year ending ' + ctx.Fmt.longDate(new Date(2027, 3, 1)) + '.');
  const own = Form6Model.formValues({ contract: { ...c, paymentDate: '2027-05-15', additionalInfo: 'TEST info' }, project: {}, profile: {},
                                      settings: { paymentDays: 60 }, releases: {}, dueISO: '2027-04-01' });
  assert.deepEqual([own.paymentDate, own.additionalInfo], [ctx.Fmt.longDate(new Date(2027, 4, 15)), 'TEST info']);
});
