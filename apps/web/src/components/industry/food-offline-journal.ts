import { quoteRegisterMenuSelection, registerMenuDefinition, type RegisterMenuDefinition } from '@operatoros/sdk/food-register-pricing';

// Local pilot primitive only. No UI should offer cash capture until the
// exact offline shell, durable storage and server enrollment are all proven.
type Scope = {tenant:string;actor:string;drawer:string};
type Line = {itemId:string;variantId:string;quantity:number;modifierIds:string[]};
type Sale = {orderId:string;expectedTotalCents:number;receivedCents:number;tipCents:number;lines:Line[]};
type Grant = {grantId:string;menuId:string;stationId:string;definition:RegisterMenuDefinition;soldOutItemIds:string[];expiresAt:string};
type Selection=Pick<Sale,'lines'|'tipCents'>;
type Draft={revision:number;lines:Line[]};
type Enrollment = {grantId:string;expectedMenuId:string;devicePublicKey:string;signature:string};
type Receipt = {grantId:string;sales:Array<{orderId:string;receiptId:string;appliedCents:number;changeCents:number}>};
type Entry = {
  key:string; privateKey:CryptoKey; enrollment:Enrollment; stationId:string; grant?:Grant;
  sales:Sale[]; lastCaptureAt:number; serialized?:string; receipt?:Receipt;
  handoff?:{sale:Sale;startedAt:number};
  draft?:Draft;
};

const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ITEM=/^[a-zA-Z0-9_-]{1,48}$/;
const DB='operatoros-food-register-cash-journal';
const STORE='v1';
const maxSales=40, maxLines=200, maxBytes=131072;
const serialize=(value:unknown)=>JSON.stringify(value);
const b64=(bytes:ArrayBuffer)=>btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const signed=(key:CryptoKey,fields:unknown[])=>crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,
  new TextEncoder().encode(serialize(fields))).then(b64);
const cents=(value:number,minimum=1)=>Number.isSafeInteger(value)&&value>=minimum&&value<=999_999_999;
const ids=(s:Scope)=>[s.tenant,s.actor,s.drawer];
function failure(code:string):never {throw new Error(code);}

function openJournal():Promise<IDBDatabase> {
  return new Promise((resolve,reject)=>{
    const pending=indexedDB.open(DB,1);
    pending.onupgradeneeded=()=>pending.result.createObjectStore(STORE,{keyPath:'key'});
    pending.onerror=()=>reject(new Error('JOURNAL_STORAGE_UNAVAILABLE'));
    pending.onblocked=()=>reject(new Error('JOURNAL_STORAGE_UNAVAILABLE'));
    pending.onsuccess=()=>{
      const db=pending.result;
      db.onversionchange=()=>db.close();
      resolve(db);
    };
  });
}

function read(db:IDBDatabase,key:string):Promise<Entry|undefined> {
  return new Promise((resolve,reject)=>{
    const query=db.transaction(STORE,'readonly').objectStore(STORE).get(key);
    query.onerror=()=>reject(new Error('JOURNAL_READ_FAILED'));
    query.onsuccess=()=>resolve(query.result as Entry|undefined);
  });
}

function persist(db:IDBDatabase,entry:Entry):Promise<void> {
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(STORE,'readwrite',{durability:'strict'});
    tx.onabort=()=>reject(new Error('JOURNAL_NOT_SAVED'));
    tx.onerror=()=>reject(new Error('JOURNAL_NOT_SAVED'));
    tx.oncomplete=()=>resolve();
    if(tx.durability!=='strict'){tx.abort();return;}
    tx.objectStore(STORE).put(entry);
  });
}

function normalizeLines(lines:Line[],grant:Grant,allowEmpty=false):Line[]{
  if(!Array.isArray(lines)||lines.length>50||!allowEmpty&&!lines.length)failure('INVALID_SALE');
  return lines.map(line=>{
    if(!line||typeof line!=='object')failure('INVALID_SALE');
    const {itemId,variantId,quantity,modifierIds}=line;
    if(typeof itemId!=='string'||typeof variantId!=='string'||!ITEM.test(itemId)||!ITEM.test(variantId)||!Number.isInteger(quantity)||quantity<1||quantity>100||
      grant.soldOutItemIds.includes(itemId)||!Array.isArray(modifierIds)||modifierIds.length>64||
      modifierIds.some(value=>typeof value!=='string'||!ITEM.test(value)))failure('INVALID_SALE');
    return {itemId,variantId,quantity,modifierIds:[...modifierIds].sort()};
  });
}
function normalizeSale(input:Sale,grant:Grant):Sale {
  if(!UUID.test(input.orderId)||!cents(input.expectedTotalCents)||!cents(input.receivedCents)||
    input.receivedCents<input.expectedTotalCents||!cents(input.tipCents,0))failure('INVALID_SALE');
  const lines=normalizeLines(input.lines,grant);
  return {orderId:input.orderId,expectedTotalCents:input.expectedTotalCents,receivedCents:input.receivedCents,
    tipCents:input.tipCents,lines};
}
function currentDraft(e:Entry):Draft {
  if(!e.grant)failure('JOURNAL_NOT_OPEN');
  if(e.draft===undefined)return {revision:0,lines:[]};
  if(!e.draft||!Number.isSafeInteger(e.draft.revision)||e.draft.revision<0||e.draft.revision>=Number.MAX_SAFE_INTEGER)failure('DRAFT_UNAVAILABLE');
  const lines=normalizeLines(e.draft.lines,e.grant,true);
  if(serialize(lines)!==serialize(e.draft.lines))failure('DRAFT_UNAVAILABLE');
  if(lines.length)price({tipCents:0,lines},e.grant);
  return {revision:e.draft.revision,lines};
}

function price(input:Selection,grant:Grant) {
  if(!grant.definition)failure('JOURNAL_NOT_OPEN');
  if(!Array.isArray(input.lines)||input.lines.length>50||input.lines.some(line=>grant.soldOutItemIds.includes(line.itemId)))
    failure('INVALID_SALE');
  try { return quoteRegisterMenuSelection(grant.definition,input); }
  catch { return failure('INVALID_SALE'); }
}

function batchPayload(grant:Grant,sales:Sale[],signature:string) {
  return {grantId:grant.grantId,menuId:grant.menuId,complete:true,sales,signature};
}

type Journal = {
  inspect:()=>Promise<{state:'missing'|'prepared'|'active'|'handoff_pending'|'sealed'|'settled';orderIds:string[];pendingOrderId?:string}>;
  readRecovery:()=>Promise<{sale:Sale|null;receipt:Receipt|null}>;
  beginHandoff:(sale:Sale,expectedDraftRevision?:number)=>Promise<'collect'|'pending'|'recorded'>;
  readDraft:()=>Promise<Draft>;
  replaceDraft:(expectedRevision:number,lines:Line[])=>Promise<Draft>;
  prepare:(menuId:string,grantId:string,stationId:string)=>Promise<Enrollment>;
  readMenu:()=>Promise<Pick<Grant,'menuId'|'stationId'|'definition'|'soldOutItemIds'>>;
  quote:(input:Selection)=>Promise<ReturnType<typeof price>>;
  confirm:(grant:Grant)=>Promise<void>;
  record:(sale:Sale)=>Promise<{sequence:number;replayed:boolean}>;
  seal:(confirmedOrderIds:readonly string[])=>Promise<string>;
  confirmReceipt:(receipt:Receipt)=>Promise<void>;
};

/**
 * Web Locks has no timeout, takeover or shared fallback here. The owner holds
 * it across every awaited IndexedDB/signature operation. The whole drawer is
 * exclusive even if another local tab supplies a different user ID. Same-
 * browser ownership does not grant server permission to reconcile.
 */
export async function withOfflineCashJournal<T>(inputScope:Scope,run:(journal:Journal)=>Promise<T>):Promise<T> {
  const scope={tenant:inputScope.tenant,actor:inputScope.actor,drawer:inputScope.drawer};
  if(!ids(scope).every(id=>UUID.test(id)))failure('JOURNAL_SCOPE_INVALID');
  if(!isSecureContext||!navigator.locks||!indexedDB||!crypto.subtle)failure('JOURNAL_STORAGE_UNAVAILABLE');
  const key=serialize(ids(scope));
  return navigator.locks.request(DB+':'+scope.tenant+':'+scope.drawer,{mode:'exclusive',ifAvailable:true},async lock=>{
    if(!lock)failure('JOURNAL_BUSY');
    const db=await openJournal();
    let active=true;
    let pending:Promise<unknown>|undefined;
    const use=<R>(operation:()=>Promise<R>)=>{
      if(!active)return Promise.reject(new Error('JOURNAL_SESSION_CLOSED'));
      if(pending)return Promise.reject(new Error('JOURNAL_BUSY'));
      const work=operation();
      pending=work;
      const release=()=>{if(pending===work)pending=undefined;};
      void work.then(release,release);
      return work;
    };
    const required=async()=>await read(db,key)??failure('JOURNAL_MISSING');
    const journal:Journal={
      inspect:()=>use(async()=>{
        const e=await read(db,key);
        return {state:!e?'missing':e.receipt?'settled':e.serialized?'sealed':e.handoff?'handoff_pending':e.grant?'active':'prepared',
          orderIds:e?.sales.map(sale=>sale.orderId)??[],...(e?.handoff?{pendingOrderId:e.handoff.sale.orderId}:{})};
      }),
      prepare:(menuId,grantId,stationId)=>use(async()=>{
        if(!UUID.test(menuId)||!UUID.test(grantId)||!UUID.test(stationId))failure('GRANT_CONFLICT');
        const existing=await read(db,key);
        if(existing){
          if(existing.enrollment.grantId!==grantId||existing.enrollment.expectedMenuId!==menuId||existing.stationId!==stationId||existing.serialized)
            failure('GRANT_CONFLICT');
          return existing.enrollment;
        }
        const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
        if(pair.privateKey.extractable)failure('JOURNAL_STORAGE_UNAVAILABLE');
        const publicKey=b64(await crypto.subtle.exportKey('spki',pair.publicKey));
        const signature=await signed(pair.privateKey,['operatoros-food-register-offline-enroll-v1',...ids(scope),
          grantId,menuId,publicKey]);
        const enrollment={grantId,expectedMenuId:menuId,devicePublicKey:publicKey,signature};
        await persist(db,{key,privateKey:pair.privateKey,enrollment,stationId,sales:[],lastCaptureAt:0});
        const stored=await required();
        if(stored.privateKey.extractable||stored.enrollment.signature!==signature||stored.stationId!==stationId)failure('JOURNAL_NOT_SAVED');
        return enrollment;
      }),
      // Accept only the JSON from the successful same-origin enrollment call.
      confirm:grant=>use(async()=>{
        const e=await required();
        // Keep the launcher CSP intact: validate without generated JavaScript.
        const menu=registerMenuDefinition.safeParse(grant.definition,{jitless:true});
        if(grant.grantId!==e.enrollment.grantId||grant.menuId!==e.enrollment.expectedMenuId||
          !UUID.test(grant.stationId)||grant.stationId!==e.stationId||!menu.success||
          !Array.isArray(grant.soldOutItemIds)||grant.soldOutItemIds.length>60||
          grant.soldOutItemIds.some(value=>!menu.data.items.some(item=>item.id===value))||
          new Set(grant.soldOutItemIds).size!==grant.soldOutItemIds.length||
          typeof grant.expiresAt!=='string'||!Number.isFinite(Date.parse(grant.expiresAt))||
          new Date(grant.expiresAt).toISOString()!==grant.expiresAt||e.serialized)failure('GRANT_CONFLICT');
        const pinned={grantId:grant.grantId,menuId:grant.menuId,stationId:grant.stationId,definition:menu.data,soldOutItemIds:[...grant.soldOutItemIds].sort(),
          expiresAt:grant.expiresAt};
        if(e.grant){
          if(serialize(e.grant)!==serialize(pinned))failure('GRANT_CONFLICT');
          return;
        }
        await persist(db,{...e,grant:pinned});
      }),
      readRecovery:()=>use(async()=>{
        const e=await required();
        return {sale:e.handoff?.sale??null,receipt:e.receipt??null};
      }),
      readMenu:()=>use(async()=>{
        const {grant}=await required();
        if(!grant?.definition)failure('JOURNAL_NOT_OPEN');
        const {menuId,stationId,definition,soldOutItemIds}=grant;
        return {menuId,stationId,definition,soldOutItemIds};
      }),
      quote:input=>use(async()=>{
        const e=await required();
        if(!e.grant)failure('JOURNAL_NOT_OPEN');
        return price(input,e.grant);
      }),
      readDraft:()=>use(async()=>{const e=await required();return e.handoff||e.serialized?{revision:0,lines:[]}:currentDraft(e);}),
      replaceDraft:(expectedRevision,lines)=>use(async()=>{
        const e=await required();if(!e.grant||e.handoff||e.serialized)failure('DRAFT_UNAVAILABLE');
        const before=currentDraft(e);if(before.revision!==expectedRevision)failure('DRAFT_CHANGED');
        const normalized=normalizeLines(lines,e.grant,true);
        if(normalized.length){if(Date.now()>=Date.parse(e.grant.expiresAt))failure('GRANT_NOT_CURRENT');price({tipCents:0,lines:normalized},e.grant);}
        const draft={revision:before.revision+1,lines:normalized};await persist(db,{...e,draft});
        if(serialize(currentDraft(await required()))!==serialize(draft))failure('DRAFT_UNAVAILABLE');return draft;
      }),
      beginHandoff:(sale,expectedDraftRevision)=>use(async()=>{
        const e=await required();
        const grant=e.grant;
        if(!grant||e.serialized)failure('JOURNAL_NOT_OPEN');
        const normalized=normalizeSale(sale,grant);
        const prior=e.sales.find(row=>row.orderId===normalized.orderId);
        if(prior){
          if(serialize(prior)!==serialize(normalized))failure('SALE_CONFLICT');
          return 'recorded';
        }
        if(e.handoff){
          if(e.handoff.sale.orderId!==normalized.orderId)failure('HANDOFF_PENDING');
          if(serialize(e.handoff.sale)!==serialize(normalized))failure('SALE_CONFLICT');
          return 'pending'; // Never offer to collect again, even in the same tab.
        }
        const draft=currentDraft(e);
        if(expectedDraftRevision!==undefined&&expectedDraftRevision!==draft.revision||draft.lines.length&&(expectedDraftRevision===undefined||normalized.tipCents!==0||serialize(draft.lines)!==serialize(normalized.lines)))failure('DRAFT_CHANGED');
        if(price(normalized,grant).totalCents!==normalized.expectedTotalCents)
          failure('OFFLINE_TOTAL_MISMATCH');
        const now=Date.now();
        const expiry=Date.parse(grant.expiresAt);
        if(now>=expiry||now<e.lastCaptureAt)failure('GRANT_NOT_CURRENT');
        const sales=[...e.sales,normalized];
        if(sales.length>maxSales||sales.reduce((count,entry)=>count+entry.lines.length,0)>maxLines||
          new TextEncoder().encode(serialize(batchPayload(grant,sales,'x'.repeat(86)))).byteLength>maxBytes)
          failure('JOURNAL_FULL');
        const handoff={sale:normalized,startedAt:now};
        const cleared={revision:draft.revision+1,lines:[]};
        await persist(db,{...e,handoff,draft:cleared});
        // The reviewed draft is consumed atomically with the pending handoff.
        // Never restore it as a second unpaid cart after cash might change hands.
        const saved=await required();if(serialize(saved.handoff)!==serialize(handoff)||serialize(currentDraft(saved))!==serialize(cleared))failure('JOURNAL_NOT_SAVED');
        const observed=Date.now();
        if(observed>=expiry||observed<now)failure('HANDOFF_PENDING');
        return 'collect';
      }),
      record:sale=>use(async()=>{
        const e=await required();
        const grant=e.grant;
        if(!grant||e.serialized)failure('JOURNAL_NOT_OPEN');
        const normalized=normalizeSale(sale,grant);
        const i=e.sales.findIndex(row=>row.orderId===normalized.orderId);
        if(i!==-1){
          if(serialize(e.sales[i])!==serialize(normalized))failure('SALE_CONFLICT');
          return {sequence:i+1,replayed:true};
        }
        if(!e.handoff)failure('HANDOFF_REQUIRED');
        if(serialize(e.handoff.sale)!==serialize(normalized))failure('SALE_CONFLICT');
        // Completing an already marked physical handoff is not a new sale.
        // Expiry prevents new handoffs, not recovery of money already received.
        const sales=[...e.sales,e.handoff.sale];
        await persist(db,{...e,sales,lastCaptureAt:e.handoff.startedAt,handoff:undefined});
        return {sequence:sales.length,replayed:false};
      }),
      seal:confirmedOrderIds=>use(async()=>{
        const e=await required();
        const grant=e.grant;
        if(!grant)failure('JOURNAL_NOT_OPEN');
        if(e.handoff)failure('HANDOFF_PENDING');
        if(currentDraft(e).lines.length)failure('UNSENT_DRAFT_PRESENT');
        if(serialize(confirmedOrderIds)!==serialize(e.sales.map(sale=>sale.orderId)))failure('JOURNAL_CHANGED');
        if(e.serialized)return e.serialized;
        const canonical=e.sales.map(sale=>[sale.orderId,sale.expectedTotalCents,sale.receivedCents,sale.tipCents,
          sale.lines.map(line=>[line.itemId,line.variantId,line.quantity,line.modifierIds])]);
        const signature=await signed(e.privateKey,['operatoros-food-offline-cash-v1',...ids(scope),grant.grantId,
          grant.menuId,true,canonical]);
        const serialized=serialize(batchPayload(grant,e.sales,signature));
        await persist(db,{...e,serialized});
        return serialized;
      }),
      confirmReceipt:receipt=>use(async()=>{
        const e=await required();
        if(!e.serialized||!e.grant||receipt.grantId!==e.grant.grantId||!Array.isArray(receipt.sales)||
          receipt.sales.length!==e.sales.length)failure('RECEIPT_MISMATCH');
        const sales=receipt.sales.map((row,i)=>{
          const sale=e.sales[i];
          if(!UUID.test(row.receiptId)||row.orderId!==sale.orderId||row.appliedCents!==sale.expectedTotalCents||
            row.changeCents!==sale.receivedCents-sale.expectedTotalCents)failure('RECEIPT_MISMATCH');
          return {orderId:row.orderId,receiptId:row.receiptId,appliedCents:row.appliedCents,changeCents:row.changeCents};
        });
        if(new Set(sales.map(sale=>sale.receiptId)).size!==sales.length)failure('RECEIPT_MISMATCH');
        const stored={grantId:receipt.grantId,sales};
        if(e.receipt){
          if(serialize(e.receipt)!==serialize(stored))failure('RECEIPT_MISMATCH');
          return;
        }
        await persist(db,{...e,receipt:stored});
      }),
    };
    try{return await run(journal);}
    finally{
      active=false;
      // A caller forgetting to await a mutation doesn't release exclusivity
      // while its storage commit or signature is still pending.
      await pending?.catch(()=>undefined);
      db.close();
    }
  });
}
