# Multi-client plan

This repository is the multi-client version of the Annual Holdback Release app: one app, one server, offered to Procore companies in Ontario. It produces **Form 6 – Notice of Annual Release of Holdback, one for each trade**. It does not produce letters. It started on 2026-11-27 as a copy of a single-company app.

Rule: keep the architecture as simple as it is today (one Render server, one `db.json`, no npm dependencies, no framework) until a few clients sign up. Change it only when a trigger in Phase 3 is hit.

## Where it starts

Most data is already scoped by Procore company: release tracking, packages, synced contracts and access rules are stored under `companies[companyId]`, and every Procore call uses the signed-in person's own token. A new client is another Procore company on the same server.

Still tied to the original company:

1. **Who can sign in** – `ALLOWED_EMAIL_DOMAINS` (default `podiumdevelopments.com`), server-wide (`server/config.js`).
2. **Fixed admins** – `ADMIN_EMAILS` are admins in every company.
3. **Letters** – the owner and trade letters carry that company's letterhead, name, phone numbers and website (`src/documents/letters-pdf.js`, `templates/letterhead-logo.png`).
4. **Its name** in docs, page alt text, config defaults and tests.
5. **The Procore app** – installed only in that company's Procore account.

## Phase 1 – Form 6 per trade, for more than one company

### Remove letters
- Delete `src/documents/letters-pdf.js`, the owner letter and the trade letters.
- Remove the Trade letter column, the owner-letter buttons and the trade-letter .zip from the package page.
- Remove `templates/letterhead-logo.png`; the banner shows the product name with no company logo.
- Remove the letter-signing warnings (`src/core/package.js`) and the **Trade contact** field on the Contracts page.
- Remove `pdf-merge.js` if nothing else uses it.

### One Form 6 per trade
- The package page lists each trade with holdback to release. Per trade: **Review**, **Download PDF**, **Download Word**, **Fill ConstructConnect form** (bookmark prefill, one submission per trade), and its own **Published** mark (per contract and anniversary, as now).
- **Download all**: one .zip with every trade's Form 6, PDF and Word (`zip.js` stays).
- Each Form 6 is filled by the existing per-contract `Form6Model.formValues`:
  - contractor and PO number – that trade only;
  - date of the contract – the trade's contract date from Procore;
  - holdback – held at that trade's anniversary;
  - intended payment date – the existing per-contract rule;
  - additional information – "Annual release of holdback for the contract year ending [anniversary]" unless set on the contract.
- Remove the combined Form 6 (`ReleasePackage.form6Values`), the **Package date** field and its 74-day payment rule.
- Keep each person's name and title on the Setup page: Form 6 asks for the publisher's details.

### Remove every mention of Podium
- Code and config: the `podiumdevelopments.com` default in `server/config.js` and `.env.example` (no default: access comes from the client list below), `alt="Podium"` / `alt="Podium Developments"` in `src/pages/*.html`, and the default-domain test in `test/server.test.js`.
- Docs: `CLAUDE.md`, `README.md`, `docs/procore-integration.md`, and `docs/building-new-tools.md` (remove it, or rewrite it without the company).
- Letters go with the section above. Rebuild `dist/` and check `git grep -i podium` finds nothing.

### Multi-client
- **Client list** in `db.json`: `clients: { [procoreCompanyId]: { name, status: 'active' | 'trial' | 'off', adminEmails, since } }`.
- **Access by company, not email domain.** Only active clients can use the app; this replaces `ALLOWED_EMAIL_DOMAINS`. People in other companies see a short "Not enabled for this company" page.
- **First admins per client** (`clients[id].adminEmails`) replace the global `ADMIN_EMAILS`. After that, each client's Admin page and Procore permission-template rules work unchanged.
- **Operator role.** `OPERATOR_EMAILS` (env) can add, pause or remove clients on a small `operator.html`. Operators get no client data unless their own Procore account can see it.
- **Migration.** On first start with an existing data file, each company in it becomes a client, with the current fixed admins as its first admins.
- **Tests.** Two companies in the fake Procore: each sees only its own releases and packages; a company that isn't a client is refused. Per-trade Form 6 values and the .zip are tested too.

## Phase 2 – onboarding the first clients

- **Procore install:** register this as its own Procore app and share its App Version Key; clients install it from App Management. No Marketplace listing yet.
- **Own domain** instead of `onrender.com`: update `APP_URL`, the Procore redirect URI, and `APP_ORIGINS` in the bookmarklet.
- **Daily backup** of `db.json`.
- **Offboarding:** an operator action that deletes a client's company data and signs out its users.
- **Paperwork:** terms of use, privacy note (sealed Procore tokens, contract cache, release history), manual invoicing – no billing in the app.

## Phase 3 – only when a trigger is hit

| Trigger | Change |
|---|---|
| ~10+ clients or slow writes | `db.json` → SQLite (`node:sqlite`, still no dependencies) behind the same `openDb` interface |
| A client needs different rules | Per-client settings (payment date rule, contract-date choice) – only rules the users confirm |
| A client asks for overnight sync | Procore service account (DMSA) per company |
| Clients find you on their own | Procore Marketplace listing, self-serve trial |
| One server isn't enough | Sessions and write locking move into the database |

## Not doing

Letters, per-client letterheads, separate deployments or databases per client, accounts outside Procore, in-app billing, subdomains per client.

## Open decisions

1. Product name and branding.
2. Trial: full use, or preview with downloads off?
