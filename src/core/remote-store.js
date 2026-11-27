// RemoteStore – the LocalStore interface backed by this app's server (server/app.js), which syncs from Procore.
// Used when the pages are served by the server and Procore is configured; see DataSource.pick().
//
// Differences from LocalStore:
//   - projects and contracts come from Procore for the project chosen on the Setup page;
//   - contracts can't be added or deleted here, only given overrides (payment date, info, lien details, holdback);
//   - release tracking is shared by everyone in the Procore company.
const RemoteStore = (() => {
  async function api(method, path, body) {
    const res = await fetch(path, {
      method, credentials: 'same-origin',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { location.href = '/?returnTo=' + encodeURIComponent(location.pathname + location.search); throw new Error(data.error || 'Signed out'); }
    if (!res.ok) { const e = new Error(data.error || 'Request failed (' + res.status + ')'); e.status = res.status; throw e; }
    return data;
  }

  let contractsCache = null;   // { syncedAt, contracts }
  const listeners = [];
  const changed = () => listeners.forEach(fn => fn());

  return {
    remote: true,
    api,

    session: () => api('GET', '/api/session'),
    listCompanies: () => api('GET', '/api/companies'),
    listProcoreProjects: (companyId, fresh) => api('GET', '/api/projects?companyId=' + encodeURIComponent(companyId) + (fresh ? '&fresh=1' : '')),
    async select(companyId, projectId) { contractsCache = null; return api('PUT', '/api/selection', { companyId, projectId }); },
    async signOut() { await api('POST', '/auth/logout', {}); location.href = '/?signedOut=1'; },

    async getProfile() { return api('GET', '/api/profile'); },
    async saveProfile(profile) { await api('PUT', '/api/profile', profile); },

    async getDefaultProject() { return api('GET', '/api/project'); },
    async listProjects() { try { return [await this.getDefaultProject()]; } catch (e) { if (e.status === 409) return []; throw e; } },
    async saveProject(project) { await api('PUT', '/api/project', project); },
    /** Every project in the selected company with its owner and lien details (Setup page). */
    listCompanyProjects: () => api('GET', '/api/company-projects'),
    saveCompanyProject: project => api('PUT', '/api/company-projects/' + encodeURIComponent(project.id), project),

    async listContracts() {
      try { contractsCache = await api('GET', '/api/contracts'); }
      catch (e) { if (e.status === 409) return []; throw e; }
      return contractsCache.contracts;
    },
    lastSyncedAt: () => contractsCache && contractsCache.syncedAt,
    async syncNow() { contractsCache = await api('POST', '/api/sync', {}); changed(); return contractsCache; },
    async saveContract(contract) {
      if (!contract.id) throw new Error('Contracts come from Procore – add them there.');
      const keys = ['paymentDate', 'additionalInfo', 'owner', 'premises', 'lienPremises', 'lienOffice', 'holdbackOverride', 'tradeContact'];
      await api('PUT', '/api/contracts/' + encodeURIComponent(contract.id), Object.fromEntries(keys.filter(k => k in contract).map(k => [k, contract[k]])));
      return contract;
    },
    async deleteContract() { throw new Error('Contracts come from Procore and can\'t be deleted here.'); },

    async getReleases() { try { return await api('GET', '/api/releases'); } catch (e) { if (e.status === 409) return {}; throw e; } },
    async updateRelease(key, patch) {
      // undefined fields mean "remove" – send them as null so they survive JSON.
      const p = patch === null ? null : Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === undefined ? null : v]));
      await api('PATCH', '/api/releases', { key, patch: p });
    },

    async getSettings() { return api('GET', '/api/settings'); },
    async saveSettings(settings) { await api('PUT', '/api/settings', settings); },

    async loadSampleData() { throw new Error('Sample data is only available in local mode.'); },

    // ---------- monthly release packages (saved in the server's data file, shared within the Procore company) ----------
    async listPackages() { try { return await api('GET', '/api/packages'); } catch (e) { if (e.status === 409) return []; throw e; } },
    /** Save the package for the selected project and month (updates it if one exists). */
    savePackage: ({ month, contractIds, items }) => api('POST', '/api/packages', { month, contractIds, items }),
    getPackage: id => api('GET', '/api/packages/' + encodeURIComponent(id)),
    updatePackage: (id, patch) => api('PATCH', '/api/packages/' + encodeURIComponent(id), patch),
    deletePackage: id => api('DELETE', '/api/packages/' + encodeURIComponent(id), {}),
    /** Make the package's project the selected one, so its contracts load. */
    async openPackageProject(pkg) {
      const s = await api('GET', '/api/session');
      if (s.projectId !== pkg.projectId) { await this.select(s.companyId, pkg.projectId); }
    },

    /** Link to the contract (commitment) in Procore's web app, or null. */
    procoreLink(c) {
      const web = this.sessionInfo && this.sessionInfo.procoreWebUrl;
      const id = c.externalIds && c.externalIds.procoreCommitmentId;
      const pid = String(c.projectId || '').replace('procore-project-', '');
      if (!web || !id || !/^\d+$/.test(pid)) return null;
      // Older synced contracts have no type yet: POs are numbered "PO-…" in Procore by default.
      const po = c.commitmentType ? c.commitmentType === 'PurchaseOrderContract' : /^PO\b/i.test(c.poNumber || '');
      return `${web}/${pid}/project/commitments/${po ? 'purchase_order_contracts' : 'work_order_contracts'}/${encodeURIComponent(id)}`;
    },

    /** Link to the contract's Invoices tab in Procore (where its holdback is), or null. */
    procoreInvoicesLink(c) {
      const s = this.sessionInfo || {};
      const id = c.externalIds && c.externalIds.procoreCommitmentId;
      const pid = String(c.projectId || '').replace('procore-project-', '');
      if (!s.procoreWebUrl || !s.companyId || !id || !/^\d+$/.test(pid)) return null;
      const po = c.commitmentType ? c.commitmentType === 'PurchaseOrderContract' : /^PO\b/i.test(c.poNumber || '');
      return `${s.procoreWebUrl}/webclients/host/companies/${encodeURIComponent(s.companyId)}/projects/${pid}/tools/contracts/commitments/` +
        `${po ? 'purchase_order_contracts' : 'work_order_contracts'}/${encodeURIComponent(id)}/invoices`;
    },

    /** Re-load when another tab or person may have changed things: on focus, and after a sync. */
    onChange(fn) { listeners.push(fn); window.addEventListener('focus', fn); }
  };
})();

// The Procore company and project passed in the URL when the app runs embedded in Procore:
//   ?companyid={{procore.company.id}}&projectid={{procore.project.id}}
// Names are matched in any case, with or without "_" ("comapyid" is accepted too). Values that aren't ids – e.g. an
// empty project id when the app is opened at company level – are ignored.
const ProcoreContext = {
  fromUrl(search = location.search) {
    const params = [...new URLSearchParams(search)].map(([k, v]) => [k.toLowerCase().replace(/_/g, ''), v]);
    const get = names => {
      const hit = params.find(([k, v]) => names.includes(k) && /^\d+$/.test(v.trim()));
      return hit ? Number(hit[1].trim()) : null;
    };
    return { companyId: get(['companyid', 'comapyid']), projectId: get(['projectid']) };
  },

  /** Make the URL's company/project the signed-in user's selection, if it isn't already. */
  async apply(session) {
    const { companyId, projectId } = this.fromUrl();
    if (!companyId) return;
    // Company-level launch (no project): keep the current project if it is in the same company.
    const wantProject = projectId || (companyId === session.companyId ? session.projectId : null);
    if (companyId === session.companyId && wantProject === session.projectId) return;
    try {
      await RemoteStore.select(companyId, wantProject);
      // Permission can differ by company (it follows the person's company permission template there).
      const fresh = await fetch('/api/session', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null).catch(() => null);
      Object.assign(session, fresh || { companyId, projectId: wantProject });
    } catch (e) {
      RemoteStore.contextError = 'Could not open the Procore ' + (projectId ? 'project' : 'company') + ' this page was opened from: ' + e.message;
    }
  }
};

// Chooses the data source: the server (Procore) when these pages are served by it with Procore configured,
// otherwise this browser's localStorage (pages opened straight from disk, or no Procore credentials yet).
const DataSource = {
  async pick() {
    if (!/^https?:$/.test(location.protocol)) return LocalStore;
    let session;
    try { const r = await fetch('/api/session', { credentials: 'same-origin' }); if (!r.ok) return LocalStore; session = await r.json(); }
    catch (e) { return LocalStore; }
    if (!session.procore) return LocalStore;
    if (!session.signedIn) { location.href = '/?returnTo=' + encodeURIComponent(location.pathname + location.search); return new Promise(() => {}); }
    await ProcoreContext.apply(session);
    RemoteStore.sessionInfo = session;
    if (session.role === 'none') { DataSource.showNoAccess(session); return new Promise(() => {}); }
    return RemoteStore;
  },

  /** People whose permission is "No access" (set on the Admin page) see only this, with a way to sign out. */
  showNoAccess(session) {
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const who = session.user ? session.user.name || session.user.login : '';
    document.title = 'Annual Holdback Release – No access';
    document.body.innerHTML = `<main style="min-height:100vh;max-width:420px;margin:0 auto;padding:24px 16px;box-sizing:border-box;display:flex;
        flex-direction:column;justify-content:center;align-items:center;text-align:center">
      <h1 style="font-size:22px;margin:0 0 8px">No access</h1>
      <p style="margin:0 0 20px;color:var(--muted,#5f6b7a);font-size:14.5px">${esc(session.noAccessMessage || 'You don\'t have access to Annual Holdback Release. Ask an app admin for access.')}</p>
      ${who ? `<p style="margin:0 0 16px;font-size:13px;color:var(--muted,#5f6b7a)">Signed in as ${esc(who)}</p>` : ''}
      <button type="button" class="btn" id="no-access-signout">Sign out</button>
    </main>`;
    document.getElementById('no-access-signout').addEventListener('click', () => RemoteStore.signOut());
  }
};
