import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Pool} from 'pg';
import {churchGivingLedgerService} from '../src/lib/industry/church-giving-ledger-service.js';
import type {FinanceRole,GivingCommand} from '../src/lib/industry/church-giving-ledger-domain.js';

// Narrow in-memory query adapter for this service's actual code paths. Signed
// PostgreSQL isolation/apply-reapply is separately tested in disposable/.
type Stored={tenant_id:string;event_id:string;batch_id:string|null;actor_id:string;command_hash:string;kind:string;command:GivingCommand;occurred_at:Date;sequence:number};
function fakePool(){
 const grants=new Map<string,FinanceRole>(),funds=new Set<string>(),events:Stored[]=[],witness:string[]=[];
 const membership=new Map([['T1:owner','owner'],['T1:preparer','member'],['T1:reviewer','member'],['T1:ordinary','member'],['T2:outsider','owner']]);
 const rows=(r:object[])=>({rows:r});
 const query=async(sql:string,v:unknown[]=[])=>{
  witness.push(sql);
  const p=v as string[];
  if(['begin','commit','rollback'].includes(sql)||sql.startsWith('select pg_advisory_xact_lock'))return rows([]);
  if(sql.startsWith('select tu.role from tenant_users')){
   const role=membership.get(p[0]+':'+p[1]);return rows(role?[{role}]:[]);
  }
  if(sql.startsWith('select role from church_giving_finance_grants')){
   const role=grants.get(p[0]+':'+p[1]);return rows(role?[{role}]:[]);
  }
  if(sql.startsWith('select fund_code from church_giving_funds'))
   return rows([...funds].filter(key=>key.startsWith(p[0]+':')).map(key=>({fund_code:key.split(':')[1]})).sort((a,b)=>a.fund_code.localeCompare(b.fund_code)));
  if(sql.startsWith('insert into church_giving_finance_grants')){grants.set(p[0]+':'+p[1],p[2] as FinanceRole);return rows([]);}
  if(sql.startsWith('delete from church_giving_finance_grants')){grants.delete(p[0]+':'+p[1]);return rows([]);}
  if(sql.startsWith('insert into church_giving_funds')){funds.add(p[0]+':'+p[1]);return rows([]);}
  if(sql.includes('from church_giving_events where tenant_id=$1 and event_id=$2'))return rows(events.filter(r=>r.tenant_id===p[0]&&r.event_id===p[1]));
  if(sql.includes('from church_giving_events where tenant_id=$1 and batch_id=$2'))return rows(events.filter(r=>r.tenant_id===p[0]&&r.batch_id===p[1]));
  if(sql.startsWith('insert into church_giving_events')){
   events.push({tenant_id:p[0],event_id:p[1],batch_id:p[2]??null,actor_id:p[3],command_hash:p[4],kind:p[5],
    command:JSON.parse(p[6]),occurred_at:new Date('2026-12-23T12:00:00Z'),sequence:events.length+1});return rows([]);
  }
  throw Error('Unexpected query: '+sql);
 };
 const pool={connect:async()=>({query,release(){}})} as unknown as Pick<Pool,'connect'>;
 return {service:churchGivingLedgerService(pool),events,witness};
}
const actor=(userId:string,tenantId='T1',moduleAccess='user')=>({userId,tenantId,moduleAccess});
test('actual ledger service scopes commands, grants and exact read-only retry to current tenant actor',async()=>{
 const {service:s,events,witness}=fakePool();const admin=actor('owner'),prep=actor('preparer'),review=actor('reviewer');
 const draft={date:'2026-12-20',source:'manual' as const,allocations:[{fundCode:'GENERAL',cashCents:1001,checkCents:1999}]};
 const create={kind:'create' as const,batchId:'B1',draft};
 assert.equal((await s.access(admin)).admin,true);
 await assert.rejects(s.execute(admin,'bad',create));
 await s.execute(admin,'fund',{kind:'fund',fundCode:'GENERAL'});
 await s.execute(admin,'grant-p',{kind:'grant',targetUserId:'preparer',role:'prepare'});
 await s.execute(admin,'grant-r',{kind:'grant',targetUserId:'reviewer',role:'review'});
 await assert.rejects(s.execute(actor('ordinary'),'forbidden',create));
 await assert.rejects(s.execute(actor('preparer','T1','viewer'),'viewer-fail',create));
 const first=await s.execute(prep,'create-1',create);assert.equal(first.replayed,false);
 const replay=await s.execute(prep,'create-1',create);assert.equal(replay.replayed,true);
 const before=events.length;
 assert.equal((await s.original(prep,'create-1')).replayed,true);
 assert.equal(events.length,before);
 await assert.rejects(s.execute(prep,'create-1',{...create,draft:{...draft,date:'2026-12-21'}}));
 await assert.rejects(s.original(review,'create-1'));
 await assert.rejects(s.read(actor('ordinary'),'B1'));
 await assert.rejects(s.read(admin,'B1'));
 await assert.rejects(s.read(actor('preparer','T2'),'B1'));
 await s.execute(review,'count-1',{kind:'review',batchId:'B1',expectedVersion:1,counted:draft.allocations});
 await s.execute(review,'compare-1',{kind:'reconcile',batchId:'B1',expectedVersion:1,reviewEventId:'count-1',depositDate:'2026-12-21',depositCents:3000});
 const batch=await s.read(prep,'B1');
 assert.equal(batch.revisions[0].review?.matches,true);
 assert.equal(batch.revisions[0].reconciliation?.varianceCents,0);
 assert.ok(!JSON.stringify(batch).includes('"preparedBy":'));
 await s.execute(admin,'revoke-p',{kind:'grant',targetUserId:'preparer',role:'none'});
 await assert.rejects(s.original(prep,'create-1'));
 await assert.rejects(s.execute(prep,'create-1',create));
 assert.equal(events.filter(e=>e.event_id==='create-1').length,1);
 assert.ok(witness.some(q=>q.startsWith('select pg_advisory_xact_lock')));
});
