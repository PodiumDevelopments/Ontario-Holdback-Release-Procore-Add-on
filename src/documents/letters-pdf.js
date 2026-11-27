// LetterPdf – the two annual holdback release letters on the company letterhead, as PDFs drawn in the browser
// (standard Helvetica fonts, logo embedded as JPEG; no libraries). Wording follows the Word templates
// "Contract Annual Holdback Release Letter to Trade / to Owner" (2026-11-24).
//
//   await LetterPdf.trade({ contract, project, profile, dueISO })          -> ArrayBuffer
//   await LetterPdf.owner({ project, profile, month: 'YYYY-MM', trades })  -> ArrayBuffer   trades: [{ contractor, amount }]
//
// The letterhead (logo and footer lines) is in LETTERHEAD below; the logo comes from <script id="letterhead-logo">.
const LetterPdf = (() => {
  const LETTERHEAD = {
    footerRight: '3 Bridgman Avenue, Suite 101 Toronto, ON M5R 3V4',
    footerContact: [['888.411.7685 ', 'reg'], ['t ', 'bold'], ['888.519.5361 ', 'reg'], ['f ', 'bold'], ['| PodiumDevelopments.com', 'reg']],
    construction: 'Podium Developments'       // "… (the Construction Manager)"
  };

  const PAGE_W = 612, PAGE_H = 792, L = 72, R = 540;       // US Letter, 1in side margins (as in the Word templates)
  const BODY_TOP = 104, BODY_BOTTOM = 728, SIZE = 11, LINE = 14;
  const FONTS = { reg: ['F1', 'Helvetica', '{s}px Arial'], bold: ['F2', 'Helvetica-Bold', 'bold {s}px Arial'],
                  ital: ['F3', 'Helvetica-Oblique', 'italic {s}px Arial'], boldital: ['F4', 'Helvetica-BoldOblique', 'italic bold {s}px Arial'] };

  const ctx = document.createElement('canvas').getContext('2d');
  const width = (s, font, size = SIZE) => { ctx.font = FONTS[font][2].replace('{s}', size); return ctx.measureText(s).width; };

  // WinAnsi (Windows-1252) strings for the standard fonts – same as form6-pdf.js.
  const CP1252 = { 0x20AC:0x80, 0x2018:0x91, 0x2019:0x92, 0x201C:0x93, 0x201D:0x94, 0x2022:0x95, 0x2013:0x96, 0x2014:0x97, 0x2026:0x85 };
  function pdfString(s) {
    let out = '(';
    for (const ch of String(s)) {
      let c = ch.codePointAt(0);
      if (CP1252[c]) c = CP1252[c]; else if (c > 255 || (c >= 0x80 && c < 0xA0)) c = 0x3F;
      if (c === 0x28 || c === 0x29 || c === 0x5C) out += '\\' + String.fromCharCode(c);
      else if (c < 0x20 || c > 0x7E) out += '\\' + c.toString(8).padStart(3, '0');
      else out += String.fromCharCode(c);
    }
    return out + ')';
  }

  // ---------- logo: PNG (with transparency) -> JPEG on white, once ----------
  let logoPromise = null;
  function logo() {
    const el = document.getElementById('letterhead-logo');
    if (!el) return Promise.resolve(null);
    return logoPromise ||= new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0);
        resolve({ w: c.width, h: c.height, jpeg: atob(c.toDataURL('image/jpeg', 0.92).split(',')[1]) });
      };
      img.onerror = () => resolve(null);
      img.src = 'data:image/png;base64,' + el.textContent.trim();
    });
  }

  // ---------- a small page-flowing writer ----------
  function Doc() {
    const pages = [];
    let ops, y;
    const Y = top => (PAGE_H - top).toFixed(2);
    const newPage = () => { ops = []; pages.push(ops); y = BODY_TOP; };
    newPage();
    const ensure = h => { if (y + h > BODY_BOTTOM) newPage(); };
    const text = (s, x, top, font = 'reg', size = SIZE) => {
      if (s) ops.push(`BT /${FONTS[font][0]} ${size} Tf 0 0 0 rg ${x.toFixed(2)} ${Y(top)} Td ${pdfString(s)} Tj ET`);
    };

    /** Rich paragraph: segments [[text, font], …] wrapped to the column; `indent` for the first line, `left` for all. */
    function para(segments, { left = L, firstIndent = 0, after = 0, line = LINE } = {}) {
      const words = [];
      segments.forEach(([t, font]) => String(t).split(/(\s+)/).forEach(w => { if (w) words.push([w, font || 'reg']); }));
      const lines = []; let cur = [], curW = 0;
      const maxW = i => R - left - (i === 0 ? firstIndent : 0);
      words.forEach(([w, f]) => {
        const ww = width(w, f);
        if (/^\s+$/.test(w)) { if (cur.length) { cur.push([' ', f]); curW += width(' ', f); } return; }
        if (curW + ww > maxW(lines.length) && cur.length) {
          while (cur.length && /^\s+$/.test(cur[cur.length - 1][0])) cur.pop();
          lines.push(cur); cur = []; curW = 0;
        }
        cur.push([w, f]); curW += ww;
      });
      if (cur.length) lines.push(cur);
      lines.forEach((ln, i) => {
        ensure(line);
        let x = left + (i === 0 ? firstIndent : 0);
        ln.forEach(([w, f]) => { text(w, x, y, f); x += width(w, f); });
        y += line;
      });
      if (!lines.length) y += line;
      y += after;
    }
    const gap = h => { y += h; };
    /** Label at the left, value at a tab stop (the "To:" / "RE:" blocks). */
    function tabbed(label, values, tab = L + 36) {
      values.forEach((v, i) => {
        ensure(LINE);
        if (i === 0) text(label, L, y);
        if (Array.isArray(v)) { let x = tab; v.forEach(([t, f]) => { text(t, x, y, f); x += width(t, f); }); }
        else text(v, tab, y);
        y += LINE;
      });
    }
    /** Two-column ruled table; rows: [[left segments], right text, { boldRight }]. Breaks across pages row by row. */
    function table(rows, { colSplit = L + 0.773 * (R - L), rowH = 20 } = {}) {
      // Widen the right column when its text (e.g. a header) would not fit between the divider and the edge.
      const rightW = Math.max(...rows.map(r => width(r[1], r[2] && r[2].boldRight ? 'bold' : 'reg')));
      colSplit = Math.min(colSplit, R - 10 - rightW);
      ensure(Math.min(rows.length, 3) * rowH + 4);   // keep at least the first rows with the text above
      rows.forEach(r => {
        if (y - 14 + rowH > BODY_BOTTOM) newPage();
        const rowTop = y - 14, base = rowTop + 14;
        let x = L + 5; r[0].forEach(([t, f]) => { text(t, x, base, f || 'reg'); x += width(t, f || 'reg'); });
        const rf = r[2] && r[2].boldRight ? 'bold' : 'reg';
        text(r[1], R - 5 - width(r[1], rf), base, rf);
        ops.push(`0 0 0 RG 0.5 w ${L} ${Y(rowTop + rowH)} ${R - L} ${rowH} re S`);
        ops.push(`${colSplit.toFixed(2)} ${Y(rowTop)} m ${colSplit.toFixed(2)} ${Y(rowTop + rowH)} l S`);
        y += rowH;
      });
      y += 0;
    }
    function bullets(items, { left = L + 36 } = {}) {
      items.forEach(t => { ensure(LINE); text('•', left - 12, y); para([[t]], { left, line: LINE }); });
    }
    function signature(profile) {
      ensure(LINE * 7);
      text('Regards,', L, y); y += LINE * 2.5;
      text('_________________________________', L, y); y += LINE;
      const name = [profile.firstName, profile.lastName].filter(Boolean).join(' ');
      text(name || 'Name', L, y); y += LINE;
      text(profile.jobTitle || 'Project Manager', L, y); y += LINE;
      text('Podium Development Corp.', L, y, 'bold'); y += LINE;   // always the company on the letterhead
    }

    async function finish(title) {
      const lg = await logo();
      const n = pages.length;
      pages.forEach((p, i) => {
        // header: logo top-right, as in the Word header (1.79in × 0.67in)
        if (lg) { const w = 129, h = w * lg.h / lg.w; p.push(`q ${w} 0 0 ${h.toFixed(2)} ${(R - w).toFixed(2)} ${(PAGE_H - 31 - h).toFixed(2)} cm /Im1 Do Q`); }
        // footer
        const fs = 8, ft = (s, x, top, f = 'reg') => p.push(`BT /${FONTS[f][0]} ${fs} Tf 0 0 0 rg ${x.toFixed(2)} ${Y(top)} Td ${pdfString(s)} Tj ET`);
        ft(LETTERHEAD.footerRight, R - width(LETTERHEAD.footerRight, 'reg', fs), PAGE_H - 52);
        ft(`Page ${i + 1} of ${n}`, L, PAGE_H - 40);
        let x = R - LETTERHEAD.footerContact.reduce((s, [t, f]) => s + width(t, f, fs), 0);
        LETTERHEAD.footerContact.forEach(([t, f]) => { ft(t, x, PAGE_H - 40, f); x += width(t, f, fs); });
      });

      // objects: 1 catalog, 2 pages, 3-6 fonts, 7 image (optional), 8 info, then page + content pairs
      const objs = [];
      const add = o => { objs.push(o); return objs.length; };
      add('<< /Type /Catalog /Pages 2 0 R >>');
      add(null); // pages, filled below
      const fontIds = ['reg', 'bold', 'ital', 'boldital'].map(f => add(`<< /Type /Font /Subtype /Type1 /BaseFont /${FONTS[f][1]} /Encoding /WinAnsiEncoding >>`));
      const imgId = lg ? add(`<< /Type /XObject /Subtype /Image /Width ${lg.w} /Height ${lg.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${lg.jpeg.length} >>\nstream\n${lg.jpeg}\nendstream`) : 0;
      const infoId = add(`<< /Title ${pdfString(title)} /Producer (Form 6 holdback tool) >>`);
      const res = `<< /Font << ${fontIds.map((id, i) => `/F${i + 1} ${id} 0 R`).join(' ')} >>${imgId ? ` /XObject << /Im1 ${imgId} 0 R >>` : ''} >>`;
      const kids = pages.map(p => {
        const content = p.join('\n');
        const cId = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
        return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources ${res} /Contents ${cId} 0 R >>`);
      });
      objs[1] = `<< /Type /Pages /Kids [${kids.map(k => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;

      let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
      const offsets = [];
      objs.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
      const xref = pdf.length;
      pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
      pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      const bytes = new Uint8Array(pdf.length);
      for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xFF;
      return bytes.buffer;
    }

    return { para, gap, tabbed, table, bullets, signature, finish, text };
  }

  const money = n => '$ ' + Number(n || 0).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const longISO = iso => Fmt.longDate(Fmt.parseISO(iso));
  const B = t => [t || '', 'bold'];
  const reLine = (project, contract) => [project.name || 'Project', contract && contract.title ? contract.title : null].filter(Boolean).join(' – ');
  const siteOf = project => project.address || project.premises || '';

  // ---------- letter to the trade (one contract, one anniversary) ----------
  async function trade({ contract, project = {}, profile = {}, dueISO, date = Fmt.today() }) {
    const t = Form6Model.holdbackTotals(contract, dueISO);
    const owner = contract.owner || project.owner || 'Owner';
    const d = Doc();
    d.text(Fmt.longDate(date), L, BODY_TOP); d.gap(LINE * 2);
    d.tabbed('To:', [contract.tradeContact || '', contract.contractor].filter(Boolean));
    d.gap(LINE);
    d.tabbed('RE:', [[B(reLine(project, contract))], [B('Trade Notice of Statutory Annual Holdback')]]);
    d.gap(LINE);
    d.para([[LETTERHEAD.construction + ' (the Construction Manager) on behalf of '], B(owner), [' (the Owner), completed an administrative review of the contract records for '],
            B(siteOf(project)), ['. Based on our official contract records, your Contract was signed on '], B(longISO(contract.contractDate)),
            [', establishing the annual contract anniversary date as '], B(longISO(dueISO)), ['.']], { after: LINE });
    d.para([['In accordance with Section 26 of the Ontario Construction Act (the "Act"), qualifying multi-year contracts are subject to the mandatory annual release of the 10% statutory basic holdback accumulated during the 12-month period immediately preceding the contract anniversary date. Based on billing records, '],
            B(contract.contractor), [' is eligible for the release of statutory holdback in the amount set out below:']], { after: LINE });
    d.table([
      [[['Total Contract Value']], contract.contractValue != null && contract.contractValue !== '' ? money(contract.contractValue) : '—'],
      [[['Total Holdback Retained to Date']], money(t.retained)],
      [[['Total Holdback Released to Date']], money(t.released)],
      [[['Total Net Holdback to Date (eligible amount)', 'bold']], money(t.net), { boldRight: true }]
    ]);
    d.gap(LINE * 0.5);
    d.para([['Please find attached the published Notice attached (published no later than 14 days after the anniversary date, as required). Pursuant to Section 26(4) of the Act, the Owner will release the holdback funds between sixty (60) and seventy-four (74) days following the publication date, provided no claims for liens have been registered or preserved on title, and the following have been provided for us to process your holdback release payment application:']]);
    d.bullets(['Application for payment (Proper invoice and schedule of values)', 'Statutory Declaration', 'WSIB Clearance Certificate.']);
    d.gap(LINE);
    d.signature(profile);
    d.gap(LINE);
    d.para([['ENCLOSURES: ', 'bold'], ['Published Copy of Form 6']]);
    return d.finish('Annual Holdback Release Letter to Trade - ' + contract.contractor);
  }

  // ---------- letter to the owner (one project, one month of anniversaries) ----------
  async function owner({ project = {}, profile = {}, month, trades, date = Fmt.today() }) {
    const [yy, mm] = month.split('-').map(Number);
    const monthName = Fmt.MONTHS[mm - 1] + ' ' + yy;
    const d = Doc();
    d.text(Fmt.longDate(date), L, BODY_TOP); d.gap(LINE * 2);
    d.tabbed('To:', [project.owner || 'Owner']);
    d.gap(LINE);
    d.tabbed('RE:', [[B(reLine(project))], [B('Notice of Statutory Annual Holdback Release')]]);
    d.gap(LINE);
    d.para([[LETTERHEAD.construction + ' (the Construction Manager) on behalf of '], B(project.owner || 'the Owner'), [' (the Owner), completed an administrative review of the contract records for '],
            B(siteOf(project)), ['. Based on our official contract records, the following Trade Contracts were signed in '], B(Fmt.MONTHS[mm - 1]), ['.']], { after: LINE });
    d.para([['In accordance with Section 26 of the Ontario Construction Act (the "Act"), qualifying multi-year contracts are subject to the mandatory annual release of the 10% statutory basic holdback accumulated during the 12-month period immediately preceding the contract anniversary date. The following are eligible for the release of statutory holdback in the amounts set out below:']], { after: LINE });
    d.table([[[['Trade', 'bold']], 'Annual Release Amount', { boldRight: true }],
             ...trades.map(tr => [[[tr.contractor]], money(tr.amount)]),
             [[['Total', 'bold']], money(Math.round(trades.reduce((s, tr) => s + (Number(tr.amount) || 0), 0) * 100) / 100), { boldRight: true }]]);
    d.gap(LINE * 0.5);
    d.para([['Please find attached the Form 6 (Notice of Annual Release of Holdback) to be published on your behalf. This notice is required to be published no later than 14 days after the anniversary date. We publish on your behalf once a month to cover the proceeding 14 day anniversary dates and two weeks early for the subsequent anniversary dates in the month. The following schedule aligns with all statutory requirements.']]);
    d.bullets(['Month 1: Notice Published mid-month for any anniversary dates that month',
               'Month 2: Trade invoices submitted and processed (30 days prior to Owner release)',
               'Month 3: Owner release of holdback funds to trade (60-74 days after publication)']);
    d.gap(LINE);
    d.signature(profile);
    d.gap(LINE);
    d.para([['ENCLOSURES: ', 'bold'], ['Form 6']]);
    return d.finish('Annual Holdback Release Letter to Owner - ' + monthName);
  }

  return { trade, owner, LETTERHEAD };
})();
