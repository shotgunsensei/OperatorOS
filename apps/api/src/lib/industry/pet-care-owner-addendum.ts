const labels={
  water:{label:'Water',choices:{offered:'Offered',not_needed:'Not needed',needs_followup:'Needs follow-up'}},
  activity:{label:'Planned activity',choices:{completed:'Completed',adapted:'Adapted',not_applicable:'Not applicable'}},
  condition:{label:'End-of-visit condition',choices:{settled:'Settled',needs_followup:'Needs follow-up',not_observed:'Not observed'}},
};
export function petOwnerCareAddendum(date:unknown,field:unknown,original:unknown,corrected:unknown){
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||typeof field!=='string'||!Object.hasOwn(labels,field)||
    typeof original!=='string'||typeof corrected!=='string'||original===corrected)return null;
  const civil=new Date(date+'T00:00:00Z');
  if(!Number.isFinite(civil.getTime())||civil.toISOString().slice(0,10)!==date)return null;
  const {label,choices}=labels[field as keyof typeof labels];
  const values:Record<string,string>=choices;
  if(!Object.hasOwn(values,original)||!Object.hasOwn(values,corrected))return null;
  return ['Visit checklist correction','Visit date: '+date,label+': '+values[original]+' → '+values[corrected],
    'This addendum corrects one checklist observation. Keep the original visit report with it.',''].join('\n');
}
