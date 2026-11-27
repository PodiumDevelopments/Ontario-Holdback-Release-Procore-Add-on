// ReleasePackage – a monthly holdback release package: one project, the contracts picked for it, and a month –
// each contract's anniversary in that month.
// The package lives in the Package page's address (package.html?month=YYYY-MM&ids=…), so it needs no storage;
// publication and release status come from the release records (store.getReleases) as everywhere else.
//
//   ReleasePackage.link(month, contractIds)                       -> 'package.html?…'
//   ReleasePackage.fromUrl(location.search)                        -> { month, ids }
//   ReleasePackage.items(contracts, month, ids, releases)         -> [{ contract, dueISO, inMonth, holdback, totals, cycle… }]
//   ReleasePackage.checks({ items, project, profile })            -> [{ level: 'error'|'warn', text }]
//   ReleasePackage.form6Values({ items, project, profile, settings, noticeDate }) -> one Form 6 for all the trades (or null)
//   await ReleasePackage.ownerWithForm6({ items, project, profile, settings, letterDate, month }) -> one PDF: owner letter + Form 6
//   await ReleasePackage.tradeLetterFiles({ items, project, profile, letterDate }) -> [{ name, data }] for a zip
const ReleasePackage = (() => {
  const link = (month, ids) => 'package.html?month=' + encodeURIComponent(month) + '&ids=' + ids.map(encodeURIComponent).join(',');
  function fromUrl(search) {
    const q = new URLSearchParams(search);
    return { month: q.get('month') || Fmt.toISO(Fmt.today()).slice(0, 7), ids: (q.get('ids') || '').split(',').filter(Boolean) };
  }

  /** A package's name: "November 2026". */
  function describe(pkg) {
    const [y, m] = pkg.month.split('-').map(Number);
    return Fmt.MONTHS[m - 1] + ' ' + y;
  }

  /** Each picked contract with its anniversary in the package month (else its current one, flagged inMonth: false). */
  function items(contracts, month, ids, releases) {
    const byId = Object.fromEntries(contracts.map(c => [c.id, c]));
    return ids.map(id => byId[id]).filter(Boolean).map(contract => {
      const inMonthISO = Form6Model.anniversaryInMonth(contract, month);
      const dueISO = inMonthISO || Form6Model.cycle(contract, releases).dueISO;
      const release = releases[Form6Model.releaseKey(contract.id, dueISO)] || {};
      return { contract, dueISO, inMonth: !!inMonthISO, release,
               holdback: Form6Model.holdbackFor(contract, dueISO), totals: Form6Model.holdbackTotals(contract, dueISO) };
    }).sort((a, b) => a.dueISO.localeCompare(b.dueISO) || a.contract.contractor.localeCompare(b.contract.contractor));
  }

  function checks({ items, project, profile }) {
    const out = [];
    const err = text => out.push({ level: 'error', text }), warn = text => out.push({ level: 'warn', text });
    const p = project || {};
    if (!items.length) err('No contracts in this package.');
    else if (!items.some(i => i.holdback.amount > 0)) err('None of these contracts has holdback to release.');
    if (!p.owner && items.some(i => !i.contract.owner)) err('The owner is missing – set it up for this project on the Setup page.');
    if (!(p.lienPremises || p.lienOffice) && items.some(i => !(i.contract.lienPremises || i.contract.lienOffice))) {
      err('Lien details (A and B) are missing – set them up for this project on the Setup page. ConstructConnect requires both.');
    } else if (!(p.lienPremises && p.lienOffice)) warn('Only one of the lien details (A or B) is set – ConstructConnect requires both.');
    if (!(profile.firstName || profile.lastName)) warn('Your name is missing, so the letters are signed "Name" – set it on the Setup page.');
    else if (profile.nameFromProcore) out.push({ level: 'info', text: `The letters are signed with your Procore name (${profile.firstName} ${profile.lastName}). Add your title on the Setup page.` });
    // Contracts with nothing to release are left out: one line for all of them, not a warning each.
    const empty = items.filter(i => !(i.holdback.amount > 0));
    if (empty.length && empty.length < items.length) {
      const noRet = empty.filter(i => Form6Model.retainage(i.contract).enabled === false).length;
      out.push({ level: 'info', text: `Left out of the package – no holdback to release: ${empty.length} contract${empty.length === 1 ? '' : 's'}` +
        (noRet ? `, ${noRet} of them with no retainage set up in Procore.` : '.') });
    }
    items.filter(i => i.holdback.amount > 0).forEach(i => {
      const who = i.contract.contractor;
      if (i.holdback.source === 'unknown') warn(`${who}: Procore gave no retainage total on the latest invoice – check the amount.`);
      if (!i.inMonth) warn(`${who}: its anniversary (${Fmt.longDate(Fmt.parseISO(i.dueISO))}) is not in this month.`);
      if (i.release.processedAt || i.release.releasedAt) warn(`${who}: Form 6 for this anniversary was already published.`);
    });
    return out;
  }

  const fileDate = iso => iso;   // YYYY-MM-DD sorts well in file names
  const clean = s => Fmt.safeFileName(s || '').slice(0, 80) || 'Untitled';

  /** Days from the package date to the intended payment date on Form 6. */
  const PAYMENT_DAYS = 74;
  /**
   * One Form 6 for every trade in the package with holdback to release:
   *   contractor – the trade names, "; "-separated; amount – the total holdback;
   *   date of the contract – the package date (the date on the letters); intended payment date – PAYMENT_DAYS later;
   *   no additional information.
   * Owner, premises, lien details and your details are the project's / profile's.
   */
  function form6Values({ items, project, profile, settings = {}, noticeDate }) {
    const releasing = items.filter(i => i.holdback.amount > 0);
    if (!releasing.length) return null;
    const date = noticeDate || Fmt.today();
    const per = releasing.map(i => Form6Model.formValues({ contract: i.contract, project, profile, settings, releases: {}, dueISO: i.dueISO, noticeDate: date }));
    const total = Math.round(releasing.reduce((s, i) => s + i.holdback.amount, 0) * 100) / 100;
    const join = list => list.filter(Boolean).join('; ');
    return Object.assign({}, per[0], {
      contractor: join(per.map(v => v.contractor)),
      poNumber: join(per.map(v => v.poNumber)),
      contractDate: Fmt.longDate(date),
      holdbackAmount: Fmt.money(total),
      paymentDate: Fmt.longDate(Fmt.addDays(date, PAYMENT_DAYS)),
      additionalInfo: ''
    });
  }

  /** The letter to the owner followed by the Form 6, as one PDF. */
  async function ownerWithForm6({ items, project, profile, settings, letterDate, month }) {
    const releasing = items.filter(i => i.holdback.amount > 0);
    const letter = await LetterPdf.owner({ project, profile, month, date: letterDate,
      trades: releasing.map(i => ({ contractor: i.contract.contractor, amount: i.holdback.amount, dueISO: i.dueISO })) });
    const form6 = Form6Pdf.build(form6Values({ items, project, profile, settings, noticeDate: letterDate }));
    return PdfMerge.concat([letter, form6], 'Letter to the owner and Form 6');
  }

  /** Every trade letter (trades with holdback to release), ready to zip. */
  async function tradeLetterFiles({ items, project, profile, letterDate }) {
    const out = [];
    for (const i of items.filter(x => x.holdback.amount > 0)) {
      out.push({ name: `Trade Letter - ${clean(i.contract.contractor)} - ${fileDate(i.dueISO)}.pdf`,
                 data: await LetterPdf.trade({ contract: i.contract, project, profile, dueISO: i.dueISO, date: letterDate }) });
    }
    return out;
  }

  /** What the dashboard keeps of each item, so it can show packages without loading every project's contracts. */
  const snapshot = items => items.map(i => ({ contractId: i.contract.id, contractor: i.contract.contractor, dueISO: i.dueISO, amount: i.holdback.amount }));

  const PUBLISH_DAYS = Form6Model.PUBLISH_DAYS;   // Form 6 is published no later than 14 days after the anniversary
  const STATUS = { open: 'Open', closed: 'Closed' };
  /**
   * A package is Open until someone marks it Closed (on the Packages dashboard or the package page); it can be reopened.
   * total / amount: the trades with holdback to release and their total.
   */
  function status(pkg) {
    const items = (pkg.items || []).filter(i => i.amount > 0);
    const code = pkg.closedAt ? 'closed' : 'open';
    return { code, label: STATUS[code], total: items.length, amount: items.reduce((s, i) => s + i.amount, 0) };
  }

  return { link, fromUrl, items, checks, form6Values, ownerWithForm6, tradeLetterFiles, PAYMENT_DAYS, snapshot, status, describe, STATUS, PUBLISH_DAYS };
})();
