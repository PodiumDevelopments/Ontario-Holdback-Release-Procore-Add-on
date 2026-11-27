// PdfMerge – joins PDFs made by this app (LetterPdf, Form6Pdf) into one file, pages in order.
// Those PDFs are plain PDF 1.4: one xref table, no compressed object streams, object references only in the
// dictionaries (never inside stream data), which is what this relies on. It is not a general-purpose PDF merger.
//
//   PdfMerge.concat([arrayBuffer, …], title?) -> ArrayBuffer
const PdfMerge = (() => {
  const toStr = buf => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return s; };
  const toBuf = s => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b.buffer; };

  /** { number: body } of every object in one PDF, read through its xref table. */
  function objects(pdf) {
    const xrefAt = Number(pdf.slice(pdf.lastIndexOf('startxref') + 9).trim().split(/\s+/)[0]);
    const head = pdf.slice(xrefAt).match(/^xref\s+(\d+)\s+(\d+)\s+/);
    if (!head) throw new Error('Unsupported PDF (no xref table)');
    const first = Number(head[1]), count = Number(head[2]);
    const rows = pdf.slice(xrefAt + head[0].length).split(/\r?\n/).slice(0, count);
    const out = {};
    rows.forEach((row, i) => {
      const [off, , type] = row.trim().split(/\s+/);
      if (type !== 'n') return;
      const start = Number(off), body = pdf.indexOf('obj', start) + 3, end = pdf.indexOf('endobj', bodyEnd(pdf, body));
      out[first + i] = pdf.slice(body, end).replace(/^\s+|\s+$/g, '');
    });
    return out;
  }
  // Skip over a stream's raw bytes (which may contain anything) using its /Length.
  function bodyEnd(pdf, body) {
    const s = pdf.indexOf('stream', body), e = pdf.indexOf('endobj', body);
    if (s < 0 || s > e) return body;
    const len = Number((pdf.slice(body, s).match(/\/Length\s+(\d+)/) || [])[1]);
    return isNaN(len) ? body : pdf.indexOf('\n', s) + 1 + len;
  }
  /** Renumber "n 0 R" references in the dictionary part only; stream data is left as it is. */
  function renumber(body, map) {
    const s = body.indexOf('stream');
    const dict = s < 0 ? body : body.slice(0, s), rest = s < 0 ? '' : body.slice(s);
    return dict.replace(/(\d+) 0 R\b/g, (m, n) => (map[n] ? map[n] + ' 0 R' : m)) + rest;
  }

  function concat(buffers, title = '') {
    const out = ['<< /Type /Catalog /Pages 2 0 R >>', null];   // 1 catalog, 2 pages (filled in below)
    const kids = [];
    buffers.forEach(buf => {
      const objs = objects(toStr(buf));
      const map = {};
      Object.keys(objs).forEach(n => {
        if (/\/Type\s*\/(Catalog|Pages)\b/.test(objs[n]) || /\/Producer\b/.test(objs[n])) return;   // rebuilt / dropped
        out.push(null); map[n] = out.length;
      });
      Object.keys(map).forEach(n => {
        let body = renumber(objs[n], map);
        if (/\/Type\s*\/Page\b/.test(body)) { body = body.replace(/\/Parent\s+\d+ 0 R/, '/Parent 2 0 R'); kids.push(map[n]); }
        out[map[n] - 1] = body;
      });
    });
    out[1] = `<< /Type /Pages /Kids [${kids.map(k => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
    let info = 0;
    if (title) { out.push(`<< /Title (${title.replace(/[\\()]/g, '\\$&').replace(/[^\x20-\x7e]/g, '-')}) >>`); info = out.length; }
    let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
    const offsets = [];
    out.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = pdf.length;
    pdf += `xref\n0 ${out.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    pdf += `trailer\n<< /Size ${out.length + 1} /Root 1 0 R${info ? ` /Info ${info} 0 R` : ''} >>\nstartxref\n${xref}\n%%EOF\n`;
    return toBuf(pdf);
  }

  return { concat };
})();
