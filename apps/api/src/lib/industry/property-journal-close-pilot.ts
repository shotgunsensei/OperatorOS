import type {Pool,PoolClient} from 'pg';
import {applyJournalEvent,journalDigest,journalReport,normalizeCommand,replayJournal,uuid,validScope,type Scope,type Event,type Role} from './property-journal-close-pilot-core.js';

type Actor={tenantId:string;actorId:string};
type Row={seq:number;event_id:string;actor_id:string;role:Role;command:Event['command'];event_digest:string};
const ns='hoa_journal_close_pilot';
const key=(s:Scope)=>[s.tenantId,s.fund,s.period];
const receiptFor=(row:Row)=>({id:row.event_id,sequence:row.seq,digest:row.event_digest,commandDigest:journalDigest(row.command)});
const matches=(actor:Actor,scope:Scope)=>validScope(scope)&&uuid(actor.tenantId)&&uuid(actor.actorId)&&actor.tenantId===scope.tenantId;
const eventHash=(scope:Scope,seq:number,event:Event,previousDigest:string|null)=>journalDigest([scope,seq,previousDigest,event]);
async function transaction<T>(pool:Pick<Pool,'connect'>,op:(db:PoolClient)=>Promise<T|null>):Promise<T|null>{
 const db=await pool.connect();
 try{await db.query('BEGIN');const result=await op(db);await db.query(result===null?'ROLLBACK':'COMMIT');return result;}
 catch(e){await db.query('ROLLBACK').catch(()=>undefined);throw e;}finally{db.release();}
}
async function member(db:PoolClient,actor:Actor):Promise<Role|null>{
 const result=await db.query<{role:Role}>(`SELECT role FROM ${ns}.members WHERE tenant_id=$1 AND user_id=$2 AND active FOR SHARE`,[actor.tenantId,actor.actorId]);
 if(result.rows.length!==1||!['preparer','reviewer'].includes(result.rows[0].role))return null;
 return result.rows[0].role;
}
async function rows(db:PoolClient,scope:Scope){
 const {rows}=await db.query<Row>(`SELECT seq,event_id,actor_id,role,command,event_digest FROM ${ns}.events
  WHERE tenant_id=$1 AND fund=$2 AND period=$3 ORDER BY seq LIMIT 5001`,key(scope));
 if(rows.length>5000)return null;
 const events:Event[]=[];let previous:string|null=null;
 for(const row of rows){
  const event:Event={id:row.event_id,actorId:row.actor_id,role:row.role,command:row.command};
  if(row.seq!==events.length+1||!uuid(event.id)||!uuid(event.actorId)||row.event_digest!==eventHash(scope,row.seq,event,previous))return null;
  events.push(event);previous=row.event_digest;
 }
 const state=replayJournal(scope,events);
 if(events.length&&!state)return null;
 return {rows,events,state};
}
/** Durable, append-only review pilot; no real GL, bank, payment or posting effects. */
export function propertyJournalClosePilot(pool:Pick<Pool,'connect'>,authorize:(db:PoolClient,actor:Actor,role:Role)=>Promise<boolean>){
 return {
  async read(actor:Actor,scope:Scope){
   if(!matches(actor,scope))return null;
   return transaction(pool,async db=>{
    const role=await member(db,actor);if(!role||!await authorize(db,actor,role))return null;
    const lock=await db.query(`SELECT 1 FROM ${ns}.periods WHERE tenant_id=$1 AND fund=$2 AND period=$3 FOR SHARE`,key(scope));
    if(lock.rows.length===0)return {role,report:null};
    if(lock.rows.length!==1)return null;
    const ledger=await rows(db,scope);
    return ledger?.state?{role,report:journalReport(scope,ledger.state)}:null;
   });
  },
  async readRequest(actor:Actor,scope:Scope,requestId:string){
   if(!matches(actor,scope)||!uuid(requestId))return null;
   return transaction(pool,async db=>{
    const role=await member(db,actor);if(!role||!await authorize(db,actor,role))return null;
    const lock=await db.query(`SELECT 1 FROM ${ns}.periods WHERE tenant_id=$1 AND fund=$2 AND period=$3 FOR SHARE`,key(scope));
    if(lock.rows.length!==1)return null;
    const ledger=await rows(db,scope);
    const prior=ledger?.rows.find(row=>row.event_id===requestId&&row.actor_id===actor.actorId&&row.role===role);
    return prior&&ledger?.state?{receipt:receiptFor(prior),report:journalReport(scope,ledger.state)}:null;
   });
  },
  async execute(actor:Actor,scope:Scope,requestId:string,input:unknown){
   if(!matches(actor,scope)||!uuid(requestId))return null;
   return transaction(pool,async db=>{
    const role=await member(db,actor);if(!role||!await authorize(db,actor,role))return null;
    // The period is created only for a valid opening request by the current preparer.
    const candidate=normalizeCommand(input);
    if(candidate?.type==='open'&&role==='preparer'){
     await db.query(`INSERT INTO ${ns}.periods(tenant_id,fund,period) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,key(scope));
    }
    const lock=await db.query(`SELECT 1 FROM ${ns}.periods WHERE tenant_id=$1 AND fund=$2 AND period=$3 FOR UPDATE`,key(scope));
    if(lock.rows.length!==1)return null;
    const ledger=await rows(db,scope);if(!ledger)return null;
    const command=normalizeCommand(input,ledger.state?.opening.accounts);if(!command)return null;
    const event:Event={id:requestId,actorId:actor.actorId,role,command};
    const prior=ledger.rows.find(row=>row.event_id===requestId);
    if(prior){
     // Exact actor, active role and original canonical command only. Replays return
     // original immutable receipt plus CURRENT read model (never a new event).
     if(prior.actor_id!==event.actorId||prior.role!==event.role||journalDigest(prior.command)!==journalDigest(command)||!ledger.state)return null;
     return {receipt:receiptFor(prior),report:journalReport(scope,ledger.state)};
    }
    if(ledger.rows.length>=5000)return null;
    const next=applyJournalEvent(scope,ledger.state,event);if(!next)return null;
    const seq=ledger.rows.length+1,hash=eventHash(scope,seq,event,ledger.rows.at(-1)?.event_digest??null);
    const saved=await db.query(`INSERT INTO ${ns}.events(tenant_id,fund,period,seq,event_id,actor_id,role,command,event_digest)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) RETURNING event_digest`,
      [...key(scope),seq,event.id,event.actorId,event.role,JSON.stringify(event.command),hash]);
    if(saved.rows[0]?.event_digest!==hash)throw Error('Journal receipt not verified');
    return {receipt:{id:event.id,sequence:seq,digest:hash,commandDigest:journalDigest(command)},report:journalReport(scope,next)};
   });
  },
 };
}
