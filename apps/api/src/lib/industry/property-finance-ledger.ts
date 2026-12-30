import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod';
import {propertyModuleSlug,isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {propertyAssessmentReviewService} from './property-assessment-review.js';
import {propertyHistoricalVendorRefService} from './property-vendor-historical-ref.js';
import {applyFinanceEvent,financeCarryForward,financeCommand,financeDate,financeDigest,financeReport,replayFinance,
 type FinanceCommand,type FinanceEvent,type FinanceSource,type FinanceRole,type Scope} from './property-finance-core.js';
type Link={role:FinanceRole;actor_ref:string;policy_ref:string;policy_digest:string;chart_digest:string;chart_version:number};
type EventRow={seq:number;event_id:string;actor_ref:string;role:FinanceRole;command:unknown;source:FinanceSource;request_digest:string;prior_digest:string|null;event_digest:string};
const forbidden=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const eventHash=(scope:Scope,r:Omit<EventRow,'event_digest'>)=>financeDigest([scope,r.seq,r.event_id,r.actor_ref,r.role,r.command,r.source,r.request_digest,r.prior_digest]);
const today=()=>new Date().toISOString().slice(0,10);
const previousMonth=(period:string)=>{const d=new Date(period+'-01T00:00:00Z');d.setUTCMonth(d.getUTCMonth()-1);return d.toISOString().slice(0,7);};
type Open=Extract<FinanceCommand,{type:'open'}>;
export function propertyFinanceChartDigest(c:Open['chart']){
 const {openingLots:_lots,openingBills:_bills,openingSourceDigest:_source,...policy}=c;
 return financeDigest({...policy,accounts:c.accounts.map(({openingCents:_opening,...a})=>a).sort((a,b)=>a.id.localeCompare(b.id))});
}
const budgetItem=z.object({id:z.string(),fund:z.enum(['operating','reserve']),direction:z.enum(['planned_inflow','planned_use']),category:z.string(),cents:z.number().int().positive(),assumption:z.string().nullable()}).strict();
const assessmentPins=z.array(z.object({unitId:z.string().uuid(),ownerAccountId:z.string().uuid(),ownershipReceiptId:z.string().uuid()}).strict()).min(1).max(100);
export function propertyFinanceLedger(pool:Pick<Pool,'connect'>){
 const assessments=propertyAssessmentReviewService(pool),vendors=propertyHistoricalVendorRefService(pool);
 async function admitted(db:PoolClient,actor:PropertyActor,fund:Scope['fund']):Promise<Link>{
  if(!actor.manager||await isPropertyPortalOnly(db,actor.tenantId,actor.userId))throw forbidden();
  const r=await db.query<Link&{member_role:string}>(`SELECT g.role,g.actor_ref::text,s.policy_ref,s.policy_digest,s.chart_digest,s.chart_version,m.role AS member_role
   FROM hoa_finance_ledger.grants g JOIN hoa_finance_ledger.approved_scope s USING(tenant_id,fund)
   JOIN tenant_users m ON m.tenant_id=g.tenant_id AND m.user_id=g.user_id AND m.id::text=g.membership_id::text
   JOIN users u ON u.id=g.user_id AND u.status='active' AND u.deleted_at IS NULL
   WHERE g.tenant_id=$1 AND g.user_id=$2 AND g.fund=$3 AND g.active AND s.enabled
   FOR SHARE OF g,s,m,u`,[actor.tenantId,actor.userId,fund]);
  const a=r.rows[0];if(r.rows.length!==1||!a||a.member_role==='viewer')throw forbidden();
  if(!['owner','admin'].includes(a.member_role)){
   const moduleGrant=await db.query(`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
    WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN('manager','module_admin')
      AND m.slug=$3 AND m.archived_at IS NULL FOR SHARE OF a`,[actor.tenantId,actor.userId,propertyModuleSlug]);
   if(!moduleGrant.rows.length)throw forbidden();
  }
  return a;
 }
 async function tx<T>(actor:PropertyActor,fund:Scope['fund'],work:(db:PoolClient,grant:Link)=>Promise<T>){
  const db=await pool.connect();
  try{await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['hoa-finance-ledger:'+actor.tenantId]);const grant=await admitted(db,actor,fund);
   const result=await work(db,grant);await db.query('COMMIT');return result;
  }catch(error){await db.query('ROLLBACK');if((error as {code?:string})?.code==='23505')throw conflict();throw error;}finally{db.release();}
 }
 async function load(db:PoolClient,scope:Scope){
  const rows=(await db.query<EventRow>(`SELECT seq,event_id::text,actor_ref::text,role,command,source,request_digest,prior_digest,event_digest
   FROM hoa_finance_ledger.events WHERE tenant_id=$1 AND fund=$2 AND period=$3 ORDER BY seq LIMIT 5001`,
   [scope.tenantId,scope.fund,scope.period])).rows;
  let prior:string|null=null;const events:FinanceEvent[]=[];
  if(rows.length>5000)throw conflict();
  for(let i=0;i<rows.length;i++){
   const row=rows[i],parsed=financeCommand.safeParse(row.command);
   if(!parsed.success||row.seq!==i+1||row.prior_digest!==prior||eventHash(scope,row)!==row.event_digest)throw conflict();
   events.push({id:row.event_id,actor:row.actor_ref,role:row.role,command:parsed.data,source:row.source});prior=row.event_digest;
  }
  const state=replayFinance(scope,events);if(rows.length&&!state)throw conflict();
  return {rows,events,state,head:prior};
 }
 const approvedChart=(grant:Link,chart:Open['chart'])=>grant.policy_ref===chart.policyRef&&grant.policy_digest===chart.policyDigest&&
  grant.chart_version===chart.chartVersion&&grant.chart_digest===propertyFinanceChartDigest(chart);
 async function verifyOpening(db:PoolClient,scope:Scope,grant:Link,cmd:Open){
  if(!approvedChart(grant,cmd.chart)||scope.period>today().slice(0,7))throw conflict();
  const periods=(await db.query<{period:string}>(`SELECT DISTINCT period FROM hoa_finance_ledger.events
   WHERE tenant_id=$1 AND fund=$2 AND period<>$3 ORDER BY period DESC`,[scope.tenantId,scope.fund,scope.period])).rows;
  if(periods.length){
   const prior=periods[0].period;if(prior!==previousMonth(scope.period))throw conflict();
   const last=await load(db,{...scope,period:prior}),carry=financeCarryForward({...scope,period:prior},last.state);
   if(!carry||financeDigest(carry.chart)!==financeDigest(cmd.chart))throw conflict();
  }else{
   // Opening lots must reference exact dated ownership receipts. Amounts are
   // supplied under the separately granted policy and independently reviewed.
   for(const l of [...cmd.chart.openingLots].sort((a,b)=>a.unitId.localeCompare(b.unitId)||a.id.localeCompare(b.id))){
    if(l.dueOn>scope.period+'-01')throw conflict();
    const evidence=await db.query(`SELECT e.transfer_id FROM hoa_unit_ownership_events e
      JOIN module_workflow_items u ON u.tenant_id=e.tenant_id AND u.id=e.unit_key AND u.module_slug=$4
      AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
      WHERE e.tenant_id=$1 AND e.unit_key=$2 AND e.transfer_id=$3 AND e.effective_on<=$5::date FOR SHARE OF e,u`,
      [scope.tenantId,l.unitId,l.ownerReceiptId,propertyModuleSlug,scope.period+'-01']);
    if(evidence.rows.length!==1)throw conflict();
   }
  }
 }
 async function resolve(db:PoolClient,actor:PropertyActor,scope:Scope,command:FinanceCommand):Promise<FinanceSource>{
  if(command.type==='assessment')return assessments.ledgerSource(db,actor,command.reviewId,command.reviewDigest);
  if(command.type==='vendor-bill')return vendors.ledgerSource(db,actor,command.evidenceId,command.allocationDigest,scope.fund);
  return null;
 }
 function checkScope(scope:Scope,actor:PropertyActor,asOf:string){
  if(scope.tenantId!==actor.tenantId||!financeDate.safeParse(asOf).success||asOf>today())throw missing();
 }
 return{
  access(actor:PropertyActor){return Promise.all((['operating','reserve'] as const).map(fund=>tx(actor,fund,async(_db,g)=>({fund,role:g.role,policyRef:g.policy_ref,policyDigest:g.policy_digest,chartVersion:g.chart_version,chartDigest:g.chart_digest})).catch(error=>{
   if(error instanceof PropertyCaseError&&error.code==='HOA_MANAGER_REQUIRED')return null;throw error;
  }))).then(grants=>({enabled:grants.some(Boolean),grants:grants.filter(Boolean)}));},
  read(actor:PropertyActor,scope:Scope,asOf:string){checkScope(scope,actor,asOf);return tx(actor,scope.fund,async(db,grant)=>{
   const current=await load(db,scope);
   if(current.state&&!approvedChart(grant,current.state.chart))throw forbidden();
   const periods=(await db.query<{period:string}>(`SELECT DISTINCT period FROM hoa_finance_ledger.events WHERE tenant_id=$1 AND fund=$2 ORDER BY period DESC LIMIT 120`,[scope.tenantId,scope.fund])).rows.map(r=>r.period);
   const carry=!current.state&&periods[0]===previousMonth(scope.period)?financeCarryForward({...scope,period:periods[0]},(await load(db,{...scope,period:periods[0]})).state):null;
   return {head:current.head,sequence:current.rows.length,role:grant.role,report:financeReport(scope,current.state,asOf),periods,carryForward:carry?.chart??null};
  });},
  readRequest(actor:PropertyActor,scope:Scope,requestId:string){
   if(scope.tenantId!==actor.tenantId)throw missing();
   return tx(actor,scope.fund,async(db,grant)=>{
    const current=await load(db,scope);
    if(current.state&&!approvedChart(grant,current.state.chart))throw forbidden();
    const r=current.rows.find(row=>row.event_id===requestId&&row.actor_ref===grant.actor_ref);
    if(!r)throw missing();return {requestId,eventDigest:r.event_digest,requestDigest:r.request_digest,head:current.head};
   });
  },
  options(actor:PropertyActor,scope:Scope){if(scope.tenantId!==actor.tenantId)throw missing();return tx(actor,scope.fund,async(db)=>{
   const records=(await db.query<{review_id:string;effective_on:string;label:string;cents_per_unit:number;inputs:unknown}>(`SELECT review_id::text,effective_on::text,label,cents_per_unit,inputs
    FROM hoa_assessment_reviews WHERE tenant_id=$1 AND state='approved' AND effective_on>=$2::date AND effective_on<($2::date+interval '1 month') ORDER BY effective_on,review_id LIMIT 100`,[scope.tenantId,scope.period+'-01'])).rows;
   const choices=records.flatMap(row=>{const pins=assessmentPins.safeParse(row.inputs);if(!pins.success)return [];
    return [{reviewId:row.review_id,reviewDigest:requireDigest(row,pins.data),label:row.label,effectiveOn:row.effective_on,centsPerUnit:row.cents_per_unit,unitCount:pins.data.length}];
   });
   const vendorChoices=await vendors.ledgerChoices(db,actor,scope.fund);
   return {assessments:choices,vendorAllocations:vendorChoices};
  });},
  execute(actor:PropertyActor,scope:Scope,requestId:string,expectedHead:string|null,input:unknown,asOf:string){
   checkScope(scope,actor,asOf);const cmd=financeCommand.safeParse(input);if(!cmd.success)throw conflict();
   const command=cmd.data,requestDigest=financeDigest([scope,requestId,expectedHead,command]);
   return tx(actor,scope.fund,async(db,grant)=>{
    // Serialize both funds and cross-period posting-source claims under one tenant.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('hoa-finance-ledger:'||$1,0))",[scope.tenantId]);
    const current=await load(db,scope);
    if(current.state&&!approvedChart(grant,current.state.chart))throw forbidden();
    const retry=current.rows.find(r=>r.event_id===requestId);
    if(retry){
     if(retry.actor_ref!==grant.actor_ref||retry.request_digest!==requestDigest)throw conflict();
     return {requestId,eventDigest:retry.event_digest,created:false,head:current.head,report:financeReport(scope,current.state,asOf)};
    }
    if(current.head!==expectedHead||current.rows.length>=5000)throw conflict();
    if('recordedOn' in command&&command.recordedOn>today()||command.type==='bank-import'&&command.rows.some(r=>r.date>today())||
      command.type==='replace-bank-import'&&command.statement.rows.some(r=>r.date>today())||
      (command.type==='prepare-close'||command.type==='review-close')&&scope.period>=today().slice(0,7))throw conflict();
    if(command.type==='open')await verifyOpening(db,scope,grant,command);
    if(command.type==='review-open'){
     const original=current.events[0];if(!original||original.command.type!=='open')throw conflict();
     await verifyOpening(db,scope,grant,original.command);
    }
    const source=await resolve(db,actor,scope,command);if(source&&'effectiveOn'in source&&source.effectiveOn>today())throw conflict();
    if(command.type==='review-entry'){
     const original=current.events.find(e=>e.id===command.entryId);if(!original)throw conflict();
     const fresh=await resolve(db,actor,scope,original.command);if(financeDigest(fresh)!==financeDigest(original.source))throw conflict();
    }
    const event:FinanceEvent={id:requestId,actor:grant.actor_ref,role:grant.role,command,source};
    const next=applyFinanceEvent(scope,current.state,event);if(!next)throw conflict();
    const row={seq:current.rows.length+1,event_id:requestId,actor_ref:grant.actor_ref,role:grant.role,command,source,request_digest:requestDigest,prior_digest:current.head};
    const eventDigest=eventHash(scope,row);
    await db.query(`INSERT INTO hoa_finance_ledger.events(tenant_id,fund,period,seq,event_id,actor_ref,role,command,source,request_digest,prior_digest,event_digest)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12)`,
     [scope.tenantId,scope.fund,scope.period,row.seq,requestId,row.actor_ref,row.role,JSON.stringify(command),source?JSON.stringify(source):null,requestDigest,current.head,eventDigest]);
    if(command.type==='review-entry'){
     const entry=next.entries.find(e=>e.id===command.entryId);if(!entry||!entry.reviewedBy)throw conflict();
     await db.query(`INSERT INTO hoa_finance_ledger.posted_sources(tenant_id,source_key,fund,period,event_id) VALUES($1,$2,$3,$4,$5)`,
       [scope.tenantId,entry.sourceKey,scope.fund,scope.period,requestId]);
    }
    return {requestId,eventDigest,created:true,head:eventDigest,report:financeReport(scope,next,asOf)};
   });
  },
  budgetComparison(actor:PropertyActor,scope:Scope,planId:string,revision:number,asOf:string){
   checkScope(scope,actor,asOf);return tx(actor,scope.fund,async(db,grant)=>{
    const current=await load(db,scope);if(!current.state?.openingReviewer||!approvedChart(grant,current.state.chart))throw conflict();
    const row=(await db.query<{starts_on:string;ends_on:string;title:string;approval_hash:string;items:unknown}>(`SELECT p.starts_on::text,p.ends_on::text,p.title,r.approval_hash,r.items
     FROM hoa_governance_budget_plans p JOIN hoa_governance_budget_revisions r USING(tenant_id,plan_id)
     WHERE p.tenant_id=$1 AND p.plan_id=$2 AND r.revision=$3 AND r.approved_at IS NOT NULL
       AND r.approved_by IS NOT NULL AND r.author_id IS NOT NULL AND r.approved_by<>r.author_id FOR SHARE OF p,r`,[scope.tenantId,planId,revision])).rows[0];
    if(!row)throw missing();const parsed=z.array(budgetItem).min(1).max(40).safeParse(row.items);if(!parsed.success)throw conflict();
    const report=financeReport(scope,current.state,asOf);if(!('accounts'in report)||!report.accounts)throw conflict();
    const end=new Date(scope.period+'-01T00:00:00Z');end.setUTCMonth(end.getUTCMonth()+1);end.setUTCDate(0);
    const exactPeriod=row.starts_on===scope.period+'-01'&&row.ends_on===end.toISOString().slice(0,10);
    const sameFund=parsed.data.filter(i=>i.fund===scope.fund),groups=new Map<string,number>();let unmatched=0;
    for(const i of sameFund){
     const account=report.accounts.find(a=>a.id===i.category&&a.kind===(i.direction==='planned_inflow'?'income':'expense'));
     if(!account){unmatched++;continue;}groups.set(account.id,(groups.get(account.id)??0)+i.cents);
    }
    const rows=report.accounts.filter(a=>a.kind==='income'||a.kind==='expense').map(a=>{
     const actualCents=a.kind==='income'?-a.balanceCents:a.balanceCents,plannedCents=groups.get(a.id)??null;
     return {accountId:a.id,kind:a.kind,actualCents,plannedCents,varianceCents:!exactPeriod||plannedCents===null?null:actualCents-plannedCents};
    });
    return {planId,revision,title:row.title,approvalHash:row.approval_hash,period:scope.period,fund:scope.fund,
     exactPeriod,unmatchedCategories:unmatched,rows,ledgerHead:current.head,noProration:true,internalOnly:true};
   });
  },
 };
}
function requireDigest(row:{review_id:string;effective_on:string;label:string;cents_per_unit:number},pins:z.infer<typeof assessmentPins>){
 return createHash('sha256').update(JSON.stringify([row.review_id,row.effective_on,row.label,row.cents_per_unit,pins.map(p=>[p.unitId,p.ownerAccountId,p.ownershipReceiptId])])).digest('hex');
}
