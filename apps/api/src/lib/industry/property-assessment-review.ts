import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly,propertyModuleSlug} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Pin={unitId:string;ownerAccountId:string;ownershipReceiptId:string};
type Item={review_id:string;effective_on:string;label:string;cents_per_unit:number;inputs:Pin[];state:'previewed'|'approved';
  created_at:Date;approved_at:Date|null};
export const assessmentScopePrefix='[Scope plan] ';
export const assessmentScopeReason=z.enum(['outside_scope','ownership_review_needed','unit_record_review_needed','separate_scenario']);
type Exclusion={unitId:string;reason:z.infer<typeof assessmentScopeReason>};
type ScopePin=Exclusion&{unitVersion:number;unitLabel:string};
type Preview={effectiveOn:string;label:string;centsPerUnit:number;unitIds:string[];excludedUnits?:Exclusion[]};
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const allFields='review_id,effective_on::text,label,cents_per_unit,inputs,state,created_at,approved_at';
const digest=(row:Item)=>createHash('sha256').update(JSON.stringify([row.review_id,row.effective_on,row.label,row.cents_per_unit,
  row.inputs.map(pin=>[pin.unitId,pin.ownerAccountId,pin.ownershipReceiptId])])).digest('hex');
const scopeKind='private_hoa_assessment_scope_plan_v1';
const scopeShape=z.object({reviewId:z.string().uuid(),nativeDigest:z.string().regex(/^[a-f0-9]{64}$/),scopeDigest:z.string().regex(/^[a-f0-9]{64}$/),
  excluded:z.array(z.object({unitId:z.string().uuid(),unitVersion:z.number().int().positive(),unitLabel:z.string().min(1).max(250),reason:assessmentScopeReason}).strict()).min(1).max(99)}).strict();
type Scope=z.infer<typeof scopeShape>;
const scopeHash=(reviewId:string,nativeDigest:string,excluded:ScopePin[])=>createHash('sha256').update(JSON.stringify([scopeKind,reviewId,nativeDigest,
  excluded.map(p=>[p.unitId,p.unitVersion,p.unitLabel,p.reason])])).digest('hex');
const scopeKey=(tenant:string,reviewId:string)=>{const k=createHash('sha256').update(JSON.stringify([scopeKind,tenant,reviewId])).digest('hex');
  return k.slice(0,8)+'-'+k.slice(8,12)+'-5'+k.slice(13,16)+'-a'+k.slice(17,20)+'-'+k.slice(20,32);};
const view=(row:Item,scope?:Scope|null)=>({id:row.review_id,effectiveOn:row.effective_on,label:row.label,centsPerUnit:row.cents_per_unit,
  reviewDigest:digest(row),totalCents:row.cents_per_unit*row.inputs.length,units:row.inputs,state:row.state,createdAt:row.created_at,approvedAt:row.approved_at,...(scope?{planningScope:{scopeDigest:scope.scopeDigest,excluded:scope.excluded,planningOnly:true as const}}:{})});

export async function applyPropertyAssessmentReviewSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_assessment_reviews(
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      review_id uuid NOT NULL,
      effective_on date NOT NULL,
      label text NOT NULL,
      cents_per_unit integer NOT NULL,
      inputs jsonb NOT NULL,
      state text NOT NULL DEFAULT 'previewed',
      created_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      approved_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      approved_at timestamptz,
      PRIMARY KEY(tenant_id,review_id),
      CONSTRAINT hoa_assessment_review_effective CHECK(effective_on BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'),
      CONSTRAINT hoa_assessment_review_label CHECK(char_length(label) BETWEEN 4 AND 120),
      CONSTRAINT hoa_assessment_review_cents CHECK(cents_per_unit BETWEEN 1 AND 1000000),
      CONSTRAINT hoa_assessment_review_units CHECK(CASE WHEN jsonb_typeof(inputs)='array' THEN jsonb_array_length(inputs) BETWEEN 1 AND 100 ELSE false END),
      CONSTRAINT hoa_assessment_review_state CHECK((state='previewed' AND approved_at IS NULL AND approved_by IS NULL)
        OR (state='approved' AND approved_at IS NOT NULL))
    );
  `);
}
export async function verifyPropertyAssessmentReviewSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('hoa_assessment_reviews_pkey','p',NULL),('hoa_assessment_reviews_tenant_id_fkey','f','c'),
        ('hoa_assessment_reviews_created_by_fkey','f','n'),('hoa_assessment_reviews_approved_by_fkey','f','n'),
        ('hoa_assessment_review_effective','c',NULL),('hoa_assessment_review_label','c',NULL),
        ('hoa_assessment_review_cents','c',NULL),('hoa_assessment_review_units','c',NULL),('hoa_assessment_review_state','c',NULL)
      ) AS required(name,kind,del)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('hoa_assessment_reviews') AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AND to_regclass('hoa_unit_ownership_events') IS NOT NULL AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA assessment review schema is incomplete');
}

export function propertyAssessmentReviewService(pool:Pick<Pool,'connect'>){
  async function managed<T>(actor:PropertyActor,op:(db:PoolClient)=>Promise<T>){
    if(!actor.manager)throw noManager();
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      const auth=await db.query<{role:string}>(`
        SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
        WHERE m.tenant_id=$1 AND m.user_id=$2 AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u
      `,[actor.tenantId,actor.userId]);
      if(auth.rows.length!==1||auth.rows[0].role==='viewer'||await isPropertyPortalOnly(db,actor.tenantId,actor.userId))throw noManager();
      if(!['owner','admin'].includes(auth.rows[0].role)){
        const activeGrant=await db.query(`
          SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
          WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN ('manager','module_admin')
            AND mod.slug='hoa-property-management' AND mod.archived_at IS NULL
          FOR SHARE OF a
        `,[actor.tenantId,actor.userId]);
        if(!activeGrant.rows.length)throw noManager();
      }
      const result=await op(db);await db.query('COMMIT');return result;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }
  async function load(db:Query,tenantId:string,reviewId:string,lock=false){
    const review=await db.query<Item>(`
      SELECT ${allFields} FROM hoa_assessment_reviews WHERE tenant_id=$1 AND review_id=$2 ${lock?'FOR UPDATE':''}
    `,[tenantId,reviewId]);
    return review.rows[0]??null;
  }
  async function pinned(db:Query,tenant:string,unitIds:string[],asOf:string){
    // The primary-ownership service locks the same unit row before adding any event.
    const units=await db.query<{id:string}>(`
      SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND id=ANY($2::varchar[])
        AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL
      ORDER BY id FOR UPDATE
    `,[tenant,unitIds]);
    if(units.rows.length!==unitIds.length)throw missing();
    const actual=await db.query<Pin>(`
      SELECT unit.id AS "unitId", owner.owner_user_id AS "ownerAccountId", owner.transfer_id AS "ownershipReceiptId"
      FROM unnest($2::varchar[]) AS unit(id)
      JOIN LATERAL (
        SELECT e.transfer_id,e.owner_user_id FROM hoa_unit_ownership_events e
        WHERE e.tenant_id=$1 AND e.unit_key=unit.id AND e.effective_on<=$3::date
        ORDER BY e.effective_on DESC LIMIT 1
      ) owner ON true
      JOIN tenant_users tm ON tm.tenant_id=$1 AND tm.user_id=owner.owner_user_id
      JOIN users u ON u.id=tm.user_id AND u.status='active' AND u.deleted_at IS NULL
      ORDER BY unit.id FOR SHARE OF tm,u
    `,[tenant,unitIds,asOf]);
    if(actual.rows.length!==unitIds.length)throw conflict();
    return actual.rows;
  }
  async function readScope(db:Query,tenant:string,row:Item){
    const r=await db.query<{data:unknown;status:string;deleted_at:Date|null}>(`SELECT data,status,deleted_at FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=$4`,[tenant,propertyModuleSlug,scopeKind,scopeKey(tenant,row.review_id)]);
    if(!r.rows[0]){if(row.label.startsWith(assessmentScopePrefix))throw conflict();return null;}
    const parsed=scopeShape.safeParse(r.rows[0].data);
    if(r.rows.length!==1||r.rows[0].status!=='recorded'||r.rows[0].deleted_at||!parsed.success||!row.label.startsWith(assessmentScopePrefix))throw conflict();
    const d=parsed.data;
    if(d.reviewId!==row.review_id||d.nativeDigest!==digest(row)||d.scopeDigest!==scopeHash(d.reviewId,d.nativeDigest,d.excluded)||
      new Set(d.excluded.map(p=>p.unitId)).size!==d.excluded.length||d.excluded.some(p=>row.inputs.some(unit=>unit.unitId===p.unitId))||
      d.excluded.length+row.inputs.length>100)throw conflict();
    return d;
  }
  async function scopePins(db:Query,tenant:string,included:string[],excluded:Exclusion[]){
    const ids=[...included,...excluded.map(e=>e.unitId)].sort();
    const result=await db.query<{id:string;version:number;label:string}>(`SELECT id,version,concat_ws(' / ',data->>'propertyName',data->>'unitCode') AS label
      FROM module_workflow_items WHERE tenant_id=$1 AND id=ANY($2::varchar[]) AND module_slug=$3 AND item_type='industry_v1:unit'
      AND status='active' AND deleted_at IS NULL ORDER BY id FOR UPDATE`,[tenant,ids,propertyModuleSlug]);
    if(result.rows.length!==ids.length)throw missing();
    return excluded.map(e=>{const row=result.rows.find(r=>r.id===e.unitId)!;return {...e,unitVersion:row.version,unitLabel:row.label};});
  }
  const sameExclusions=(scope:Scope|null,excluded:Exclusion[])=>scope?scope.excluded.length===excluded.length&&
    scope.excluded.every((p,i)=>p.unitId===excluded[i].unitId&&p.reason===excluded[i].reason):excluded.length===0;
  function sameInputs(stored:Item,inputs:Preview){
    return stored.effective_on===inputs.effectiveOn&&stored.label===inputs.label&&stored.cents_per_unit===inputs.centsPerUnit&&
      stored.inputs.length===inputs.unitIds.length&&stored.inputs.every((pin,index)=>pin.unitId===inputs.unitIds[index]);
  }
  async function approveOne(db:PoolClient,actor:PropertyActor,reviewId:string,reviewDigest:string,scopeDigest?:string){
        const row=await load(db,actor.tenantId,reviewId,true);
        if(!row)throw missing();
        const scope=await readScope(db,actor.tenantId,row);
        if(digest(row)!==reviewDigest||(scope?.scopeDigest??undefined)!==scopeDigest)throw conflict();
        if(row.state==='approved')return view(row,scope);
        if(scope){
          let freshScope:ScopePin[];
          try{freshScope=await scopePins(db,actor.tenantId,row.inputs.map(p=>p.unitId),scope.excluded.map(({unitId,reason})=>({unitId,reason})));}
          catch(error){if(error instanceof PropertyCaseError)throw conflict();throw error;}
          if(scopeHash(row.review_id,reviewDigest,freshScope)!==scope.scopeDigest)throw conflict();
        }
        let fresh:Pin[];
        try{fresh=await pinned(db,actor.tenantId,row.inputs.map(pin=>pin.unitId),row.effective_on);}
        catch(error){if(error instanceof PropertyCaseError)throw conflict();throw error;}
        if(fresh.some((pin,index)=>{
          const old=row.inputs[index];
          return pin.unitId!==old.unitId||pin.ownerAccountId!==old.ownerAccountId||pin.ownershipReceiptId!==old.ownershipReceiptId;
        }))throw conflict();
        const approved=await db.query<Item>(`
          UPDATE hoa_assessment_reviews SET state='approved',approved_by=$3,approved_at=now()
          WHERE tenant_id=$1 AND review_id=$2 RETURNING ${allFields}
        `,[actor.tenantId,reviewId,actor.userId]);
        return view(approved.rows[0],scope);
  }
  return{
    /** Ledger caller must already hold explicit finance authority in this transaction. */
    async ledgerSource(db:PoolClient,actor:PropertyActor,reviewId:string,expectedDigest:string){
      const row=await load(db,actor.tenantId,reviewId,true);
      if(!row||row.state!=='approved'||!row.approved_at||digest(row)!==expectedDigest)throw conflict();
      const scope=await readScope(db,actor.tenantId,row);
      if(scope){const current=await scopePins(db,actor.tenantId,row.inputs.map(p=>p.unitId),scope.excluded.map(({unitId,reason})=>({unitId,reason})));
        if(scopeHash(row.review_id,expectedDigest,current)!==scope.scopeDigest)throw conflict();}
      const pins=await pinned(db,actor.tenantId,row.inputs.map(p=>p.unitId),row.effective_on);
      if(pins.some((pin,i)=>pin.unitId!==row.inputs[i]?.unitId||pin.ownerAccountId!==row.inputs[i]?.ownerAccountId||pin.ownershipReceiptId!==row.inputs[i]?.ownershipReceiptId))throw conflict();
      return {effectiveOn:row.effective_on,reviewDigest:expectedDigest,centsPerUnit:row.cents_per_unit,
        sourceKey:'assessment:'+reviewId,units:pins.map(p=>({unitId:p.unitId,ownerReceiptId:p.ownershipReceiptId}))};
    },
    preview(actor:PropertyActor,reviewId:string,input:Preview){
      return managed(actor,async db=>{
        const unitIds=[...input.unitIds].sort();
        if(!unitIds.length||unitIds.length>100||new Set(unitIds).size!==unitIds.length||
          !Number.isInteger(input.centsPerUnit)||input.centsPerUnit<1||input.centsPerUnit>1000000)throw conflict();
        const excluded=[...(input.excludedUnits??[])].sort((a,b)=>a.unitId.localeCompare(b.unitId));
        if(input.label.startsWith(assessmentScopePrefix)||unitIds.length+excluded.length>100||
          new Set(excluded.map(e=>e.unitId)).size!==excluded.length||excluded.some(e=>unitIds.includes(e.unitId))||
          excluded.length&&input.label.length>120-assessmentScopePrefix.length)throw conflict();
        const normalized={...input,unitIds,label:excluded.length?assessmentScopePrefix+input.label:input.label};
        const previous=await load(db,actor.tenantId,reviewId);
        if(previous){
          const scope=await readScope(db,actor.tenantId,previous);
          if(!sameInputs(previous,normalized)||!sameExclusions(scope,excluded))throw conflict();
          return {created:false,review:view(previous,scope)};
        }
        const excludedPins=excluded.length?await scopePins(db,actor.tenantId,unitIds,excluded):[];
        const pins=await pinned(db,actor.tenantId,unitIds,input.effectiveOn);
        const result=await db.query<Item>(`
          INSERT INTO hoa_assessment_reviews(tenant_id,review_id,effective_on,label,cents_per_unit,inputs,created_by)
          VALUES($1,$2,$3::date,$4,$5,$6::jsonb,$7) ON CONFLICT(tenant_id,review_id) DO NOTHING RETURNING ${allFields}
        `,[actor.tenantId,reviewId,input.effectiveOn,normalized.label,input.centsPerUnit,JSON.stringify(pins),actor.userId]);
        if(result.rows[0]){
          const row=result.rows[0];
          if(!excludedPins.length)return {created:true,review:view(row)};
          const nativeDigest=digest(row),scope:Scope={reviewId,nativeDigest,scopeDigest:scopeHash(reviewId,nativeDigest,excludedPins),excluded:excludedPins};
          await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
            VALUES($1,$2,$3,$4,$5,'Private assessment planning scope','recorded',$6::jsonb)`,
            [scopeKey(actor.tenantId,reviewId),actor.tenantId,actor.userId,propertyModuleSlug,scopeKind,JSON.stringify(scope)]);
          return {created:true,review:view(row,scope)};
        }
        const raced=await load(db,actor.tenantId,reviewId);
        if(!raced||!sameInputs(raced,normalized))throw conflict();
        const scope=await readScope(db,actor.tenantId,raced);
        if(!sameExclusions(scope,excluded))throw conflict();
        return {created:false,review:view(raced,scope)};
      });
    },
    options(actor:PropertyActor){
      return managed(actor,async db=>{
        const units=await db.query<{id:string;name:string}>(`
          SELECT id,concat_ws(' · ',data->>'propertyName',data->>'unitCode') AS name
          FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management'
            AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL
          ORDER BY name,id LIMIT 250
        `,[actor.tenantId]);
        return {units:units.rows};
      });
    },
    read(actor:PropertyActor,reviewId:string){
      return managed(actor,async db=>{
        const row=await load(db,actor.tenantId,reviewId);
        if(!row)throw missing();
        return view(row,await readScope(db,actor.tenantId,row));
      });
    },
    approve(actor:PropertyActor,reviewId:string,reviewDigest:string,scopeDigest?:string){
      return managed(actor,db=>approveOne(db,actor,reviewId,reviewDigest,scopeDigest));
    },
    pending(actor:PropertyActor){
      return managed(actor,async db=>{
        const rows=(await db.query<Item>(`SELECT ${allFields} FROM hoa_assessment_reviews WHERE tenant_id=$1 AND state='previewed' ORDER BY created_at DESC,review_id LIMIT 51`,[actor.tenantId])).rows;
        return {reviews:rows.slice(0,50).map(row=>({id:row.review_id,label:row.label,effectiveOn:row.effective_on,centsPerUnit:row.cents_per_unit,unitCount:row.inputs.length,createdAt:row.created_at})),more:rows.length>50};
      });
    },
    approveBatch(actor:PropertyActor,entries:{reviewId:string;reviewDigest:string;scopeDigest?:string}[]){
      return managed(actor,async db=>{
        if(entries.length<2||entries.length>8||new Set(entries.map(e=>e.reviewId)).size!==entries.length)throw conflict();
        const sorted=[...entries].sort((a,b)=>a.reviewId.localeCompare(b.reviewId));
        const units=new Set<string>(),distinct=new Set<string>();
        for(const entry of sorted){
          const row=await load(db,actor.tenantId,entry.reviewId,true);if(!row)throw missing();
          const scope=await readScope(db,actor.tenantId,row);
          if(row.state!=='previewed'||digest(row)!==entry.reviewDigest||(scope?.scopeDigest??undefined)!==entry.scopeDigest)throw conflict();
          for(const pin of row.inputs){const key=row.effective_on+'/'+pin.unitId;if(distinct.has(key))throw conflict();distinct.add(key);units.add(pin.unitId);}
          for(const excluded of scope?.excluded??[])units.add(excluded.unitId);
        }
        // Lock all native unit inputs in a common order before advancing any review.
        await db.query(`SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND id=ANY($2::varchar[]) ORDER BY id FOR UPDATE`,[actor.tenantId,[...units].sort()]);
        const reviews=[];for(const entry of sorted)reviews.push(await approveOne(db,actor,entry.reviewId,entry.reviewDigest,entry.scopeDigest));
        return {reviews,internalOnly:true as const};
      });
    },
  };
}
