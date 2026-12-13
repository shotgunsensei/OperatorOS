import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';
import { applyPropertyCasesSchema, verifyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import { propertyCaseService } from '../../src/lib/industry/property-cases.js';
import { isPropertyPortalOnly, readPropertyPortalBoundary } from '../../src/lib/industry/property-case-fence.js';
import type { PoolClient } from 'pg';

const url = process.env.HOA_CASE_DISPOSABLE_PG_URL;

test('old-schema omission is limited to legacy staff and does not swallow unexpected errors', async () => {
  const prior=process.env.OPERATOROS_HOA_PRIVATE_CASES_ENABLED;
  delete process.env.OPERATOROS_HOA_PRIVATE_CASES_ENABLED;
  try {
    const mock=(code:string,legacy=true)=>({query:async(text:string)=>{
      if(text.includes('to_regclass'))return {rows:[{legacy}]};
      throw Object.assign(new Error(code),{code});
    }} as Pick<PoolClient,'query'>);
    const [tenant,user]=[randomUUID(),randomUUID()];
    assert.equal(await readPropertyPortalBoundary(mock('42P01'),tenant,user),false);
    await assert.rejects(readPropertyPortalBoundary(mock('42P01',false),tenant,user),{code:'42P01'});
    await assert.rejects(readPropertyPortalBoundary(mock('42P01'),tenant,user,true),{code:'42P01'});
    await assert.rejects(readPropertyPortalBoundary(mock('42501'),tenant,user),{code:'42501'});
    process.env.OPERATOROS_HOA_PRIVATE_CASES_ENABLED='1';
    await assert.rejects(readPropertyPortalBoundary(mock('42P01'),tenant,user),{code:'42P01'});
  } finally {
    if(prior===undefined)delete process.env.OPERATOROS_HOA_PRIVATE_CASES_ENABLED;
    else process.env.OPERATOROS_HOA_PRIVATE_CASES_ENABLED=prior;
  }
});

test('private HOA cases: resident receipt, explicit reviewer, revocation, and cross-tenant isolation', async () => {
  assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE, '1');
  assert.ok(url, 'Set HOA_CASE_DISPOSABLE_PG_URL to an isolated loopback PostgreSQL database.');
  const target = new URL(url);
  assert.ok(['postgresql:','postgres:'].includes(target.protocol));
  assert.ok(['127.0.0.1','[::1]'].includes(target.hostname));
  assert.ok(!target.search && !target.hash && /(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(target.pathname.slice(1)));

  const schema='hoa_case_fixture_'+randomUUID().replaceAll('-','');
  const adminPool=new Pool({connectionString:url});
  const pool=new Pool({connectionString:url,options:'-c search_path='+schema});
  let created=false;
  try {
    const result=await adminPool.query<{safe:boolean}>(`
      SELECT current_database()=$1 AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe
    `,[target.pathname.slice(1)]);
    assert.equal(result.rows[0]?.safe,true);
    await adminPool.query('CREATE SCHEMA '+schema);
    created=true;
    await pool.query(`
      CREATE TABLE tenants (id varchar(36) PRIMARY KEY);
      CREATE TABLE users (id varchar(36) PRIMARY KEY, deleted_at timestamptz, status text NOT NULL DEFAULT 'active');
      CREATE TABLE tenant_users (tenant_id varchar(36) REFERENCES tenants(id), user_id varchar(36) REFERENCES users(id),
        role text NOT NULL, PRIMARY KEY(tenant_id,user_id));
      CREATE TABLE module_workflow_items (id varchar(36) PRIMARY KEY,tenant_id varchar(36) REFERENCES tenants(id),
        module_slug text NOT NULL,item_type text NOT NULL,status text NOT NULL,deleted_at timestamptz);
    `);
    const setup=await pool.connect();
    try {
      await assert.rejects(verifyPropertyCasesSchema(setup),/schema is incomplete/);
      await applyPropertyCasesSchema(setup);
      await applyPropertyCasesSchema(setup);
      await verifyPropertyCasesSchema(setup);
      await setup.query('DROP INDEX idx_hoa_case_reporter');
      await assert.rejects(verifyPropertyCasesSchema(setup),/schema is incomplete/);
      await applyPropertyCasesSchema(setup);
      await verifyPropertyCasesSchema(setup);
    } finally {setup.release();}
    const [tenant,foreign,unit,foreignUnit,manager,reporter,otherResident,reviewer,vendor,foreignReporter,externalReviewer,id] =
      Array.from({length:12},()=>randomUUID());
    await pool.query('INSERT INTO tenants(id) SELECT unnest($1::varchar[])',[[tenant,foreign]]);
    await pool.query('INSERT INTO users(id) SELECT unnest($1::varchar[])',[[manager,reporter,otherResident,reviewer,vendor,foreignReporter,externalReviewer]]);
    await pool.query(`INSERT INTO tenant_users VALUES
      ($1,$3,'owner'),($1,$4,'member'),($1,$5,'member'),($1,$6,'member'),($1,$7,'member'),
      ($2,$8,'member'),($2,$9,'owner')`,[tenant,foreign,manager,reporter,otherResident,reviewer,vendor,foreignReporter,externalReviewer]);
    await pool.query(`INSERT INTO module_workflow_items VALUES
      ($1,$2,'hoa-property-management','industry_v1:unit','active',null),
      ($3,$4,'hoa-property-management','industry_v1:unit','active',null)`,[unit,tenant,foreignUnit,foreign]);
    const a = (userId:string, tenantId=tenant, isManager=false)=>({userId,tenantId,manager:isManager});
    const admin=a(manager,tenant,true), resident=a(reporter), board=a(reviewer), maintenance=a(vendor);
    const svc=propertyCaseService(pool);
    const description='A sensitive concern that should only reach the designated board reviewer.';
    const notFound={code:'HOA_CASE_NOT_FOUND'};
    const conflict={code:'HOA_CASE_CONFLICT'};
    await assert.rejects(svc.submit(resident,id,unit,description),notFound);
    await assert.rejects(svc.setResident(maintenance,unit,vendor,true),{code:'HOA_MANAGER_REQUIRED'});
    await assert.rejects(svc.setResident(admin,foreignUnit,reporter,true),notFound);
    assert.deepEqual(await svc.setResident(admin,unit,reporter,true),{active:true});
    await svc.setResident(admin,unit,reporter,true); // replay no audit duplication
    await svc.setResident(admin,unit,otherResident,true);
    const [one,two] = await Promise.all([svc.submit(resident,id,unit,description),svc.submit(resident,id,unit,description)]);
    assert.equal(Number(one.created)+Number(two.created),1);
    assert.deepEqual(one.receipt,two.receipt);
    assert.deepEqual(await svc.readResidentReceipt(resident,id),{id,status:'received',version:1,update:null});
    await assert.rejects(svc.submit(resident,id,unit,description+' changed'),conflict);
    await assert.rejects(svc.submit(a(otherResident),id,unit,description),notFound);
    await assert.rejects(svc.readResidentReceipt(a(otherResident),id),notFound);
    await assert.rejects(svc.readResidentReceipt(a(foreignReporter,foreign),id),notFound);
    await assert.rejects(svc.readReview(maintenance,id),notFound);
    await assert.rejects(svc.readReview(admin,id),notFound);
    await assert.rejects(svc.readReview(board,id),notFound);
    await assert.rejects(svc.listRoutingQueue(maintenance),{code:'HOA_MANAGER_REQUIRED'});
    const queue = await svc.listRoutingQueue(admin);
    assert.deepEqual(queue.map(Object.keys),[['id','status','version','update','reviewerId']]);
    await assert.rejects(svc.assignReviewer(admin,id,1,manager),notFound);
    await assert.rejects(svc.assignReviewer(admin,id,1,externalReviewer),notFound);
    await assert.rejects(svc.assignReviewer(admin,id,1,otherResident),notFound);
    assert.equal((await svc.assignReviewer(admin,id,1,reviewer)).version,2);
    assert.equal((await svc.readReview(board,id)).description,description);
    await assert.rejects(svc.updateReview(board,id,2,'closed','No.',null),conflict);
    await svc.updateReview(board,id,2,'under_review','The board is reviewing this report.','Private deliberation.');
    assert.deepEqual(await svc.readResidentReceipt(resident,id),{id,status:'under_review',version:3,update:'The board is reviewing this report.'});
    assert.equal((await svc.readReview(board,id)).internalNote,'Private deliberation.');
    await pool.query("UPDATE tenant_users SET role='viewer' WHERE tenant_id=$1 AND user_id=$2",[tenant,reviewer]);
    await assert.rejects(svc.readReview(board,id),notFound);
    await pool.query("UPDATE tenant_users SET role='member' WHERE tenant_id=$1 AND user_id=$2",[tenant,reviewer]);
    assert.equal((await svc.assignReviewer(admin,id,3,null)).version,4);
    await assert.rejects(svc.readReview(board,id),notFound);
    await assert.rejects(svc.updateReview(board,id,4,'closed','Forbidden',null),notFound);
    await svc.setResident(admin,unit,reporter,false);
    await assert.rejects(svc.readResidentReceipt(resident,id),notFound);
    await assert.rejects(svc.submit(resident,id,unit,description),notFound);
    assert.equal(await isPropertyPortalOnly(pool,tenant,reporter),true);
    assert.equal(await isPropertyPortalOnly(pool,foreign,reporter),false);
    const audit=await pool.query('SELECT event,count(*)::int AS count FROM hoa_case_audit GROUP BY event ORDER BY event');
    assert.deepEqual(audit.rows,[
      {event:'resident_granted',count:2},{event:'resident_revoked',count:1},{event:'review_updated',count:1},
      {event:'reviewer_assigned',count:1},{event:'reviewer_removed',count:1},{event:'submitted',count:1},
    ]);
  } finally {
    await pool.end();
    try {if (created) await adminPool.query('DROP SCHEMA '+schema+' CASCADE');}
    finally {await adminPool.end();}
  }
});
