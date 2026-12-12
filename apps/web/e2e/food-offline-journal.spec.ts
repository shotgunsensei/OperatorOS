import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID, verify, createPublicKey } from 'node:crypto';

const origin='http://127.0.0.1:41779';
test('signed cash journal refuses a second tab and preserves sealed bytes across restart',async({context,browser,page})=>{
  const bundle=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),loader:'ts',
    contents:`import { withOfflineCashJournal } from './food-offline-journal';
      Object.assign(globalThis,{journal:withOfflineCashJournal});`,
  },bundle:true,write:false,format:'iife',platform:'browser'});
  const attach=async(target:typeof context)=>target.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    return url.pathname==='/journal.js'
      ?route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text})
      :route.fulfill({contentType:'text/html',body:'<!doctype html><script src="/journal.js"></script>'});
  });
  await attach(context);
  await page.goto(origin);
  const scope={tenant:randomUUID(),actor:randomUUID(),drawer:randomUUID()};
  const menuId=randomUUID(),grantId=randomUUID(),orderId=randomUUID(),receiptId=randomUUID();
  const sale={orderId,expectedTotalCents:250,receivedCents:300,tipCents:0,
    lines:[{itemId:'tea',variantId:'standard',quantity:1,modifierIds:[]}]};
  const ready=await page.evaluate(async ({scope,menuId,grantId,sale})=>{
    const api=globalThis as unknown as {journal:typeof import('../src/components/industry/food-offline-journal').withOfflineCashJournal};
    return api.journal(scope,async j=>{
      const request=await j.prepare(menuId,grantId);
      if((await j.inspect()).state!=='prepared')throw new Error('No durable enrollment request');
      await j.confirm({grantId,menuId,soldOutItemIds:['empty'],expiresAt:new Date(Date.now()+120_000).toISOString()});
      const stale=new Date(Date.now()-1000).toISOString();
      await j.confirm({grantId,menuId,soldOutItemIds:['empty'],expiresAt:stale}).then(()=>{throw new Error('replaced grant');},
        (error:Error)=>{if(error.message!=='GRANT_CONFLICT')throw error;});
      const sold={...sale,lines:[{...sale.lines[0],itemId:'empty'}]};
      await j.record(sold).then(()=>{throw new Error('sold out accepted');},
        (error:Error)=>{if(error.message!=='INVALID_SALE')throw error;});
      const originalPut=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(...args:Parameters<IDBObjectStore['put']>){
        const result=originalPut.apply(this,args);
        this.transaction.abort();
        return result;
      };
      try {
        await j.record(sale).then(()=>{throw new Error('aborted write reported saved');},
          (error:Error)=>{if(error.message!=='JOURNAL_NOT_SAVED')throw error;});
      } finally {IDBObjectStore.prototype.put=originalPut;}
      if((await j.inspect()).orderIds.length!==0)throw new Error('aborted ticket survived');
      const first=await j.record(sale);
      const retry=await j.record(sale);
      await j.record({...sale,receivedCents:301}).then(()=>{throw new Error('duplicate changed');},
        (error:Error)=>{if(error.message!=='SALE_CONFLICT')throw error;});
      return {request,first,retry};
    });
  },{scope,menuId,grantId,sale});
  expect(ready.first).toEqual({sequence:1,replayed:false});
  expect(ready.retry).toEqual({sequence:1,replayed:true});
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
  const firstSeal=await second.evaluate(({scope,orderId})=>{
    const api=globalThis as unknown as {journal:typeof import('../src/components/industry/food-offline-journal').withOfflineCashJournal};
    return api.journal(scope,async j=>{
      await j.seal([]).then(()=>{throw new Error('discarded cash');},
        (error:Error)=>{if(error.message!=='JOURNAL_CHANGED')throw error;});
      return j.seal([orderId]);
    });
  },{scope,orderId});
  const parsed=JSON.parse(firstSeal);
  expect(verify('sha256',Buffer.from(JSON.stringify([
    'operatoros-food-offline-cash-v1',scope.tenant,scope.actor,scope.drawer,grantId,menuId,true,
    [[orderId,250,300,0,[['tea','standard',1,[]]]]],
  ])),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(parsed.signature,'base64url'))).toBe(true);
  await second.close();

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

  const reopened=await context.newPage(); await reopened.goto(origin);
  const result=await reopened.evaluate(({scope,sale,grantId,receiptId})=>{
    const api=globalThis as unknown as {journal:typeof import('../src/components/industry/food-offline-journal').withOfflineCashJournal};
    return api.journal(scope,async j=>{
      const afterRestart=await j.seal([sale.orderId]);
      await j.record(sale).then(()=>{throw new Error('post-seal sale accepted');},
        (error:Error)=>{if(error.message!=='JOURNAL_NOT_OPEN')throw error;});
      const item={orderId:sale.orderId,receiptId,appliedCents:250,changeCents:50};
      await j.confirmReceipt({grantId,sales:[{...item,changeCents:49}]}).then(()=>{throw new Error('bad receipt accepted');},
        (error:Error)=>{if(error.message!=='RECEIPT_MISMATCH')throw error;});
      await j.confirmReceipt({grantId,sales:[item]});
      return {afterRestart,state:(await j.inspect()).state};
    });
  },{scope,sale,grantId,receiptId});
  expect(result).toEqual({afterRestart:firstSeal,state:'settled'});
});
