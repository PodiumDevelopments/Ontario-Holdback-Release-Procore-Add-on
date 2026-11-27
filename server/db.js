// A small JSON-file database. Fine for one server and a handful of users; swap for a real database before scaling out.
//
// Shape:
//   sessions:  { [sid]: { userId?, oauthState?, returnTo?, createdAt, seenAt } }
//   users:     { [procoreUserId]: { id, name, login, tokens: sealed string, companyId?, projectId?, profile, settings,
//                                   projectAccess: { [companyId]: { ids: number[], checkedAt } },
//                                   role?: 'admin' | 'editor' | 'viewer' | 'none' (set for this person; wins over the company's access rules), roleHistory?, lastSeenAt? } }
//   companies: { [companyId]: { name, templateAccess?: { templates: { [Procore company permission template name]: permission }, others: permission,
//                                                    updatedAt, updatedBy },
//                               templateSync?: { templates: [name], users: { [procoreUserId]: template name },
//                                                syncedAt, syncedBy, error }   (read with an admin's token, see syncProcoreTemplates),
//                               (access / roleSync: project-role rules from earlier versions, no longer used)
//                               releases: { [contractId|YYYY-MM-DD]: { processedAt?, releasedAt?, by? } },
//                               packages: { [id]: { id, projectId, projectName, month, contractIds, items, createdAt, createdBy,
//                                                   updatedAt, downloadedAt?, downloadedBy?, events: [{ at, by, what }] } },
//                               projects: { [projectId]: { name, premises, overrides, contractOverrides, contracts, syncedAt } } } }
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export function openDb(dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'db.json');
  let data = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  data.sessions ||= {}; data.users ||= {}; data.companies ||= {};

  let timer = null;
  const flush = () => {
    timer = null;
    const tmp = file + '.tmp';
    writeFileSync(tmp, JSON.stringify(data));
    renameSync(tmp, file);
  };

  return {
    data,
    /** Persist soon (coalesces bursts of writes). */
    save() { if (!timer) timer = setTimeout(flush, 50); },
    flush() { if (timer) { clearTimeout(timer); flush(); } },
    company(id) {
      const c = (data.companies[id] ||= {});
      c.releases ||= {}; c.projects ||= {}; c.packages ||= {};
      return c;
    },
    project(companyId, projectId) {
      const p = (this.company(companyId).projects[projectId] ||= {});
      p.overrides ||= {}; p.contractOverrides ||= {};
      return p;
    }
  };
}
