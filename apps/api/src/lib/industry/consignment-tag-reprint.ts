import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {matchesOriginalIntakeSnapshot} from './consignment-intake-condition.js';
import {ownedIntakeBasisMatches,type OwnedIntakeLine} from './consignment-owned-intake.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';

const moduleSlug='consignment',stockType='industry_v1:stock_item',ownedType='industry_v1:owned_stock_item';
type Input={id:string;version:number;sku:string;markdownApplicationId?:string};
type Stock={id:string;version:number;title:string;status:string;data:Record<string,unknown>};
const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const versionValid=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=1&&v<=2147483647;
export function parseStockTagSnapshot(raw:unknown):Input|null{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const d=raw as Record<string,unknown>;
  const bound=Object.hasOwn(d,'markdownApplicationId');
  if(Object.keys(d).length!==(bound?4:3)||
    (bound&&(typeof d.markdownApplicationId!=='string'||!idPattern.test(d.markdownApplicationId))))return null;
  if(typeof d.id!=='string'||!idPattern.test(d.id)||!versionValid(d.version)||typeof d.sku!=='string'||
      !d.sku.trim()||d.sku.length>48||!/^[\x20-\x7E]+$/.test(d.sku))return null;
  return {id:d.id,version:d.version,sku:d.sku,...(bound?{markdownApplicationId:String(d.markdownApplicationId)}:{})};
}
export function validateStockTagSnapshot(input:Input,rows:ReadonlyArray<Stock>,markdown?:Record<string,unknown>){
  if(input.markdownApplicationId&&!markdown)return null;
  if(rows.length!==1)return null;
  const row=rows[0],askingCents=row.data.askingPriceCents;
  if(row.id!==input.id||row.version!==input.version||row.data.sku!==input.sku||
    !['received','on_floor'].includes(row.status)||typeof askingCents!=='number'||!Number.isSafeInteger(askingCents)||
    askingCents<1||askingCents>99_999_999)return null;
  if(markdown&&(row.status!=='on_floor'||markdown.stockId!==row.id||markdown.newVersion!==row.version||
    !versionValid(markdown.priorVersion)||markdown.priorVersion+1!==row.version||markdown.newCents!==askingCents||
    typeof markdown.oldCents!=='number'||!Number.isSafeInteger(markdown.oldCents)||markdown.oldCents<=askingCents||markdown.oldCents>99_999_999))return null;
  return {id:row.id,version:row.version,sku:input.sku,title:row.title,askingCents};
}
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
async function resolveOwnedTag(tx:Tx,tenantId:string,input:Input,intakeId?:string){
 const key=input.sku.trim().toUpperCase(),scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt)];
      const rows=await tx.select().from(items).where(and(...scope,inArray(items.itemType,[stockType,ownedType]),
        sql`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g')) = ${key}`)).limit(2);
      const item=rows[0];
      if(rows.length!==1||!item||item.itemType!==ownedType||item.status!=='received'||item.id!==input.id||item.version!==input.version||item.data.sku!==input.sku||
        typeof item.data.ownedIntakeId!=='string'||!idPattern.test(item.data.ownedIntakeId)||(intakeId!==undefined&&item.data.ownedIntakeId!==intakeId))return null;
      const [receipt]=await tx.select().from(items).where(and(...scope,eq(items.itemType,'industry_v1:owned_intake'),eq(items.id,item.data.ownedIntakeId),eq(items.status,'recorded'))).limit(1);
      if(!receipt||receipt.version!==1||receipt.createdByUserId!==item.createdByUserId)return null;
      let original:OwnedIntakeLine|undefined;
      try{
        const lines=JSON.parse(String(receipt.data.receiptRows)),requested=JSON.parse(String(receipt.data.requestedRows));
        if(Array.isArray(lines)&&Array.isArray(requested)&&lines.length===requested.length&&lines.length===receipt.data.itemCount&&new Set(lines.map(l=>l.id)).size===lines.length&&
          lines.every((l,i)=>Object.entries(requested[i]).every(([k,v])=>l[k]===v)))original=lines.find(l=>l.id===item.id);
      }catch{return null;}
      if(!original||!ownedIntakeBasisMatches(item,receipt.id,receipt.data,original))return null;
      if(item.version>1){
        const last=item.data.lastOwnedMovementId;if(typeof last!=='string'||!idPattern.test(last))return null;
        const [movement]=await tx.select().from(items).where(and(...scope,eq(items.itemType,'industry_v1:owned_stock_movement'),eq(items.id,last),eq(items.status,'recorded'))).limit(1);
        if(!movement||movement.version!==1||movement.data.stockId!==item.id||movement.data.intakeId!==receipt.id||movement.data.newVersion!==item.version||movement.data.newStatus!==item.status||movement.data.destination!==item.data.binCode||movement.data.condition!==item.data.condition)return null;
      }
      // No price, acquisition cost, consignor or checkout authorization is exposed on a custody tag.
      return {id:item.id,version:item.version,sku:input.sku,title:item.title,ownership:'shop_owned',bin:item.data.binCode,condition:item.data.condition,checkoutAllowed:false};
}

export function registerConsignmentTagReprint(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.post('/v1/modules/consignment/industry-operations/tag-reprint',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(moduleSlug),requireTenantModuleWriteAccess],bodyLimit:1024,
  },async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const input=parseStockTagSnapshot(request.body);
    if(!input)return reply.code(400).send({error:'Use an exact stock tag and current item version.'});
    if(input.markdownApplicationId&&!hasManagerAccess(request))return reply.code(403).send({error:'Replacement tags from markdown history require manager access.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    // Includes sold and other retained stages so an older indistinguishable physical barcode blocks printing.
    // Bound receipt and printable tag must agree in one read snapshot, without modifying or locking stock.
    const key=input.sku.trim().toUpperCase(),scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt)];
    const resolve=async(store:Pick<typeof db,'select'>)=>{
      const rows=await store.select({id:items.id,version:items.version,title:items.title,status:items.status,
        data:items.data,itemType:items.itemType}).from(items).where(and(...scope,inArray(items.itemType,[stockType,ownedType]),
          sql`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g')) = ${key}`)).limit(2);
      if(rows.length!==1||rows[0].itemType!==stockType)return null;
      if(!input.markdownApplicationId)return validateStockTagSnapshot(input,rows);
      const [receipt]=await store.select({data:items.data}).from(items).where(and(...scope,
        eq(items.id,input.markdownApplicationId),eq(items.itemType,'industry_v1:markdown_application'),eq(items.status,'applied'))).limit(1);
      return validateStockTagSnapshot(input,rows,receipt?.data);
    };
    const tag=input.markdownApplicationId?await db.transaction(resolve,{isolationLevel:'repeatable read',accessMode:'read only'}):await resolve(db);
    return tag??reply.code(409).send({code:'CONSIGNMENT_TAG_NOT_CURRENT',error:'No unique current printable tag. Refresh inventory and verify the item and barcode.'});
  });
  app.post('/v1/modules/consignment/industry-operations/owned-tag-reprint',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(moduleSlug),requireTenantModuleWriteAccess],bodyLimit:1024,
  },async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Shop-owned custody tags require manager access.'});
    const input=parseStockTagSnapshot(request.body);
    if(!input||input.markdownApplicationId)return reply.code(400).send({error:'Use an exact shop-owned tag and current item version.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    const result=await db.transaction(tx=>resolveOwnedTag(tx,tenantId,input),{isolationLevel:'repeatable read',accessMode:'read only'});
    return result??reply.code(409).send({error:'No unique current owned custody tag. Refresh and verify acquisition and location.'});
  });
  // One physical print station can handle mixed ownership without making owned stock saleable.
  app.post('/v1/modules/consignment/industry-operations/mixed-tag-print-batch',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(moduleSlug),requireTenantModuleWriteAccess],bodyLimit:4096,
  },async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'A manager must review mixed custody and floor tags.'});
    const body=request.body as Record<string,unknown>|null;
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==3||body.reviewed!==true||!['thermal','standard'].includes(String(body.format))||!Array.isArray(body.selection)||body.selection.length<2||body.selection.length>8)return reply.code(400).send({error:'Review two to eight exact floor or custody tags.'});
    const chosen:Array<{input:Input;ownership:'consigned'|'shop_owned';askingCents?:number}>=[];
    for(const raw of body.selection){if(!raw||typeof raw!=='object'||Array.isArray(raw))return reply.code(400).send({error:'Choose exact original labels.'});const {ownership,askingCents,...tag}=raw as Record<string,unknown>,input=parseStockTagSnapshot(tag),priced=Object.hasOwn(raw,'askingCents');
      if(!input||input.markdownApplicationId||!(body.format==='thermal'?/^[A-Z0-9. $/+%\-]{1,20}$/:/^[A-Z0-9. $/+%\-]{1,32}$/).test(input.sku.trim().toUpperCase())||!['consigned','shop_owned'].includes(String(ownership))||(ownership==='shop_owned'&&priced)||(ownership==='consigned'&&(!priced||typeof askingCents!=='number'||!Number.isSafeInteger(askingCents)||askingCents<1||askingCents>99_999_999)))return reply.code(400).send({error:'Match each original ownership and current floor price; custody tags carry no sale price.'});
      chosen.push({input,ownership:ownership as 'consigned'|'shop_owned',...(typeof askingCents==='number'?{askingCents}:{})});}
    if(new Set(chosen.map(c=>c.input.id)).size!==chosen.length||new Set(chosen.map(c=>c.input.sku.trim().toUpperCase())).size!==chosen.length||!chosen.some(c=>c.ownership==='consigned')||!chosen.some(c=>c.ownership==='shop_owned'))return reply.code(400).send({error:'Choose distinct original tags including both ownership types.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext,scope=[eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt)];
    const lines=await db.transaction(async tx=>{const result=[];for(const c of chosen){if(c.ownership==='shop_owned'){const tag=await resolveOwnedTag(tx,tenantId,c.input);if(!tag)return null;result.push(tag);continue;}
      const key=c.input.sku.trim().toUpperCase(),rows=await tx.select().from(items).where(and(...scope,inArray(items.itemType,[stockType,ownedType]),sql`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g')) = ${key}`)).limit(2);
      const tag=validateStockTagSnapshot(c.input,rows);if(!tag||rows[0].itemType!==stockType||rows[0].status!=='on_floor'||tag.askingCents!==c.askingCents)return null;
      result.push({...tag,ownership:'consigned',checkoutAllowed:true});}return result;},{isolationLevel:'repeatable read',accessMode:'read only'});
    return lines?{lines}:reply.code(409).send({error:'At least one original floor tag, price or owned custody basis changed or is ambiguous. Nothing was prepared for printing.'});
  });
  // Receiving staff need attachable labels before the original physical handoff.
  // This is a custody-only document, never a floor release or checkout tag.
  app.post('/v1/modules/consignment/industry-operations/intake-custody-labels',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(moduleSlug),requireTenantModuleWriteAccess],bodyLimit:4096,
  },async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Receiving custody labels require manager access.'});
    const body=request.body as Record<string,unknown>|null;
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==5||
      typeof body.batchId!=='string'||!idPattern.test(body.batchId)||!versionValid(body.batchVersion)||
      body.reviewed!==true||!['standard','thermal','letter','wide128'].includes(String(body.format))||
      !Array.isArray(body.selection)||body.selection.length<1||body.selection.length>8)
      return reply.code(400).send({error:'Review one to eight exact original received tags.'});
    const selection=body.selection.map(parseStockTagSnapshot),format=String(body.format);
    if(selection.some(r=>!r||r.markdownApplicationId||(format==='wide128'?(!/^[\x20-\x7e]{1,48}$/.test(r.sku)||r.sku.trim()!==r.sku):!(format==='standard'?/^[A-Z0-9. $/+%\-]{1,32}$/:/^[A-Z0-9. $/+%\-]{1,20}$/).test(r.sku)))||
      new Set(selection.map(r=>r?.id)).size!==selection.length||new Set(selection.map(r=>r?.sku.trim().toUpperCase())).size!==selection.length)
      return reply.code(400).send({error:'Use distinct exact tags that fit the selected label format.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    const lines=await db.transaction(async tx=>{
      const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt)];
      const [batch]=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:batch_intake'),eq(items.id,String(body.batchId)),eq(items.status,'recorded'))).limit(1);
      if(!batch||batch.version!==body.batchVersion||batch.version!==1)return null;
      const result=[];
      for(const input of selection){
        if(!input)return null;
        const rows=await tx.select().from(items).where(and(...lane,inArray(items.itemType,[stockType,ownedType]),
          sql`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g')) = ${input.sku.trim().toUpperCase()}`)).limit(2);
        const item=rows[0];
        if(rows.length!==1||!item||item.itemType!==stockType||item.status!=='received'||item.id!==input.id||item.version!==input.version||
          item.data.sku!==input.sku||!matchesOriginalIntakeSnapshot(batch,{batchId:batch.id,batchVersion:batch.version},item))return null;
        const originals=JSON.parse(String(batch.data.receiptRows)) as Array<Record<string,unknown>>,original=originals.find(line=>line.id===item.id);
        if(!original||original.title!==item.title||typeof item.title!=='string'||!item.title.trim()||/[\x00-\x1f\x7f]/.test(item.title))return null;
        result.push({id:item.id,version:item.version,sku:input.sku,title:item.title,condition:item.data.batchCondition,checkoutAllowed:false});
      }
      return result;
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    return lines?{batchId:body.batchId,batchVersion:body.batchVersion,...(format==='wide128'?{format}:{}),lines}:reply.code(409).send({error:'At least one original receiving tag or custody basis changed or is ambiguous. Nothing was prepared for printing.'});
  });
  // Manual single-item intake has no batch receipt. Select actual current
  // receiving tags together before physical placement; never print a sale price.
  app.post('/v1/modules/consignment/industry-operations/manual-receiving-labels',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(moduleSlug),requireTenantModuleWriteAccess],bodyLimit:4096,
  },async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Receiving custody labels require manager access.'});
    const body=request.body as Record<string,unknown>|null;
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==3||body.reviewed!==true||!['thermal','standard','letter','wide128'].includes(String(body.format))||!Array.isArray(body.selection)||body.selection.length<1||body.selection.length>8)return reply.code(400).send({error:'Review one to eight exact manual receiving tags.'});
    const format=String(body.format),selection=body.selection.map(parseStockTagSnapshot);
    if(selection.some(r=>!r||r.markdownApplicationId||(format==='wide128'?(!/^[\x20-\x7e]{1,48}$/.test(r.sku)||r.sku.trim()!==r.sku):!(format==='standard'?/^[A-Z0-9. $/+%\-]{1,32}$/:/^[A-Z0-9. $/+%\-]{1,20}$/).test(r.sku.trim().toUpperCase())))||new Set(selection.map(r=>r?.id)).size!==selection.length||new Set(selection.map(r=>r?.sku.trim().toUpperCase())).size!==selection.length)return reply.code(400).send({error:'Select distinct original tags that fit the chosen format.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    const lines=await db.transaction(async tx=>{
      const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,moduleSlug),isNull(items.deletedAt)],result=[];
      for(const input of selection){
        if(!input)return null;
        const rows=await tx.select().from(items).where(and(...lane,inArray(items.itemType,[stockType,ownedType]),sql`upper(regexp_replace(${items.data}->>'sku','^[[:space:]]+|[[:space:]]+$','','g'))=${input.sku.trim().toUpperCase()}`)).limit(2);
        const row=rows[0],tag=validateStockTagSnapshot(input,rows);
        if(!tag||!row||row.itemType!==stockType||row.status!=='received'||row.data.batchIntakeId||row.data.intakeSplitExceptionId||row.data.binCode!=null||row.data.binTransferId!=null||row.data.saleCents!==null||typeof row.data.consignorId!=='string'||!idPattern.test(row.data.consignorId)||!row.title.trim()||/[\x00-\x1f\x7f]/.test(row.title))return null;
        const [party]=await tx.select({id:items.id}).from(items).where(and(...lane,eq(items.itemType,'industry_v1:consignor'),eq(items.id,row.data.consignorId))).limit(1);
        if(!party)return null;
        result.push({id:tag.id,version:tag.version,sku:tag.sku,title:tag.title,checkoutAllowed:false});
      }
      return result;
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    return lines?{format,lines}:reply.code(409).send({error:'At least one current original manual receiving tag changed, was placed or is ambiguous. Nothing was prepared for printing.'});
  });
  // Original acquisition cohort, all current custody tags proven together in one read snapshot.
  app.post('/v1/modules/consignment/industry-operations/owned-tag-print-batch',{
    preHandler:[requireTenantMember,requireTenantModuleAccess(moduleSlug),requireTenantModuleWriteAccess],bodyLimit:4096,
  },async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Shop-owned custody tags require manager access.'});
    const body=request.body as Record<string,unknown>|null;
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==3||typeof body.intakeId!=='string'||!idPattern.test(body.intakeId)||body.reviewed!==true||!Array.isArray(body.selection)||body.selection.length<2||body.selection.length>8)return reply.code(400).send({error:'Review two to eight original owned custody tags.'});
    const selected=body.selection.map(parseStockTagSnapshot);
    if(selected.some(r=>!r||r.markdownApplicationId)||new Set(selected.map(r=>r?.id)).size!==selected.length||new Set(selected.map(r=>r?.sku.trim().toUpperCase())).size!==selected.length)return reply.code(400).send({error:'Choose distinct exact custody tags.'});
    const {tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    const lines=await db.transaction(async tx=>{const tags=[];for(const input of selected){if(!input)return null;const tag=await resolveOwnedTag(tx,tenantId,input,String(body.intakeId));if(!tag)return null;tags.push(tag);}return tags;},{isolationLevel:'repeatable read',accessMode:'read only'});
    return lines?{intakeId:body.intakeId,lines}:reply.code(409).send({error:'At least one original tag, acquisition or current custody location changed. Nothing was prepared for printing.'});
  });
}
