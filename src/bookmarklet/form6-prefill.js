// "Prefill Form 6" bookmark – runs on https://canada.constructconnect.com/dcn/submit-manual/form-6-ontario
// Fills the Gravity Form (#gform_30) from, in order of preference:
//   #form6once=…      values for this tab only (Contracts page)
//   #form6defaults=…  values to remember on this site (Setup page)
//   values remembered earlier, then generated TEST values for anything still empty.
// If a page from this app opened the tab, it also receives and attaches the filled Word file (see src/core/form-bridge.js).
// Never submits, never ticks the verification checkbox, leaves the reCAPTCHA alone.
// Speaks Gravity Form ids (input_30_xx) – see src/core/form6-fields.js. Bump VERSION on any change.
(function () {
  // Bump when this script changes, so the setup page knows an old bookmark needs re-dragging.
  var VERSION = 7;
  var form = document.getElementById('gform_30');
  if (!form) { alert('Form 6 not found on this page.'); return; }

  var pick = function (a) { return a[Math.floor(Math.random() * a.length)]; };
  var months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  var fmt = function (d) { return months[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear(); };
  var addDays = function (n) { var d = new Date(); d.setDate(d.getDate() + n); return d; };
  var n = Math.floor(1000 + Math.random() * 9000);

  var street = pick(['123 Test Street', '45 Sample Avenue', '900 Example Road', '77 Demo Crescent']);
  var city = pick(['Toronto', 'Mississauga', 'Ottawa', 'Hamilton', 'Vaughan']);

  var data = {
    input_30_31: 'TEST Owner Holdings Inc. #' + n,
    input_30_65: 'TEST Builders Ltd. #' + n,
    input_30_66: fmt(addDays(-400)),
    input_30_3:  'TEST DATA – ' + street + ', ' + city + ', Ontario. Construction of a 6-storey mixed-use building including site servicing and landscaping.',
    input_30_67: 'TEST DATA – PIN 01234-' + n + ' (LT), Part of Lot 1, Plan 66M-' + n + ', ' + city + ', Ontario.',
    input_30_68: 'TEST DATA – Land Registry Office, ' + city + ', Ontario.',
    input_30_11: '$' + (Math.floor(50 + Math.random() * 450) * 1000).toLocaleString('en-CA') + '.00',
    input_30_69: fmt(addDays(30)),
    input_30_70: 'TEST DATA – annual release of holdback for work completed in the past year.',
    input_30_13: fmt(new Date()),
    input_30_23: 'TEST-PO-' + n,
    input_30_52: 'Test',
    input_30_53: 'User',
    input_30_54: 'test+' + n + '@example.com',
    input_30_57: 'TEST Company ' + n,
    input_30_58: 'General Contractor',
    input_30_49: 'TEST SUBMISSION – please do not publish.'
  };

  // Your defaults replace the built-in test values. The setup page's "Update bookmark &
  // go to Form 6" button sends them in the link (#form6defaults=...); they're then
  // remembered on this site, so later visits use them too.
  var KEY = 'form6-prefill-defaults', overrides = {}, source = 'saved';
  // #form6defaults=... (setup page) is remembered; #form6once=... (contracts page) is used for this tab only.
  var m = location.hash.match(/form6(defaults|once)=([A-Za-z0-9_-]*)/);
  if (m) {
    try {
      var b64 = m[2].replace(/-/g, '+').replace(/_/g, '/');
      overrides = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), function (c) { return c.charCodeAt(0); })));
      if (m[1] === 'defaults') { localStorage.setItem(KEY, JSON.stringify(overrides)); source = 'updated'; }
      else source = 'contract';
    } catch (e) { console.warn('[Form 6 prefill] could not read defaults from link', e); }
    history.replaceState(null, '', location.pathname + location.search);
  } else if (window.__FORM6_OVERRIDES) {
    overrides = window.__FORM6_OVERRIDES;
  } else {
    try { overrides = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
  }
  Object.keys(overrides).forEach(function (id) {
    if (Object.prototype.hasOwnProperty.call(data, id) && String(overrides[id]).trim() !== '') data[id] = String(overrides[id]);
  });

  var filled = 0, missing = [];
  Object.keys(data).forEach(function (id) {
    var el = document.getElementById(id);
    if (!el) { missing.push(id); return; }
    var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype
              : el.tagName === 'SELECT' ? HTMLSelectElement.prototype
              : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, data[id]);
    ['input', 'change', 'blur'].forEach(function (t) { el.dispatchEvent(new Event(t, { bubbles: true })); });
    el.style.backgroundColor = '#fff8d6';
    filled++;
  });

  console.log('[Form 6 prefill] filled ' + filled + ' fields', missing.length ? 'missing: ' + missing.join(', ') : '');
  var nDefaults = Object.keys(overrides).length;
  toast('Filled ' + filled + ' fields' +
    (source === 'contract' ? ' from the contract' :
      nDefaults ? ' using ' + nDefaults + (source === 'updated' ? ' updated' : ' saved') + ' default(s)' : ' with test data') +
    '. Not submitted. Verification checkbox and reCAPTCHA left for you.');

  // If the setup page opened this tab, it can build the filled Word version of Form 6 and send it here to attach.
  //  1. we say hello (version only)   2. setup page asks for the values   3. we send them   4. it sends back the .docx
  // Only an app page that opened this tab is answered: a local file (origin "null"/"file://") or the app's server on
  // this computer (http://localhost). If the server is hosted elsewhere, add its origin to APP_ORIGINS and bump VERSION.
  if (window.opener) {
    var APP_ORIGINS = [];
    var trusted = function (o) { return o === 'null' || o === 'file://' || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o) || APP_ORIGINS.indexOf(o) >= 0; };
    var fromSetupPage = function (e) { return e.source === window.opener && trusted(e.origin) && e.data; };
    var onMsg = function (e) {
      if (!fromSetupPage(e)) return;
      if (e.data.type === 'form6-prefill-want-data') {
        window.opener.postMessage({ type: 'form6-prefill-data', version: VERSION, data: data }, '*');
      } else if (e.data.type === 'form6-prefill-docx') {
        window.removeEventListener('message', onMsg);
        attach(e.data.name, e.data.bytes);
      }
    };
    window.addEventListener('message', onMsg);
    try { window.opener.postMessage({ type: 'form6-prefill-ran', version: VERSION }, '*'); } catch (e) {}
  }

  function attach(name, bytes) {
    try {
      var file = new File([bytes], name, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
      var ups = (window.gfMultiFileUploader && window.gfMultiFileUploader.uploaders) || {};
      var up = ups[Object.keys(ups).filter(function (k) { return form.contains(document.getElementById(k)); })[0]];
      if (up && up.addFile) {
        up.addFile(file);
      } else {
        var input = form.querySelector('input[type=file]');
        var dt = new DataTransfer(); dt.items.add(file);
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
      toast('Attached "' + name + '". Check the upload finished before submitting.');
    } catch (err) {
      console.error('[Form 6 prefill] could not attach Word file', err);
      toast('Could not attach the Word file automatically: ' + err.message);
    }
  }

  function toast(msg) {
    var note = document.createElement('div');
    note.textContent = msg;
    var shown = document.querySelectorAll('[data-form6-toast]').length;
    note.setAttribute('data-form6-toast', '');
    note.style.cssText = 'position:fixed;right:16px;z-index:99999;background:#222;color:#fff;padding:10px 14px;border-radius:6px;font:14px sans-serif;max-width:340px;box-shadow:0 2px 8px rgba(0,0,0,.3);bottom:' + (16 + shown * 80) + 'px';
    document.body.appendChild(note);
    setTimeout(function () { note.remove(); }, 7000);
  }
})();
