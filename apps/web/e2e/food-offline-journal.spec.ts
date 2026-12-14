import { expect, test, type BrowserContext } from '@playwright/test';
import { build } from 'esbuild';
import { join, resolve } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomUUID, verify, createPublicKey } from 'node:crypto';

const origin='http://127.0.0.1:41779';
test('signed cash journal preserves pending handoffs after tab closure and sealed bytes after a clean browser restart',async({browser})=>{
  test.setTimeout(45_000);
  const profile=await mkdtemp(join(tmpdir(),'op-food-journal-browser-'));
  const launch=()=>browser.browserType().launchPersistentContext(profile,{headless:true,channel:'chromium',
    executablePath:process.env.OPOS_TEST_CHROMIUM,args:['--disable-background-networking']});
  let persistent:BrowserContext|undefined;
  try {
  const bundle=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),loader:'ts',
    contents:`import { withOfflineCashJournal } from './food-offline-journal';
      Object.assign(globalThis,{journal:withOfflineCashJournal});`,
  },bundle:true,write:false,format:'iife',platform:'browser'});
  const attach=async(target:BrowserContext)=>target.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    return url.pathname==='/journal.js'
      ?route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text})
      :route.fulfill({contentType:'text/html',body:'<!doctype html><script src="/journal.js"></script>'});
  });
  const context=persistent=await launch();
  await attach(context);
  const page=context.pages()[0]??await context.newPage();
  await page.goto(origin);
  const scope={tenant:randomUUID(),actor:randomUUID(),drawer:randomUUID()};
  const stationId=randomUUID(),menuId=randomUUID(),grantId=randomUUID(),orderId=randomUUID(),receiptId=randomUUID();
  const sale={orderId,expectedTotalCents:270,receivedCents:300,tipCents:0,
    lines:[{itemId:'tea',variantId:'standard',quantity:1,modifierIds:['oat']}]};
  const tea={id:'tea',name:'Tea',allergyNotes:'',variants:[{id:'standard',name:'Standard',priceCents:225}],
    modifierGroups:[{id:'milk',name:'Milk',minimum:1,maximum:1,options:[{id:'oat',name:'Oat',cents:25}]}]};
  const definition={label:'Frozen menu',taxBasisPoints:800,effectiveAt:null,favoriteItemIds:['tea'],
    items:[tea,{...tea,id:'empty',name:'Sold out'}]};
  const grant={grantId,menuId,stationId,definition,soldOutItemIds:['empty'],expiresAt:new Date(Date.now()+120_000).toISOString()};
  const ready=await page.evaluate(async ({scope,menuId,grantId,grant,stationId,sale})=>{
    const api=globalThis as unknown as {journal:typeof import('../src/components/industry/food-offline-journal').withOfflineCashJournal};
    return api.journal(scope,async j=>{
      const request=await j.prepare(menuId,grantId,stationId);
      if((await j.inspect()).state!=='prepared')throw new Error('No durable enrollment request');
      await j.confirm({...grant,stationId:crypto.randomUUID()}).then(()=>{throw new Error('wrong station armed');},
        (error:Error)=>{if(error.message!=='GRANT_CONFLICT')throw error;});
      await j.confirm({...grant,definition:{}} as typeof grant).then(()=>{throw new Error('invalid menu armed');},
        (error:Error)=>{if(error.message!=='GRANT_CONFLICT')throw error;});
      await j.confirm(grant);
      const stale=new Date(Date.now()-1000).toISOString();
      await j.confirm({...grant,expiresAt:stale}).then(()=>{throw new Error('replaced grant');},
        (error:Error)=>{if(error.message!=='GRANT_CONFLICT')throw error;});
      await j.confirm({...grant,definition:{...grant.definition,taxBasisPoints:1000}}).then(()=>{throw new Error('changed quote under same menu ID');},
        (error:Error)=>{if(error.message!=='GRANT_CONFLICT')throw error;});
      const provisioned=await j.readMenu();
      if(provisioned.menuId!==menuId||provisioned.stationId!==stationId||provisioned.soldOutItemIds[0]!=='empty')
        throw new Error('wrong menu binding');
      provisioned.definition.taxBasisPoints=2500;
      const quote=await j.quote(sale);
      if(quote.totalCents!==270||quote.taxCents!==20||quote.subtotalCents!==250)throw new Error('wrong menu quote');
      await j.beginHandoff({...sale,expectedTotalCents:250}).then(()=>{throw new Error('short cash offer');},
        (error:Error)=>{if(error.message!=='OFFLINE_TOTAL_MISMATCH')throw error;});
      await j.beginHandoff({...sale,lines:[{...sale.lines[0],modifierIds:[]}]}).then(()=>{throw new Error('required modifier skipped');},
        (error:Error)=>{if(error.message!=='INVALID_SALE')throw error;});
      await j.record(sale).then(()=>{throw new Error('recorded without a handoff');},
        (error:Error)=>{if(error.message!=='HANDOFF_REQUIRED')throw error;});
      const sold={...sale,lines:[{...sale.lines[0],itemId:'empty'}]};
      await j.beginHandoff(sold).then(()=>{throw new Error('sold out accepted');},
        (error:Error)=>{if(error.message!=='INVALID_SALE')throw error;});
      const originalPut=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(...args:Parameters<IDBObjectStore['put']>){
        const result=originalPut.apply(this,args);
        this.transaction.abort();
        return result;
      };
      try {
        await j.beginHandoff(sale).then(()=>{throw new Error('aborted marker offered collection');},
          (error:Error)=>{if(error.message!=='JOURNAL_NOT_SAVED')throw error;});
        if((await j.inspect()).state!=='active')throw new Error('failed marker persisted');
      } finally {IDBObjectStore.prototype.put=originalPut;}
      const first=await j.beginHandoff(sale);
      const retry=await j.beginHandoff(sale);
      IDBObjectStore.prototype.put=function(...args:Parameters<IDBObjectStore['put']>){
        const result=originalPut.apply(this,args);
        this.transaction.abort();
        return result;
      };
      try {
        await j.record(sale).then(()=>{throw new Error('aborted payment reported saved');},
          (error:Error)=>{if(error.message!=='JOURNAL_NOT_SAVED')throw error;});
      } finally {IDBObjectStore.prototype.put=originalPut;}
      const status=await j.inspect();
      if(status.orderIds.length!==0||status.state!=='handoff_pending'||status.pendingOrderId!==sale.orderId)
        throw new Error('failed final write lost pending handoff');
      return {request,first,retry};
    });
  },{scope,menuId,grantId,grant,stationId,sale});
  expect(ready.first).toEqual('collect');
  expect(ready.retry).toEqual('pending');
  const publicKey=createPublicKey({key:Buffer.from(ready.request.devicePublicKey,'base64url'),format:'der',type:'spki'});
  expect(verify('sha256',Buffer.from(JSON.stringify([
    'operatoros-food-register-offline-enroll-v1',scope.tenant,scope.actor,scope.drawer,grantId,menuId,ready.request.devicePublicKey,
  ])),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(ready.request.signature,'base64url'))).toBe(true);

  const second=await context.newPage();
  await second.goto(origin);
  await page.evaluate(({scope})=>{
    const api=globalThis as unknown as {journal:typeof import('../src/components/industry/food-offline-journal').withOfflineCashJournal;release?:()=>void;hold?:Promise<void>};
    return new Promise<void>(ready=>{
      api.hold=api.journal(scope,async()=>{await new Promise<void>(release=>{api.release=release;ready();});});
    });
  },{scope});
  await expect(second.evaluate(({scope})=>{
    const api=globalThis as unknown as {journal:typeof import('../src/components/industry/food-offline-journal').withOfflineCashJournal};
    return api.journal(scope,j=>j.seal([scope.drawer]));
  },{scope})).rejects.toThrow('JOURNAL_BUSY');
  // Actual page closure releases the lock without a stale tab taking over.
  await page.close();
  // The renderer can close before the browser's lock registry has removed
  // its owner. Poll the registry, never force/take over or retry a sale.
  await expect.poll(()=>second.evaluate(async ({scope})=>(await navigator.locks.query()).held?.some(
    lock=>lock.name==='operatoros-food-register-cash-journal:'+scope.tenant+':'+scope.drawer,
  )??false,{scope})).toBe(false);
  const firstSeal=await second.evaluate(({scope,sale})=>{
    const api=globalThis as unknown as {journal:typeof import('../src/components/industry/food-offline-journal').withOfflineCashJournal};
    return api.journal(scope,async j=>{
      const status=await j.inspect();
      if((await j.readMenu()).definition.taxBasisPoints!==800||(await j.quote(sale)).totalCents!==270)
        throw new Error('pinned quote lost on reopen');
      if(status.state!=='handoff_pending'||status.pendingOrderId!==sale.orderId)throw new Error('handoff lost on reopen');
      await j.seal([]).then(()=>{throw new Error('discarded pending cash');},
        (error:Error)=>{if(error.message!=='HANDOFF_PENDING')throw error;});
      await j.beginHandoff({...sale,orderId:crypto.randomUUID()}).then(()=>{throw new Error('offered a second collection');},
        (error:Error)=>{if(error.message!=='HANDOFF_PENDING')throw error;});
      if(await j.beginHandoff(sale)!=='pending')throw new Error('offered the same collection again');
      await j.record({...sale,receivedCents:301}).then(()=>{throw new Error('pending amount overwritten');},
        (error:Error)=>{if(error.message!=='SALE_CONFLICT')throw error;});
      // An already marked cash handoff can still be completed after expiry.
      const realNow=Date.now;
      Date.now=()=>realNow()+240_000;
      try {
        const first=await j.record(sale),retry=await j.record(sale);
        if(first.sequence!==1||first.replayed||!retry.replayed)throw new Error('did not record exactly once');
        if(await j.beginHandoff(sale)!=='recorded')throw new Error('offered recorded handoff again');
      } finally {Date.now=realNow;}
      return j.seal([sale.orderId]);
    });
  },{scope,sale});
  const parsed=JSON.parse(firstSeal);
  expect(verify('sha256',Buffer.from(JSON.stringify([
    'operatoros-food-offline-cash-v1',scope.tenant,scope.actor,scope.drawer,grantId,menuId,true,
    [[orderId,270,300,0,[['tea','standard',1,['oat']]]]],
  ])),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(parsed.signature,'base64url'))).toBe(true);
  await second.close();
  await context.close();
  persistent=undefined;

  const other=await browser.newContext();
  try {
    await attach(other); const foreign=await other.newPage(); await foreign.goto(origin);
    const observed=await foreign.evaluate(({scope})=>{
      const api=globalThis as unknown as {journal:typeof import('../src/components/industry/food-offline-journal').withOfflineCashJournal};
      return api.journal(scope,async j=>{
        await j.seal([]).then(()=>{throw new Error('missing journal sealed');},
          (error:Error)=>{if(error.message!=='JOURNAL_MISSING')throw error;});
        return j.inspect();
      });
    },{scope});
    expect(observed.state).toBe('missing');
  }finally{await other.close();}

  // No live context is shared across this boundary. Reopen the same disk-backed
  // browser profile in another process and verify the original sealed bytes.
  const rebooted=persistent=await launch();
  await attach(rebooted);
  const reopened=rebooted.pages()[0]??await rebooted.newPage();
  await reopened.goto(origin);
  const result=await reopened.evaluate(({scope,sale,grantId,receiptId})=>{
    const api=globalThis as unknown as {journal:typeof import('../src/components/industry/food-offline-journal').withOfflineCashJournal};
    return api.journal(scope,async j=>{
      const afterRestart=await j.seal([sale.orderId]);
      await j.record(sale).then(()=>{throw new Error('post-seal sale accepted');},
        (error:Error)=>{if(error.message!=='JOURNAL_NOT_OPEN')throw error;});
      const item={orderId:sale.orderId,receiptId,appliedCents:270,changeCents:30};
      await j.confirmReceipt({grantId,sales:[{...item,changeCents:29}]}).then(()=>{throw new Error('bad receipt accepted');},
        (error:Error)=>{if(error.message!=='RECEIPT_MISMATCH')throw error;});
      await j.confirmReceipt({grantId,sales:[item]});
      return {afterRestart,state:(await j.inspect()).state};
    });
  },{scope,sale,grantId,receiptId});
  expect(result).toEqual({afterRestart:firstSeal,state:'settled'});
  } finally {
    await persistent?.close();
    await rm(profile,{recursive:true,force:true});
  }
});
