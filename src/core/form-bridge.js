// Form6Bridge – opens the ConstructConnect Form 6 page and talks to the "Prefill Form 6" bookmark running there.
//
// How the pieces connect (a browser page can't script another site, so the bookmark does the filling):
//   1. open(values)     -> new tab at the form URL with the values in the link (#form6once=… or #form6defaults=…)
//   2. the user clicks the bookmark on that tab; it fills the form and posts {type:'form6-prefill-ran', version}
//   3. we reply 'form6-prefill-want-data'; it sends back the exact values it used ('form6-prefill-data')
//   4. we build the filled Word file and send it ('form6-prefill-docx'); the bookmark attaches it to the upload box
// Messages are only exchanged with https://canada.constructconnect.com, and only with a tab this page opened.
const Form6Bridge = (() => {
  const SITE = 'https://canada.constructconnect.com';
  const FORM_URL = SITE + '/dcn/submit-manual/form-6-ontario';
  const BOOKMARK_STATE_KEY = 'form6-bookmark-state';   // { version, confirmed } – shared with the Setup page
  const DOCX_NAME = 'Form 6 - Notice of Annual Release of Holdback.docx';

  /** Link that hands semantic `values` to the bookmark. remember=true makes the bookmark keep them as its defaults. */
  function formLink(values, { remember = false } = {}) {
    return FORM_URL + '#' + (remember ? 'form6defaults=' : 'form6once=') + Fmt.b64urlEncode(JSON.stringify(Form6Fields.toWeb(values)));
  }

  /** Open Form 6 in a new tab that can message back to this page. Returns the tab, or null if blocked. */
  function open(values, opts) { return window.open(formLink(values, opts), '_blank'); }

  /**
   * Answer the bookmark.
   *   wantWord()        -> boolean   attach the Word file?
   *   buildWord(values) -> Promise<ArrayBuffer>
   *   onRan(version)    -> called whenever the bookmark reports in
   *   onAttached(values)/onError(err)
   */
  function listen({ wantWord, buildWord, onRan, onAttached, onError }) {
    window.addEventListener('message', async e => {
      if (e.origin !== SITE || !e.data || typeof e.data.version !== 'number') return;
      if (e.data.type === 'form6-prefill-ran') {
        localStorage.setItem(BOOKMARK_STATE_KEY, JSON.stringify({ version: e.data.version, confirmed: true }));
        if (onRan) onRan(e.data.version);
        if (wantWord()) e.source.postMessage({ type: 'form6-prefill-want-data' }, SITE);
      } else if (e.data.type === 'form6-prefill-data' && wantWord()) {
        try {
          const values = Form6Fields.fromWeb(e.data.data);
          const bytes = await buildWord(values);
          e.source.postMessage({ type: 'form6-prefill-docx', name: DOCX_NAME, bytes }, SITE, [bytes]);
          if (onAttached) onAttached(values);
        } catch (err) { if (onError) onError(err); else console.error(err); }
      }
    });
  }

  const bookmarkState = () => { try { return JSON.parse(localStorage.getItem(BOOKMARK_STATE_KEY)); } catch (e) { return null; } };
  const setBookmarkState = s => localStorage.setItem(BOOKMARK_STATE_KEY, JSON.stringify(s));

  return { SITE, FORM_URL, DOCX_NAME, BOOKMARK_STATE_KEY, formLink, open, listen, bookmarkState, setBookmarkState };
})();
