// PdfPreview – shows a PDF in a page's preview dialog.
//
// Normally that's Chrome's own PDF viewer in the dialog's <iframe>. Inside Procore, though, the app runs in a sandboxed
// iframe, and Chrome won't start its PDF viewer in a sandboxed frame (the preview shows a "blocked" page). So when the
// app is shown in a frame, the pages are drawn onto canvases with PDF.js (loaded from cdnjs the first time) instead.
//
//   PdfPreview.show(frame, bytes)   frame: the dialog's <iframe>; bytes: ArrayBuffer or Uint8Array of the PDF.
//                                   Call it after the dialog is open (the pages are sized to its width).
const PdfPreview = (() => {
  const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
  const framed = (() => { try { return window.top !== window.self; } catch (e) { return true; } })();
  let url = null, lib = null, showing = 0;

  function loadLib() {
    lib ||= new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = PDFJS + 'pdf.min.js';
      s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js'; resolve(window.pdfjsLib); };
      s.onerror = () => { lib = null; reject(new Error('the PDF viewer could not be loaded')); };
      document.head.appendChild(s);
    });
    return lib;
  }

  /** The box next to the frame that holds the drawn pages. */
  function pagesBox(frame) {
    let box = frame.parentNode.querySelector('.pdf-pages');
    if (!box) {
      box = document.createElement('div');
      box.className = 'pdf-pages';
      box.style.cssText = 'flex:1;min-height:0;overflow:auto;background:#e9ebef;padding:16px;box-sizing:border-box';
      frame.after(box);
    }
    return box;
  }

  async function show(frame, bytes) {
    const mine = ++showing;
    if (url) { URL.revokeObjectURL(url); url = null; }
    const box = pagesBox(frame);
    if (!framed) {
      box.hidden = true; frame.hidden = false;
      url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      frame.src = url;
      return;
    }
    frame.hidden = true; frame.removeAttribute('src');
    box.hidden = false;
    box.innerHTML = '<p class="meta" style="text-align:center">Loading preview…</p>';
    try {
      const pdfjs = await loadLib();
      // A copy: PDF.js hands the data to its worker, which would empty the caller's buffer.
      const data = new Uint8Array(bytes instanceof ArrayBuffer ? bytes.slice(0) : bytes.slice());
      const doc = await pdfjs.getDocument({ data }).promise;
      if (mine !== showing) return;
      box.innerHTML = '';
      const width = Math.max(280, box.clientWidth - 32), ratio = window.devicePixelRatio || 1;
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        if (mine !== showing) return;
        const viewport = page.getViewport({ scale: (width / page.getViewport({ scale: 1 }).width) * ratio });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
        canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', `Page ${n} of ${doc.numPages}`);
        canvas.style.cssText = `display:block;width:${width}px;max-width:100%;margin:0 auto 16px;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.18)`;
        box.appendChild(canvas);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      }
    } catch (e) {
      if (mine !== showing) return;
      box.innerHTML = '';
      const p = document.createElement('p');
      p.style.textAlign = 'center';
      p.textContent = `The preview can't be shown here (${e.message || e}). Use Download to open the PDF.`;
      box.appendChild(p);
    }
  }

  return { show };
})();
