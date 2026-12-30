import {z} from 'zod';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../../db.js';
import { latestAvailability, type Availability } from './food-register-availability.js';

import { registerMenuDefinition, type RegisterMenuDefinition } from '@operatoros/sdk/food-register-pricing';
export { registerMenuDefinition, type RegisterMenuDefinition };

type Menu = {
  id: string; stationId: string; definition: RegisterMenuDefinition;
  effectiveAt: string | Date; publishedAt: string | Date;
};
type Refusal = 'REGISTER_MENU_NOT_FOUND' | 'REGISTER_MENU_CONFLICT' |
  'REGISTER_MENU_QUICK_PICK_READ_ONLY' | 'REGISTER_MENU_REVIEW_CHANGED' | 'REGISTER_MENU_BASE_CHANGED' | 'REGISTER_MENU_TIME_TAKEN' | 'REGISTER_MENU_TIME_IN_PAST' | 'REGISTER_STATION_NOT_FOUND' | 'REGISTER_PRICE_REVISION_INVALID';

export class RegisterMenuError extends Error {
  constructor(readonly code: Refusal) { super(code); }
}
const columns = sql`m.id,m.station_id AS "stationId",m.definition,m.effective_at AS "effectiveAt",m.published_at AS "publishedAt"`;
const serialize = (menu: Menu) => ({
  ...menu, effectiveAt: new Date(menu.effectiveAt).toISOString(), publishedAt: new Date(menu.publishedAt).toISOString(),
});

type DraftGroup=RegisterMenuDefinition['items'][number]['modifierGroups'][number];
type EditionKey={tenant:string;actor:string;station:string;command:string;base:string|null};
const exactReview=(s:EditionKey,definition:RegisterMenuDefinition)=>createHash('sha256').update(JSON.stringify([
  'food-register-modifier-review-v1',s.tenant,s.actor,s.station,s.command,s.base,definition,
])).digest('hex');
const groupView=(g:DraftGroup|undefined)=>g?{name:g.name,minimum:g.minimum,maximum:g.maximum,
  options:g.options.map(o=>({id:o.id,name:o.name,cents:o.cents})).sort((x,y)=>x.id<y.id?-1:x.id>y.id?1:0)}:null;
export function describeModifierChanges(base:RegisterMenuDefinition|null,draft:RegisterMenuDefinition){
  const previous=new Map((base?.items??[]).map(i=>[i.id,i])), next=new Map(draft.items.map(i=>[i.id,i]));
  const changes=[];
  for(const itemId of new Set([...previous.keys(),...next.keys()])){
    const oldItem=previous.get(itemId),newItem=next.get(itemId);
    const left=new Map((oldItem?.modifierGroups??[]).map(g=>[g.id,g])),right=new Map((newItem?.modifierGroups??[]).map(g=>[g.id,g]));
    for(const groupId of new Set([...left.keys(),...right.keys()])){
      const before=groupView(left.get(groupId)),after=groupView(right.get(groupId));
      if(JSON.stringify(before)!==JSON.stringify(after))changes.push({itemId,groupId,itemName:(newItem??oldItem)!.name,before,after});
    }
  }
  return changes;
}
export async function reviewRegisterMenuModifiers(s:EditionKey,definition:RegisterMenuDefinition,allowQuickPickWrite=false){
  if(!allowQuickPickWrite&&definition.items.some(item=>item.quickPickBadge))throw new RegisterMenuError('REGISTER_MENU_QUICK_PICK_READ_ONLY');
  return db.transaction(async tx=>{
    const station=await tx.execute(sql`SELECT id FROM food_register_stations WHERE tenant_id=${s.tenant} AND id=${s.station} FOR SHARE`);
    if(!station.rows.length)throw new RegisterMenuError('REGISTER_STATION_NOT_FOUND');
    const active=(await tx.execute<Pick<Menu,'id'|'definition'>>(sql`SELECT id,definition FROM food_register_menus
      WHERE tenant_id=${s.tenant} AND station_id=${s.station} AND effective_at<=clock_timestamp() ORDER BY effective_at DESC LIMIT 1`)).rows[0];
    if((active?.id??null)!==s.base)throw new RegisterMenuError('REGISTER_MENU_BASE_CHANGED');
    const changes=describeModifierChanges(active?.definition??null,definition);
    return {base:s.base,draftId:s.command,digest:exactReview(s,definition),changeCount:changes.length,
      canPublishReviewed:changes.length<=60,changes:changes.slice(0,60)};
  });
}

export async function publishRegisterMenu(tenant: string, actor: string, station: string, menu: string, definition: RegisterMenuDefinition, expectedBase?: string|null, reviewDigest?:string,allowQuickPickWrite=false) {
  return db.transaction(tx=>publishRegisterMenuInTx(tx,tenant,actor,station,menu,definition,expectedBase,reviewDigest,allowQuickPickWrite));
}
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
async function publishRegisterMenuInTx(tx:Tx,tenant:string,actor:string,station:string,menu:string,definition:RegisterMenuDefinition,expectedBase?:string|null,reviewDigest?:string,allowQuickPickWrite=false){
    const scope = await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${tenant} AND id=${station} FOR UPDATE`);
    if (!scope.rows.length) throw new RegisterMenuError('REGISTER_STATION_NOT_FOUND');
    if(reviewDigest!==undefined&&(expectedBase===undefined||
      exactReview({tenant,actor,station,command:menu,base:expectedBase},definition)!==reviewDigest))
      throw new RegisterMenuError('REGISTER_MENU_REVIEW_CHANGED');
    const serialized = JSON.stringify(definition);
    const prior = await tx.execute<Menu & { matches: boolean }>(sql`SELECT ${columns},m.definition=${serialized}::jsonb AS matches
      FROM food_register_menus m WHERE m.tenant_id=${tenant} AND m.station_id=${station} AND m.id=${menu}`);
    const saved = prior.rows[0];
    if (saved) {
      const { matches, ...menuValue } = saved;
      if (!matches) throw new RegisterMenuError('REGISTER_MENU_CONFLICT');
      return { created: false, value: serialize(menuValue) };
    }
    // Readers and exact recorded command replays are always compatible.
    // New marked definitions are not persisted until a selected writer pilot exists.
    if(!allowQuickPickWrite&&definition.items.some(item=>item.quickPickBadge))throw new RegisterMenuError('REGISTER_MENU_QUICK_PICK_READ_ONLY');
    if(expectedBase!==undefined) {
      const active=await tx.execute<Pick<Menu,'id'|'definition'>>(sql`SELECT id,definition FROM food_register_menus
        WHERE tenant_id=${tenant} AND station_id=${station} AND effective_at<=clock_timestamp()
        ORDER BY effective_at DESC LIMIT 1`);
      if((active.rows[0]?.id??null)!==expectedBase)throw new RegisterMenuError('REGISTER_MENU_BASE_CHANGED');
      if(reviewDigest!==undefined&&describeModifierChanges(active.rows[0]?.definition??null,definition).length>60)
        throw new RegisterMenuError('REGISTER_MENU_REVIEW_CHANGED');
    }
    const timing = await tx.execute<{ isFuture: boolean }>(sql`SELECT
      (${definition.effectiveAt}::timestamptz IS NULL OR ${definition.effectiveAt}::timestamptz > clock_timestamp()) AS "isFuture"`);
    if (!timing.rows[0]?.isFuture) throw new RegisterMenuError('REGISTER_MENU_TIME_IN_PAST');
    const inserted = await tx.execute<Menu>(sql`INSERT INTO food_register_menus AS m
      (tenant_id,station_id,id,definition,effective_at,published_by)
      VALUES (${tenant},${station},${menu},${serialized}::jsonb,coalesce(${definition.effectiveAt}::timestamptz,clock_timestamp()),${actor})
      ON CONFLICT (tenant_id,station_id,effective_at) DO NOTHING RETURNING ${columns}`);
    if (!inserted.rows[0]) throw new RegisterMenuError('REGISTER_MENU_TIME_TAKEN');
    return { created: true, value: serialize(inserted.rows[0]) };
}

const priceEntry=z.object({itemId:z.string().regex(/^[A-Za-z0-9_-]{1,48}$/),variantId:z.string().regex(/^[A-Za-z0-9_-]{1,48}$/),
  previousCents:z.number().int().min(1).max(999999999),priceCents:z.number().int().min(1).max(999999999)}).strict().refine(v=>v.previousCents!==v.priceCents);
export const registerPriceRevisionInput=z.object({baseMenuId:z.string().uuid(),reviewed:z.literal(true),
  changes:z.array(priceEntry).min(1).max(30).refine(v=>new Set(v.map(e=>JSON.stringify([e.itemId,e.variantId]))).size===v.length)
    .transform(v=>[...v].sort((a,b)=>a.itemId.localeCompare(b.itemId)||a.variantId.localeCompare(b.variantId)))}).strict();
type PriceInput=z.infer<typeof registerPriceRevisionInput>;
const priceKind='private_food_exact_menu_price_revision_v1';
const priceRecord=z.object({actorId:z.string().uuid(),stationId:z.string().uuid(),input:registerPriceRevisionInput}).strict();
export async function publishRegisterPriceRevision(tenant:string,actor:string,station:string,command:string,input:PriceInput,allowQuickPickWrite:boolean,delegatedManager:boolean){
 return db.transaction(async tx=>{
  const lock=await tx.execute(sql`SELECT id FROM food_register_stations WHERE tenant_id=${tenant} AND id=${station} FOR UPDATE`);
  if(!lock.rows.length)throw new RegisterMenuError('REGISTER_STATION_NOT_FOUND');
  const member=(await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
    WHERE m.tenant_id=${tenant} AND m.user_id=${actor} AND (m.role IN ('owner','admin') OR (${delegatedManager} AND m.role='member')) FOR SHARE OF m,u`)).rows[0];
  if(!member)throw new RegisterMenuError('REGISTER_STATION_NOT_FOUND');
  if(member.role==='member'&&!(await tx.execute(sql`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
    WHERE a.tenant_id=${tenant} AND a.user_id=${actor} AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL AND a.access_level IN ('manager','module_admin') FOR SHARE OF a`)).rows.length)
    throw new RegisterMenuError('REGISTER_STATION_NOT_FOUND');
  const saved=(await tx.execute<{actorId:string;version:number;status:string;data:unknown}>(sql`SELECT created_by_user_id AS "actorId",version,status,data
    FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='food-truck-ops' AND item_type=${priceKind} AND id=${command} AND deleted_at IS NULL`)).rows[0];
  const parsed=saved?priceRecord.safeParse(saved.data):null;
  if(saved&&(!parsed?.success||saved.actorId!==actor||saved.status!=='recorded'||saved.version!==1||parsed.data.actorId!==actor||
    parsed.data.stationId!==station||JSON.stringify(parsed.data.input)!==JSON.stringify(input)))throw new RegisterMenuError('REGISTER_MENU_CONFLICT');
  const nativeExists=(await tx.execute(sql`SELECT 1 FROM food_register_menus WHERE tenant_id=${tenant} AND station_id=${station} AND id=${command}`)).rows.length>0;
  if(nativeExists!==!!saved)throw new RegisterMenuError('REGISTER_MENU_CONFLICT');
  const source=(await tx.execute<Pick<Menu,'definition'>>(sql`SELECT definition FROM food_register_menus WHERE tenant_id=${tenant} AND station_id=${station} AND id=${input.baseMenuId}`)).rows[0];
  if(!source)throw new RegisterMenuError('REGISTER_MENU_NOT_FOUND');
  const original=registerMenuDefinition.safeParse(source.definition);
  if(!original.success)throw new RegisterMenuError('REGISTER_PRICE_REVISION_INVALID');
  const definition={...original.data,effectiveAt:null};
  for(const change of input.changes){
   const variant=definition.items.find(i=>i.id===change.itemId)?.variants.find(v=>v.id===change.variantId);
   if(!variant||variant.priceCents!==change.previousCents)throw new RegisterMenuError('REGISTER_MENU_BASE_CHANGED');
   variant.priceCents=change.priceCents;
  }
  const exact=registerMenuDefinition.safeParse(definition);
  if(!exact.success)throw new RegisterMenuError('REGISTER_PRICE_REVISION_INVALID');
  const result=await publishRegisterMenuInTx(tx,tenant,actor,station,command,exact.data,input.baseMenuId,undefined,allowQuickPickWrite);
  if(result.created===!!saved)throw new RegisterMenuError('REGISTER_MENU_CONFLICT');
  if(!saved){
   const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${command},${tenant},${actor},'food-truck-ops',${priceKind},'Private exact menu price revision','recorded',${JSON.stringify({actorId:actor,stationId:station,input})}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING id`);
   if(marker.rows.length!==1)throw new RegisterMenuError('REGISTER_MENU_CONFLICT');
  }
  return {created:result.created,value:{commandId:command,baseMenuId:input.baseMenuId,stationId:station,changes:input.changes,menu:result.value}};
 });
}

export async function readActiveRegisterMenu(tenant: string, actor: string, manager: boolean, station: string) {
  const result = await db.execute<Menu & {availability:Availability[]}>(sql`
    WITH active AS (
      SELECT m.* FROM food_register_menus m JOIN food_register_stations s ON s.tenant_id=m.tenant_id AND s.id=m.station_id
      WHERE m.tenant_id=${tenant} AND m.station_id=${station} AND (${manager} OR s.cashier_id=${actor})
        AND m.effective_at <= statement_timestamp() ORDER BY m.effective_at DESC LIMIT 1
    )
    SELECT ${columns},COALESCE((
      SELECT json_agg(jsonb_build_object('itemId',item->>'id','soldOut',state.sold_out,'revision',state.revision) ||
        CASE WHEN state.menu_id=m.id AND state.counted_units IS NOT NULL THEN
          jsonb_build_object('countedUnits',state.counted_units,'countedAt',state.recorded_at)
        ELSE '{}'::jsonb END ORDER BY item->>'id')
      FROM jsonb_array_elements(m.definition->'items') AS item
      CROSS JOIN LATERAL (${latestAvailability(sql`m.tenant_id`,sql`m.station_id`,sql`item->>'id'`)}) state
    ),'[]'::json) AS availability FROM active m`);
  if (!result.rows[0]) throw new RegisterMenuError('REGISTER_MENU_NOT_FOUND');
  return serialize(result.rows[0]);
}
