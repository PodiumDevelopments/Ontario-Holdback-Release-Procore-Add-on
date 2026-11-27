# Multi-client plan

This repository is the multi-client version of Podium's Annual Holdback Release app: one app, one server, offered to other Procore companies. It started as a copy of the Podium-only app (`PodiumDevelopments/Annual-Release-of-Holdback-APP`) on 2026-11-27.

Rule: keep the architecture as simple as it is today (one Render server, one `db.json`, no npm dependencies, no framework) until a few clients sign up. Change it only when a trigger in Phase 3 is hit.

## Where it starts

Most data is already scoped by Procore company: release tracking, packages, synced contracts and access rules are stored under `companies[companyId]`, and every Procore call uses the signed-in person's own token. A new client is another Procore company on the same server.

Still Podium-specific:

1. **Who can sign in** – `ALLOWED_EMAIL_DOMAINS` (default `podiumdevelopments.com`), server-wide (`server/config.js`).
2. **Fixed admins** – `ADMIN_EMAILS` are admins in every company.
3. **Letterhead and branding** – logo built into the pages from `templates/letterhead-logo.png`; phone numbers, website, "Podium Development Corp." and "Construction Manager" hard-coded in `src/documents/letters-pdf.js`; `alt="Podium"` in the banner.
4. **The Procore app** – installed only in Podium's Procore company.

## Phase 1 – make it work for a second company

- **Client list** in `db.json`: `clients: { [procoreCompanyId]: { name, status: 'active' | 'trial' | 'off', adminEmails, letterhead, since } }`.
- **Access by company, not email domain.** A company is usable only if it is an active client. Replaces `ALLOWED_EMAIL_DOMAINS`. People in companies that aren't clients see a short "Not enabled for this company" page.
- **First admins per client** (`clients[id].adminEmails`) replace the global `ADMIN_EMAILS`. After that, the existing Admin page and Procore permission-template rules apply unchanged.
- **Operator role.** `OPERATOR_EMAILS` (env) can add, pause or remove clients on a small `operator.html`. Operators get no client data unless their own Procore account can see it.
- **Letterhead per client.** A Letterhead section on the Admin page: logo upload, legal company name, footer lines, role wording ("Construction Manager" / "General Contractor"). The logo is stored in `DATA_DIR`, served from `/api/letterhead/logo`, and used by the banner and the letters.
- **Migration.** On first start, an existing Podium data file becomes Podium's client record with its current admins and letterhead.
- **Tests.** Two companies in the fake Procore: each sees only its own releases, packages and letterhead; a company that isn't a client is refused.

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
| A client needs different rules | Per-client settings (payment days, contract-date choice) – only rules the users confirm |
| A client asks for overnight sync | Procore service account (DMSA) per company |
| Clients find you on their own | Procore Marketplace listing, self-serve trial |
| One server isn't enough | Sessions and write locking move into the database |

## Not doing

Separate deployments or databases per client, accounts outside Procore, in-app billing, subdomains per client.

## Open decisions

1. Product name and branding (keep "Annual Holdback Release" as a Podium product, or rebrand).
2. May clients change the letter wording, or only the letterhead?
3. Trial: full use, or preview with downloads off?
