// Form6Docx – fills the official Form 6 Word template (CA-6-E 2025/11, legacy fill-in fields) and returns
// the new .docx as an ArrayBuffer. Pure browser code: no libraries (uses the built-in deflate streams).
//   Form6Docx.build(templateBytes: Uint8Array, values: semantic values – see Form6Fields) -> Promise<ArrayBuffer>
const Form6Docx = (() => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

  // Word field index -> value or checkbox state, built from the schema in Form6Fields.
  // Fields 0-2 are blank boxes at the top of the template and stay empty.
  const FIELD_MAP = {};
  Form6Fields.FIELDS.forEach(f => {
    if (f.word != null) FIELD_MAP[f.word] = v => f.key === 'holdbackAmount'
      ? String(v[f.key] || '').replace(/^\s*\$\s*/, '')   // the template already prints "$"
      : v[f.key];
    if (f.wordCheck != null) FIELD_MAP[f.wordCheck] = v => !!String(v[f.key] || '').trim();
  });

  // ---------- tiny ZIP reader/writer ----------
  const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = bytes => { let c = 0xFFFFFFFF; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

  function readZip(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf);
    let eocd = u8.length - 22;
    while (eocd >= 0 && dv.getUint32(eocd, true) !== 0x06054b50) eocd--;
    if (eocd < 0) throw new Error('Template is not a valid .docx');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const entries = [];
    for (let i = 0; i < count; i++) {
      const method = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true);
      const csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const nameBytes = u8.slice(p + 46, p + 46 + nlen);
      const dataStart = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      entries.push({ nameBytes, name: new TextDecoder().decode(nameBytes), method, crc, csize, usize, data: u8.slice(dataStart, dataStart + csize) });
      p += 46 + nlen + xlen + clen;
    }
    return entries;
  }

  function writeZip(entries) {
    const chunks = [], central = [];
    let offset = 0;
    for (const e of entries) {
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, e.method, true);
      h.setUint32(14, e.crc, true); h.setUint32(18, e.csize, true); h.setUint32(22, e.usize, true); h.setUint16(26, e.nameBytes.length, true);
      chunks.push(new Uint8Array(h.buffer), e.nameBytes, e.data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, e.method, true);
      c.setUint32(16, e.crc, true); c.setUint32(20, e.csize, true); c.setUint32(24, e.usize, true); c.setUint16(28, e.nameBytes.length, true);
      c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), e.nameBytes);
      offset += 30 + e.nameBytes.length + e.data.length;
    }
    const cdSize = central.reduce((s, b) => s + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob([...chunks, ...central, new Uint8Array(end.buffer)]).arrayBuffer();
  }

  // ---------- fill the fields ----------
  function setText(beginRun, value) {
    const runs = [];
    let r = beginRun.nextSibling, inResult = false, endRun = null;
    for (; r; r = r.nextSibling) {
      if (r.nodeType !== 1) continue;
      const fc = r.getElementsByTagNameNS(W, 'fldChar')[0];
      const type = fc && fc.getAttributeNS(W, 'fldCharType');
      if (type === 'separate') { inResult = true; continue; }
      if (type === 'end') { endRun = r; break; }
      if (inResult) runs.push(r);
    }
    if (!endRun) return;
    const doc = beginRun.ownerDocument;
    const rPr = runs[0] && runs[0].getElementsByTagNameNS(W, 'rPr')[0];
    runs.forEach(x => x.remove());
    const run = doc.createElementNS(W, 'w:r');
    if (rPr) run.appendChild(rPr.cloneNode(true));
    String(value).split(/\r?\n/).forEach((line, i) => {
      if (i) run.appendChild(doc.createElementNS(W, 'w:br'));
      const t = doc.createElementNS(W, 'w:t');
      t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
      t.textContent = line;
      run.appendChild(t);
    });
    endRun.parentNode.insertBefore(run, endRun);
  }

  function setCheck(ffData, on) {
    const cb = ffData.getElementsByTagNameNS(W, 'checkBox')[0];
    if (!cb) return;
    [...cb.getElementsByTagNameNS(W, 'checked')].forEach(x => x.remove());
    if (on) cb.appendChild(ffData.ownerDocument.createElementNS(W, 'w:checked'));
  }

  async function build(templateBytes, data) {
    const entries = readZip(templateBytes.buffer ? templateBytes.buffer.slice(0) : templateBytes);
    const docEntry = entries.find(e => e.name === 'word/document.xml');
    const xmlBytes = docEntry.method === 8 ? await pipe(docEntry.data, new DecompressionStream('deflate-raw')) : docEntry.data;
    const xml = new TextDecoder().decode(xmlBytes);
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('Could not read the Word template');

    const ffList = [...doc.getElementsByTagNameNS(W, 'ffData')];
    ffList.forEach((ff, i) => {
      const get = FIELD_MAP[i];
      if (!get) return;
      const value = get(data);
      if (typeof value === 'boolean') setCheck(ff, value);
      else if (value != null && String(value).trim() !== '') setText(ff.parentNode.parentNode, value);
    });

    let out = new XMLSerializer().serializeToString(doc);
    if (!out.startsWith('<?xml')) out = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' + out;
    const outBytes = new TextEncoder().encode(out);
    docEntry.data = await pipe(outBytes, new CompressionStream('deflate-raw'));
    docEntry.method = 8; docEntry.crc = crc32(outBytes); docEntry.usize = outBytes.length; docEntry.csize = docEntry.data.length;
    return writeZip(entries);
  }

  return { build };
})();
