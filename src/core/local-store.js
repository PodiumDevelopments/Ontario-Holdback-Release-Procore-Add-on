// LocalStore – keeps profile, projects, contracts, release tracking and settings in this browser's localStorage.
//
// Every method is async on purpose: pages talk to a "data source" through this interface, so a remote
// source (a backend that syncs from Procore – see src/integrations/procore) can replace or sit alongside it
// without changing the pages.
//
//   getProfile() / saveProfile(profile)
//   listProjects() / saveProject(project) / getDefaultProject()
//   listContracts() / saveContract(contract) / deleteContract(id)
//   getReleases() / updateRelease(key, patch | null)
//   getSettings() / saveSettings(settings)
//   loadSampleData()
const LocalStore = (() => {
  const K = {
    profile: 'form6:profile', projects: 'form6:projects', contracts: 'form6:contracts',
    releases: 'form6:releases', settings: 'form6:settings', packages: 'form6:packages'
  };
  const DEFAULT_PROJECT_ID = 'default';
  const DEFAULT_SETTINGS = { paymentDays: 60, attachWord: true };

  const read = (key, fallback) => { try { const v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch (e) { return fallback; } };
  const write = (key, value) => localStorage.setItem(key, JSON.stringify(value));

  // ---------- sample data (clearly marked TEST) ----------
  function sampleData() {
    const t = Fmt.today(), y = t.getFullYear();
    // contract signed `years` ago, shifted by `days` – so anniversaries land around today
    const signed = (days, years) => Fmt.toISO(Fmt.addDays(new Date(y - years, t.getMonth(), t.getDate()), days));
    const c = (id, contractor, po, contractDate, holdbackAmount) => ({
      id, projectId: DEFAULT_PROJECT_ID, contractor, poNumber: po, contractDate, holdbackAmount,
      paymentDate: '', additionalInfo: '', source: 'local', externalIds: {}
    });
    const contracts = [
      c('s1', 'TEST Sample Concrete Ltd.',     'TEST-PO-1001', signed(-12, 2), 184500),
      c('s2', 'TEST Example Mechanical Inc.',  'TEST-PO-1002', signed(9, 1),   96250),
      c('s3', 'TEST Demo Electrical Co.',      'TEST-PO-1003', signed(24, 1),  142000),
      c('s4', 'TEST Placeholder Glazing Ltd.', 'TEST-PO-1004', signed(75, 1),  58300),
      c('s5', 'TEST Mock Steel Erectors Inc.', 'TEST-PO-1005', signed(-5, 2),  221750)
    ];
    // s5's anniversary (5 days ago) was opened in Form 6 two days ago
    const releases = { [Form6Model.releaseKey('s5', Fmt.toISO(Fmt.addDays(t, -5)))]: { processedAt: Fmt.addDays(t, -2).toISOString() } };
    return { contracts, releases };
  }

  // ---------- one-time migration from the prototype's storage keys ----------
  function migrate() {
    if (localStorage.getItem(K.contracts) || localStorage.getItem(K.profile)) return;
    const oldDefaults = read('form6-prefill-defaults', null);
    const oldContracts = read('form6-contracts', null);
    if (oldDefaults) {
      const v = Form6Fields.fromWeb(oldDefaults);
      write(K.profile, pickProfile(v));
      write(K.projects, [{ id: DEFAULT_PROJECT_ID, name: 'Default project', owner: v.owner || '', premises: v.premises || '',
                           lienPremises: v.lienPremises || '', lienOffice: v.lienOffice || '', source: 'local', externalIds: {} }]);
    }
    if (Array.isArray(oldContracts)) {
      const releases = {};
      write(K.contracts, oldContracts.map(o => {
        Object.entries(o.releases || {}).forEach(([due, r]) => { releases[Form6Model.releaseKey(o.id, due)] = r; });
        return { id: o.id, projectId: DEFAULT_PROJECT_ID, contractor: o.vendor, poNumber: o.po || '', contractDate: o.date,
                 holdbackAmount: o.amount, paymentDate: o.pay || '', additionalInfo: o.info || '',
                 owner: o.owner || '', premises: o.premises || '', lienPremises: o.a || '', lienOffice: o.b || '',
                 source: 'local', externalIds: {} };
      }));
      write(K.releases, releases);
    }
    const settings = Object.assign({}, DEFAULT_SETTINGS);
    if (localStorage.getItem('form6-pay-days')) settings.paymentDays = Number(localStorage.getItem('form6-pay-days')) || 60;
    if (localStorage.getItem('form6-attach-docx')) settings.attachWord = localStorage.getItem('form6-attach-docx') !== 'off';
    write(K.settings, settings);
    ['form6-prefill-defaults', 'form6-contracts', 'form6-pay-days', 'form6-attach-docx'].forEach(k => localStorage.removeItem(k));
  }

  const PROFILE_KEYS = ['firstName', 'lastName', 'jobTitle', 'email', 'company', 'companyType', 'specialInstructions'];
  const pickProfile = v => Object.fromEntries(PROFILE_KEYS.filter(k => v[k]).map(k => [k, v[k]]));

  function ensureSeeded() {
    migrate();
    if (!localStorage.getItem(K.projects)) write(K.projects, [{ id: DEFAULT_PROJECT_ID, name: 'Default project', owner: '', premises: '', lienPremises: '', lienOffice: '', source: 'local', externalIds: {} }]);
    if (!localStorage.getItem(K.contracts)) { const s = sampleData(); write(K.contracts, s.contracts); write(K.releases, s.releases); }
    if (!localStorage.getItem(K.settings)) write(K.settings, DEFAULT_SETTINGS);
  }
  ensureSeeded();

  return {
    DEFAULT_PROJECT_ID, PROFILE_KEYS, KEYS: K,

    async getProfile() { return read(K.profile, {}); },
    async saveProfile(profile) { write(K.profile, pickProfile(profile)); },

    async listProjects() { return read(K.projects, []); },
    async getDefaultProject() { return (await this.listProjects()).find(p => p.id === DEFAULT_PROJECT_ID) || { id: DEFAULT_PROJECT_ID }; },
    async saveProject(project) {
      const list = read(K.projects, []);
      const i = list.findIndex(p => p.id === project.id);
      if (i >= 0) list[i] = Object.assign({}, list[i], project); else list.push(Object.assign({ source: 'local', externalIds: {} }, project));
      write(K.projects, list);
    },
    /** Every project with its owner and lien details (Setup page). */
    async listCompanyProjects() { const list = await this.listProjects(); return list.length ? list : [await this.getDefaultProject()]; },
    async saveCompanyProject(project) { return this.saveProject(project); },

    async listContracts() { return read(K.contracts, []); },
    async saveContract(contract) {
      const list = read(K.contracts, []);
      if (!contract.id) contract = Object.assign({ id: Form6Model.newId('c'), projectId: DEFAULT_PROJECT_ID, source: 'local', externalIds: {} }, contract);
      const i = list.findIndex(c => c.id === contract.id);
      if (i >= 0) list[i] = Object.assign({}, list[i], contract); else list.push(contract);
      write(K.contracts, list);
      return contract;
    },
    async deleteContract(id) { write(K.contracts, read(K.contracts, []).filter(c => c.id !== id)); },

    async getReleases() { return read(K.releases, {}); },
    /** Merge `patch` into a release record, or remove it with `null`. Fields set to undefined are deleted. */
    async updateRelease(key, patch) {
      const all = read(K.releases, {});
      if (patch === null) delete all[key];
      else {
        const r = Object.assign({}, all[key], patch);
        Object.keys(r).forEach(k => r[k] === undefined && delete r[k]);
        if (Object.keys(r).length) all[key] = r; else delete all[key];
      }
      write(K.releases, all);
    },

    async getSettings() { return Object.assign({}, DEFAULT_SETTINGS, read(K.settings, {})); },
    async saveSettings(settings) { write(K.settings, Object.assign({}, await this.getSettings(), settings)); },

    async loadSampleData() { const s = sampleData(); write(K.contracts, s.contracts); write(K.releases, s.releases); },

    // ---------- monthly release packages (same shape as the server's; see server/db.js) ----------
    async listPackages() {
      return Object.values(read(K.packages, {})).map(p => this._view(p))
        .sort((a, b) => b.month.localeCompare(a.month) || a.projectName.localeCompare(b.projectName));
    },
    async savePackage({ month, contractIds, items, projectId = DEFAULT_PROJECT_ID }) {
      const all = read(K.packages, {}), now = new Date().toISOString();
      const project = (read(K.projects, []).find(p => p.id === projectId) || {});
      let p = Object.values(all).find(x => x.projectId === projectId && (x.kind || 'monthly') === 'monthly' && x.month === month);
      if (p) { Object.assign(p, { contractIds, projectName: project.name || 'Project', updatedAt: now }); if (items) p.items = items; this._event(p, `Contracts updated (${contractIds.length})`); }
      else {
        const id = Form6Model.newId('pk');
        p = all[id] = { id, kind: 'monthly', projectId, projectName: project.name || 'Project', month, contractIds, items: items || [], createdAt: now, createdBy: 'You', updatedAt: now, events: [] };
        this._event(p, `Created with ${contractIds.length} contract${contractIds.length === 1 ? '' : 's'}`);
      }
      write(K.packages, all);
      return this._view(p);
    },
    async getPackage(id) { const p = read(K.packages, {})[id]; if (!p) { const e = new Error('Package not found.'); e.status = 404; throw e; } return this._view(p); },
    async updatePackage(id, patch) {
      const all = read(K.packages, {}), p = all[id], now = new Date().toISOString();
      if (!p) { const e = new Error('Package not found.'); e.status = 404; throw e; }
      if (Array.isArray(patch.contractIds)) { p.contractIds = patch.contractIds; this._event(p, `Contracts updated (${patch.contractIds.length})`); }
      if (Array.isArray(patch.items)) p.items = patch.items;
      if (patch.downloaded) { p.downloadedAt = now; p.downloadedBy = 'You'; this._event(p, 'Package downloaded'); }
      if (patch.status === 'closed' && !p.closedAt) { p.closedAt = now; p.closedBy = 'You'; this._event(p, 'Closed'); }
      else if (patch.status === 'open' && p.closedAt) { delete p.closedAt; delete p.closedBy; this._event(p, 'Reopened'); }
      if (patch.event) this._event(p, patch.event);
      p.updatedAt = now;
      write(K.packages, all);
      return this._view(p);
    },
    async deletePackage(id) { const all = read(K.packages, {}); delete all[id]; write(K.packages, all); },
    async openPackageProject() {},
    _event(p, what) { (p.events ||= []).push({ at: new Date().toISOString(), by: 'You', what }); p.events = p.events.slice(-50); },
    _view(p) {
      const all = read(K.releases, {}), releases = {};
      (p.items || []).forEach(i => { const k = Form6Model.releaseKey(i.contractId, i.dueISO); if (all[k]) releases[k] = all[k]; });
      return Object.assign({}, p, { projectAppId: p.projectId, releases });
    },

    /** Call `fn` when another tab changes the stored data. */
    onChange(fn) { window.addEventListener('storage', e => { if (e.key && e.key.startsWith('form6:')) fn(e.key); }); }
  };
})();
