// Form6Pdf – draws a filled Form 6 (CA-6-E 2025/11 layout, matching the Word template) as a one-page PDF,
// entirely in the browser, using the PDF standard Helvetica fonts (no font files or libraries).
//   Form6Pdf.build(values: semantic values – see Form6Fields) -> ArrayBuffer
const Form6Pdf = (() => {
  const PAGE_W = 612, PAGE_H = 792, L = 54, R = 558;      // US Letter, 0.75in margins
  const BLUE = '0.1 0.1 0.95', RED = '0.9 0 0', BLACK = '0 0 0';
  const FONTS = { reg: ['F1', 'Helvetica', '{s}px Arial'], bold: ['F2', 'Helvetica-Bold', 'bold {s}px Arial'],
                  ital: ['F3', 'Helvetica-Oblique', 'italic {s}px Arial'] };

  // Arial has the same character widths as Helvetica, so the browser can measure for us.
  const ctx = document.createElement('canvas').getContext('2d');
  const width = (text, font, size) => { ctx.font = FONTS[font][2].replace('{s}', size); return ctx.measureText(text).width; };

  function wrap(text, font, size, maxW) {
    const out = [];
    String(text || '').split(/\r?\n/).forEach(para => {
      let line = '';
      para.split(/\s+/).filter(Boolean).forEach(word => {
        const test = line ? line + ' ' + word : word;
        if (width(test, font, size) <= maxW || !line) line = test;
        else { out.push(line); line = word; }
      });
      out.push(line);
    });
    return out;
  }

  // PDF standard fonts use WinAnsi (Windows-1252) encoding.
  const CP1252 = { 0x20AC:0x80, 0x201A:0x82, 0x0192:0x83, 0x201E:0x84, 0x2026:0x85, 0x2020:0x86, 0x2021:0x87, 0x02C6:0x88, 0x2030:0x89,
    0x0160:0x8A, 0x2039:0x8B, 0x0152:0x8C, 0x017D:0x8E, 0x2018:0x91, 0x2019:0x92, 0x201C:0x93, 0x201D:0x94, 0x2022:0x95, 0x2013:0x96,
    0x2014:0x97, 0x02DC:0x98, 0x2122:0x99, 0x0161:0x9A, 0x203A:0x9B, 0x0153:0x9C, 0x017E:0x9E, 0x0178:0x9F };
  function pdfString(s) {
    let out = '(';
    for (const ch of String(s)) {
      let c = ch.codePointAt(0);
      if (CP1252[c]) c = CP1252[c];
      else if (c > 255 || (c >= 0x80 && c < 0xA0)) c = 0x3F; // '?'
      if (c === 0x28 || c === 0x29 || c === 0x5C) out += '\\' + String.fromCharCode(c);
      else if (c < 0x20 || c > 0x7E) out += '\\' + c.toString(8).padStart(3, '0');
      else out += String.fromCharCode(c);
    }
    return out + ')';
  }

  function build(v) {
    v = v || {};
    const ops = [];
    let y = 0; // distance from the top of the page
    const Y = top => (PAGE_H - top).toFixed(2);
    const text = (s, x, top, font = 'reg', size = 10.5, color = BLACK) => {
      if (!s) return;
      ops.push(`BT /${FONTS[font][0]} ${size} Tf ${color} rg ${x.toFixed(2)} ${Y(top)} Td ${pdfString(s)} Tj ET`);
    };
    const center = (s, x1, x2, top, font, size, color) => text(s, x1 + (x2 - x1 - width(s, font, size)) / 2, top, font, size, color);
    const dotted = (x1, x2, top) => ops.push(`0 0 0 RG 0.5 w [0.8 1.6] 0 d ${x1.toFixed(2)} ${Y(top)} m ${x2.toFixed(2)} ${Y(top)} l S [] 0 d`);
    const solid = (x1, x2, top) => ops.push(`0 0 0 RG 0.6 w ${x1.toFixed(2)} ${Y(top)} m ${x2.toFixed(2)} ${Y(top)} l S`);
    const box = (x, top, on) => {
      ops.push(`0 0 0 RG 0.6 w ${x} ${Y(top + 8)} 8 8 re S`);
      if (on) ops.push(`${x} ${Y(top + 8)} m ${x + 8} ${Y(top)} l ${x} ${Y(top)} m ${x + 8} ${Y(top + 8)} l S`);
    };
    // A labelled value on one line: "Label: value......"
    const inline = (label, value, lineEnd, color = BLUE) => {
      text(label, L, y);
      const x = L + width(label, 'reg', 10.5) + 6;
      text(value, x + 2, y, 'bold', 10.5, color);
      dotted(x, lineEnd, y + 3);
    };
    // A full-width value with a caption under the line
    const fieldBlock = (value, caption, x1 = L, maxLines = 2) => {
      const lines = wrap(value, 'bold', 10.5, R - x1 - 4).slice(0, maxLines);
      lines.forEach((ln, i) => text(ln, x1 + 2, y + i * 13, 'bold', 10.5, BLUE));
      y += (Math.max(lines.length, 1) - 1) * 13;
      dotted(x1, R, y + 3);
      y += 12;
      caption.forEach(c => { center(c, x1, R, y, 'reg', 7.5); y += 9; });
    };

    y = 72;  center('FORM 6', L, R, y, 'bold', 14);
    y += 17; center('NOTICE OF ANNUAL RELEASE OF HOLDBACK', L, R, y, 'bold', 14);
    y += 12; center('Construction Act', L, R, y, 'ital', 8);

    y += 38; fieldBlock(v.owner, ['(name of owner)']);
    y += 18; fieldBlock(v.contractor, ['(name of contractor)']);

    y += 22; inline('Date of the Contract between the owner and the contractor:', v.contractDate, 440);

    y += 30; text('Description of the premises: (include description of the improvement(s))', L, y);
    y += 15;
    const desc = wrap(v.premises, 'bold', 10.5, R - L).slice(0, 4);
    desc.forEach((ln, i) => text(ln, L, y + i * 13, 'bold', 10.5, BLUE));
    y += 4 * 13;

    y += 16; text('(Use A or B, whichever is appropriate)', L, y, 'ital');
    const ax = 108;
    y += 24; box(68, y - 8, !!(v.lienPremises || '').trim()); text('A.', 88, y); text('Identification of premises for preservation of liens:', ax, y);
    y += 20; fieldBlock(v.lienPremises, ['(if a lien attaches to the premises, a legal description of the premises,',
                                       'including all property identifier numbers and addresses for the premises)'], ax, 3);
    y += 14; box(68, y - 8, !!(v.lienOffice || '').trim()); text('B.', 88, y); text('Office to which claim for lien must be given to preserve lien:', ax, y);
    y += 20; fieldBlock(v.lienOffice, ['(if the lien does not attach to the premises, the name and address of the person or body to whom the claim for lien must be given)'], ax, 3);

    y += 16;
    const amountText = 'Amount of holdback that the owner intends to pay to the contractor in respect to services or materials supplied by the contractor during the year immediately preceding the anniversary of the Date of the Contract:';
    const amtLines = wrap(amountText, 'reg', 10.5, R - L);
    amtLines.forEach((ln, i) => text(ln, L, y + i * 18));
    y += (amtLines.length - 1) * 18;
    const lastW = width(amtLines[amtLines.length - 1], 'reg', 10.5);
    let ax2 = L + lastW + 6;
    if (ax2 > R - 120) { y += 18; ax2 = L; }
    text('$', ax2, y);
    const amount = String(v.holdbackAmount || '').replace(/^\s*\$\s*/, '');
    dotted(ax2 + 12, ax2 + 130, y + 3);
    text(amount, ax2 + 12 + (118 - width(amount, 'bold', 10.5)) / 2, y, 'bold', 10.5, RED);

    y += 26; inline('Intended payment date:', v.paymentDate, 300);

    if (String(v.additionalInfo || '').trim()) {
      y += 26; text('Additional information about the holdback:', L, y);
      y += 15; fieldBlock(v.additionalInfo, [], L, 3);
    }
    y = Math.max(y + 48, 640);
    inline('Date:', v.noticeDate, 250);
    solid(320, R, y + 3);
    center('(owner)', 320, R, y + 13, 'reg', 7.5);

    text('CA-6-E (2025/11)', L, 752, 'reg', 7);

    // ---- assemble the PDF file ----
    const content = ops.join('\n');
    const objs = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R >> >> /Contents 4 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ...['reg', 'bold', 'ital'].map(f => `<< /Type /Font /Subtype /Type1 /BaseFont /${FONTS[f][1]} /Encoding /WinAnsiEncoding >>`),
      `<< /Title ${pdfString('Form 6 - Notice of Annual Release of Holdback')} /Producer (Form 6 prefill tool) >>`
    ];
    let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
    const offsets = [];
    objs.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${objs.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    // Every character above is a single byte (0-255), so copy them straight into bytes.
    const bytes = new Uint8Array(pdf.length);
    for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i);
    return bytes.buffer;
  }

  return { build };
})();

