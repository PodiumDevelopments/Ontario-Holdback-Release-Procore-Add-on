// Monthly package: which anniversary each contract is in for, the checks, and the zip file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';

const ctx = vm.createContext({ TextEncoder, URLSearchParams, Uint8Array, DataView, ArrayBuffer, Uint32Array });
const expose = 'this.Fmt = Fmt; this.Form6Model = Form6Model; this.Zip = typeof Zip !== "undefined" ? Zip : undefined; this.ReleasePackage = typeof ReleasePackage !== "undefined" ? ReleasePackage : undefined;';
const load = f => vm.runInContext(readFileSync(f, 'utf8'), ctx);
['src/core/format.js', 'src/core/model.js', 'src/documents/zip.js', 'src/core/package.js'].forEach(load);
vm.runInContext(expose, ctx);
const { ReleasePackage, Zip } = ctx;

const contract = (id, contractDate, held) => ({ id, contractor: 'TEST ' + id, contractDate, projectId: 'p1',
  procoreInvoices: held == null ? [] : [{ number: 1, periodEnd: '2026-01-31', totalRetainage: String(held) }] });

test('link round-trips month and ids', () => {
  const link = ReleasePackage.link('2026-11', ['procore-1', 'c x']);
  const q = ReleasePackage.fromUrl(link.slice(link.indexOf('?')));
  assert.deepEqual({ ...q, ids: [...q.ids] }, { month: '2026-11', ids: ['procore-1', 'c x'] });
});

test('items use the anniversary in the package month, sorted by date', () => {
  const list = ReleasePackage.items([contract('b', '2024-11-20', 500), contract('a', '2025-11-03', 100), contract('z', '2025-06-01', 1)], '2026-11', ['b', 'a', 'missing'], {});
  assert.deepEqual(list.map(i => [i.contract.id, i.dueISO, i.inMonth, i.holdback.amount]), [['a', '2026-11-03', true, 100], ['b', '2026-11-20', true, 500]]);
});

test('checks flag missing owner and lien details, $0 holdback and anniversaries outside the month', () => {
  const items = ReleasePackage.items([contract('a', '2025-11-03', null), contract('z', '2025-06-01', 10)], '2026-11', ['a', 'z'], {});
  const texts = ReleasePackage.checks({ items, project: {}, profile: {} }).map(c => c.level + ': ' + c.text).join('\n');
  assert.match(texts, /error: The owner is missing/);
  assert.match(texts, /error: Lien details/);
  assert.match(texts, /info: Left out of the package – no holdback to release: 1 contract\./);
  assert.doesNotMatch(texts, /TEST a/, 'contracts with nothing to release get one summary line, not a warning each');
  assert.match(texts, /warn: TEST z: its anniversary .* is not in this month/);
  const ok = ReleasePackage.checks({ items: ReleasePackage.items([contract('a', '2025-11-03', 5)], '2026-11', ['a'], {}),
    project: { owner: 'O', lienPremises: 'A', lienOffice: 'B' }, profile: { firstName: 'T' } });
  assert.deepEqual([...ok], []);
});

test('status: Open until marked Closed, with the trades and holdback to release', () => {
  const items = [{ contractId: 'a', dueISO: '2026-11-03', amount: 100 }, { contractId: 'b', dueISO: '2026-11-20', amount: 50 }, { contractId: 'z', dueISO: '2026-11-21', amount: 0 }];
  const st = pkg => { const s = ReleasePackage.status({ items, ...pkg }); return [s.code, s.label, s.total, s.amount]; };
  assert.deepEqual(st({}), ['open', 'Open', 2, 150]);
  assert.deepEqual(st({ downloadedAt: 'x' }), ['open', 'Open', 2, 150]);
  assert.deepEqual(st({ closedAt: '2027-02-01T10:00:00Z' }), ['closed', 'Closed', 2, 150]);
  assert.equal(ReleasePackage.status({ items: [] }).code, 'open');
  assert.equal(ReleasePackage.describe({ month: '2027-01' }), 'January 2027');
});

test('zip: correct CRC and readable by unzip', () => {
  assert.equal(Zip.crc32(new TextEncoder().encode('123456789')).toString(16), 'cbf43926');
  const bytes = Zip.build([{ name: '01 Owner Letter.pdf', data: '%PDF-1.4 test' }, { name: '02 TEST Trade/Form 6 – é.docx', data: new Uint8Array([1, 2, 3]) }]);
  const dir = mkdtempSync(join(tmpdir(), 'zip-test-'));
  try {
    writeFileSync(join(dir, 'p.zip'), bytes);
    const out = execFileSync('unzip', ['-l', join(dir, 'p.zip')], { encoding: 'utf8' });
    assert.match(out, /01 Owner Letter\.pdf/);
    assert.match(out, /02 TEST Trade\/Form 6/);
    execFileSync('unzip', ['-tq', join(dir, 'p.zip')]);   // throws on CRC or structure errors
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('one Form 6 for all trades: names listed, total amount, package date as contract date, payment 74 days later', () => {
  const c = (id, date, held, extra) => ({ ...contract(id, date, held), ...extra });
  const items = ReleasePackage.items([c('a', '2025-11-03', 100, { poNumber: 'PO-1' }), c('b', '2024-11-20', 250.5)], '2026-11', ['a', 'b'], {});
  const v = ReleasePackage.form6Values({ items, project: { owner: 'TEST Owner' }, profile: { firstName: 'Pat' }, settings: { paymentDays: 30 }, noticeDate: new Date(2026, 10, 27) });
  assert.equal(v.contractor, 'TEST a; TEST b');
  assert.equal(v.contractDate, 'November 27, 2026');
  assert.equal(v.holdbackAmount, ctx.Fmt.money(350.5));
  assert.equal(v.paymentDate, 'February 9, 2027');   // 74 days after November 27, 2026
  assert.equal(v.poNumber, 'PO-1');
  assert.equal(v.owner, 'TEST Owner');
  assert.equal(v.firstName, 'Pat');
  assert.equal(v.additionalInfo, '');
  assert.equal(ReleasePackage.form6Values({ items: [], project: {}, profile: {} }), null);
});

test('PdfMerge joins PDFs page by page', () => {
  vm.runInContext(readFileSync('src/documents/pdf-merge.js', 'utf8') + ';this.PdfMerge = PdfMerge;', ctx);
  // A tiny PDF laid out like the app's own: plain objects and one xref table.
  const onePage = text => {
    const content = `BT /F1 12 Tf 72 700 Td (${text}) Tj ET`;
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
    let pdf = '%PDF-1.4\n';
    const offs = [];
    objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const x = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
    return new TextEncoder().encode(pdf).buffer;
  };
  const out = Buffer.from(ctx.PdfMerge.concat([onePage('Letter'), onePage('Form 6')], 'Both')).toString('latin1');
  assert.match(out, /\/Type \/Pages \/Kids \[\d+ 0 R \d+ 0 R\] \/Count 2/);
  assert.ok(out.indexOf('(Letter) Tj') < out.indexOf('(Form 6) Tj'));
  // Each page points at the new page tree, and its font and contents at renumbered objects that exist.
  const pages = [...out.matchAll(/\/Type \/Page \/Parent (\d+) 0 R.*?\/F1 (\d+) 0 R.*?\/Contents (\d+) 0 R/g)];
  assert.equal(pages.length, 2);
  for (const [, parent, font, contents] of pages) {
    assert.equal(parent, '2');
    assert.ok(out.includes(`\n${font} 0 obj\n<< /Type /Font`));
    assert.ok(out.includes(`\n${contents} 0 obj\n<< /Length`));
  }
  // The xref table points at each object.
  const xref = Number(out.slice(out.lastIndexOf('startxref') + 9).trim().split(/\s+/)[0]);
  const rows = out.slice(xref).split('\n').filter(r => / n $/.test(r));
  rows.forEach((r, i) => assert.ok(out.startsWith(`${i + 1} 0 obj`, Number(r.slice(0, 10)))));
});

