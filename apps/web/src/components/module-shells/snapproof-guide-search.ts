type GuideSearchFields = { name?: unknown; description?: unknown; defaultJobType?: unknown; sections?: unknown; isSystem?: unknown };
const text = (value: unknown) => typeof value === 'string' ? value : '';

export function matchesSnapProofGuide(guide: GuideSearchFields, query: string): boolean {
  const normalize = (value: string) => value.toLowerCase().replaceAll('_',' ').trim();
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const sections = Array.isArray(guide.sections) ? guide.sections.flatMap(step =>
    step && typeof step === 'object' ? [text(step.label), text(step.guidance)] : []) : [];
  const source = normalize([text(guide.name), text(guide.description), text(guide.defaultJobType), ...sections].join(' '));
  return terms.every(term => source.includes(term));
}

export const snapProofGuideFamilies={all:'All capture guides',it:'IT and technical service',trade:'Trades and property',operations:'Daily business operations',custom:'Organization guides'} as const;
export type SnapProofGuideFamily=keyof typeof snapProofGuideFamilies;
const technical=new Set(['service_diagnostics','network_closet_audit','it_endpoint_handoff','it_change_acceptance']);
const trade=new Set(['installation','property_turnover','warranty_repair','preventive_maintenance','final_inspection','damage_assessment','hvac_service','plumbing_leak','electrical_service','roof_exterior_condition','commercial_cleaning_verification','property_vendor_work_verification','permit_inspection_readiness']);
export function matchesSnapProofGuideFamily(guide:GuideSearchFields,family:SnapProofGuideFamily):boolean{
 if(family==='all')return true;
 if(guide.isSystem===false)return family==='custom';
 if(family==='custom')return false;
 const type=text(guide.defaultJobType);
 return family==='it'?technical.has(type):family==='trade'?trade.has(type):!technical.has(type)&&!trade.has(type);
}
