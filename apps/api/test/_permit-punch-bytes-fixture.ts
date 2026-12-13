/** Runtime-inaccessible fixture. This file is never imported by the application. */
import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db,databasePool} from '../src/db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../src/lib/tenant-auth.js';
import {validatePermitReviewedPng,permitReviewedPngMaxBytes} from './_permit-reviewed-png.js';

const slug='permit-warranty',route='/v1/modules/'+slug+'/projects/:projectId/punch-list/:punchId/disposable-byte-proof';
const table='permit_punch_private_bytes_fixture_v1',reusedMax=6;
const uuid=z.string().uuid().transform(s=>s.toLowerCase()),p=z.object({projectId:uuid,punchId:uuid}).strict(),f=p.extend({fileId:uuid});
const n=z.number().int().min(1).max(2_147_483_647),query=z.object({expectedVersion:z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(n)}).strict();
const upload=z.object({expectedVersion:n,mime:z.literal('image/png'),sha256:z.string().regex(/^[a-f0-9]{64}$/),
  contentBase64:z.string().min(8).max(4*Math.ceil(permitReviewedPngMaxBytes/3))}).strict(),empty=z.object({}).strict();
type Scope={tenantId:string;actorId:string;manager:boolean;projectId:string;punchId:string;expectedVersion:number};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type FileRow={id:string;sha256:string;sizeBytes:number;content?:Buffer};
type Scanner=(bytes:Buffer)=>Promise<'clean'|'unavailable'|'blocked'>;
class FixtureError extends Error{constructor(readonly status:number,text:string){super(text);}}
const missing=()=>new FixtureError(404,'Private proof not found.');
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const sum=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const expose=(row:FileRow)=>({id:row.id,mime:'image/png',sizeBytes:row.sizeBytes,sha256:row.sha256});
export function assertDisposablePunchBytes(){
  if(process.env.NODE_ENV!=='test'||process.env.APP_ENV==='production'||process.env.PARITY_DATABASE_IS_DISPOSABLE!=='1')
    throw new Error('The private punch bytes fixture is disabled outside an explicit disposable test.');
  try{
    const uri=new URL(databasePool.options.connectionString??''),name=decodeURIComponent(uri.pathname.slice(1));
    if(!['postgres:','postgresql:'].includes(uri.protocol)||!['127.0.0.1','localhost','[::1]'].includes(uri.hostname)||
      uri.search||uri.hash||!/(?:^|[_-])(?:test|phase21|ci|disposable)(?:[_-]|$)/i.test(name))throw new Error();
  }catch{throw new Error('The private punch bytes fixture requires an isolated loopback test database.');}
}
async function authorize(tx:Tx,s:Scope,write:boolean){
  const result=await tx.execute<{version:number;status:string;assigneeId:string;role:string}>(sql`
    SELECT punch.version,punch.status,punch.data->>'assigneeId' AS "assigneeId",roster.role
    FROM module_workflow_items punch
    JOIN module_workflow_items job ON job.id::text=punch.data->>'projectId'
      AND job.id=${s.projectId} AND job.tenant_id=punch.tenant_id AND job.module_slug=punch.module_slug
      AND job.item_type='industry_v1:project' AND job.deleted_at IS NULL
    JOIN tenant_users roster ON roster.tenant_id=punch.tenant_id AND roster.user_id=${s.actorId}
    JOIN users worker ON worker.id=roster.user_id AND worker.status='active' AND worker.deleted_at IS NULL
    WHERE punch.id=${s.punchId} AND punch.tenant_id=${s.tenantId} AND punch.module_slug=${slug}
      AND punch.item_type='construction_field_punch_v1' AND punch.deleted_at IS NULL`);
  const record=result.rows[0];
  if(!record||(!s.manager&&record.assigneeId!==s.actorId))throw missing();
  if(record.version!==s.expectedVersion)throw new FixtureError(409,'The exact punch revision changed. Reload the current work.');
  if(write&&(record.assigneeId!==s.actorId||record.role==='viewer'||!['open','rework'].includes(record.status)))
    throw new FixtureError(403,'Only the assigned technician can attach bytes while this punch is open or in rework.');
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
export async function createDisposablePunchBytes(){
  assertDisposablePunchBytes();const fixtureId=randomUUID();
  await db.execute(sql.raw(`CREATE TABLE IF NOT EXISTS ${table} (
    fixture_id varchar(36) NOT NULL, id varchar(36) NOT NULL, tenant_id varchar(36) NOT NULL,
    project_id varchar(36) NOT NULL,punch_id varchar(36) NOT NULL,record_version integer NOT NULL CHECK(record_version>0),
    sha256 char(64) NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 1048576),
    PRIMARY KEY(fixture_id,id),UNIQUE(fixture_id,tenant_id,project_id,punch_id,record_version)
  )`));
  return {
    fixtureId,
    async dispose(){assertDisposablePunchBytes();await db.execute(sql`DELETE FROM permit_punch_private_bytes_fixture_v1 WHERE fixture_id=${fixtureId}`);},
    async count(){
      assertDisposablePunchBytes();
      const res=await db.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM permit_punch_private_bytes_fixture_v1 WHERE fixture_id=${fixtureId}`);
      return res.rows[0]?.count??0;
    },
  };
}
export function registerDisposablePunchBytes(app:FastifyInstance,fixture:Awaited<ReturnType<typeof createDisposablePunchBytes>>,
  manager:(r:unknown)=>boolean,scan:Scanner){
  assertDisposablePunchBytes();
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
  const invalid=(reply:FastifyReply)=>reply.code(400).send({error:'Check the exact private PNG fixture request.'});
  const fail=(reply:FastifyReply,e:unknown)=>e instanceof FixtureError?reply.code(e.status).send({error:e.message}):
    reply.code(500).send({error:'The disposable private proof could not be verified.'});
  const scoped=(s:Scope)=>sql`fixture_id=${fixture.fixtureId} AND tenant_id=${s.tenantId} AND project_id=${s.projectId} AND
    punch_id=${s.punchId} AND record_version=${s.expectedVersion}`;
  const context=(r:FastifyRequest,projectId:string,punchId:string,expectedVersion:number):Scope=>{
    const q=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
    return {tenantId:q.tenantContext.tenantId,actorId:q.user.id,manager:manager(r),projectId,punchId,expectedVersion};
  };
  app.get(route,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const x=p.safeParse(r.params),q=query.safeParse(r.query);if(!x.success||!q.success)return invalid(reply);
    const s=context(r,x.data.projectId,x.data.punchId,q.data.expectedVersion);
    try{
      const files=await db.transaction(async tx=>{
        assertDisposablePunchBytes();await lock(tx,s);await authorize(tx,s,false);
        const result=await tx.execute<FileRow>(sql`SELECT id,sha256,octet_length(content) AS "sizeBytes"
          FROM permit_punch_private_bytes_fixture_v1 WHERE ${scoped(s)}`);
        return result.rows.map(expose);
      });
      return reply.send({files});
    }catch(e){return fail(reply,e);}
  });
  app.post(route,{onRequest:noStore,preHandler:write,bodyLimit:4*Math.ceil(permitReviewedPngMaxBytes/3)+512},async(r,reply)=>{
    const x=p.safeParse(r.params),b=upload.safeParse(r.body);
    if(!x.success||!b.success||!empty.safeParse(r.query).success)return invalid(reply);
    const s=context(r,x.data.projectId,x.data.punchId,b.data.expectedVersion),input=b.data;
    try{
      assertDisposablePunchBytes();
      await db.transaction(async tx=>{await lock(tx,s);await authorize(tx,s,true);});
      const bytes=decode(input.contentBase64,input.sha256);
      let safety:Awaited<ReturnType<Scanner>>;
      try{safety=await scan(Buffer.from(bytes));}catch{safety='unavailable';}
      if(safety==='unavailable')throw new FixtureError(503,'No verified safety decision. Nothing was stored.');
      if(safety!=='clean')throw new FixtureError(409,'The scoped PNG failed its safety check. Nothing was stored.');
      const result=await db.transaction(async tx=>{
        await lock(tx,s);await authorize(tx,s,true);
        const [old]=(await tx.execute<FileRow>(sql`SELECT id,sha256,octet_length(content) AS "sizeBytes",content
          FROM permit_punch_private_bytes_fixture_v1 WHERE ${scoped(s)}`)).rows;
        if(old){
          if(old.sha256!==input.sha256)throw new FixtureError(409,'A different image already occupies this exact private proof revision.');
          if(!old.content||!old.content.equals(bytes))throw new FixtureError(409,'The stored image could not be verified.');
          return {file:expose(old),replayed:true};
        }
        const cap=await tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM permit_punch_private_bytes_fixture_v1
          WHERE fixture_id=${fixture.fixtureId} AND tenant_id=${s.tenantId} AND project_id=${s.projectId}`);
        if(Number(cap.rows[0]?.count??0)>=reusedMax)throw new FixtureError(413,'The disposable job byte quota has been reached.');
        const [saved]=(await tx.execute<FileRow>(sql`INSERT INTO permit_punch_private_bytes_fixture_v1
          (fixture_id,id,tenant_id,project_id,punch_id,record_version,sha256,content)
          VALUES (${fixture.fixtureId},${randomUUID()},${s.tenantId},${s.projectId},${s.punchId},${s.expectedVersion},${input.sha256},${bytes})
          RETURNING id,sha256,octet_length(content) AS "sizeBytes"`)).rows;
        return {file:expose(saved),replayed:false};
      });
      return reply.code(result.replayed?200:201).send(result);
    }catch(e){return fail(reply,e);}
  });
  app.get(route+'/:fileId/content',{onRequest:noStore,preHandler:read},async(r,reply)=>{
    const x=f.safeParse(r.params),q=query.safeParse(r.query);if(!x.success||!q.success)return invalid(reply);
    const s=context(r,x.data.projectId,x.data.punchId,q.data.expectedVersion),id=x.data.fileId;
    try{
      const row=await db.transaction(async tx=>{
        assertDisposablePunchBytes();await lock(tx,s);await authorize(tx,s,false);
        const [asset]=(await tx.execute<FileRow>(sql`SELECT id,sha256,octet_length(content) AS "sizeBytes",content
          FROM permit_punch_private_bytes_fixture_v1 WHERE ${scoped(s)} AND id=${id}`)).rows;
        if(!asset)throw missing();
        if(!Buffer.isBuffer(asset.content)||sum(asset.content)!==asset.sha256)throw new FixtureError(409,'Stored proof integrity could not be verified.');
        verifyPng(asset.content);
        return asset;
      });
      return reply.type('image/png').header('Content-Length',String(row.sizeBytes))
        .header('Content-Disposition','attachment; filename="permit-punch-proof.png"').header('X-Content-Type-Options','nosniff')
        .header('Content-Security-Policy',"default-src 'none'; sandbox").header('X-Evidence-Sha256',row.sha256).send(row.content);
    }catch(e){return fail(reply,e);}
  });
}
