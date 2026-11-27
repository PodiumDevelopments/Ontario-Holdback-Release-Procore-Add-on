// Domain model for annual holdback releases (Ontario Construction Act, Form 6).
//
// Shapes (all plain objects so they can come from localStorage today and Procore later):
//
//   Profile  – the person submitting:   { firstName, lastName, email, company, companyType, specialInstructions }
//   Project  – shared by its contracts:  { id, name, owner, premises, lienPremises, lienOffice, source, externalIds }
//   Contract – one vendor commitment:    { id, projectId, contractor, poNumber, contractDate: 'YYYY-MM-DD',
//                                          holdbackAmount: number, paymentDate: 'YYYY-MM-DD' | '', additionalInfo,
//                                          procoreInvoices?: [{ periodEnd, totalRetainage, invoiceNumber, … }], holdbackOverride?,
//                                          owner?, premises?, lienPremises?, lienOffice?   (optional per-contract overrides)
//                                          source: 'local' | 'procore', externalIds: { procoreCommitmentId, ... } }
//   Release  – app-side tracking per contract anniversary, keyed `${contractId}|${YYYY-MM-DD}`:
//                                        { processedAt?: ISO string, releasedAt?: ISO string }
//   Settings – { paymentDays: number, attachWord: boolean }
const Form6Model = (() => {
  const SOON_DAYS = 30;     // "Due soon" badge
  const WINDOW_DAYS = 14;   // row highlight: anniversary within ±14 days
  const PUBLISH_DAYS = 14;  // Form 6 is published no later than 14 days after the anniversary
  const PUBLISH_START = '2027-01-01';   // the annual release rule applies from this date: earlier anniversaries are not released

  /** Publication deadline for an anniversary: 14 days after it (never before PUBLISH_START + 14 days). */
  const publishBy = iso => Fmt.addDays(Fmt.parseISO(iso < PUBLISH_START ? PUBLISH_START : iso), PUBLISH_DAYS);

  const newId = prefix => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  /** The contract's anniversary in a given year (Feb 29 contracts fall on Feb 28). */
  function anniversary(contractDate, year) {
    const d = new Date(year, contractDate.getMonth(), contractDate.getDate());
    if (d.getMonth() !== contractDate.getMonth()) d.setDate(0);
    return d;
  }

  const releaseKey = (contractId, dueISO) => contractId + '|' + dueISO;

  /**
   * Which anniversary is "current" for a contract, and its status.
   * The most recent anniversary that hasn't been released (publish/overdue/processing) wins; otherwise the next one.
   * Anniversaries before PUBLISH_START are skipped: the rule starts then, so the first one that counts is on or after it.
   *   upcoming → soon (within SOON_DAYS) → publish (anniversary day up to PUBLISH_DAYS after) → overdue (past that deadline)
   *   processing / released once Form 6 was opened / marked released.
   * `publishBy` is the deadline; `publishDaysLeft` is days until it (negative once overdue).
   */
  function cycle(contract, releases) {
    const cd = Fmt.parseISO(contract.contractDate), t = Fmt.today();
    const first = anniversary(cd, cd.getFullYear() + 1);
    let due;
    if (first > t) due = first;
    else {
      let last = anniversary(cd, t.getFullYear());
      if (last > t) last = anniversary(cd, t.getFullYear() - 1);
      const r = releases[releaseKey(contract.id, Fmt.toISO(last))];
      due = r && r.releasedAt ? anniversary(cd, last.getFullYear() + 1) : last;
    }
    while (Fmt.toISO(due) < PUBLISH_START) due = anniversary(cd, due.getFullYear() + 1);
    const dueISO = Fmt.toISO(due);
    const release = releases[releaseKey(contract.id, dueISO)] || {};
    const days = Fmt.daysBetween(t, due);
    const deadline = publishBy(dueISO), publishDaysLeft = Fmt.daysBetween(t, deadline);
    let status;
    if (release.releasedAt) status = 'released';
    else if (release.processedAt) status = 'processing';
    else if (publishDaysLeft < 0) status = 'overdue';
    else if (days <= 0) status = 'publish';
    else if (days <= SOON_DAYS) status = 'soon';
    else status = 'upcoming';
    return { due, dueISO, key: releaseKey(contract.id, dueISO), days, status, release, publishBy: deadline, publishDaysLeft, inWindow: Math.abs(days) <= WINDOW_DAYS };
  }

  /**
   * Holdback for one anniversary: what was held up to that date.
   *   - typed-in contracts: contract.holdbackAmount
   *   - Procore contracts: total retainage on the last approved invoice whose billing period ended on or before the
   *     anniversary (earlier releases are already netted out); contract.holdbackOverride wins if someone set one.
   * Returns { amount, source: 'manual' | 'override' | 'invoice' | 'none' | 'unknown', invoice? }.
   */
  function holdbackFor(contract, dueISO) {
    if (contract.holdbackOverride != null && contract.holdbackOverride !== '') return { amount: Number(contract.holdbackOverride), source: 'override' };
    if (!Array.isArray(contract.procoreInvoices)) return { amount: Number(contract.holdbackAmount) || 0, source: 'manual' };
    let invoice = null;
    for (const inv of contract.procoreInvoices) if (inv.periodEnd && inv.periodEnd <= dueISO) invoice = inv;
    if (!invoice) return { amount: 0, source: 'none' };
    if (invoice.totalRetainage == null) return { amount: 0, source: 'unknown', invoice };
    return { amount: Math.round(Number(invoice.totalRetainage) * 100) / 100, source: 'invoice', invoice };
  }

  /**
   * Holdback figures for the trade letter at one anniversary:
   *   net      – eligible amount, same as holdbackFor (held up to the anniversary, after releases)
   *   released – retainage released on approved invoices whose period ended on or before the anniversary (Procore only)
   *   retained – net + released (everything ever withheld up to the anniversary)
   */
  function holdbackTotals(contract, dueISO) {
    const h = holdbackFor(contract, dueISO);
    let released = 0;
    (contract.procoreInvoices || []).forEach(inv => {
      if (inv.periodEnd && inv.periodEnd <= dueISO && inv.retainageReleased) released += Number(inv.retainageReleased) || 0;
    });
    released = Math.round(released * 100) / 100;
    return { net: h.amount, released, retained: Math.round((h.amount + released) * 100) / 100, source: h.source };
  }

  /**
   * Is retainage (holdback) set up on this contract? Procore has no on/off switch – only the default
   * retainage_percent – so it counts as enabled when that is above 0 or any approved invoice actually held retainage.
   *   { enabled: true | false | null (unknown, e.g. typed-in contracts), percent: number | null, held: boolean }
   */
  function retainage(contract) {
    const pct = contract.retainagePercent == null || contract.retainagePercent === '' ? null : Number(contract.retainagePercent);
    const held = (contract.procoreInvoices || []).some(i => Number(i.totalRetainage) > 0 || Number(i.retainageReleased) > 0);
    if (contract.source !== 'procore' && pct == null) return { enabled: null, percent: null, held };
    return { enabled: (pct || 0) > 0 || held, percent: pct, held };
  }

  /** The contract's anniversary that falls in a given month ('YYYY-MM'), or null if the contract is younger than that. */
  function anniversaryInMonth(contract, ym) {
    const cd = Fmt.parseISO(contract.contractDate);
    const [y, m] = ym.split('-').map(Number);
    if (cd.getMonth() !== m - 1 || y <= cd.getFullYear()) return null;
    return Fmt.toISO(anniversary(cd, y));
  }

  /** The contract's first anniversary on or after the 1st of month 'YYYY-MM' (never the signing date itself). */
  function anniversaryFrom(contract, ym) {
    const cd = Fmt.parseISO(contract.contractDate);
    const [y, m] = ym.split('-').map(Number);
    const start = new Date(y, m - 1, 1);
    let year = Math.max(y, cd.getFullYear() + 1);
    let d = anniversary(cd, year);
    if (d < start) d = anniversary(cd, year + 1);
    return Fmt.toISO(d);
  }

  /** Intended payment date: the contract's own, else `paymentDays` after the anniversary. */
  function paymentDate(contract, cyc, settings) {
    if (contract.paymentDate) return Fmt.parseISO(contract.paymentDate);
    return Fmt.addDays(cyc.due, Number(settings.paymentDays) || 0);
  }

  /**
   * Everything Form 6 needs for one contract's anniversary, as semantic values (see Form6Fields).
   * Uses the current anniversary (cycle) unless `dueISO` names one, e.g. the anniversary in a monthly package.
   */
  function formValues({ contract, project, profile, settings, releases, dueISO, noticeDate }) {
    const cyc = dueISO ? { due: Fmt.parseISO(dueISO), dueISO } : cycle(contract, releases);
    const p = project || {};
    const pick = k => contract[k] || p[k] || '';
    return Object.assign({}, profile, {
      owner: pick('owner'),
      premises: pick('premises'),
      lienPremises: pick('lienPremises'),
      lienOffice: pick('lienOffice'),
      contractor: contract.contractor,
      poNumber: contract.poNumber || '',
      contractDate: Fmt.longDate(Fmt.parseISO(contract.contractDate)),
      holdbackAmount: Fmt.money(holdbackFor(contract, cyc.dueISO).amount),
      paymentDate: Fmt.longDate(paymentDate(contract, cyc, settings)),
      additionalInfo: contract.additionalInfo || ('Annual release of holdback for the contract year ending ' + Fmt.longDate(cyc.due) + '.'),
      noticeDate: Fmt.longDate(noticeDate || Fmt.today())
    });
  }

  return { SOON_DAYS, WINDOW_DAYS, PUBLISH_DAYS, PUBLISH_START, publishBy, newId, anniversary, releaseKey, cycle, holdbackFor, holdbackTotals, retainage, anniversaryInMonth, anniversaryFrom, paymentDate, formValues };
})();
