// Date, money and HTML helpers shared by the pages and document builders.
const Fmt = (() => {
  const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

  /** 'YYYY-MM-DD' -> local Date at midnight. */
  const parseISO = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
  /** Date -> 'YYYY-MM-DD' (local). */
  const toISO = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  /** 'January 1, 2026' – the format the Form 6 web form and Word template use. */
  const longDate = d => MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear();
  /** 'Jan 1, 2026' – for tables. */
  const shortDate = d => d.toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric' });
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const today = () => { const t = new Date(); return new Date(t.getFullYear(), t.getMonth(), t.getDate()); };
  const daysBetween = (a, b) => Math.round((b - a) / 86400000);

  const money = n => '$' + Number(n || 0).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const parseMoney = s => Number(String(s).replace(/[^0-9.]/g, '')) || 0;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeFileName = s => String(s).replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim();

  /** UTF-8 string <-> URL-safe base64 (used to hand values to the bookmark in the link). */
  const b64urlEncode = s => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  /** Save bytes as a download. */
  function download(bytes, name, type) {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  return { MONTHS, parseISO, toISO, longDate, shortDate, addDays, today, daysBetween, money, parseMoney, esc, safeFileName, b64urlEncode, download };
})();
