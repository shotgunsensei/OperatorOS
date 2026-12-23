import type { IndustryRecord } from './useIndustryRecords';

type Row = IndustryRecord;
const val = (r: Row, k: string) => String(r.data[k] ?? '');
const field = (r: Row, k: string) => val(r,k) || 'Not recorded';
export function estimateDollarsToCents(value:string) {
  const match=/^(0|[1-9]\d{0,6})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if(!match) throw new Error('Use dollars and up to two decimal places, for example 125.50.');
  return String(Number(match[1])*100+Number((match[2]??'').padEnd(2,'0')));
}
export const estimateTotalCents=(data:Row['data'])=>['laborCents','materialCents','allowanceCents']
  .reduce((sum,key)=>sum+Number(data[key]),0);
const stage = (s: string) => s.replaceAll('_',' ');
const order = (a: Row,b: Row) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id);

export function receiptPerson(r: Row, side: 'previous'|'replacement') {
  const label = val(r,side) || 'unfilled';
  if (r.data.previous && r.data.previous === r.data.replacement && r.data.previousVolunteerId && r.data.replacementVolunteerId && r.data.previousVolunteerId !== r.data.replacementVolunteerId) {
    return label + ' · roster ' + val(r,side === 'previous' ? 'previousVolunteerId' : 'replacementVolunteerId').slice(-8);
  }
  return label;
}

export function termIncludes(term: Row, reported: string) {
  return reported >= val(term,'starts') && reported <= val(term,'expires');
}

export function churchReadiness(service: Row, records: Row[], instant: string, reviewIssues?:ReadonlyMap<string,readonly string[]>): string {
  const scoped = records.filter(r => r.tenantId === service.tenantId);
  const slots = scoped.filter(r => r.kind === 'coverage' && r.data.serviceId === service.id).sort(order);
  const confirmed = slots.filter(r => r.status === 'confirmed').length;
  return [
    'SERVICE HANDOFF | ' + service.title,
    field(service,'date') + ' at ' + field(service,'time') + ' (service local time) | ' + field(service,'location'),
    'Prepared: ' + instant + ' | Plan: ' + service.status,
    'Recorded role confirmations: ' + (slots.length ? confirmed + '/' + slots.length + ' confirmed' : 'No roles entered; coverage unknown'),
    'Current review: ' + (!reviewIssues||service.status!=='planned'?'Not evaluated in this copy':reviewIssues.size?reviewIssues.size+' assignment(s) need roster, availability or qualification review':'No issues identified in loaded records; not clearance'),
    'Service handoff: ' + field(service,'handoff'), '',
    ...slots.flatMap(slot => {
      const history = scoped.filter(r => r.kind === 'coverage_receipt' && r.data.serviceId === service.id && r.data.coverageId === slot.id)
        .sort((a,b) => Number(a.data.version) - Number(b.data.version));
      return [
        slot.title + ' | ' + stage(slot.status) + ' | ' + (val(slot,'assignment') || 'No assignee'),
        '  Handoff: ' + field(slot,'handoff'),
        ...(reviewIssues?.get(slot.id)??[]).map(reason=>'  Review required: '+reason),
        ...history.map(r => '  v' + r.data.version + ' | ' + r.updatedAt + ' | ' + r.data.fromStatus + ' (' + receiptPerson(r,'previous') + ') -> ' + r.data.toStatus + ' (' + receiptPerson(r,'replacement') + ')'), '',
      ];
    }),
    'SERVICE-DAY CUE SHEET (local time)',
    ...scoped.filter(r => r.kind === 'service_cue' && r.data.serviceId === service.id).sort((a,b) => val(a,'time').localeCompare(val(b,'time')) || order(a,b))
      .map(c => field(c,'time') + ' | ' + c.title + ' | ' + c.status + ' | ' + field(c,'owner') + ' | ' + field(c,'instruction')),
    'This is a dated copy of this service plan. Confirmations are recorded by the coordinator; no volunteer notification is sent.',
  ].join('\n');
}

export function churchAfterActionHandoff(service: Row, afterAction: Row, records: readonly Row[]): string | null {
  if (service.kind !== 'service' || service.status !== 'completed' || afterAction.kind !== 'service_after_action' ||
      afterAction.status !== 'recorded' || afterAction.tenantId !== service.tenantId || afterAction.data.serviceId !== service.id) return null;
  const source = records.filter(r => r.tenantId === service.tenantId && r.kind === 'service_blocker' && r.data.serviceId === service.id);
  const distinct = new Set<string>();
  const metadata = [...source].sort((a,b) => val(a,'due').localeCompare(val(b,'due')) || a.id.localeCompare(b.id)).map(row => {
    const due = val(row,'due'), parsed = new Date(due + 'T00:00:00.000Z');
    if (!/^[a-z0-9-]{1,80}$/i.test(row.id) || distinct.has(row.id) || !Number.isSafeInteger(row.version) || row.version < 1 ||
        !['open','exception','resolved'].includes(row.status) || !/^\d{4}-\d{2}-\d{2}$/.test(due) ||
        !Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0,10) !== due) return null;
    distinct.add(row.id);
    const label = row.status === 'exception' ? 'Manager exception (not resolved)' :
      row.status === 'resolved' ? 'Resolved' : 'Open (review needed; not clearance)';
    return 'Blocker ' + row.id + ' v' + row.version + ' | Due: ' + due + ' | ' + label;
  });
  return ['INTERNAL CHURCH WORKSPACE • AFTER-ACTION RECORD',afterAction.title,'Record: '+afterAction.id+' v'+afterAction.version,
    'Service reference: '+service.id+' v'+service.version,'',val(afterAction,'summary'),'','Follow-up: '+val(afterAction,'followUp'),'',
    'READINESS REFERENCES (from loaded service records; not clearance)',
    ...(metadata.some(line=>line===null)?['Exact readiness references unavailable; review this service in the workspace.']:
        metadata.length?metadata:['No blocker references in this copy; this does not establish readiness.']),
  ].join('\n');
}

const byAttempt = (a: Row,b: Row) => val(a,'occurred').localeCompare(val(b,'occurred')) ||
  a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id);

/** An older failed attempt cannot reopen a correction after a later pass. */
export function outstandingInspectionCorrections(attempts: readonly Row[]) {
  const last = new Map<string,Row>();
  for (const attempt of [...attempts].sort(byAttempt)) {
    const inspection=val(attempt,'inspectionId');
    if (attempt.kind==='inspection_attempt' && inspection) last.set(attempt.tenantId+':'+inspection,attempt);
  }
  return [...last.values()].filter(attempt=>val(attempt,'outcome')==='corrections_required')
    .sort((a,b)=>val(a,'correctionDue').localeCompare(val(b,'correctionDue')) || order(a,b));
}

export function projectSource(project: Row, records: Row[]) {
  const same = records.filter(r => r.tenantId === project.tenantId);
  const children = (kind: string, key: string, ids: Set<string>) => same.filter(r => r.kind === kind && ids.has(val(r,key))).sort(order);
  const idsOf = (rows: Row[]) => new Set(rows.map(r => r.id));
  const projectId = new Set([project.id]);
  const permits = children('permit','projectId',projectId);
  const inspections = children('inspection','permitId',idsOf(permits));
  const evidence = children('inspection_evidence','inspectionId',idsOf(inspections)).sort((a,b) => val(a,'observed').localeCompare(val(b,'observed')) || order(a,b));
  const attempts = children('inspection_attempt','inspectionId',idsOf(inspections)).sort(byAttempt);
  const claims = children('warranty','projectId',projectId);
  const visits = children('warranty_visit','claimId',idsOf(claims));
  return { permits, inspections, evidence, attempts, visits, milestones: children('crew_milestone','projectId',projectId).sort((a,b)=>val(a,'due').localeCompare(val(b,'due')) || order(a,b)), estimates: children('job_estimate','projectId',projectId), turnover: children('closeout','projectId',projectId), claims, terms: children('warranty_term','projectId',projectId) };
}

export function turnoverPacket(project: Row, records: Row[], instant: string): string {
  const src = projectSource(project, records);
  const sections = [
    'FIELD RECORD | TURNOVER PACKET', project.title + ' | ' + field(project,'site'),
    'Project: ' + project.id + ' | Lead: ' + field(project,'owner') + ' | Target: ' + field(project,'targetDate'),
    'Prepared: ' + instant + ' | Project status: ' + project.status, '', 'PERMITS / INSPECTIONS',
    ...(src.permits.length ? src.permits.flatMap(p => [
      p.title + ' | ' + stage(p.status) + ' | ' + field(p,'authority') + ' | Permit #: ' + field(p,'number'),
      ...(val(p,'note') ? ['  Permit note: ' + val(p,'note')] : []),
      ...src.inspections.filter(i => i.data.permitId === p.id).flatMap(i => [
        '  ' + field(i,'date') + ' | ' + i.title + ' | ' + stage(i.status) + ' | Inspector: ' + field(i,'inspector'),
        '    Latest inspection result: ' + field(i,'result'),
        ...src.attempts.filter(a => a.data.inspectionId === i.id).map(a =>
          '    Attempt: ' + field(a,'occurred') + ' | ' + a.title + ' | ' + stage(val(a,'outcome')) + ' | Inspector: ' + field(a,'inspector') + ' | Findings: ' + field(a,'findings') +
          (val(a,'correctionDue') ? ' | Corrections due: ' + val(a,'correctionDue') : '') + (val(a,'reference') ? ' | Authority reference: ' + val(a,'reference') : '')),
        ...src.evidence.filter(e => e.data.inspectionId === i.id).map(e =>
          '    ' + field(e,'observed') + ' | ' + stage(val(e,'category')) + ' | ' + e.title + ': ' + field(e,'observation') + (val(e,'reference') ? ' | Reference: ' + val(e,'reference') : '')),
      ]), '',
    ]) : ['No permits recorded.']),
    '', 'CREW MILESTONES',
    ...(src.milestones.length ? src.milestones.map(m=>m.title+' | '+stage(m.status)+' | Crew: '+field(m,'crew')+
       ' | Area: '+field(m,'workArea')+' | Planned: '+field(m,'start')+' through '+field(m,'due')+
       (val(m,'blocker')?' | Last hold: '+field(m,'blocker'):'')+
       (m.status==='complete'?' | Finished: '+field(m,'completed')+' | Work: '+field(m,'completionNote')+' | Proof: '+field(m,'proofRef'):''))
      : ['No crew milestones entered.']),
    '', 'OWNER HANDOFF',
    ...(src.turnover.length ? src.turnover.map(r => r.title + ' | ' + stage(r.status) + ' | Due: ' + field(r,'due') + ' | Sign-off: ' + field(r,'signedBy') + ' | Note: ' + field(r,'note')) : ['No turnover items recorded.']),
    '', 'WARRANTY TERMS ON FILE',
    ...(src.terms.length ? src.terms.map(t => t.title + ' | ' + field(t,'starts') + ' through ' + field(t,'expires') + ' | ' + field(t,'provider') + ' | ' + field(t,'reference') + ' | ' + field(t,'terms')) : ['No warranty terms recorded.']),
    '', 'WARRANTY CALLBACKS',
    ...(src.claims.length ? src.claims.flatMap(r => [
      r.title + ' | ' + stage(r.status) + ' | Reported: ' + field(r,'reported') + ' | Follow up: ' + field(r,'due') + ' | Contact: ' + field(r,'contact') + ' | Issue: ' + field(r,'note') + ' | Resolution: ' + field(r,'resolution'),
      ...src.visits.filter(v=>v.data.claimId===r.id).map(v=>
        '  Repair visit: ' + v.title + ' | ' + stage(v.status) + ' | Assigned: ' + field(v,'assignee') +
        ' | Appointment: ' + field(v,'appointment') + ' | Arrival: ' + field(v,'arrival') + ' | Completion: ' + field(v,'completed') +
        ' | Work: ' + field(v,'summary') + ' | Evidence: ' + field(v,'evidence')),
    ]) : ['No warranty callbacks recorded.']),
    '', 'This is a dated copy of the current register, not an inspection certificate. Document and photo references identify originals; files are not embedded.',
  ];
  return sections.join('\n');
}

export function downloadFieldReport(prefix: string, id: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], {type: 'text/plain;charset=utf-8'}));
  const a = document.createElement('a'); a.href = url; a.download = prefix + '-' + id + '-' + new Date().toISOString().slice(0,10) + '.txt';
  document.body.appendChild(a); a.click(); a.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
