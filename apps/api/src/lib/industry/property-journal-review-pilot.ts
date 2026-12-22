import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {calculatePropertyPeriodMovement} from './property-journal-period.js';

// Unregistered synthetic pilot. The actor must be derived from a signed
// session by a future adapter. Reviews here never create a ledger posting.
type Actor={tenantId:string;actorId:string};
type Line={accountId:string;side:'debit'|'credit';cents:number};
type Scope={packetId:string;revision:number};
type Prepare=Scope&{fundId:string;periodId:string;chartVersion:number;requestId:string;lines:unknown};
type Review=Scope&{proposalId:string;requestId:string};
type Evidence={fund_id:string;period_id:string;chart_version:number;chart:{id:string;normalSide:'debit'|'credit'}[];current:boolean};
type Proposal={proposal_id:string;prepared_by:string;packet_id:string;revision:number;balanced_cents:number;lines:Line[]};
type ReviewRow={request_id:string;recorded_at:Date};
const ns='property_journal_pilot';
const uuid=(value:unknown)=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const id=(value:unknown)=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(value);
const valid=(actor:Actor,input:Scope)=>id(actor.tenantId)&&id(actor.actorId)&&uuid(input.packetId)&&
  Number.isSafeInteger(input.revision)&&input.revision>0&&input.revision<=2_147_483_647;

function normalized(value:unknown):Line[] | null{
  if(!Array.isArray(value)||value.length<2||value.length>8)return null;
  const all:Line[]=[];
  for(const row of value){
    if(!row||typeof row!=='object'||Object.keys(row).length!==3||!id(row.accountId)||
      (row.side!=='debit'&&row.side!=='credit')||!Number.isSafeInteger(row.cents)||row.cents<=0||row.cents>999_999_999)return null;
    all.push({accountId:row.accountId,side:row.side,cents:row.cents});
  }
  if(all.filter(line=>line.side==='debit').length>4||all.filter(line=>line.side==='credit').length>4)return null;
  return all.sort((a,b)=>a.accountId<b.accountId?-1:a.accountId>b.accountId?1:0);
}
async function transaction<T>(pool:Pool,task:(db:PoolClient)=>Promise<T>){
  const db=await pool.connect();
  try{await db.query('BEGIN');const result=await task(db);await db.query('COMMIT');return result;}
  catch(error){await db.query('ROLLBACK').catch(()=>undefined);throw error;}
  finally{db.release();}
}
async function hasRole(db:PoolClient,actor:Actor,role:'preparer'|'reviewer'){
  return !!(await db.query(`SELECT 1 FROM ${ns}.members WHERE tenant_id=$1 AND user_id=$2 AND role=$3 AND active FOR SHARE`,
    [actor.tenantId,actor.actorId,role])).rows.length;
}
function receipt(row:Proposal&Evidence&ReviewRow){
  return {proposalId:row.proposal_id,packetId:row.packet_id,revision:row.revision,requestId:row.request_id,
    recordedAt:row.recorded_at.toISOString(),fundId:row.fund_id,periodId:row.period_id,chartVersion:row.chart_version,
    balancedCents:row.balanced_cents,lines:row.lines,
    state:row.current?'reviewed-not-posted' as const:'historical-not-posted' as const};
}

export async function savePropertyJournalProposal(pool:Pool,actor:Actor,input:Prepare){
  if(!valid(actor,input)||!uuid(input.requestId))return null;
  const lines=normalized(input.lines);
  if(!lines)return null;
  return transaction(pool,async db=>{
    if(!await hasRole(db,actor,'preparer'))return null;
    const key=[actor.tenantId,input.packetId,input.revision];
    const evidence=(await db.query<Evidence>(`SELECT fund_id,period_id,chart_version,chart,current FROM ${ns}.evidence
      WHERE tenant_id=$1 AND packet_id=$2 AND revision=$3 AND current FOR SHARE`,key)).rows[0];
    if(!evidence||evidence.fund_id!==input.fundId||evidence.period_id!==input.periodId||evidence.chart_version!==input.chartVersion)return null;
    const scope={tenantId:actor.tenantId,fundId:evidence.fund_id,periodId:evidence.period_id,chartVersion:evidence.chart_version};
    const proposalId=randomUUID();
    const totals=calculatePropertyPeriodMovement(scope,evidence.chart,[{...scope,entryId:proposalId,lines}],1);
    if(totals.state!=='movement-totals')return null;
    const evidenceKey=[...key,actor.actorId,input.requestId,JSON.stringify(lines)];
    const inserted=(await db.query<Proposal>(`INSERT INTO ${ns}.proposals
      (tenant_id,packet_id,revision,prepared_by,request_id,lines,proposal_id,balanced_cents)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) ON CONFLICT DO NOTHING RETURNING *`,
      [...evidenceKey,proposalId,totals.debits])).rows[0];
    const saved=inserted??(await db.query<Proposal>(`SELECT * FROM ${ns}.proposals WHERE tenant_id=$1 AND packet_id=$2 AND revision=$3
      AND prepared_by=$4 AND request_id=$5 AND lines=$6::jsonb`,evidenceKey)).rows[0];
    return saved?{proposalId:saved.proposal_id,packetId:saved.packet_id,revision:saved.revision,balancedCents:saved.balanced_cents}:null;
  });
}

export async function recordPropertyJournalReview(pool:Pool,actor:Actor,input:Review){
  if(!valid(actor,input)||!uuid(input.proposalId)||!uuid(input.requestId))return null;
  return transaction(pool,async db=>{
    if(!await hasRole(db,actor,'reviewer'))return null;
    const key=[actor.tenantId,input.packetId,input.revision,input.proposalId];
    const proposal=(await db.query<Proposal&Evidence>(`SELECT p.*, e.fund_id,e.period_id,e.chart_version,e.current
      FROM ${ns}.evidence e JOIN ${ns}.proposals p USING(tenant_id,packet_id,revision)
      WHERE e.tenant_id=$1 AND e.packet_id=$2 AND e.revision=$3 AND p.proposal_id=$4 AND e.current AND p.prepared_by<>$5
      FOR SHARE OF e FOR UPDATE OF p`,[...key,actor.actorId])).rows[0];
    if(!proposal)return null;
    const reviewKey=[actor.tenantId,input.proposalId,proposal.prepared_by,actor.actorId,input.requestId];
    const inserted=(await db.query<ReviewRow>(`INSERT INTO ${ns}.reviews(tenant_id,proposal_id,prepared_by,reviewed_by,request_id)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING request_id,recorded_at`,reviewKey)).rows[0];
    const saved=inserted??(await db.query<ReviewRow>(`SELECT request_id,recorded_at FROM ${ns}.reviews
      WHERE tenant_id=$1 AND proposal_id=$2 AND prepared_by=$3 AND reviewed_by=$4 AND request_id=$5`,reviewKey)).rows[0];
    return saved?receipt({...proposal,...saved}):null;
  });
}

export async function readPropertyJournalReview(db:Pool,actor:Actor,proposalId:string){
  if(!id(actor.tenantId)||!id(actor.actorId)||!uuid(proposalId))return null;
  const {rows:[row]}=await db.query<Proposal&Evidence&ReviewRow>(`SELECT p.*,e.fund_id,e.period_id,e.chart_version,e.current,r.request_id,r.recorded_at
    FROM ${ns}.proposals p JOIN ${ns}.evidence e USING(tenant_id,packet_id,revision)
    JOIN ${ns}.reviews r USING(tenant_id,proposal_id) JOIN ${ns}.members m ON m.tenant_id=p.tenant_id AND m.user_id=$3 AND m.active
    WHERE p.tenant_id=$1 AND p.proposal_id=$2 AND ((m.role='preparer' AND m.user_id=p.prepared_by) OR
      (m.role='reviewer' AND m.user_id=r.reviewed_by))`,[actor.tenantId,proposalId,actor.actorId]);
  return row?receipt(row):null;
}

// A reviewer sees only exact current, not-yet-reviewed immutable proposals.
export async function previewPropertyJournalProposal(db:Pool,actor:Actor,proposalId:string){
  if(!id(actor.tenantId)||!id(actor.actorId)||!uuid(proposalId))return null;
  const {rows:[row]}=await db.query<Proposal&Evidence>(`SELECT p.*,e.fund_id,e.period_id,e.chart_version
    FROM ${ns}.proposals p JOIN ${ns}.evidence e USING(tenant_id,packet_id,revision)
    JOIN ${ns}.members m ON m.tenant_id=p.tenant_id AND m.user_id=$3 AND m.role='reviewer' AND m.active
    WHERE p.tenant_id=$1 AND p.proposal_id=$2 AND e.current AND p.prepared_by<>m.user_id AND
      NOT EXISTS (SELECT 1 FROM ${ns}.reviews r WHERE r.tenant_id=p.tenant_id AND r.proposal_id=p.proposal_id)`,
    [actor.tenantId,proposalId,actor.actorId]);
  return row ? {proposalId:row.proposal_id,packetId:row.packet_id,revision:row.revision,fundId:row.fund_id,
    periodId:row.period_id,chartVersion:row.chart_version,lines:row.lines,balancedCents:row.balanced_cents} : null;
}
