// Form 6 field schema – the single place that knows how each piece of information maps to
//  - the ConstructConnect DCN web form (Gravity Form 30 input ids), and
//  - the official Word template CA-6-E (2025/11) legacy fill-in fields (0-based, document order).
// Everything else in the app works with the semantic `key`s.
const Form6Fields = (() => {
  const FIELDS = [
    // key                  label                                                     web id         word  wordCheck
    { key: 'owner',          label: 'Name of owner',                                    webId: 'input_30_31', word: 3 },
    { key: 'contractor',     label: 'Name of contractor',                               webId: 'input_30_65', word: 4 },
    { key: 'contractDate',   label: 'Date of the contract',                             webId: 'input_30_66', word: 5 },
    { key: 'premises',       label: 'Description of the premises',                      webId: 'input_30_3',  word: 6 },
    { key: 'lienPremises',   label: 'A. Identification of premises for preservation of liens', webId: 'input_30_67', word: 8,  wordCheck: 7 },
    { key: 'lienOffice',     label: 'B. Office to which claim for lien must be given',  webId: 'input_30_68', word: 10, wordCheck: 9 },
    { key: 'holdbackAmount', label: 'Amount of holdback',                               webId: 'input_30_11', word: 11 },
    { key: 'paymentDate',    label: 'Intended payment date',                            webId: 'input_30_69', word: 12 },
    { key: 'additionalInfo', label: 'Additional information about the holdback',        webId: 'input_30_70', word: 13 },
    { key: 'noticeDate',     label: 'Date',                                             webId: 'input_30_13', word: 14 },
    { key: 'poNumber',       label: 'Job/PO number',                                    webId: 'input_30_23' },
    { key: 'firstName',      label: 'First name',                                       webId: 'input_30_52' },
    { key: 'lastName',       label: 'Last name',                                        webId: 'input_30_53' },
    { key: 'email',          label: 'Email',                                            webId: 'input_30_54' },
    { key: 'company',        label: 'Company name',                                     webId: 'input_30_57' },
    { key: 'companyType',    label: 'Company type',                                     webId: 'input_30_58' },
    { key: 'specialInstructions', label: 'Special instructions',                        webId: 'input_30_49' }
  ];
  const byKey = Object.fromEntries(FIELDS.map(f => [f.key, f]));
  const byWebId = Object.fromEntries(FIELDS.map(f => [f.webId, f]));

  /** Semantic values -> { input_30_xx: value } for the ConstructConnect form / bookmark. */
  function toWeb(values) {
    const out = {};
    Object.entries(values || {}).forEach(([k, v]) => { if (byKey[k] && v != null && String(v).trim() !== '') out[byKey[k].webId] = String(v); });
    return out;
  }
  /** { input_30_xx: value } -> semantic values. */
  function fromWeb(data) {
    const out = {};
    Object.entries(data || {}).forEach(([id, v]) => { if (byWebId[id]) out[byWebId[id].key] = v; });
    return out;
  }

  const COMPANY_TYPES = ['Manufacturer', 'Subcontractor', 'General Contractor', 'Supplier/Distributor', 'Project Owner', 'Architect', 'Engineer', 'Other'];

  return { FIELDS, byKey, toWeb, fromWeb, COMPANY_TYPES };
})();
