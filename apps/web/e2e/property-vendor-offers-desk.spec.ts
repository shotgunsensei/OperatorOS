import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47981';
const root='/api/modules/hoa-property-management/vendor-offers';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, mode:'vendor'|'manager',fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean},admitted=true) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyVendorOffersEntry from './PropertyVendorOffersEntry';
      createRoot(document.getElementById('root')!).render(<PropertyVendorOffersEntry tenantId={${JSON.stringify(tenantId)}} mode={${JSON.stringify(mode)}} onAssignmentChanged={()=>document.body.dataset.workRefreshed='yes'}/>);`,
    loader:'tsx',
  },tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},
    bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outdir:resolve(import.meta.dirname,'.virtual-hoa')});
  const javascript=app.outputFiles.find(file=>file.path.endsWith('.js'));
  const stylesheet=app.outputFiles.find(file=>file.path.endsWith('.css'));
  if(!javascript)throw new Error('Portal browser fixture bundle missing');
  await context.addInitScript(value=>{localStorage.setItem('activeTenantId',value);},tenantId);
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/portal')return route.fulfill({contentType:'text/html',body:
      '<!doctype html><html lang="en"><head><title>Private property portal</title><link rel="stylesheet" href="/portal.css"></head><body><div id="root"></div><script src="/portal.js"></script></body></html>'});
    if(url.pathname==='/portal.js')return route.fulfill({contentType:'application/javascript',body:javascript.text});
    if(url.pathname==='/portal.css')return route.fulfill({contentType:'text/css',body:stylesheet?.text??''});
    if(url.pathname!==root&&!url.pathname.startsWith(root+'/'))return route.fulfill({status:404});
    if(url.pathname===root+'/'+mode+'/access')return route.fulfill({status:admitted?200:404,json:admitted?{enabled:true}:{}});
    const body=req.postData()?req.postDataJSON():null;
    const result=fixture({path:url.pathname.slice(root.length),method:req.method(),headers:req.headers(),body});
    if(result.abort)return route.abort('failed');
    return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
  });
}

async function openFixture(page:Page) {
  const errors:string[]=[];
  let access=false;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{if(response.url()===origin+root+'/mine'||response.url()===origin+root+'/management')access=true;});
  await page.goto(origin+'/portal');
  await page.getByRole('button',{name:'Vendor assignment offers',exact:true}).click();
  await expect.poll(()=>access||errors.length>0,{message:'Ownership fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}

test('390px scoped vendor declines, manager reassigns and replacement acknowledges without erasing history',async({browser})=>{
  const jobId=randomUUID(),old={id:randomUUID(),name:'Synthetic Original Vendor'},next={id:randomUUID(),name:'Synthetic Replacement Vendor'};
  const fakeScope='Synthetic work: inspect the shared latch.';
  let phase:'offered'|'declined'|'reassigned'|'acknowledged'='offered';
  const history:Array<Record<string,unknown>>=[];
  const reassignPaths:string[]=[];
  const contexts=await Promise.all([1,2,3].map(()=>browser.newContext({viewport:{width:390,height:844}})));
  const declineHash='b'.repeat(64),moveHash='c'.repeat(64),ackHash='e'.repeat(64);
  try{
    await installBundle(contexts[0],'vendor',({path,method,body})=>{
      if(path==='/mine')return {status:200,body:{offers:phase==='offered'?[{id:jobId,instructions:fakeScope,canRespond:true,revision:0,digest:'a'.repeat(64)}]:[]}};
      if(method==='PUT'&&path.includes('/responses/')){
        expect(body).toEqual({revision:0,offerDigest:'a'.repeat(64),decision:'declined',reason:'Fictional scheduling conflict.'});
        phase='declined';
        const event={jobId,eventId:path.split('/').at(-1),revision:1,kind:'declined',receiptHash:declineHash,
          recordedAt:'2026-12-13T04:00:00Z',vendorId:old.id,nextVendorId:null,reason:'Fictional scheduling conflict.'};
        history.unshift(event);
        return {status:201,body:event};
      }
      return {status:404};
    });
    await installBundle(contexts[1],'manager',({path,method,body})=>{
      if(path==='/management')return {status:200,body:{jobs:[{id:jobId,offerStatus:phase,state:'dispatched'}],vendors:[old,next]}};
      if(method==='GET'&&path==='/management/'+jobId)return {status:200,body:{id:jobId,vendorId:phase==='declined'?old.id:next.id,
        instructions:fakeScope,state:'dispatched',history,canReassign:phase==='declined',revision:phase==='declined'?1:2,declineHash}};
      if(method==='PUT'&&path.includes('/reassign/')){
        expect(body).toEqual({revision:1,declineHash,nextVendorId:next.id,reason:'Fictional alternate is available.',internalOnlyConfirmed:true});
        reassignPaths.push(path);
        phase='reassigned';
        const event={jobId,eventId:path.split('/').at(-1),revision:2,kind:'reassigned',receiptHash:moveHash,recordedAt:'2026-12-13T04:01:00Z',
          vendorId:old.id,nextVendorId:next.id,reason:'Fictional alternate is available.'};
        if(reassignPaths.length===1){
          history.unshift(event);
          return {status:201,body:{...event,nextVendorId:old.id}};
        }
        return {status:200,body:history[0]};
      }
      return {status:404};
    });
    await installBundle(contexts[2],'vendor',({path,method,body})=>{
      if(path==='/mine'){
        const offer={id:jobId,instructions:fakeScope};
        return {status:200,body:{offers:phase==='reassigned'?[{...offer,canRespond:true,revision:2,digest:'d'.repeat(64)}]:
          phase==='acknowledged'?[{...offer,canRespond:false,receipt:history[0]}]:[]}};
      }
      if(method==='PUT'&&path.includes('/responses/')){
        expect(body).toEqual({revision:2,offerDigest:'d'.repeat(64),decision:'acknowledged',reason:null});
        phase='acknowledged';
        const event={jobId,eventId:path.split('/').at(-1),revision:3,kind:'acknowledged',receiptHash:ackHash,recordedAt:'2026-12-13T04:02:00Z'};
        history.unshift(event);
        return {status:201,body:event};
      }
      return {status:404};
    });
    const vendor=await contexts[0].newPage();
    await openFixture(vendor);
    await vendor.getByLabel('Decline reason',{exact:true}).fill('Fictional scheduling conflict.');
    await vendor.getByRole('button',{name:'Decline exact assignment',exact:true}).click();
    await expect(vendor.getByText(fakeScope,{exact:true})).toHaveCount(0);
    await expect(vendor.locator('body')).toHaveAttribute('data-work-refreshed','yes');
    await expect(vendor.getByText('No active offers assigned to you.',{exact:true})).toBeVisible();
    const manager=await contexts[1].newPage();
    await openFixture(manager);
    await manager.getByRole('combobox',{name:'Open offer routing record',exact:true}).selectOption(jobId);
    await manager.getByRole('combobox',{name:'Replacement vendor',exact:true}).selectOption(next.id);
    await manager.getByLabel('Reassignment reason',{exact:true}).fill('Fictional alternate is available.');
    await manager.getByRole('checkbox',{name:/I verified the decline/}).check();
    await manager.getByRole('button',{name:'Reassign declined work',exact:true}).click();
    await expect(manager.getByRole('alert')).toContainText('Could not verify this exact offer receipt.');
    await expect(manager.getByText('Reassigned · Receipt '+moveHash,{exact:true})).toHaveCount(0);
    await expect(manager.locator('body')).not.toHaveAttribute('data-work-refreshed','yes');
    expect(reassignPaths).toHaveLength(1);
    await manager.getByRole('button',{name:'Retry the same offer operation',exact:true}).click();
    await expect(manager.getByText('Reassigned · Receipt '+moveHash,{exact:true})).toBeVisible();
    expect(reassignPaths).toEqual([reassignPaths[0],reassignPaths[0]]);
    const archive=manager.getByRole('region',{name:'Vendor offer history'});
    await expect(archive).toContainText('Fictional scheduling conflict.');
    await expect(archive).toContainText('Fictional alternate is available.');
    const replacement=await contexts[2].newPage();
    await openFixture(replacement);
    await replacement.getByRole('button',{name:'Acknowledge exact assignment',exact:true}).click();
    await expect(replacement.getByText(new RegExp('Acknowledgment receipt: '+ackHash))).toBeVisible();
    await expect(replacement.getByRole('combobox',{name:'Open offer routing record',exact:true})).toHaveCount(0);
    expect(await replacement.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{for(const context of contexts)await context.close();}
});


test('disabled vendor offers trigger no named or manager work lookup',async({page,context})=>{
  let unexpected=0;
  await installBundle(context,'vendor',()=>{unexpected++;return {status:500};},false);
  const checked=page.waitForResponse(response=>response.url()===origin+root+'/vendor/access');
  await page.goto(origin+'/portal');
  expect((await checked).status()).toBe(404);
  await expect(page.getByRole('button',{name:'Vendor assignment offers',exact:true})).toHaveCount(0);
  expect(unexpected).toBe(0);
});

test('390px manager replaces acknowledged open work with exact receipt and no false decline',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const jobId=randomUUID(),old={id:randomUUID(),name:'Vendor A'},next={id:randomUUID(),name:'Vendor B'};
  const pin='a'.repeat(64),receiptHash='b'.repeat(64),reason='Confirmed prior vendor unavailable.';
  const paths:string[]=[]; let retained:Record<string,unknown>|null=null;
  await installBundle(context,'manager',({path,method,body})=>{
    if(path==='/management')return {status:200,body:{jobs:[{id:jobId,offerStatus:retained?'reassigned':'acknowledged',state:'dispatched'}],vendors:[old,next]}};
    if(path==='/management/'+jobId)return {status:200,body:{id:jobId,vendorId:retained?next.id:old.id,instructions:'Synthetic active exterior work.',state:'dispatched',
      history:retained?[retained]:[],canReassign:false,revision:retained?2:1,declineHash:null,activeReassignDigest:retained?null:pin}};
    if(method==='PUT'&&path.includes('/reassign/')){
      expect(body).toEqual({revision:1,activeOfferDigest:pin,nextVendorId:next.id,reason,internalOnlyConfirmed:true});
      paths.push(path);
      retained={jobId,eventId:path.split('/').at(-1),revision:2,kind:'reassigned',receiptHash,recordedAt:'2026-12-28T19:59:00Z',vendorId:old.id,nextVendorId:next.id,reason};
      return paths.length===1?{status:503,abort:true}:{status:200,body:retained};
    }
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Open offer routing record'}).selectOption(jobId);
  await expect(page.getByRole('button',{name:'Reassign declined work'})).toHaveCount(0);
  await page.getByRole('combobox',{name:'Replacement vendor'}).selectOption(next.id);
  await page.getByLabel('Reassignment reason').fill(reason);
  await page.getByRole('checkbox',{name:/I verified the current open assignment/}).check();
  await page.getByRole('button',{name:'Replace current vendor'}).click();
  await expect(page.getByRole('alert')).toContainText('Could not confirm');
  await page.getByRole('button',{name:'Retry the same offer operation'}).click();
  await expect(page.getByRole('region',{name:'Vendor offer history'})).toContainText(reason);
  await expect(page.getByRole('region',{name:'Vendor offer history'})).toContainText('Current vendor record: Vendor B');
  expect(paths).toHaveLength(2); expect(paths[0]).toEqual(paths[1]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px manager refuses a different vendor offer detail and can reopen the exact record',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const jobId=randomUUID(),otherJob=randomUUID(),old={id:randomUUID(),name:'Synthetic Original Vendor'},
    next={id:randomUUID(),name:'Synthetic Replacement Vendor'};
  const reads:string[]=[],writes:string[]=[];
  await installBundle(context,'manager',({path,method})=>{
    if(method!=='GET'){writes.push(path);return {status:500};}
    if(path==='/management')return {status:200,body:{jobs:[{id:jobId,offerStatus:'declined',state:'dispatched'}],vendors:[old,next]}};
    if(path==='/management/'+jobId){
      reads.push(path);
      const matches=reads.length>1;
      return {status:200,body:{id:matches?jobId:otherJob,vendorId:old.id,
        instructions:matches?'Synthetic exact work instructions.':'Synthetic wrong work instructions.',
        history:[],canReassign:true,revision:1,declineHash:'b'.repeat(64)}};
    }
    return {status:404};
  });
  await openFixture(page);
  const selector=page.getByRole('combobox',{name:'Open offer routing record'});
  await selector.selectOption(jobId);
  await expect(page.getByRole('alert')).toHaveText('This offer or recipient changed. Reload before continuing.',{timeout:2200});
  await expect(page.getByText(/Synthetic wrong work instructions/)).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Reassign declined work'})).toHaveCount(0);

  await page.getByRole('button',{name:'Refresh assignment offers'}).click();
  await selector.selectOption(jobId);
  await expect(page.getByRole('region',{name:'Vendor offer history'})).toContainText('Synthetic exact work instructions.');
  await expect(page.getByRole('button',{name:'Reassign declined work'})).toBeEnabled();
  expect(reads).toEqual(['/management/'+jobId,'/management/'+jobId]);
  expect(writes).toEqual([]);
});

test('390px manager finds a declined assignment by reference without opening or changing another record',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const a=randomUUID(),b=randomUUID(),c=randomUUID(),vendor={id:randomUUID(),name:'Synthetic Eligible Vendor'};
  const reads:string[]=[],writes:string[]=[];
  await installBundle(context,'manager',({path,method})=>{
    if(method!=='GET'){writes.push(path);return {status:500};}
    if(path==='/management')return {status:200,body:{
      jobs:[{id:a,offerStatus:'declined',state:'scheduled'},{id:b,offerStatus:'declined',state:'scheduled'},
        {id:c,offerStatus:'acknowledged',state:'dispatched'}],vendors:[vendor],
    }};
    if(path==='/management/'+b){
      reads.push(path);
      return {status:200,body:{id:b,vendorId:null,instructions:'Synthetic back gate assignment.',
        history:[],canReassign:true,revision:1,declineHash:'d'.repeat(64)}};
    }
    return {status:404};
  });
  await openFixture(page);
  const filter=page.getByRole('combobox',{name:'Filter loaded offer records'});
  const search=page.getByRole('searchbox',{name:'Find assignment by reference'});
  const chooser=page.getByRole('combobox',{name:'Open offer routing record'});
  await filter.selectOption('declined');
  await expect(chooser.locator('option')).toHaveCount(3);
  await search.fill(b.slice(-8).toUpperCase());
  await expect(chooser.locator('option')).toHaveCount(2);
  await expect(chooser.locator('option').last()).toHaveAttribute('value',b);
  expect(reads).toEqual([]);
  await chooser.selectOption(b);
  await expect(page.getByRole('region',{name:'Vendor offer history'})).toContainText('Synthetic back gate assignment.');
  await page.getByLabel('Reassignment reason',{exact:true}).fill('Draft for this assignment only.');
  await search.fill('not an assignment');
  await expect(page.getByText('No matching records in this loaded list.')).toBeVisible();
  await expect(page.getByLabel('Reassignment reason',{exact:true})).toHaveValue('Draft for this assignment only.');
  await expect(chooser).toHaveValue(b);
  expect(reads).toEqual(['/management/'+b]);
  expect(writes).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
