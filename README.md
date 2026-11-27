# Ontario Holdback Release – Procore add-on

Tracks contract anniversaries and prepares the **Form 6 – Notice of Annual Release of Holdback** (Ontario *Construction Act*) for each vendor contract:

- lists contracts with their next anniversary, holdback amount and release status, highlighting anniversaries within ±14 days;
- fills the ConstructConnect DCN web form ([form-6-ontario](https://canada.constructconnect.com/dcn/submit-manual/form-6-ontario)) through a bookmark;
- fills the official Word form (CA-6-E 2025/11) and attaches it to the web form's upload box;
- produces a PDF of the filled form;
- builds a **monthly release package**: the letter to the owner, and for each trade its release letter and Form 6 (PDF and Word), in one .zip.

It can pull projects, contracts, vendors and holdback from **Procore** (sign in with your Procore account), or run on its own with contracts typed in – see [docs/procore-integration.md](docs/procore-integration.md).

**Offering it to other companies:** see [docs/multi-client-plan.md](docs/multi-client-plan.md).

## Using it with Procore

Needs Node.js 22 or later.

1. Register an app in the [Procore Developer Portal](https://developers.procore.com) with a Data Connector component and user-level authentication. Add the redirect URI `http://localhost:3000/auth/callback`.
2. Copy `.env.example` to `.env` and fill in the client ID and secret (Developer Sandbox credentials go with the sandbox URLs already in the file) and a `SESSION_SECRET`.
3. Start it:
   ```powershell
   npm start
   ```
4. Open `http://localhost:3000` – the landing page – and click **Sign in with Procore**. Choose the company and project at the top of the Contracts page. On the Setup page, enter your own details and drag the bookmark. Then follow the monthly workflow below.

Holdback for each anniversary is the retainage held up to that date, from the last approved subcontractor invoice whose billing period ended on or before it. The Contracts page shows which invoice it came from, and you can override it per contract.

To try the flow without Procore credentials, `npm run dev:fake` runs the app against a fake Procore with TEST data.

## Monthly workflow

1. **Pick** – on the Contracts page, choose the package month. Contracts with an anniversary that month are ticked; add or untick any. Click **Review package** – this saves the package (one per project and month; picking again updates it).
2. **Review** – on the Monthly package page, fill in the owner and project details (owner, address, description of the premises, lien details A and B; saved per project). It checks for anything missing, the signer name, $0 holdback and anniversaries outside the month, and lets you preview the owner letter and each trade's letter and Form 6. Set the date for the letters and notices.
3. **Download** – **Download package (.zip)**: `01 Owner Letter …pdf`, then a folder per trade with its letter, Form 6 PDF and Form 6 Word. Trades with no holdback are left out.
4. **Publish** – for each trade, **Publish Form 6** opens ConstructConnect; click the **Prefill Form 6** bookmark there, check and submit.

5. **Track** – the **Packages** dashboard lists every package with its status, progress and last activity:

   | Status | Meaning |
   |---|---|
   | Draft | saved, not downloaded yet |
   | Downloaded | the .zip was downloaded, nothing published yet |
   | Publishing | some Form 6s published (opened for publication) |
   | Complete | every trade with holdback has its Form 6 published |

   It also flags trades not published more than 14 days after their anniversary (the publication deadline in the letters). Each package keeps a short history (created, contracts changed, downloaded, published, released – with who and when).

Packages are saved in the server's data file (`data/db.json`, under the Procore company) or, without Procore, in the browser. Publication status is the same release tracking as on the Contracts page.

## Using it without Procore

1. Build the pages (or use the ones already in `dist/`):
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\build.ps1
   ```
   or, with Node 18+ installed, `npm run build` (same output, any OS).
2. Open `dist/setup.html` in Chrome or Edge. Enter the owner, project and your contact details (saved automatically), and drag the orange **Prefill Form 6** button to the bookmarks bar.
3. Open `dist/contracts.html`, add your contracts (click a vendor's name to edit one), and follow the monthly workflow above. When publishing, the **Prefill Form 6** bookmark fills the web form and attaches the Word form; review, tick the verification box, complete the reCAPTCHA and submit yourself.

Nothing is ever submitted automatically. Without Procore, data is stored in the browser (localStorage) only. With Procore, release tracking, owner and lien details are stored on the server and shared by everyone in the same Procore company.

## Layout

```
src/
  core/
    form6-fields.js   Form 6 field schema: semantic keys <-> web form ids <-> Word field positions
    format.js         dates, money, escaping, downloads
    model.js          Profile / Project / Contract / Release shapes, anniversary cycle, Form 6 values
    local-store.js    async data store on localStorage (+ sample data, migration from the prototype)
    remote-store.js   the same interface backed by the server (Procore mode), and DataSource.pick()
    form-bridge.js    opens Form 6 and exchanges messages with the bookmark (Word attachment)
    package.js        monthly package: picked contracts, checks, the files in the .zip
  documents/
    form6-docx.js     fills the Word template (no libraries)
    form6-pdf.js      draws the filled form as a PDF (no libraries)
    letters-pdf.js    the release letters to the trade and to the owner, on the letterhead
    zip.js            builds the package .zip
  bookmarklet/
    form6-prefill.js  runs on the ConstructConnect page: fills fields, attaches the Word file
  pages/
    base.css          shared styles (Procore orange)
    index.html        landing page (sign in with Procore; where sign-out and signed-out visits land)
    setup.html        your contact details, bookmark install, preview
    contracts.html    contract list, package selection
    package.html      monthly package: owner & project details, checks, previews, .zip download, publication
    dashboard.html    Packages dashboard: every package, its status and progress
templates/
  form6-ca-6-e-2025-11.docx   official Word template
  letterhead-logo.png         logo for the letters (footer lines are in letters-pdf.js)
server/
  index.js            npm start – serves dist/ and the API
  app.js              routes: Procore sign-in, data API, sessions
  procore/            OAuth, API client (token refresh, rate limits, paging), sync / mapping
  db.js, crypto.js    JSON-file storage, encrypted tokens
test/                 npm test – holdback rule, Procore mapping, end-to-end against a fake Procore
scripts/
  build.ps1           inlines everything into self-contained pages in dist/
  build.mjs           the same build in Node (npm run build)
  dev-fake-procore.mjs  npm run dev:fake – the app against a fake Procore with TEST data
dist/                 built pages – open these
```

## How the pieces fit

```
package.html ──Publish Form 6──▶ new tab: ConstructConnect Form 6  (#form6once=<values>)
       ▲                                   │ user clicks the bookmark
       │  'form6-prefill-ran' / data        ▼
       └──────── postMessage ─────── bookmark fills the form
       ──── filled .docx (postMessage) ──▶ bookmark attaches it to the upload box
```

A page can't script another website, so the bookmark (running on the ConstructConnect page) does the filling. Values travel in the link's `#fragment` (not sent to the server); the Word file is built on the opening page and handed over with `postMessage`, restricted to `https://canada.constructconnect.com` and to tabs the page opened.

The app works with **semantic keys** (`owner`, `contractor`, `holdbackAmount`, …). Only `form6-fields.js` knows the web form ids (`input_30_31`, …) and Word field positions; the bookmark speaks web form ids, and `Form6Bridge` converts at that boundary.

## Changing things

| To change… | Edit | Then |
|---|---|---|
| Page layout or behaviour | `src/pages/*.html`, `base.css` | run `scripts/build.ps1` |
| Field mapping (web form or Word changed) | `src/core/form6-fields.js` | build |
| The Word template | replace the file in `templates/` (update the name in the pages if it changes); check field positions in `form6-fields.js` | build |
| The bookmark | `src/bookmarklet/form6-prefill.js` – **bump `VERSION`** so the Setup page asks people to drag it again | build |
| Where data comes from | implement the `LocalStore` interface (see `local-store.js`, `remote-store.js`) | build |
| Letter wording or letterhead | `src/documents/letters-pdf.js`, `templates/letterhead-logo.png` | build |
| Procore mapping or holdback rule | `server/procore/sync.js`, `Form6Model.holdbackFor` in `model.js` | `npm test`, build |

## Known limits

- The web form and Word field mappings depend on ConstructConnect's form (Gravity Form 30) and the CA-6-E (2025/11) template; if either changes, update `form6-fields.js`.
- The PDF is drawn to match the Word layout; it isn't Word's own export.
- The default payment date (anniversary + 60 days) is a setting, not legal advice – confirm the right timing.
- Without Procore, localStorage is per browser and per computer; use **Export CSV** to keep a copy.
- The server keeps its data in one JSON file (`data/db.json`). That suits one server and a few users.
