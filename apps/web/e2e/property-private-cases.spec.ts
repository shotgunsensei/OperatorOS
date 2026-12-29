import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47791';
const root='/api/modules/hoa-property-management/private-cases';
const tenantId=randomUUID();
const unit={id:randomUUID(),property:'Synthetic Pines',code:'B-17'};
const description='A synthetic concern that must not enter the general HOA work list.';

async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;query:URLSearchParams;
})=>{status:number;body?:unknown;abort?:boolean}|Promise<{status:number;body?:unknown;abort?:boolean}>, target:'portal'|'entry'='portal') {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import { PropertyResidentPortal, PropertyWorkspaceEntry } from './PropertyPrivateCases';
      createRoot(document.getElementById('root')!).render(${target==='entry'
        ? '<PropertyWorkspaceEntry tenantId='+JSON.stringify(tenantId)+' canWrite={true} renderLegacy={()=> <p>Legacy records fixture</p>}/>'
        : '<PropertyResidentPortal tenantId='+JSON.stringify(tenantId)+'/>'});`,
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
    if(!url.pathname.startsWith(root+'/'))return route.fulfill({status:404});
    const body=req.postData()?req.postDataJSON():null;
    const result=await fixture({path:url.pathname.slice(root.length),method:req.method(),headers:req.headers(),body,query:url.searchParams});
    if(result.abort)return route.abort('failed');
    return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
  });
}

async function openFixture(page:Page) {
  const errors:string[]=[];
  let access=false;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{if(response.url()===origin+root+'/access')access=true;});
  await page.goto(origin+'/portal');
  await expect.poll(()=>access||errors.length>0,{message:'Portal fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Portal fixture runtime errors').toEqual([]);
}

test('resident portal refuses unscoped users before requesting private workspace',async({page,context})=>{
  const paths:string[]=[];
  await installBundle(context,({path})=>{
    paths.push(path);
    return path==='/access'?{status:200,body:{portalOnly:false,canReview:false}}:{status:403};
  });
  await openFixture(page);
  await expect(page.getByText('This login is not scoped to the resident portal.')).toBeVisible();
  await expect(page.getByRole('button',{name:'Send private report'})).toHaveCount(0);
  expect(paths).toEqual(['/access']);
});

test('workspace admission fails closed rather than rendering operational or legacy content',async({page,context})=>{
  const paths:string[]=[];
  await installBundle(context,({path})=>{
    paths.push(path);
    return {status:503};
  },'entry');
  await openFixture(page);
  await expect(page.getByRole('alert')).toContainText('Could not confirm');
  await expect(page.getByText('Property work orders')).toHaveCount(0);
  await expect(page.getByText('Legacy records fixture')).toHaveCount(0);
  expect(paths).toEqual(['/access']);
});

for(const mismatch of ['lost response','wrong receipt'])test('a '+mismatch+' retries the same resident report reference and recovers one receipt',async({page,context})=>{
  let first:{path:string;body:unknown}|null=null;
  let captured=0;
  await installBundle(context,({path,method,body,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path==='/access')return {status:200,body:{portalOnly:true,canReview:false}};
    if(path==='/mine')return {status:200,body:{units:[unit],reports:[]}};
    if(method!=='PUT')return {status:404};
    if(!first){first={path,body};captured++;return mismatch==='lost response'?{status:200,abort:true}:{status:200,body:{id:randomUUID(),status:'received',version:1,update:'Unrelated private update'}};}
    expect({path,body}).toEqual(first);
    return {status:200,body:{id:path.slice(1),status:'received',version:1,update:null}};
  },'entry');
  await openFixture(page);
  await expect(page.getByLabel('Unit')).toBeVisible();
  await page.getByLabel('Unit').selectOption(unit.id);
  await page.getByLabel('Concern',{exact:true}).fill(description);
  await page.getByRole('button',{name:'Send private report'}).click();
  await expect(page.getByRole('button',{name:'Retry the same report'})).toBeVisible();
  await expect(page.getByLabel('Concern',{exact:true})).toBeDisabled();
  await expect(page.getByLabel('Concern',{exact:true})).toHaveValue(description);
  await expect(page.getByText('Unrelated private update')).toHaveCount(0);
  await page.getByRole('button',{name:'Retry the same report'}).click();
  await expect(page.getByText(/Private report received/)).toBeVisible();
  await expect(page.getByRole('region',{name:'Your report receipts'}).locator('li')).toHaveCount(1);
  await expect(page.getByLabel('Concern',{exact:true})).toHaveValue('');
  await expect(page.getByRole('button',{name:'Assigned reviews'})).toHaveCount(0);
  expect(captured).toBe(1);
});

test('390px resident sees urgent alternatives before writing, while sending and after an unconfirmed routine report',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  let calls=0;
  let releaseFirst!:()=>void;
  const firstResponse=new Promise<void>(resolve=>{releaseFirst=resolve;});
  let original:{path:string;body:unknown}|null=null;
  await installBundle(context,async({path,method,body})=>{
    if(path==='/access')return {status:200,body:{portalOnly:true,canReview:false}};
    if(path==='/mine')return {status:200,body:{units:[unit],reports:[]}};
    if(method!=='PUT')return {status:404};
    calls++;
    if(calls===1){original={path,body};await firstResponse;return {status:200,abort:true};}
    expect({path,body}).toEqual(original);
    expect(body).toEqual({unitId:unit.id,description});
    return {status:200,body:{id:path.slice(1),status:'received',version:1,update:null}};
  });
  await openFixture(page);
  const advisory=page.getByRole('region',{name:'Need urgent help?'});
  const form=page.getByRole('form',{name:'Send a private concern'});
  const concern=form.getByLabel('Concern',{exact:true});
  const send=form.getByRole('button',{name:'Send private report'});
  await expect(advisory).toBeInViewport();
  await expect(advisory).toContainText('call local emergency services');
  await expect(advisory).toContainText('property’s published emergency contact');
  await expect(advisory).toContainText('Do not wait for a reply here');
  await expect(advisory.getByRole('link')).toHaveCount(0);
  await expect(concern).toHaveAccessibleDescription(/call local emergency services/);
  expect(calls).toBe(0);
  await form.getByLabel('Unit').selectOption(unit.id);
  await concern.fill(description);
  await send.click();
  try{
    await expect.poll(()=>calls).toBe(1);
    await expect(page.getByRole('status')).toHaveText('Working…');
    await expect(send).toBeDisabled();
    await expect(advisory).toBeVisible();
  }finally{releaseFirst();}
  await expect(page.getByRole('alert')).toContainText('Could not confirm whether your private report was received');
  const retry=form.getByRole('button',{name:'Retry the same report'});
  await expect(retry).toBeEnabled();
  await expect(advisory).toBeVisible();
  await expect(concern).toHaveValue(description);
  await retry.click();
  await expect(page.getByText(/Private report received/)).toBeVisible();
  await expect(page.getByRole('region',{name:'Your report receipts'}).locator('li')).toHaveCount(1);
  await expect(concern).toHaveValue('');
  await expect(advisory).toBeVisible();
  expect(calls).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px resident can still find urgent alternatives if report access cannot load',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const methods:string[]=[];
  await installBundle(context,({path,method})=>{
    methods.push(method);
    return path==='/access'?{status:200,body:{portalOnly:true,canReview:false}}:{status:503};
  });
  await openFixture(page);
  await expect(page.getByRole('alert')).toContainText('Could not confirm');
  await expect(page.getByRole('region',{name:'Need urgent help?'})).toBeInViewport();
  await expect(page.getByRole('button',{name:'Send private report'})).toHaveCount(0);
  expect(methods).toEqual(['GET','GET']);
});

test('reviewer portal clears board-only evidence after the server revokes the detail route',async({page,context})=>{
  const id=randomUUID(), privateNote='Synthetic board-only information';
  let revoked=false;
  await installBundle(context,({path})=>{
    if(path==='/access')return {status:200,body:{portalOnly:true,canReview:true}};
    if(path==='/mine')return {status:200,body:{units:[],reports:[]}};
    if(path==='/assigned')return {status:200,body:{assigned:[{id,status:'under_review',version:2,update:'Review started'}]}};
    if(path==='/'+id+'/review'&&!revoked)return {status:200,body:{id,status:'under_review',version:2,update:'Review started',description,internalNote:privateNote}};
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('button',{name:'Assigned reviews'}).click();
  await page.getByRole('button',{name:new RegExp(id)}).click();
  await expect(page.getByLabel('Board-only note')).toHaveValue(privateNote);
  revoked=true;
  await page.getByRole('button',{name:new RegExp(id)}).click();
  await expect(page.getByRole('alert')).toContainText('no longer available');
  await expect(page.getByLabel('Board-only note')).toHaveCount(0);
  await expect(page.getByText(description)).toHaveCount(0);
});

for(const mismatch of ['lost response','wrong receipt'])test('resident retries a '+mismatch+' follow-up with its original key and sees just one note',async({page,context})=>{
  const id=randomUUID(), note='Synthetic follow-up: still leaking after the rain.';
  const thread='/'+id+'/follow-ups';
  let first:{path:string;body:unknown}|null=null;
  let calls=0;
  await installBundle(context,({path,method,body})=>{
    if(path==='/access')return {status:200,body:{portalOnly:true,canReview:false,followups:true}};
    if(path==='/mine')return {status:200,body:{units:[unit],reports:[{id,status:'under_review',version:2,update:'Review started'}]}};
    if(path===thread&&method==='GET')return {status:200,body:{followups:[]}};
    if(path.startsWith(thread+'/')&&method==='PUT'){
      calls++;
      if(!first){first={path,body};return mismatch==='lost response'?{status:200,abort:true}:{status:200,body:{id:randomUUID(),note:'Unrelated private note',receivedAt:'2026-12-13T00:00:00Z'}};}
      expect({path,body}).toEqual(first);
      return {status:200,body:{id:path.split('/').at(-1),note,receivedAt:'2026-12-13T00:00:00Z'}};
    }
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('button',{name:'View follow-ups'}).click();
  await page.getByLabel('Follow-up note').fill(note);
  await page.getByRole('button',{name:'Send follow-up'}).click();
  await expect(page.getByLabel('Follow-up note')).toBeDisabled();
  await expect(page.getByText('Unrelated private note',{exact:true})).toHaveCount(0);
  await expect(page.getByLabel('Follow-up note')).toHaveValue(note);
  const filter=page.getByLabel('Receipt status');
  await expect(filter).toBeDisabled();
  await page.getByRole('button',{name:'Retry the same follow-up'}).click();
  await expect(page.getByText('Follow-up received.')).toBeVisible();
  await expect(page.getByText(note,{exact:true})).toHaveCount(1);
  await expect(page.getByLabel('Follow-up note')).toHaveValue('');
  await filter.selectOption('closed');
  await expect(page.getByText('No receipts match this status.')).toBeVisible();
  await expect(page.getByText(note,{exact:true})).toBeVisible();
  expect(calls).toBe(2);
});

test('390px closure explicitly confirms the exact resident follow-ups; changed notes force rereview',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const id=randomUUID(),first='1'.repeat(64),second='2'.repeat(64),review='/'+id+'/review';
  let version=4,closed=false,writes=0;
  const reporting='Synthetic resident update after checking the repair.';
  await installBundle(context,({path,method,body,query})=>{
    const row={id,status:closed?'closed':'under_review',version,update:'Review started'};
    if(path==='/access')return {status:200,body:{portalOnly:true,canReview:true,followups:true}};
    if(path==='/mine')return {status:200,body:{units:[],reports:[]}};
    if(path==='/assigned')return {status:200,body:{assigned:[row]}};
    if(path===review&&method==='GET')return {status:200,body:{...row,description,internalNote:null}};
    if(path==='/'+id+'/follow-ups'){
      expect(query.get('forClosure')).toBe('1');
      const followups=version===4?[{id:'first',note:'First resident follow-up.',receivedAt:'2026-12-13T00:00:00Z'}]:
        [{id:'first',note:'First resident follow-up.',receivedAt:'2026-12-13T00:00:00Z'},{id:'second',note:'New resident concern before closure.',receivedAt:'2026-12-13T01:00:00Z'}];
      return {status:200,body:{followups,closureBasis:{caseId:id,caseVersion:version,noteCount:followups.length,digest:version===4?first:second}}};
    }
    if(path===review&&method==='PATCH'){
      writes++;
      expect(body).toEqual({expectedVersion:version,status:'closed',residentUpdate:reporting,internalNote:null,
        followupReview:{digest:version===4?first:second,confirmed:true}});
      if(version===4){version=5;return {status:409};}
      closed=true;version=6;return {status:200,body:{id,status:'closed',version,update:reporting}};
    }
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('button',{name:'Assigned reviews'}).click();
  const open=page.getByRole('button',{name:new RegExp(id)});
  const save=page.getByRole('button',{name:'Save review'});
  await open.click();
  await page.getByRole('combobox',{name:'Status',exact:true}).selectOption('closed');
  await page.getByLabel('Update the resident will see').fill(reporting);
  await expect(save).toBeDisabled();
  expect(writes).toBe(0);
  await page.getByRole('checkbox',{name:'I reviewed these exact resident follow-ups before closing.'}).check();
  await save.click();
  await expect(page.getByRole('alert')).toContainText('The report changed');
  await open.click();
  await expect(page.getByText('New resident concern before closure.')).toBeVisible();
  await page.getByRole('combobox',{name:'Status',exact:true}).selectOption('closed');
  await page.getByLabel('Update the resident will see').fill(reporting);
  await expect(save).toBeDisabled();
  await page.getByRole('checkbox',{name:'I reviewed these exact resident follow-ups before closing.'}).check();
  await save.click();
  await expect(page.getByText('Review saved.')).toBeVisible();
  await expect(open).toContainText('Closed');
  expect(writes).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px assigned reviewer decides exact resident closure request without changing private notes',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const id=randomUUID(),requestId=randomUUID(),digest='3'.repeat(64),reason='Inspection still required.';
  let version=5,update='Review started',writes=0;
  await installBundle(context,({path,method,body})=>{
    const row={id,status:'under_review',version,update};
    if(path==='/access')return {status:200,body:{portalOnly:true,canReview:true,followups:true}};
    if(path==='/mine')return {status:200,body:{reports:[],units:[]}};
    if(path==='/assigned')return {status:200,body:{assigned:[row]}};
    if(path==='/'+id+'/review')return {status:200,body:{...row,description,internalNote:'Private existing reviewer note'}};
    if(path==='/'+id+'/follow-ups')return {status:200,body:{followups:[{id:requestId,note:'Resident requests reviewer closure: I believe the reported concern has been resolved. Please review before closing; this is not repair acceptance or a waiver.',receivedAt:'2026-12-13T00:00:00Z'}],closureBasis:{caseId:id,caseVersion:version,noteCount:1,digest},closureRequests:[{id:requestId,reason:'resolved'}]}};
    if(path==='/'+id+'/closure-decision'&&method==='PUT'){
      expect(body).toEqual({expectedVersion:5,digest,requestId,decision:'continue',reason,reviewConfirmed:true});writes++;version++;update='Closure request reviewed; report remains open. '+reason;
      return {status:200,body:{...row,version,update}};
    }
    return {status:404};
  });
  await openFixture(page);await page.getByRole('button',{name:'Assigned reviews'}).click();
  const open=page.getByRole('button',{name:new RegExp(id)});await open.click();
  const form=page.getByRole('form',{name:'Decide resident closure request'});
  await form.getByLabel('Current resident request').selectOption(requestId);
  await form.getByLabel('Reviewer decision').selectOption('continue');
  await form.getByLabel('Resident-visible reason').fill(reason);
  await form.getByRole('checkbox',{name:/I reviewed the exact current report/}).check();
  await form.getByRole('button',{name:'Save closure request decision'}).click();
  await expect(page.getByText('Reviewed closure request; report remains open.')).toBeVisible();expect(writes).toBe(1);
  await open.click();await expect(page.getByLabel('Board-only note')).toHaveValue('Private existing reviewer note');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px reviewer returns the exact private review, and an unconfirmed return recovers one redacted receipt',async({page,context})=>{
 const id=randomUUID(),path='/'+id;
 const row={id,status:'under_review',version:4,update:'The unchanged resident wording.'};
 let calls=0,assigned=true;
 await page.setViewportSize({width:390,height:844});
 await installBundle(context,({path:route,method,headers,body})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(route==='/access')return {status:200,body:{portalOnly:true,canReview:true}};
  if(route==='/mine')return {status:200,body:{units:[],reports:[]}};
  if(route==='/assigned')return {status:200,body:{assigned:assigned?[row]:[]}};
  if(route===path+'/review')return {status:200,body:{...row,description,internalNote:'Private staff note.',canReturnToRouting:true}};
  if(route===path+'/return-to-routing'&&method==='PUT'){
   calls++;assigned=false;
   expect(body).toEqual({expectedVersion:4,returnConfirmed:true});
   return calls===1?{status:201,abort:true}:{status:200,body:{id,version:5,returnedToRouting:true}};
  }
  return {status:404};
 });
 await openFixture(page);
 await page.getByRole('button',{name:'Assigned reviews'}).click();
 await page.getByRole('button',{name:new RegExp(id)}).click();
 const evidence=page.getByRole('region',{name:'Private evidence'}),action=evidence.getByRole('button',{name:'Return review to routing'});
 await expect(action).toBeDisabled();
 await evidence.getByRole('checkbox',{name:'I am returning this assignment without closing the report.'}).check();
 await action.click();
 await expect(page.getByRole('alert')).toContainText('Could not confirm whether this review was returned');
 await expect(page.getByText(description,{exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Retry the same case return'}).click();
 await expect(page.getByText('Review returned to manager routing. The resident’s update did not change.')).toBeVisible();
 await expect(page.getByRole('region',{name:'Assigned reports'})).toContainText('No private cases are assigned to you.');
 await expect(evidence).toHaveCount(0);
 expect(calls).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px manager sees oldest unassigned receipts without notes and routes the exact selected row',async({page,context})=>{
 const oldId=randomUUID(),returnedId=randomUUID(),newReviewer=randomUUID();
 const oldest={id:oldId,status:'received',version:1,reviewerId:null,update:null,receivedAt:'2026-12-09T10:00:00Z'};
 const returned={id:returnedId,status:'under_review',version:5,reviewerId:null,update:null,receivedAt:'2026-12-14T10:00:00Z'};
 let assigned=false;
 await page.setViewportSize({width:390,height:844});
 await installBundle(context,({path,method,query,body})=>{
  if(path==='/access')return {status:200,body:{portalOnly:false,canRoute:true,canReview:false}};
  if(path==='/routing-options')return {status:200,body:{units:[],residents:[],reviewers:[{id:newReviewer,name:'Synthetic next reviewer'}]}};
  if(path==='/routing'){
   expect(query.get('attention')).toBe('unassigned');
   return {status:200,body:assigned?[oldest]:[oldest,returned]};
  }
  if(path==='/'+returnedId+'/reviewer'&&method==='PUT'){
   expect(body).toEqual({expectedVersion:5,reviewerId:newReviewer});
   assigned=true;return {status:200,body:{...returned,version:6,reviewerId:newReviewer}};
  }
  return {status:404};
 },'entry');
 await openFixture(page);
 const nav=page.getByRole('navigation',{name:'Property workspaces'});
 const more=nav.getByRole('button',{name:'More property tools'});
 const operations=nav.getByRole('button',{name:'Property operations'});
 const preventive=nav.getByRole('button',{name:'Preventive maintenance'});
 const routing=nav.getByRole('button',{name:'Private case routing'});
 await expect(operations).toHaveAttribute('aria-pressed','true');
 await expect(preventive).toBeVisible();
 await expect(more).toHaveAttribute('aria-expanded','false');
 await expect(routing).toBeHidden();
 await more.focus();
 await page.keyboard.press('Enter');
 await expect(more).toBeFocused();
 await expect(more).toHaveAttribute('aria-expanded','true');
 await page.keyboard.press('Tab');
 await expect(routing).toBeFocused();
 await page.keyboard.press('Enter');
 await expect(routing).toHaveAttribute('aria-pressed','true');
 await expect(routing).toBeFocused();
 await more.click();
 await expect(more).toHaveAttribute('aria-expanded','false');
 await expect(nav.getByText('Current: Private case routing',{exact:true})).toBeVisible();
 await expect(routing).toBeHidden();
 const queue=page.getByRole('region',{name:'Case routing queue'});
 await expect(queue.getByRole('combobox',{name:'Case queue'})).toHaveValue('unassigned');
 const rows=queue.getByRole('form',{name:/Private case/});
 await expect(rows).toHaveCount(2);
 await expect(rows.nth(0)).toContainText(oldId);
 const targeted=queue.getByRole('form',{name:'Private case '+returnedId});
 await targeted.getByRole('combobox',{name:'Designated reviewer'}).selectOption(newReviewer);
 await targeted.getByRole('button',{name:'Save reviewer assignment'}).click();
 await expect(page.getByText('Reviewer assigned.',{exact:true})).toBeVisible();
 await expect(targeted).toHaveCount(0);
 await expect(rows).toHaveCount(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px manager needs the exact reviewer on assignment receipt or signed readback',async({page,context})=>{
 const id=randomUUID(),reviewer=randomUUID(),otherReviewer=randomUUID();
 const current={id,status:'received',version:1,reviewerId:null,update:null};
 let writes=0,readbacks=0,assigned=false;
 await page.setViewportSize({width:390,height:844});
 await installBundle(context,({path,method,query,body})=>{
  if(path==='/access')return {status:200,body:{portalOnly:false,canRoute:true,canReview:false}};
  if(path==='/routing-options')return {status:200,body:{units:[],residents:[],reviewers:[{id:reviewer,name:'Reviewer'}]}};
  if(path==='/routing'&&query.get('attention')==='unassigned')return {status:200,body:assigned?[]:[current]};
  if(path==='/routing'&&method==='GET'){
   readbacks++;
   return {status:200,body:[{...current,version:2,reviewerId:assigned?reviewer:otherReviewer}]};
  }
  if(path==='/'+id+'/reviewer'&&method==='PUT'){
   expect(body).toEqual({expectedVersion:1,reviewerId:reviewer});
   writes++;if(writes===2)assigned=true;
   return {status:200,body:{...current,version:2,reviewerId:otherReviewer}};
  }
  return {status:404};
 },'entry');
 await openFixture(page);
 const nav=page.getByRole('navigation',{name:'Property workspaces'});
 await nav.getByRole('button',{name:'More property tools'}).click();
 await nav.getByRole('button',{name:'Private case routing'}).click();
 const row=page.getByRole('form',{name:'Private case '+id});
 const picker=row.getByRole('combobox',{name:'Designated reviewer'});
 const save=row.getByRole('button',{name:'Save reviewer assignment'});
 await picker.selectOption(reviewer);await save.click();
 await expect(page.getByRole('alert')).toContainText('exact reviewer assignment could not be confirmed');
 await expect(picker).toHaveValue(reviewer);
 await expect(save).toBeDisabled();
 await expect(page.getByText('Reviewer assigned.',{exact:true})).toHaveCount(0);
 expect([writes,readbacks]).toEqual([1,1]);
 await page.getByRole('button',{name:'Refresh cases'}).click();
 await expect(save).toBeEnabled();
 await picker.selectOption(reviewer);await save.click();
 await expect(page.getByText('Reviewer assigned.',{exact:true})).toBeVisible();
 await expect(row).toHaveCount(0);
 expect([writes,readbacks]).toEqual([2,2]);
});

test('390px resident filters receipt status without losing an open follow-up or issuing a new request',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const openId=randomUUID(),closedId=randomUUID(),receivedId=randomUUID();
  const requests:string[]=[];
  await installBundle(context,({path,method})=>{
    requests.push(method+' '+path);
    if(path==='/access')return {status:200,body:{portalOnly:true,canReview:false,followups:true}};
    if(path==='/mine')return {status:200,body:{units:[unit],reports:[
      {id:openId,status:'under_review',version:3,update:'Staff are reviewing this repair.'},
      {id:closedId,status:'closed',version:4,update:'Previous repair complete.'},
      {id:receivedId,status:'received',version:1,update:null},
    ]}};
    if(path==='/'+openId+'/follow-ups'&&method==='GET')return {status:200,body:{followups:[]}};
    return {status:404};
  });
  await openFixture(page);
  const receipts=page.getByRole('region',{name:'Your report receipts'});
  const current=receipts.getByRole('listitem').filter({hasText:openId});
  await current.getByRole('button',{name:'View follow-ups'}).click();
  const draft=current.getByRole('textbox',{name:'Follow-up note'});
  await draft.fill('Written but not submitted');
  const filter=receipts.getByLabel('Receipt status');
  await filter.selectOption('closed');
  await expect(receipts.getByText(closedId,{exact:false})).toBeVisible();
  await expect(receipts.getByText(receivedId,{exact:false})).toHaveCount(0);
  await expect(draft).toHaveValue('Written but not submitted');
  await expect(current.getByText('Open follow-up kept visible')).toBeVisible();
  await filter.selectOption('all');
  await expect(receipts.getByText(receivedId,{exact:false})).toBeVisible();
  await expect(draft).toHaveValue('Written but not submitted');
  expect(requests).toEqual(['GET /access','GET /mine','GET /'+openId+'/follow-ups']);
});

test('390px mismatched assigned review never renders unrelated evidence or requests its thread',async({page,context})=>{
  const id=randomUUID(),wrongId=randomUUID();let threadReads=0;
  await installBundle(context,({path})=>{
    if(path==='/access')return {status:200,body:{portalOnly:true,canReview:true,followups:true}};
    if(path==='/mine')return {status:200,body:{units:[],reports:[]}};
    if(path==='/assigned')return {status:200,body:{assigned:[{id,status:'under_review',version:2,update:'Open'}]}};
    if(path==='/'+id+'/review')return {status:200,body:{id:wrongId,status:'under_review',version:2,update:'Unrelated update',description:'Unrelated report',internalNote:'Unrelated board note'}};
    if(path.includes('/follow-ups'))threadReads++;
    return {status:404};
  });
  await page.setViewportSize({width:390,height:844});await openFixture(page);
  await page.getByRole('button',{name:'Assigned reviews'}).click();
  await page.getByRole('button',{name:new RegExp(id)}).click();
  await expect(page.getByRole('alert')).toContainText('did not match the selected review');
  await expect(page.getByText('Unrelated report',{exact:true})).toHaveCount(0);
  await expect(page.getByLabel('Board-only note')).toHaveCount(0);
  expect(threadReads).toBe(0);
});


test('390px manager routes two exact unassigned cases together and recovers the same request',async({page,context})=>{
 const reviewer=randomUUID(),ids=[randomUUID(),randomUUID()];
 const rows=ids.map(id=>({id,status:'received',version:1,reviewerId:null,update:null}));
 let first:{path:string;body:unknown}|null=null,writes=0;
 await page.setViewportSize({width:390,height:844});
 await installBundle(context,({path,method,query,body})=>{
  if(path==='/access')return {status:200,body:{portalOnly:false,canRoute:true,canReview:false}};
  if(path==='/routing-options')return {status:200,body:{units:[],residents:[],reviewers:[{id:reviewer,name:'Reviewer'}]}};
  if(path==='/routing'&&query.get('attention')==='unassigned')return {status:200,body:writes>=2?[]:rows};
  if(path.startsWith('/routing-batch/')&&method==='PUT'){
   writes++;
   expect(body).toEqual({reviewerId:reviewer,entries:ids.map(id=>({id,expectedVersion:1})),confirmed:true});
   if(!first){first={path,body};return {status:200,abort:true};}
   expect({path,body}).toEqual(first);
   return {status:200,body:{requestId:path.split('/').at(-1),reviewerId:reviewer,assignments:ids.map(id=>({id,version:2}))}};
  }
  return {status:404};
 },'entry');
 await openFixture(page);
 const nav=page.getByRole('navigation',{name:'Property workspaces'});
 await nav.getByRole('button',{name:'More property tools'}).click();
 await nav.getByRole('button',{name:'Private case routing'}).click();
 const batch=page.getByRole('form',{name:'Route selected private cases'});
 await batch.getByRole('checkbox',{name:new RegExp(ids[0])}).check();
 await batch.getByRole('checkbox',{name:new RegExp(ids[1])}).check();
 await batch.getByLabel('Batch reviewer').selectOption(reviewer);
 await batch.getByLabel('Confirm these exact assignments.').check();
 await batch.getByRole('button',{name:'Assign 2 selected cases together'}).click();
 await expect(batch.getByRole('button',{name:'Recheck same routing batch'})).toBeVisible();
 await expect(batch.getByLabel('Batch reviewer')).toBeDisabled();
 await batch.getByRole('button',{name:'Recheck same routing batch'}).click();
 await expect(page.getByText('Assigned 2 private cases to the selected reviewer. No notices were sent.',{exact:true})).toBeVisible();
 await expect(batch).toHaveCount(0);
 expect(writes).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('390px assigned reviewer begins two exact reviews without closing either and recovers the same request',async({page,context})=>{
 const ids=[randomUUID(),randomUUID()];
 const rows=ids.map(id=>({id,status:'received',version:2,update:null}));
 let first:{path:string;body:unknown}|null=null,writes=0;
 await page.setViewportSize({width:390,height:844});
 await installBundle(context,({path,method,body})=>{
  if(path==='/access')return {status:200,body:{portalOnly:true,canReview:true}};
  if(path==='/mine')return {status:200,body:{units:[],reports:[]}};
  if(path==='/assigned')return {status:200,body:{assigned:rows}};
  if(path.startsWith('/review-start-batch/')&&method==='PUT'){
   writes++;
   expect(body).toEqual({entries:ids.map(id=>({id,expectedVersion:2})),confirmed:true});
   if(!first){first={path,body};return {status:200,abort:true};}
   expect({path,body}).toEqual(first);
   return {status:200,body:{requestId:path.split('/').at(-1),reviews:ids.map(id=>({id,version:3,status:'under_review',update:'A reviewer has begun reviewing your report.'}))}};
  }
  return {status:404};
 });
 await openFixture(page);
 await page.getByRole('button',{name:'Assigned reviews'}).click();
 const batch=page.getByRole('form',{name:'Begin selected private reviews'});
 await batch.getByRole('checkbox',{name:new RegExp(ids[0])}).check();
 await batch.getByRole('checkbox',{name:new RegExp(ids[1])}).check();
 await batch.getByLabel('Confirm starting these exact reviews.').check();
 await batch.getByRole('button',{name:'Begin 2 selected reviews'}).click();
 await expect(batch.getByRole('button',{name:'Recheck same review batch'})).toBeVisible();
 await batch.getByRole('button',{name:'Recheck same review batch'}).click();
 await expect(page.getByText('Review started for 2 reports. No notices were sent.',{exact:true})).toBeVisible();
 await expect(batch).toHaveCount(0);
 await expect(page.getByRole('region',{name:'Assigned reports'}).getByRole('button',{name:/Under review/})).toHaveCount(2);
 expect(writes).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('390px assigned reviewer records distinct resident repair progress without closing or exposing internal notes',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[1,2].map(n=>({id:randomUUID(),version:3,status:'under_review',update:'Existing resident update '+n}));let writes=0;
 await installBundle(context,({path,method,body})=>{
  if(path==='/access')return {status:200,body:{portalOnly:true,canReview:true}};
  if(path==='/mine')return {status:200,body:{units:[],reports:[]}};
  if(path==='/assigned')return {status:200,body:{assigned:rows}};
  const row=rows.find(r=>path==='/'+r.id+'/review');if(row)return {status:200,body:{...row,description:'Actual repair '+row.id,internalNote:'Private staff note not for resident progress'}};
  if(path==='/review-progress'&&method==='PUT'){writes++;expect(body).toEqual({confirmed:true,entries:[{id:rows[0].id,expectedVersion:3,stage:'parts_pending'},{id:rows[1].id,expectedVersion:3,stage:'verification_pending'}]});rows[0].update='The reviewer is checking materials or parts needed for the repair.';rows[1].update='The repair is awaiting follow-up verification.';rows.forEach(r=>r.version++);return {status:0,abort:true};}
  return {status:404};
 });
 await openFixture(page);await page.getByRole('button',{name:'Assigned reviews'}).click();await page.getByText('Update resident repair progress',{exact:true}).click();
 for(const row of rows)await page.getByLabel(new RegExp('Load report '+row.id)).check();
 await page.getByRole('button',{name:'Load exact repair report context'}).click();await expect(page.getByText('Actual repair '+rows[0].id)).toBeVisible();
 await expect(page.getByText('Private staff note not for resident progress')).toHaveCount(0);
 await page.getByLabel('Progress stage for '+rows[0].id).selectOption('parts_pending');await page.getByLabel('Progress stage for '+rows[1].id).selectOption('verification_pending');
 await expect(page.getByRole('button',{name:'Record selected resident progress stages'})).toBeDisabled();await page.getByLabel('I reviewed each report and selected its actual current progress.').check();await page.getByRole('button',{name:'Record selected resident progress stages'}).click();
 await page.getByRole('button',{name:'Check current exact repair progress without writing'}).click();
 await expect(page.getByText('Exact resident-visible progress is currently recorded; no write was repeated.')).toBeVisible();expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});


test('390px manager removes selected exact unit resident grants and checks current revoked status without resending',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const grants=[1,2].map(n=>({userId:randomUUID(),name:'Resident '+n,active:true,epoch:'2026-12-28 12:00:0'+n+'+00'}));const prior=grants.map(g=>({userId:g.userId,epoch:g.epoch}));let writes=0;
 await installBundle(context,({path,method,body})=>{
  if(path==='/access')return {status:200,body:{portalOnly:false,canRoute:true,canReview:false}};
  if(path==='/routing-options')return {status:200,body:{units:[{id:unit.id,name:'Synthetic unit'}],residents:grants.map(g=>({id:g.userId,name:g.name})),reviewers:[]}};
  if(path==='/routing')return {status:200,body:[]};
  if(path==='/residency-ledger/'+unit.id&&method==='GET')return {status:200,body:{unitId:unit.id,grants,more:false}};
  if(path==='/residency-ledger/'+unit.id+'/revoke'&&method==='PUT'){expect(body).toEqual({entries:prior,revocationConfirmed:true});writes++;grants.forEach(g=>{g.active=false;g.epoch='2026-12-28 13:00:00+00';});return {status:0,abort:true};}return {status:404};
 },'entry');await openFixture(page);const nav=page.getByRole('navigation',{name:'Property workspaces'});await nav.getByRole('button',{name:'More property tools'}).click();await nav.getByRole('button',{name:'Private case routing'}).click();
 await page.getByText('Review and revoke current unit access',{exact:true}).click();await page.getByLabel('Unit access ledger').selectOption(unit.id);await page.getByRole('button',{name:'Load exact current resident grants'}).click();
 await page.getByLabel(/Revoke Resident 1/).check();await page.getByLabel(/Revoke Resident 2/).check();await page.getByLabel('Revoke these exact grant epochs and clear any old masked same-unit reviewer assignments only.').check();await page.getByRole('button',{name:'Revoke selected exact unit access'}).click();
 await page.getByRole('button',{name:'Check current exact revoked grants'}).click();await expect(page.getByText(/Selected grants currently show revoked/)).toBeVisible();expect(writes).toBe(1);await expect(page.getByText(/Revoked: Resident 1/)).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});


test('390px resident answers the exact current reviewer clarification while preserving open report status',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const id=randomUUID(),key=randomUUID(),question='Which room contains the fictional damaged item?',response='Utility room on the first floor.';let answer:null|{id:string;note:string;receivedAt:string}=null,writes=0;
 await installBundle(context,({path,method,body})=>{
  if(path==='/access')return {status:200,body:{portalOnly:true,canReview:false,followups:true}};
  if(path==='/mine')return {status:200,body:{units:[unit],reports:[{id,status:'under_review',version:4,update:'Resident clarification requested: '+question}]}};
  if(path==='/'+id+'/update-acknowledgment')return {status:200,body:{caseId:id,version:4,status:'under_review',available:false,acknowledgedAt:null,update:'Resident clarification requested: '+question,digest:null}};
  if(path==='/'+id+'/clarification')return {status:200,body:{caseId:id,version:answer?5:4,available:true,question,key,answer,canAnswer:!answer}};
  if(path==='/'+id+'/clarification-answer'&&method==='PUT'){expect(body).toEqual({expectedVersion:4,key,question,answer:response,confirmed:true});writes++;answer={id:key,note:'Reply to resident clarification: '+question+'\nResident answer: '+response,receivedAt:'2026-12-29T12:00:00.000Z'};return {status:201,body:{caseId:id,followup:answer}};}
  return {status:404};});
 await openFixture(page);const pane=page.getByRole('region',{name:'Private clarification'});await pane.getByRole('button',{name:'Check current clarification'}).click();await expect(pane.getByText(question,{exact:true})).toBeVisible();await pane.getByLabel('Answer to current question').fill(response);await pane.getByLabel('Attach my answer to this exact question.').check();await pane.getByRole('button',{name:'Send clarification answer'}).click();await expect(pane.getByText('Your exact answer was recorded privately. The report remains open.')).toBeVisible();await expect(pane.getByText(/Resident answer: Utility room/)).toBeVisible();await expect(pane.getByRole('button',{name:'Send clarification answer'})).toHaveCount(0);expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
