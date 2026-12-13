import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Intake={intake_id:string;unit_id:string|null;owner_account_id:string|null;owner_receipt_id:string;as_of:string;created_at:Date};
type Kind='obligation'|'historical_credit'|'reversal';
type Entry={entry_id:string;kind:Kind;related_id:string|null;amount_cents:number;method:'cash'|'check'|null;source_ref:string;recorded_on:string;note:string;
  author_id:string|null;sealed_by:string|null;sealed_at:Date|null;seal_hash:string|null};
type Proposal={kind:Kind;relatedId:string|null;amountCents:number|null;method:'cash'|'check'|null;sourceRef:string;recordedOn:string;note:string};
const intakeFields='intake_id,unit_id,owner_account_id,owner_receipt_id,as_of::text,created_at';
const entryFields='entry_id,kind,related_id,amount_cents,method,source_ref,recorded_on::text,note,author_id,sealed_by,sealed_at,seal_hash';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(items:unknown[])=>createHash('sha256').update(JSON.stringify(items)).digest('hex');
const intakeView=(i:Intake)=>({id:i.intake_id,unitId:i.unit_id,ownerReceiptId:i.owner_receipt_id,asOf:i.as_of,createdAt:i.created_at});
const digest=(i:Intake,e:Entry)=>hash([i.intake_id,i.unit_id,i.owner_receipt_id,i.as_of,e.entry_id,e.kind,e.related_id,e.amount_cents,e.method,e.source_ref,e.recorded_on,e.note]);
const entryView=(i:Intake,e:Entry)=>({id:e.entry_id,kind:e.kind,relatedId:e.related_id,amountCents:e.amount_cents,method:e.method,
  sourceRef:e.source_ref,recordedOn:e.recorded_on,note:e.note,digest:digest(i,e),sealedAt:e.sealed_at,sealHash:e.seal_hash});
const redacted=(e:Entry)=>({id:e.entry_id,kind:e.kind,relatedId:e.related_id,amountCents:e.amount_cents,method:e.method,
  recordedOn:e.recorded_on,sealedAt:e.sealed_at,sealHash:e.seal_hash});
export async function applyPropertyAccountingEvidenceSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_accounting_intakes(
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      intake_id uuid NOT NULL,
      unit_id varchar(36) REFERENCES module_workflow_items(id) ON DELETE SET NULL,
      owner_account_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      owner_receipt_id uuid NOT NULL,
      as_of date NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(tenant_id,intake_id),
      CONSTRAINT hoa_accounting_intakes_owner_fk FOREIGN KEY(tenant_id,owner_receipt_id)
        REFERENCES hoa_unit_ownership_events(tenant_id,transfer_id),
      CONSTRAINT hoa_accounting_intakes_owner_once UNIQUE(tenant_id,owner_receipt_id)
    );
    CREATE TABLE IF NOT EXISTS hoa_accounting_evidence(
      tenant_id varchar(36) NOT NULL,
      intake_id uuid NOT NULL,
      entry_id uuid NOT NULL,
      kind text NOT NULL CHECK(kind IN ('obligation','historical_credit','reversal')),
      related_id uuid,
      amount_cents integer NOT NULL CHECK(amount_cents BETWEEN 1 AND 100000000),
      method text,
      source_ref text NOT NULL CHECK(char_length(source_ref) BETWEEN 4 AND 100),
      recorded_on date NOT NULL,
      note text NOT NULL CHECK(char_length(note) BETWEEN 8 AND 600),
      author_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      sealed_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      sealed_at timestamptz,
      seal_hash varchar(64),
      PRIMARY KEY(tenant_id,intake_id,entry_id),
      CONSTRAINT hoa_accounting_evidence_intake_fk FOREIGN KEY(tenant_id,intake_id)
        REFERENCES hoa_accounting_intakes(tenant_id,intake_id) ON DELETE CASCADE,
      CONSTRAINT hoa_accounting_evidence_related_fk FOREIGN KEY(tenant_id,intake_id,related_id)
        REFERENCES hoa_accounting_evidence(tenant_id,intake_id,entry_id),
      CONSTRAINT hoa_accounting_evidence_link CHECK((kind='obligation' AND related_id IS NULL AND method IS NULL) OR
        (kind='historical_credit' AND related_id IS NOT NULL AND method IS NOT NULL AND method IN ('cash','check')) OR
        (kind='reversal' AND related_id IS NOT NULL AND method IS NULL)),
      CONSTRAINT hoa_accounting_evidence_seal CHECK((sealed_at IS NULL AND sealed_by IS NULL AND seal_hash IS NULL) OR
        (sealed_at IS NOT NULL AND seal_hash IS NOT NULL AND seal_hash ~ '^[a-f0-9]{64}$' AND
        (author_id IS NULL OR sealed_by IS NULL OR author_id<>sealed_by)))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_hoa_account_once_reversal
      ON hoa_accounting_evidence(tenant_id,intake_id,related_id) WHERE kind='reversal' AND sealed_at IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_hoa_account_evidence_source
      ON hoa_accounting_evidence(tenant_id,intake_id,lower(source_ref));
  `);
}
export async function verifyPropertyAccountingEvidenceSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS(
      SELECT 1 FROM (VALUES
        ('hoa_accounting_intakes','hoa_accounting_intakes_pkey','p',NULL),('hoa_accounting_intakes','hoa_accounting_intakes_owner_fk','f','a'),
        ('hoa_accounting_intakes','hoa_accounting_intakes_owner_once','u',NULL),('hoa_accounting_evidence','hoa_accounting_evidence_pkey','p',NULL),
        ('hoa_accounting_evidence','hoa_accounting_evidence_intake_fk','f','c'),('hoa_accounting_evidence','hoa_accounting_evidence_related_fk','f','a'),
        ('hoa_accounting_evidence','hoa_accounting_evidence_link','c',NULL),('hoa_accounting_evidence','hoa_accounting_evidence_seal','c',NULL)
      ) AS required(table_name,name,kind,del) LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(required.table_name) AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AND (SELECT count(*)=2 FROM pg_index WHERE indexrelid IN(to_regclass('idx_hoa_account_once_reversal'),to_regclass('idx_hoa_account_evidence_source'))
      AND indrelid=to_regclass('hoa_accounting_evidence') AND indisunique AND indisvalid AND indisready) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA accounting evidence schema is incomplete');
}
export function propertyAccountingEvidenceService(pool:Pick<Pool,'connect'>){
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
      const output=await op(db);await db.query('COMMIT');return output;
    }catch(error){
      await db.query('ROLLBACK');
      if((error as {code?:string}|null)?.code==='23505')throw conflict();
      throw error;
    }finally{db.release();}
  }
  async function currentPin(db:Query,tenant:string,id:string|null,asOf:string,lock=false){
    if(!id)throw missing();
    const eligible=await db.query(`
      SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND deleted_at IS NULL
        AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND status='active' ${lock?'FOR UPDATE':''}
    `,[tenant,id]);
    if(eligible.rows.length!==1)throw missing();
    const owner=await db.query<{owner_user_id:string;transfer_id:string}>(`
      SELECT p.owner_user_id,p.transfer_id FROM (
        SELECT o.owner_user_id,o.transfer_id FROM hoa_unit_ownership_events o WHERE o.tenant_id=$1 AND o.unit_key=$2
          AND o.effective_on<=$3::date AND $3::date<=(now() AT TIME ZONE 'UTC')::date ORDER BY o.effective_on DESC LIMIT 1
      )p JOIN tenant_users m ON m.tenant_id=$1 AND m.user_id=p.owner_user_id
        JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u
    `,[tenant,id,asOf]);
    return owner.rows[0]??null;
  }
  async function intake(db:Query,tenant:string,id:string,mode:'plain'|'write'|'read'='read'){
    const result=await db.query<Intake>(`
      SELECT ${intakeFields} FROM hoa_accounting_intakes WHERE tenant_id=$1 AND intake_id=$2
      ${mode==='write'?'FOR UPDATE':mode==='read'?'FOR SHARE':''}
    `,[tenant,id]);
    return result.rows[0]??null;
  }
  async function entries(db:Query,tenant:string,id:string){
    const result=await db.query<Entry>(`
      SELECT ${entryFields} FROM hoa_accounting_evidence WHERE tenant_id=$1 AND intake_id=$2 ORDER BY recorded_on,entry_id
    `,[tenant,id]);
    return result.rows;
  }
  async function checkPin(db:Query,actor:PropertyActor,i:Intake){
    const pin=await currentPin(db,actor.tenantId,i.unit_id,i.as_of,true);
    if(!pin||pin.transfer_id!==i.owner_receipt_id||pin.owner_user_id!==i.owner_account_id)throw conflict();
  }
  return{
    overview(actor:PropertyActor){
      return managed(actor,async db=>{
        const lookup=await db.query<{id:string;name:string}>(`
          SELECT id,concat_ws(' · ',data->>'propertyName',data->>'unitCode') AS name FROM module_workflow_items
          WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type='industry_v1:unit'
            AND deleted_at IS NULL AND status='active' ORDER BY name,id LIMIT 200
        `,[actor.tenantId]);
        const rows=await db.query<Intake>(`
          SELECT ${intakeFields} FROM hoa_accounting_intakes WHERE tenant_id=$1 ORDER BY created_at DESC,intake_id LIMIT 100
        `,[actor.tenantId]);
        return {units:lookup.rows,intakes:rows.rows.map(intakeView)};
      });
    },
    pin(actor:PropertyActor,id:string,asOf:string){
      return managed(actor,async db=>({receiptId:(await currentPin(db,actor.tenantId,id,asOf))?.transfer_id??null,asOf}));
    },
    open(actor:PropertyActor,id:string,unitId:string,asOf:string,receiptId:string){
      return managed(actor,async db=>{
        const exact=(i:Intake)=>i.unit_id===unitId&&i.as_of===asOf&&i.owner_receipt_id===receiptId;
        const prior=await intake(db,actor.tenantId,id,'plain');
        if(prior){if(!exact(prior))throw conflict();return {created:false,intake:intakeView(prior)};}
        const pin=await currentPin(db,actor.tenantId,unitId,asOf,true);
        if(!pin||pin.transfer_id!==receiptId)throw conflict();
        const stored=await db.query<Intake>(`
          INSERT INTO hoa_accounting_intakes(tenant_id,intake_id,unit_id,owner_account_id,owner_receipt_id,as_of)
          VALUES($1,$2,$3,$4,$5,$6::date) ON CONFLICT DO NOTHING RETURNING ${intakeFields}
        `,[actor.tenantId,id,unitId,pin.owner_user_id,receiptId,asOf]);
        if(stored.rows[0])return {created:true,intake:intakeView(stored.rows[0])};
        const raced=await intake(db,actor.tenantId,id,'plain');
        if(!raced||!exact(raced))throw conflict();
        return {created:false,intake:intakeView(raced)};
      });
    },
    read(actor:PropertyActor,id:string){
      return managed(actor,async db=>{
        const i=await intake(db,actor.tenantId,id);
        if(!i)throw missing();
        const all=await entries(db,actor.tenantId,id),sealed=all.filter(e=>e.sealed_at);
        const totals=sealed.reduce((acc,e)=>{
          if(e.kind==='obligation')acc.obligationEvidenceCents+=e.amount_cents;
          if(e.kind==='historical_credit')acc.historicalCreditCents+=e.amount_cents;
          if(e.kind==='reversal')acc.reversalEvidenceCents+=e.amount_cents;
          return acc;
        },{obligationEvidenceCents:0,historicalCreditCents:0,reversalEvidenceCents:0});
        return {intake:intakeView(i),entries:all.map(e=>({...entryView(i,e),canSeal:!e.sealed_at&&Boolean(e.author_id&&i.owner_account_id)
          &&e.author_id!==actor.userId&&i.owner_account_id!==actor.userId})),statement:{...totals,
          unmatchedEvidenceCents:totals.obligationEvidenceCents-totals.historicalCreditCents+totals.reversalEvidenceCents,entries:sealed.map(redacted)}};
      });
    },
    propose(actor:PropertyActor,id:string,key:string,input:Proposal){
      return managed(actor,async db=>{
        const i=await intake(db,actor.tenantId,id,'write');
        if(!i)throw missing();
        const all=await entries(db,actor.tenantId,id);
        const target=all.find(e=>e.entry_id===input.relatedId);
        const amount=input.kind==='reversal'?target?.amount_cents??null:input.amountCents;
        const prior=all.find(e=>e.entry_id===key);
        if(prior){
          if(prior.author_id!==actor.userId||prior.kind!==input.kind||prior.related_id!==input.relatedId||prior.amount_cents!==amount
            ||prior.method!==input.method||prior.source_ref!==input.sourceRef||prior.recorded_on!==input.recordedOn||prior.note!==input.note)throw conflict();
          return {created:false,entry:entryView(i,prior)};
        }
        if(!amount||all.length>=200)throw conflict();
        await checkPin(db,actor,i);
        const validDate=await db.query<{ok:boolean}>(`SELECT $1::date<=(now() AT TIME ZONE 'UTC')::date AS ok`,[input.recordedOn]);
        if(!validDate.rows[0]?.ok)throw conflict();
        if(input.kind!=='obligation'&&(!target?.sealed_at||target.kind!==(input.kind==='historical_credit'?'obligation':'historical_credit')||
          target.recorded_on>input.recordedOn))throw conflict();
        const added=await db.query<Entry>(`
          INSERT INTO hoa_accounting_evidence(tenant_id,intake_id,entry_id,kind,related_id,amount_cents,method,source_ref,recorded_on,note,author_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,$11) RETURNING ${entryFields}
        `,[actor.tenantId,id,key,input.kind,input.relatedId,amount,input.method,input.sourceRef,input.recordedOn,input.note,actor.userId]);
        return {created:true,entry:entryView(i,added.rows[0])};
      });
    },
    seal(actor:PropertyActor,id:string,key:string,snapshot:string){
      return managed(actor,async db=>{
        const i=await intake(db,actor.tenantId,id,'write');
        if(!i)throw missing();
        const all=await entries(db,actor.tenantId,id),e=all.find(row=>row.entry_id===key);
        if(!e)throw missing();
        if(digest(i,e)!==snapshot)throw conflict();
        if(e.sealed_at)return entryView(i,e);
        if(!e.author_id||!i.owner_account_id||e.author_id===actor.userId||i.owner_account_id===actor.userId)throw conflict();
        await checkPin(db,actor,i);
        const target=all.find(row=>row.entry_id===e.related_id);
        if(e.kind==='historical_credit'){
          const reversed=new Set(all.filter(row=>row.kind==='reversal'&&row.sealed_at).map(row=>row.related_id));
          const used=all.filter(row=>row.kind==='historical_credit'&&row.sealed_at&&row.related_id===target?.entry_id&&!reversed.has(row.entry_id))
            .reduce((sum,row)=>sum+row.amount_cents,0);
          if(!target?.sealed_at||target.kind!=='obligation'||used+e.amount_cents>target.amount_cents)throw conflict();
        }
        if(e.kind==='reversal'&&(!target?.sealed_at||target.kind!=='historical_credit'||e.amount_cents!==target.amount_cents||
          all.some(row=>row.kind==='reversal'&&row.sealed_at&&row.related_id===target.entry_id)))throw conflict();
        const sealed=await db.query<Entry>(`
          UPDATE hoa_accounting_evidence SET sealed_at=now(),sealed_by=$4,seal_hash=$5
          WHERE tenant_id=$1 AND intake_id=$2 AND entry_id=$3 RETURNING ${entryFields}
        `,[actor.tenantId,id,key,actor.userId,hash([snapshot,'sealed_internal_evidence'])]);
        return entryView(i,sealed.rows[0]);
      });
    },
  };
}
