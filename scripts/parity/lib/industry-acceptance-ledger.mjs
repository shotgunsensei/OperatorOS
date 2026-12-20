// The approved December 10 IDs, not the number of implemented or released features.
const approved = Object.freeze([
  { prefix: 'FT', title: 'Food Truck Ops', summary: 'Food Truck Ops', count: 17 },
  { prefix: 'CS', title: 'Consignment Shop Management', summary: 'Consignment', count: 18 },
  { prefix: 'CH', title: 'Church Ops', summary: 'Church Ops', count: 18 },
  { prefix: 'PW', title: 'Permit & Warranty', summary: 'Permit & Warranty', count: 18 },
  { prefix: 'HOA', title: 'HOA & Small Property', summary: 'HOA & Small Property', count: 19 },
  { prefix: 'PET', title: 'Pet Service Business Manager', summary: 'Pet Service Business Manager', count: 18 },
]);
const states = Object.freeze([
  ['Verified draft', 'verifiedDraft'], ['Partial', 'partial'],
  ['Not evidenced', 'notEvidenced'], ['Provider/pilot gate', 'providerPilotGate'],
]);
const makeCounts = () => Object.fromEntries(states.map(([, key]) => [key, 0]));
const expectedIds = new Map(approved.flatMap(({ prefix, count }) =>
  Array.from({ length: count }, (_, index) => [prefix + '-' + String(index + 1).padStart(2, '0'), prefix])));
const expectedSections = new Map(approved.map(({ title, prefix }) => [title, prefix]));
const orderByModule = new Map(approved.map(({ prefix }) => [prefix, [...expectedIds].filter(([, module]) => module === prefix).map(([id]) => id)]));
const scopeLabels = new Set([...approved.map(({ summary }) => summary), '**Total**']);

export function auditIndustryAcceptanceLedger(markdown) {
  if (typeof markdown !== 'string') throw new TypeError('Expected an industry acceptance ledger source');
  const errors = [];
  const found = new Set();
  const headings = new Set();
  const summaryRows = new Map();
  const modules = new Map(approved.map(({ prefix }) => [prefix, { ...makeCounts(), total: 0 }]));
  const classifications = new Map();
  const evidenceById = new Map();
  const rowOrder = new Map(approved.map(({ prefix }) => [prefix, []]));
  let section;
  for (const line of markdown.split(/\r?\n/u)) {
    const heading = /^##\s+(.+)$/u.exec(line);
    if (heading) {
      section = expectedSections.get(heading[1]);
      if (section) {
        if (headings.has(section)) errors.push('Duplicate section: ' + heading[1]);
        headings.add(section);
      }
      continue;
    }
    if (!line.startsWith('|')) continue;
    const cells = line.slice(1, line.endsWith('|') ? -1 : undefined).split('|').map(cell => cell.trim());
    const [label] = cells;
    if (scopeLabels.has(label)) {
      if (summaryRows.has(label)) errors.push('Duplicate summary: ' + label);
      const numbers = cells.slice(1);
      if (cells.length !== 6 || !numbers.every(cell => /^(?:0|[1-9]\d{0,2})$/u.test(cell))) {
        errors.push('Malformed summary counts: ' + label);
      } else summaryRows.set(label, numbers.map(Number));
      continue;
    }
    if (!/^[A-Z]+-\d+$/u.test(label)) continue;
    const prefix = expectedIds.get(label);
    if (!prefix) {
      errors.push('Unapproved workflow ID: ' + label);
      continue;
    }
    if (found.has(label)) {
      errors.push('Duplicate workflow ID: ' + label);
      continue;
    }
    found.add(label);
    rowOrder.get(prefix).push(label);
    if (section !== prefix) errors.push(label + ' is outside its approved module section');
    const [, title, evidence] = cells;
    const state = /^\*\*([^*]+)\*\*\.\s+(\S.*)$/u.exec(evidence ?? '');
    const key = states.find(([name]) => name === state?.[1])?.[1];
    if (cells.length !== 3 || !title || !key) {
      errors.push(label + ' needs one approved status and a nonempty evidence statement');
      continue;
    }
    classifications.set(label,key);
    evidenceById.set(label,evidence);
    modules.get(prefix)[key]++;
    modules.get(prefix).total++;
  }

  for (const [id] of expectedIds) if (!found.has(id)) errors.push('Missing approved workflow: ' + id);
  const totals = { ...makeCounts(), total: 0 };
  function checkCounts(label, counts) {
    const written = summaryRows.get(label);
    const actual = [...states.map(([, key]) => counts[key]), counts.total];
    if (!written || actual.some((count, index) => count !== written[index])) {
      errors.push('Summary does not match the evidence rows: ' + label);
    }
  }
  for (const { prefix, title, summary } of approved) {
    if (!headings.has(prefix)) errors.push('Missing module section: ' + title);
    const orderedIds = rowOrder.get(prefix);
    const approvedOrder = orderByModule.get(prefix);
    if (orderedIds.length === approvedOrder.length && orderedIds.some((id, index) => id !== approvedOrder[index])) {
      errors.push('Approved workflow rows are out of order: ' + title);
    }
    const counts = modules.get(prefix);
    checkCounts(summary, counts);
    for (const key of Object.keys(totals)) totals[key] += counts[key];
  }
  checkCounts('**Total**', totals);
  const workflowIdsByStatus=Object.fromEntries(states.map(([,key])=>[
    key,[...expectedIds.keys()].filter(id=>classifications.get(id)===key),
  ]));
  return { approvedWorkflows: expectedIds.size, modules: Object.fromEntries(modules), totals, errors, workflowIdsByStatus, evidenceById: Object.fromEntries(evidenceById),
    releaseReadiness: 'not-evaluated-by-scope-audit' };
}

// Compare declarations on two exact reviewed revisions. Even a promotion to
// Verified draft is a claim in the ledger, never proof of a deployment.
export function compareIndustryAcceptanceLedgers(baselineMarkdown,candidateMarkdown) {
  const baseline=auditIndustryAcceptanceLedger(baselineMarkdown);
  const candidate=auditIndustryAcceptanceLedger(candidateMarkdown);
  const errors=[...baseline.errors.map(error=>'Baseline: '+error),...candidate.errors.map(error=>'Candidate: '+error)];
  if(errors.length)return {errors,statusChanges:[],evidenceChanges:[]};
  function statesById(report){
    return new Map(Object.entries(report.workflowIdsByStatus).flatMap(([state,ids])=>ids.map(id=>[id,state])));
  }
  const before=statesById(baseline),after=statesById(candidate);
  const statusChanges=[],evidenceChanges=[];
  for(const id of expectedIds.keys()){
    const from=before.get(id),to=after.get(id);
    if(from!==to)statusChanges.push({id,from,to});
    else if(baseline.evidenceById[id]!==candidate.evidenceById[id])evidenceChanges.push(id);
  }
  return {errors,statusChanges,evidenceChanges};
}
