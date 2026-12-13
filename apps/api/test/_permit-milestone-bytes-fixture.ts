/** Runtime-inaccessible fixture. This file is never imported by the application. */
import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db,databasePool} from '../src/db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../src/lib/tenant-auth.js';
import {validatePermitReviewedPng,permitReviewedPngMaxBytes} from './_permit-milestone-reviewed-png.js';

const slug='permit-warranty',route='/v1/modules/'+slug+'/projects/:projectId/crew-milestones/:milestoneId/dispatch/:dispatchId/disposable-byte-proof';
const receiptTable='permit_milestone_proof_receipt_fixture_v4',blobTable='permit_milestone_project_blob_fixture_v4',projectCap=6;
const uuid=z.string().uuid().transform(s=>s.toLowerCase()),p=z.object({projectId:uuid,milestoneId:uuid,dispatchId:uuid}).strict(),f=p.extend({fileId:uuid});
const n=z.number().int().min(1).max(2_147_483_647),v=z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(n);
const query=z.object({expectedMilestoneVersion:v,expectedDispatchVersion:v}).strict();
const upload=z.object({expectedMilestoneVersion:n,expectedDispatchVersion:n,mime:z.literal('image/png'),sha256:z.string().regex(/^[a-f0-9]{64}$/),
  contentBase64:z.string().min(8).max(4*Math.ceil(permitReviewedPngMaxBytes/3))}).strict(),empty=z.object({}).strict();
type Scope={tenantId:string;actorId:string;manager:boolean;projectId:string;milestoneId:string;dispatchId:string;expectedMilestoneVersion:number;expectedDispatchVersion:number};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type FileRow={id:string;sha256:string;sizeBytes:number;content?:Buffer;reviewedAt?:string|null;reviewedBy?:string|null};
type Scanner=(bytes:Buffer)=>Promise<'clean'|'unavailable'|'blocked'>;
class FixtureError extends Error{constructor(readonly status:number,text:string){super(text);}}
const missing=()=>new FixtureError(404,'Private proof not found.');
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const sum=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const expose=(row:FileRow)=>({id:row.id,mime:'image/png',sizeBytes:row.sizeBytes,sha256:row.sha256});
export function assertDisposableMilestoneBytes(){
  if(process.env.NODE_ENV!=='test'||process.env.APP_ENV==='production'||process.env.PARITY_DATABASE_IS_DISPOSABLE!=='1')
    throw new Error('The private milestone bytes fixture is disabled outside an explicit disposable test.');
  try{
    const uri=new URL(databasePool.options.connectionString??''),name=decodeURIComponent(uri.pathname.slice(1));
    if(!['postgres:','postgresql:'].includes(uri.protocol)||!['127.0.0.1','localhost','[::1]'].includes(uri.hostname)||
      uri.search||uri.hash||!/(?:^|[_-])(?:test|phase21|ci|disposable)(?:[_-]|$)/i.test(name))throw new Error();
  }catch{throw new Error('The private milestone bytes fixture requires an isolated loopback test database.');}
}
async function authorize(tx:Tx,s:Scope,write:boolean){
  const found=await tx.execute<{milestoneVersion:number;dispatchVersion:number;milestoneStatus:string;dispatchStatus:string;assigneeId:string;role:string;endsAt:string}>(sql`
    SELECT milestone.version AS "milestoneVersion",assignment.version AS "dispatchVersion",milestone.status AS "milestoneStatus",
      assignment.status AS "dispatchStatus",assignment.data->>'assigneeId' AS "assigneeId",roster.role,assignment.data->>'endsAt' AS "endsAt"
    FROM module_workflow_items milestone
    JOIN module_workflow_items job ON job.id::text=milestone.data->>'projectId' AND job.id=${s.projectId}
      AND job.tenant_id=milestone.tenant_id AND job.module_slug=milestone.module_slug AND job.item_type='industry_v1:project' AND job.deleted_at IS NULL
    JOIN module_workflow_items assignment ON assignment.id=${s.dispatchId} AND assignment.data->>'milestoneId'=milestone.id::text
      AND assignment.data->>'projectId'=job.id::text AND assignment.tenant_id=milestone.tenant_id
      AND assignment.module_slug=milestone.module_slug AND assignment.item_type='construction_crew_dispatch_v1' AND assignment.deleted_at IS NULL
    JOIN tenant_users roster ON roster.tenant_id=milestone.tenant_id AND roster.user_id=${s.actorId}
    JOIN users worker ON worker.id=roster.user_id AND worker.status='active' AND worker.deleted_at IS NULL
    WHERE milestone.id=${s.milestoneId} AND milestone.tenant_id=${s.tenantId} AND milestone.module_slug=${slug}
      AND milestone.item_type='industry_v1:crew_milestone' AND milestone.deleted_at IS NULL`);
  const r=found.rows[0];
  if(!r||(!s.manager&&r.assigneeId!==s.actorId))throw missing();
  if(r.milestoneVersion!==s.expectedMilestoneVersion||r.dispatchVersion!==s.expectedDispatchVersion||
    !['scheduled','acknowledged'].includes(r.dispatchStatus)||!Number.isFinite(Date.parse(r.endsAt))||Date.parse(r.endsAt)<Date.now())
    throw new FixtureError(409,'The exact milestone or active named assignment changed.');
  if(write&&(r.assigneeId!==s.actorId||r.role==='viewer'||r.dispatchStatus!=='acknowledged'||!['scheduled','in_progress'].includes(r.milestoneStatus)))
    throw new FixtureError(403,'Only the active worker on this acknowledged milestone dispatch can attach a test image.');
}
function verifyPng(bytes:Buffer){
  try{validatePermitReviewedPng(bytes);}catch{throw new FixtureError(400,'This pilot accepts only a bounded metadata-free PNG.');}
}
function decode(encoded:string,sha:string){
  if(encoded.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))throw new FixtureError(400,'Invalid exact PNG bytes.');
  const bytes=Buffer.from(encoded,'base64');
  if(bytes.toString('base64')!==encoded)throw new FixtureError(400,'Invalid exact PNG bytes.');
  verifyPng(bytes);
  if(sum(bytes)!==sha)throw new FixtureError(409,'The provided checksum does not match these bytes.');
  return bytes;
}

export async function createDisposableMilestoneBytes(){
  assertDisposableMilestoneBytes();const fixtureId=randomUUID();
  await db.execute(sql.raw(`CREATE TABLE IF NOT EXISTS ${blobTable} (
    fixture_id varchar(36) NOT NULL,tenant_id varchar(36) NOT NULL,project_id varchar(36) NOT NULL,
    sha256 char(64) NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 1048576),
    PRIMARY KEY(fixture_id,tenant_id,project_id,sha256)
  );
  CREATE TABLE IF NOT EXISTS ${receiptTable} (
    fixture_id varchar(36) NOT NULL,id varchar(36) NOT NULL,tenant_id varchar(36) NOT NULL,project_id varchar(36) NOT NULL,
    milestone_id varchar(36) NOT NULL,milestone_version integer NOT NULL CHECK(milestone_version>0),
    dispatch_id varchar(36) NOT NULL,dispatch_version integer NOT NULL CHECK(dispatch_version>0),sha256 char(64) NOT NULL,
    reviewed_at timestamptz, reviewed_by varchar(36),
    PRIMARY KEY(fixture_id,id),UNIQUE(fixture_id,tenant_id,project_id,milestone_id,milestone_version,dispatch_id,dispatch_version),
    FOREIGN KEY(fixture_id,tenant_id,project_id,sha256) REFERENCES ${blobTable}(fixture_id,tenant_id,project_id,sha256) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS permit_milestone_revocation_fixture_v4 (
    fixture_id varchar(36) NOT NULL,id varchar(36) NOT NULL,tenant_id varchar(36) NOT NULL,project_id varchar(36) NOT NULL,
    milestone_id varchar(36) NOT NULL,milestone_version integer NOT NULL,dispatch_id varchar(36) NOT NULL,dispatch_version integer NOT NULL,
    sha256 char(64) NOT NULL,revoked_at timestamptz NOT NULL,revoked_by varchar(36) NOT NULL,
    PRIMARY KEY(fixture_id,id)
  );
  CREATE TABLE IF NOT EXISTS permit_milestone_completion_bridge_fixture_v4 (
    fixture_id varchar(36) NOT NULL,tenant_id varchar(36) NOT NULL,project_id varchar(36) NOT NULL,milestone_id varchar(36) NOT NULL,
    completed_version integer NOT NULL,receipt_id varchar(36) NOT NULL,sha256 char(64) NOT NULL,
    manager_id varchar(36) NOT NULL,recorded_at timestamptz NOT NULL DEFAULT NOW(),
    PRIMARY KEY(fixture_id,tenant_id,project_id,milestone_id,completed_version)
  );
  CREATE TABLE IF NOT EXISTS permit_milestone_completion_revocation_fixture_v4 (
    fixture_id varchar(36) NOT NULL,tenant_id varchar(36) NOT NULL,project_id varchar(36) NOT NULL,milestone_id varchar(36) NOT NULL,
    completed_version integer NOT NULL,receipt_id varchar(36) NOT NULL,sha256 char(64) NOT NULL,
    manager_id varchar(36) NOT NULL,request_id varchar(36) NOT NULL,reason text NOT NULL,recorded_at timestamptz NOT NULL DEFAULT NOW(),
    PRIMARY KEY(fixture_id,tenant_id,project_id,milestone_id,completed_version)
  )`));
  return {fixtureId,
    async dispose(){assertDisposableMilestoneBytes();await db.execute(sql`DELETE FROM permit_milestone_completion_revocation_fixture_v4 WHERE fixture_id=${fixtureId}`);await db.execute(sql`DELETE FROM permit_milestone_completion_bridge_fixture_v4 WHERE fixture_id=${fixtureId}`);await db.execute(sql`DELETE FROM permit_milestone_project_blob_fixture_v4 WHERE fixture_id=${fixtureId}`);await db.execute(sql`DELETE FROM permit_milestone_revocation_fixture_v4 WHERE fixture_id=${fixtureId}`);},
    async counts(){
      assertDisposableMilestoneBytes();
      const r=await db.execute<{blobs:number;receipts:number}>(sql`SELECT
        (SELECT COUNT(*)::int FROM permit_milestone_project_blob_fixture_v4 WHERE fixture_id=${fixtureId}) AS blobs,
        (SELECT COUNT(*)::int FROM permit_milestone_proof_receipt_fixture_v4 WHERE fixture_id=${fixtureId}) AS receipts`);
      return r.rows[0];
    },
  };
}

export function registerDisposableMilestoneBytes(app:FastifyInstance,fixture:Awaited<ReturnType<typeof createDisposableMilestoneBytes>>,
  manager:(r:unknown)=>boolean,scan:Scanner){
  assertDisposableMilestoneBytes();
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
  const invalid=(reply:FastifyReply)=>reply.code(400).send({error:'Check the exact private PNG fixture request.'});
  const fail=(reply:FastifyReply,e:unknown)=>e instanceof FixtureError?reply.code(e.status).send({error:e.message}):
    reply.code(500).send({error:'The disposable private proof could not be verified.'});
  const filter=(s:Scope)=>sql`receipt.fixture_id=${fixture.fixtureId} AND receipt.tenant_id=${s.tenantId} AND receipt.project_id=${s.projectId} AND
    receipt.milestone_id=${s.milestoneId} AND receipt.milestone_version=${s.expectedMilestoneVersion} AND
    receipt.dispatch_id=${s.dispatchId} AND receipt.dispatch_version=${s.expectedDispatchVersion}`;
  const context=(r:FastifyRequest,target:z.output<typeof p>,versions:z.output<typeof query>):Scope=>{
    const a=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
    return {...target,...versions,tenantId:a.tenantContext.tenantId,actorId:a.user.id,manager:manager(r)};
  };
  async function exact(tx:Tx,s:Scope,id?:string){
    return (await tx.execute<FileRow>(sql`SELECT receipt.id,receipt.sha256,octet_length(blob.content) AS "sizeBytes",blob.content, to_char(receipt.reviewed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "reviewedAt",receipt.reviewed_by AS "reviewedBy"
      FROM permit_milestone_proof_receipt_fixture_v4 receipt
      JOIN permit_milestone_project_blob_fixture_v4 blob USING(fixture_id,tenant_id,project_id,sha256)
      WHERE ${filter(s)} ${id?sql`AND receipt.id=${id}`:sql``} LIMIT 1`)).rows[0];
  }
  app.get(route,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const x=p.safeParse(r.params),q=query.safeParse(r.query);if(!x.success||!q.success)return invalid(reply);
    const s=context(r,x.data,q.data);
    try{
      assertDisposableMilestoneBytes();
      const files=await db.transaction(async tx=>{
        await lock(tx,s);await authorize(tx,s,false);
        const row=await exact(tx,s);return row?[{...expose(row),reviewedAt:row.reviewedAt??null}]:[];
      });
      return reply.send({files});
    }catch(e){return fail(reply,e);}
  });
  app.post(route,{onRequest:noStore,preHandler:write,bodyLimit:4*Math.ceil(permitReviewedPngMaxBytes/3)+1024},async(r,reply)=>{
    const x=p.safeParse(r.params),b=upload.safeParse(r.body);
    if(!x.success||!b.success||!empty.safeParse(r.query).success)return invalid(reply);
    const {contentBase64,sha256,expectedMilestoneVersion,expectedDispatchVersion}=b.data;
    const s=context(r,x.data,{expectedMilestoneVersion,expectedDispatchVersion});
    try{
      assertDisposableMilestoneBytes();
      await db.transaction(async tx=>{await lock(tx,s);await authorize(tx,s,true);});
      const bytes=decode(contentBase64,sha256);
      let safety:Awaited<ReturnType<Scanner>>;
      try{safety=await scan(Buffer.from(bytes));}catch{safety='unavailable';}
      if(safety==='unavailable')throw new FixtureError(503,'No clean safety result. No new bytes were stored.');
      if(safety!=='clean')throw new FixtureError(409,'The selected image failed the scoped safety check.');
      const result=await db.transaction(async tx=>{
        await lock(tx,s);await authorize(tx,s,true);
        const tombstone=await tx.execute(sql`SELECT 1 FROM permit_milestone_revocation_fixture_v4 receipt WHERE ${filter(s)} LIMIT 1`);
        if(tombstone.rows.length)throw new FixtureError(409,'This exact assignment proof was revoked.');
        const prior=await exact(tx,s);
        if(prior){
          if(prior.sha256!==sha256||!prior.content?.equals(bytes))throw new FixtureError(409,'This exact assignment already has different proof.');
          return {file:expose(prior),replayed:true};
        }
        const usage=await tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM permit_milestone_proof_receipt_fixture_v4
          WHERE fixture_id=${fixture.fixtureId} AND tenant_id=${s.tenantId} AND project_id=${s.projectId}`);
        if((usage.rows[0]?.count??0)>=projectCap)throw new FixtureError(413,'This disposable project reached its proof quota.');
        const [stored]=(await tx.execute<{content:Buffer}>(sql`SELECT content FROM permit_milestone_project_blob_fixture_v4
          WHERE fixture_id=${fixture.fixtureId} AND tenant_id=${s.tenantId} AND project_id=${s.projectId} AND sha256=${sha256}`)).rows;
        if(stored&&!stored.content.equals(bytes))throw new FixtureError(409,'The stored byte digest could not be verified.');
        if(!stored)await tx.execute(sql`INSERT INTO permit_milestone_project_blob_fixture_v4(fixture_id,tenant_id,project_id,sha256,content)
          VALUES (${fixture.fixtureId},${s.tenantId},${s.projectId},${sha256},${bytes})`);
        const id=randomUUID();
        await tx.execute(sql`INSERT INTO permit_milestone_proof_receipt_fixture_v4
          (fixture_id,id,tenant_id,project_id,milestone_id,milestone_version,dispatch_id,dispatch_version,sha256)
          VALUES (${fixture.fixtureId},${id},${s.tenantId},${s.projectId},${s.milestoneId},${s.expectedMilestoneVersion},${s.dispatchId},${s.expectedDispatchVersion},${sha256})`);
        return {file:expose({id,sha256,sizeBytes:bytes.length}),replayed:false};
      });
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return fail(reply,e);}
  });
  app.post(route+'/:fileId/decision',{onRequest:noStore,preHandler:write,bodyLimit:1024},async(r,reply)=>{
    const x=f.safeParse(r.params),q=query.safeParse(r.query);
    const b=z.object({action:z.enum(['review','revoke']),expectedSha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(r.body);
    if(!x.success||!q.success||!b.success)return invalid(reply);
    const {fileId,...target}=x.data,s=context(r,target,q.data);
    try{
      assertDisposableMilestoneBytes();
      if(!s.manager)throw missing();
      const result=await db.transaction(async tx=>{
        await lock(tx,s);await authorize(tx,s,false);
        const owner=await tx.execute(sql`SELECT 1 FROM module_workflow_items WHERE tenant_id=${s.tenantId} AND module_slug=${slug}
          AND id=${s.dispatchId} AND data->>'assigneeId'=${s.actorId}`);
        if(owner.rows.length)throw new FixtureError(403,'An independent manager must review or revoke this proof.');
        const current=await exact(tx,s,fileId);
        if(!current)throw missing();
        if(current.sha256!==b.data.expectedSha256)throw new FixtureError(409,'The exact proof digest changed.');
        if(b.data.action==='review'){
          if(!Buffer.isBuffer(current.content)||sum(current.content)!==current.sha256)
            throw new FixtureError(409,'The stored byte digest could not be verified.');
          verifyPng(current.content);
          if(!current.reviewedAt)await tx.execute(sql`UPDATE permit_milestone_proof_receipt_fixture_v4 receipt
            SET reviewed_at=NOW(),reviewed_by=${s.actorId} WHERE ${filter(s)} AND id=${fileId}`);
          const reviewed=await exact(tx,s,fileId);
          return {state:'reviewed',reviewedAt:reviewed?.reviewedAt};
        }
        if(!current.reviewedAt)throw new FixtureError(409,'Review the exact proof before revoking it.');
        await tx.execute(sql`INSERT INTO permit_milestone_revocation_fixture_v4
          (fixture_id,id,tenant_id,project_id,milestone_id,milestone_version,dispatch_id,dispatch_version,sha256,revoked_at,revoked_by)
          VALUES (${fixture.fixtureId},${fileId},${s.tenantId},${s.projectId},${s.milestoneId},${s.expectedMilestoneVersion},
            ${s.dispatchId},${s.expectedDispatchVersion},${current.sha256},NOW(),${s.actorId})`);
        await tx.execute(sql`DELETE FROM permit_milestone_proof_receipt_fixture_v4 receipt WHERE ${filter(s)} AND id=${fileId}`);
        await tx.execute(sql`DELETE FROM permit_milestone_project_blob_fixture_v4 blob
          WHERE blob.fixture_id=${fixture.fixtureId} AND blob.tenant_id=${s.tenantId} AND blob.project_id=${s.projectId} AND blob.sha256=${current.sha256}
          AND NOT EXISTS (SELECT 1 FROM permit_milestone_proof_receipt_fixture_v4 receipt WHERE receipt.fixture_id=blob.fixture_id
            AND receipt.tenant_id=blob.tenant_id AND receipt.project_id=blob.project_id AND receipt.sha256=blob.sha256)`);
        return {state:'revoked'};
      });
      return reply.send(result);
    }catch(e){return fail(reply,e);}
  });
  const completionQuery=query.extend({expectedCompletedVersion:v,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/)});
  const revokeCompleted=z.object({action:z.literal('revoke'),requestId:uuid,
    reason:z.enum(['wrong_evidence','retention_due','withdrawn_by_manager'])}).strict();
  for(const method of ['GET','POST'] as const)app.route({method,url:route+'/:fileId/completion-custody',onRequest:noStore,
    preHandler:method==='POST'?write:read,...(method==='POST'?{bodyLimit:1024}:{}),handler:async(r,reply)=>{
    const x=f.safeParse(r.params),q=completionQuery.safeParse(r.query);
    const revoke=method==='POST'&&!empty.safeParse(r.body??{}).success?revokeCompleted.safeParse(r.body):null;
    if(!x.success||!q.success||revoke?.success===false)return invalid(reply);
    const {fileId,...target}=x.data,{expectedCompletedVersion,expectedSha256,...versions}=q.data,s=context(r,target,versions);
    if(!s.manager) return fail(reply,missing());
    try{
      assertDisposableMilestoneBytes();
      const result=await db.transaction(async tx=>{
        await lock(tx,s);
        const state=await tx.execute<{version:number;assigneeId:string;dispatchVersion:number;proofRef:string}>(sql`
          SELECT milestone.version,assignment.data->>'assigneeId' AS "assigneeId",assignment.version AS "dispatchVersion",
            milestone.data->>'proofRef' AS "proofRef"
          FROM module_workflow_items milestone
          JOIN module_workflow_items job ON job.id=${s.projectId} AND job.id=milestone.data->>'projectId'
            AND job.tenant_id=milestone.tenant_id AND job.module_slug=milestone.module_slug AND job.item_type='industry_v1:project' AND job.deleted_at IS NULL
          JOIN module_workflow_items assignment ON assignment.id=${s.dispatchId} AND assignment.tenant_id=milestone.tenant_id
            AND assignment.module_slug=milestone.module_slug AND assignment.item_type='construction_crew_dispatch_v1' AND assignment.deleted_at IS NULL
            AND assignment.status='acknowledged' AND assignment.data->>'projectId'=job.id AND assignment.data->>'milestoneId'=milestone.id
          JOIN tenant_users roster ON roster.tenant_id=milestone.tenant_id AND roster.user_id=${s.actorId} AND roster.role<>'viewer'
          JOIN users actor ON actor.id=roster.user_id AND actor.status='active' AND actor.deleted_at IS NULL
          WHERE milestone.id=${s.milestoneId} AND milestone.tenant_id=${s.tenantId} AND milestone.module_slug=${slug}
            AND milestone.item_type='industry_v1:crew_milestone' AND milestone.status='complete' AND milestone.deleted_at IS NULL`);
        const native=state.rows[0];if(!native||native.assigneeId===s.actorId)throw missing();
        if(native.version!==expectedCompletedVersion||expectedCompletedVersion!==s.expectedMilestoneVersion+1||
          native.dispatchVersion!==s.expectedDispatchVersion||native.proofRef!=='permit-proof:'+fileId)
          throw new FixtureError(409,'The exact completed milestone or proof reference does not match this reviewed capture.');
        const predicate=sql`fixture_id=${fixture.fixtureId} AND tenant_id=${s.tenantId} AND project_id=${s.projectId}
          AND milestone_id=${s.milestoneId} AND completed_version=${expectedCompletedVersion}`;
        const prior=await tx.execute<{receiptId:string;sha256:string;managerId:string}>(sql`SELECT receipt_id AS "receiptId",sha256,manager_id AS "managerId"
          FROM permit_milestone_completion_bridge_fixture_v4 WHERE ${predicate}`);
        if(prior.rows.length&&(prior.rows[0].receiptId!==fileId||prior.rows[0].sha256!==expectedSha256))
          throw new FixtureError(409,'The exact completed proof binding has a different digest.');
        const removal=await tx.execute<{managerId:string;requestId:string;reason:string}>(sql`SELECT manager_id AS "managerId",request_id AS "requestId",reason
          FROM permit_milestone_completion_revocation_fixture_v4 WHERE ${predicate} AND receipt_id=${fileId} AND sha256=${expectedSha256}`);
        const previousRemoval=removal.rows[0];
        if(previousRemoval){
          if(method==='GET')throw missing();
          if(revoke?.success&&previousRemoval.managerId===s.actorId&&previousRemoval.requestId===revoke.data.requestId&&previousRemoval.reason===revoke.data.reason)
            return {revoked:true as const,replayed:true};
          throw new FixtureError(409,'This exact completed proof was revoked.');
        }
        if((method==='GET'||revoke?.success)&&!prior.rows.length)throw missing();
        const proof=await exact(tx,s,fileId);
        if(!proof||!proof.reviewedAt||!proof.reviewedBy||proof.reviewedBy===native.assigneeId)throw missing();
        if(!Buffer.isBuffer(proof.content)||proof.sha256!==expectedSha256||sum(proof.content)!==expectedSha256)
          throw new FixtureError(409,'The reviewed proof bytes could not be verified.');
        verifyPng(proof.content);
        if(revoke?.success){
          if(prior.rows[0].managerId===s.actorId)throw new FixtureError(403,'A different manager must revoke this completed custody receipt.');
          await tx.execute(sql`INSERT INTO permit_milestone_completion_revocation_fixture_v4
            (fixture_id,tenant_id,project_id,milestone_id,completed_version,receipt_id,sha256,manager_id,request_id,reason)
            VALUES (${fixture.fixtureId},${s.tenantId},${s.projectId},${s.milestoneId},${expectedCompletedVersion},${fileId},${proof.sha256},
              ${s.actorId},${revoke.data.requestId},${revoke.data.reason})`);
          await tx.execute(sql`DELETE FROM permit_milestone_proof_receipt_fixture_v4 receipt WHERE ${filter(s)} AND id=${fileId}`);
          await tx.execute(sql`DELETE FROM permit_milestone_project_blob_fixture_v4 blob
            WHERE blob.fixture_id=${fixture.fixtureId} AND blob.tenant_id=${s.tenantId} AND blob.project_id=${s.projectId} AND blob.sha256=${proof.sha256}
            AND NOT EXISTS (SELECT 1 FROM permit_milestone_proof_receipt_fixture_v4 receipt WHERE receipt.fixture_id=blob.fixture_id
              AND receipt.tenant_id=blob.tenant_id AND receipt.project_id=blob.project_id AND receipt.sha256=blob.sha256)`);
          return {revoked:true as const,replayed:false};
        }
        if(method==='POST'&&!prior.rows.length)await tx.execute(sql`INSERT INTO permit_milestone_completion_bridge_fixture_v4
            (fixture_id,tenant_id,project_id,milestone_id,completed_version,receipt_id,sha256,manager_id)
            VALUES (${fixture.fixtureId},${s.tenantId},${s.projectId},${s.milestoneId},${expectedCompletedVersion},${fileId},${proof.sha256},${s.actorId})`);
        return {proof,replayed:prior.rows.length>0};
      });
      if('revoked'in result&&result.revoked)return reply.send({state:'revoked',replayed:result.replayed});
      if(!('proof'in result)||!result.proof)throw missing();
      if(method==='POST')return reply.code(result.replayed?200:201).send({file:expose(result.proof),completedVersion:expectedCompletedVersion,replayed:result.replayed});
      return reply.type('image/png').header('Content-Length',String(result.proof.sizeBytes))
        .header('Content-Disposition','attachment; filename="permit-milestone-proof.png"')
        .header('X-Content-Type-Options','nosniff').header('Content-Security-Policy',"default-src 'none'; sandbox")
        .header('X-Evidence-Sha256',result.proof.sha256).send(result.proof.content);
    }catch(e){return fail(reply,e);}
  }});
  app.get(route+'/:fileId/content',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const x=f.safeParse(r.params),q=query.safeParse(r.query);if(!x.success||!q.success)return invalid(reply);
    const {fileId,...target}=x.data,s=context(r,target,q.data);
    try{
      assertDisposableMilestoneBytes();
      const row=await db.transaction(async tx=>{
        await lock(tx,s);await authorize(tx,s,false);
        const row=await exact(tx,s,fileId);if(!row)throw missing();
        if(!Buffer.isBuffer(row.content)||sum(row.content)!==row.sha256)
          throw new FixtureError(409,'The stored byte digest could not be verified.');
        verifyPng(row.content);return row;
      });
      return reply.type('image/png').header('Content-Length',String(row.sizeBytes)).header('Content-Disposition','attachment; filename="permit-milestone-proof.png"')
        .header('X-Content-Type-Options','nosniff').header('Content-Security-Policy',"default-src 'none'; sandbox")
        .header('X-Evidence-Sha256',row.sha256).send(row.content);
    }catch(e){return fail(reply,e);}
  });
}
