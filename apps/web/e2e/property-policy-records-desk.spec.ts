import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47891';
const root='/api/modules/hoa-property-management/policy-records';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;query:URLSearchParams;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyPolicyRecords from './PropertyPolicyRecords';
      createRoot(document.getElementById('root')!).render(<PropertyPolicyRecords tenantId={${JSON.stringify(tenantId)}}/>);`,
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
    const body=req.postData()?req.postDataJSON():null;
    const result=fixture({path:url.pathname.slice(root.length),method:req.method(),headers:req.headers(),body,query:url.searchParams});
    if(result.abort)return route.abort('failed');
    return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
  });
}

async function openFixture(page:Page) {
  const errors:string[]=[];
  let access=false;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{if(response.url()===origin+root)access=true;});
  await page.goto(origin+'/portal');
  await expect.poll(()=>access||errors.length>0,{message:'Ownership fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}

test('390px requester transfers exact preparation to another officer and recovers a lost receipt',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const originalOfficer={id:randomUUID(),name:'Original officer'},replacement={id:randomUUID(),name:'Replacement officer'},documentId=randomUUID(),oldId=randomUUID();
 const document={id:documentId,title:'Synthetic policy record',revision:1,sourceRef:'PRIVATE-REF-1',note:'Indexed original internal source.',digest:'a'.repeat(64)};
 const purpose='Prepare the exact historical internal reference.',reason='Original preparation officer unavailable.';
 const original={id:oldId,documentId,requestedRevision:1,requestedDigest:document.digest,purpose,state:'working',version:2,canWithdraw:true};
 let successor:Record<string,unknown>|null=null,receipt:Record<string,unknown>|null=null,writePath='',writes=0,reads=0;
 await installBundle(context,({path,method,body,headers})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path===''&&method==='GET')return {status:200,body:{documents:[document],requests:successor?[{...original,state:'withdrawn',version:3,canWithdraw:false},successor]:[original],officers:[originalOfficer,replacement]}};
  if(path==='/requests/'+oldId&&method==='GET')return {status:200,body:{request:original,document,canStart:false,canClose:false,canWithdraw:true,transferCurrentOfficerId:originalOfficer.id,events:[]}};
  if(successor&&path==='/requests/'+successor.id&&method==='GET')return {status:200,body:{request:successor,document,canStart:false,canClose:false,canWithdraw:true,transferCurrentOfficerId:replacement.id,events:[]}};
  if(path.startsWith('/requests/'+oldId+'/transfers/')&&method==='PUT'){
   expect(body).toEqual({expectedVersion:2,documentDigest:document.digest,officerId:replacement.id,reason,transferConfirmed:true});
   writes++;writePath=path;const eventId=path.split('/').at(-1)!;
   const hash=createHash('sha256').update(JSON.stringify(['hoa-policy-request-transfer-v1',tenantId,oldId,eventId])).digest('hex');
   const newId=`${hash.slice(0,8)}-${hash.slice(8,12)}-8${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
   successor={...original,id:newId,state:'open',version:1};
   receipt={oldRequestId:oldId,oldVersion:3,eventId,newRequestId:newId,documentId,revision:1,digest:document.digest,officerId:replacement.id,reason,purpose,transferredAt:'2026-12-28T15:00:00Z'};
   return {status:201,abort:true};
  }
  if(path===writePath+'/recover'&&method==='POST'){reads++;expect(body).toEqual({expectedVersion:2,documentDigest:document.digest,officerId:replacement.id,reason,transferConfirmed:true});return {status:200,body:receipt};}
  return {status:404};
 });
 await openFixture(page);
 await page.getByLabel('Open my internal request').selectOption(oldId);
 const section=page.getByRole('region',{name:'Internal request timeline'});
 const select=section.getByLabel('Replacement preparation officer');
 await expect(select.getByRole('option',{name:'Original officer'})).toHaveCount(0);await select.selectOption(replacement.id);
 await section.getByLabel('Transfer reason').fill(reason);
 await section.getByRole('checkbox',{name:/I authorize transfer/}).check();
 await section.getByRole('button',{name:'Transfer exact preparation request'}).click();
 await expect(page.getByRole('alert')).toContainText('Could not confirm');
 await page.getByRole('button',{name:'Check saved transfer without resubmitting'}).click();
 await expect(page.getByText(/Preparation transferred. The old request is withdrawn/)).toBeVisible();
 await expect(page.getByRole('region',{name:'Internal request timeline'}).getByText('Status: Open')).toBeVisible();
 expect(writes).toBe(1);expect(reads).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px policy index preserves old version during private request and scoped withdrawal',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const officer={id:randomUUID(),name:'Synthetic Records Officer'};
  let docs:Array<Record<string,unknown>>=[];
  let saved:Record<string,unknown>|null=null;
  let events:Array<Record<string,unknown>>=[];
  let creator=true;
  let withdrawals=0,changedOnce=true;
  const preparationPaths:string[]=[],versionPaths:string[]=[],requestPaths:string[]=[];
  await installBundle(context,({path,method,body,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path===''&&method==='GET')return {status:200,body:{documents:docs.slice(0,1),requests:saved?[saved]:[],officers:[officer],
      preparationQueue:!creator&&saved&&saved.state!=='withdrawn'?[{...saved,title:docs[1].title,superseded:true}]:[]}};
    if(method==='PUT'&&path.startsWith('/documents/')&&path.includes('/versions/')){
      const [, ,id,,versionId]=path.split('/');
      const input=body as Record<string,unknown>;
      versionPaths.push(path);
      if(versionPaths.length===2){
        expect(path).toBe(versionPaths[0]);
        return {status:200,body:docs[0]};
      }
      expect(input.title).toBe('Synthetic common area policy');
      expect(input.expectedRevision).toBe(docs.length||null);
      const doc={id,versionId,title:input.title,revision:docs.length+1,sourceRef:input.sourceRef,note:input.note,digest:String(docs.length+1).repeat(64)};
      docs=[doc,...docs];
      return {status:201,body:versionPaths.length===1?{...doc,versionId:randomUUID()}:doc};
    }
    if(method==='GET'&&path.startsWith('/documents/'))return {status:200,body:{versions:docs,canSupersede:creator}};
    if(method==='PUT'&&/^\/requests\/[^/]+$/.test(path)){
      expect(body).toMatchObject({documentId:docs[1].id,revision:1,digest:'1'.repeat(64),officerId:officer.id,purpose:'Verify the fictional historic reference.'});
      requestPaths.push(path);
      if(requestPaths.length>1){
        expect(path).toBe(requestPaths[0]);return {status:200,body:saved};
      }
      saved={id:path.split('/').at(-1),documentId:docs[1].id,requestedRevision:1,requestedDigest:'1'.repeat(64),
        purpose:'Verify the fictional historic reference.',state:'open',version:1};
      return {status:201,body:{...saved,requestedDigest:'0'.repeat(64)}};
    }
    if(method==='PUT'&&path.includes('/events/')&&saved){
      const input=body as Record<string,unknown>;
      if(input.state==='working')expect(creator).toBe(false);else{expect(creator).toBe(true);withdrawals++;}
      if(input.state==='working'){
        preparationPaths.push(path);
        if(preparationPaths.length===1){
          const event={id:path.split('/').at(-1),state:'working',version:2,note:input.note,responseRef:null};
          saved={...saved,state:'working',version:2};events=[...events,event];
          return {status:201,body:{request:{...saved,documentId:randomUUID()},event}};
        }
        expect(path).toBe(preparationPaths[0]);
        expect(input.expectedVersion).toBe(1);
        return {status:200,body:{request:saved,event:events.at(-1)}};
      }
      expect(input.expectedVersion).toBe(saved.version);
      saved={...saved,state:input.state,version:Number(saved.version)+1};
      events=[...events,{id:path.split('/').at(-1),state:input.state,note:input.note,responseRef:null}];
      return {status:201,body:{request:saved,event:events.at(-1)}};
    }
    if(method==='GET'&&path.startsWith('/requests/')&&saved){
      const mismatch=!creator&&changedOnce;
      if(mismatch)changedOnce=false;
      return {status:200,body:{request:saved,document:mismatch?{...docs[1],digest:'0'.repeat(64)}:docs[1],events,
        requestedVersionSuperseded:true,canStart:!creator&&saved.state==='open',
        canClose:!creator&&saved.state==='working',canWithdraw:creator&&saved.state!=='withdrawn'}};
    }
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('button',{name:'Index a new policy record',exact:true}).click();
  await page.getByLabel('Record title',{exact:true}).fill('Synthetic common area policy');
  await page.getByLabel('Internal source reference',{exact:true}).fill('PRIVATE-RECORD-100');
  await page.getByLabel('Index note',{exact:true}).fill('Initial synthetic index entry.');
  await page.getByRole('button',{name:'Save immutable indexed version',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Could not confirm the operation');
  await expect(page.getByLabel('Index note',{exact:true})).toHaveValue('Initial synthetic index entry.');
  await expect(page.getByText('Internal document version indexed.',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Retry the same operation',exact:true}).click();
  await page.getByRole('button',{name:'Index a superseding version',exact:true}).click();
  await page.getByLabel('Internal source reference',{exact:true}).fill('PRIVATE-RECORD-200');
  await page.getByLabel('Supersession reason',{exact:true}).fill('New physically retained version.');
  await page.getByRole('button',{name:'Save immutable indexed version',exact:true}).click();
  await page.getByRole('combobox',{name:'Policy version',exact:true}).selectOption('1');
  await expect(page.getByText('Source reference: PRIVATE-RECORD-100',{exact:true})).toBeVisible();
  await page.getByRole('combobox',{name:'Internal records officer',exact:true}).selectOption(officer.id);
  await page.getByLabel('Request purpose',{exact:true}).fill('Verify the fictional historic reference.');
  await page.getByRole('button',{name:'Open request for this exact version',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Could not confirm the operation');
  await expect(page.getByLabel('Request purpose',{exact:true})).toHaveValue('Verify the fictional historic reference.');
  await expect(page.getByText('Private internal request opened.',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Internal request timeline'})).toHaveCount(0);
  await page.getByRole('button',{name:'Retry the same operation',exact:true}).click();
  await expect(page.getByRole('region',{name:'Internal request timeline'})).toContainText('Requested version 1');
  expect(versionPaths).toHaveLength(3);expect(requestPaths).toHaveLength(2);
  await expect(page.getByRole('button',{name:'Start preparation',exact:true})).toHaveCount(0);
  creator=false;
  await page.reload();
  const select=page.getByRole('combobox',{name:'Open my internal request',exact:true});
  const assigned=page.getByRole('region',{name:'My assigned preparation queue'});
  await expect(assigned.getByRole('heading',{name:'Ready to prepare'})).toBeVisible();
  const button=assigned.getByRole('button',{name:'Open assigned request: Synthetic common area policy'});
  await button.click();
  await expect(page.getByRole('alert')).toContainText('The exact request changed');
  await expect(page.getByRole('button',{name:'Start preparation',exact:true})).toHaveCount(0);
  await button.click();
  const timeline=page.getByRole('region',{name:'Internal request timeline'});
  await expect(timeline).toBeFocused();
  await expect(timeline).toContainText('This request stays on its exact original version.');
  await expect(timeline).toContainText('PRIVATE-RECORD-100');
  await expect(timeline).not.toContainText('PRIVATE-RECORD-200');
  await page.getByLabel('Start preparation reason',{exact:true}).fill('Started checking the synthetic reference.');
  await page.getByRole('button',{name:'Start preparation',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Could not confirm the operation',{timeout:2500});
  await expect(page.getByLabel('Start preparation reason',{exact:true})).toHaveValue('Started checking the synthetic reference.');
  await expect(page.getByText('Request status recorded.',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Retry the same operation',exact:true}).click();
  await expect(page.getByText('Status: In preparation',{exact:true})).toBeVisible();
  expect(preparationPaths).toHaveLength(2);
  await expect(assigned.getByRole('heading',{name:'Continue preparation'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Withdraw my request',exact:true})).toHaveCount(0);
  creator=true;
  await page.reload();
  await select.selectOption({label:'Synthetic common area policy · v1 · In preparation'});
  await page.getByLabel('Withdraw my request reason',{exact:true}).fill('This internal request is no longer needed.');
  await page.getByRole('button',{name:'Withdraw my request',exact:true}).click();
  await expect(page.getByText('Status: Withdrawn',{exact:true})).toBeVisible();
  expect(withdrawals).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px requester withdrawal stops assigned preparation even when the original source cannot open',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const id=randomUUID(),documentId=randomUUID(),digest='7'.repeat(64);
  let applicant=true,version=2,state='working',attempts=0,accepted=false;
  let requestPath='';
  await installBundle(context,({path,method,body})=>{
    const item={id,documentId,requestedRevision:1,requestedDigest:digest,purpose:'Private draft purpose',state,version};
    if(path===''&&method==='GET')return {status:200,body:{
      documents:[{id:documentId,title:'Synthetic missing source'}],officers:[],
      requests:applicant?[{...item,canWithdraw:state==='working'}]:state==='working'?[item]:[],
      preparationQueue:!applicant&&state==='working'?[{...item,title:'Synthetic missing source',superseded:false}]:[],
    }};
    if(path==='/requests/'+id&&method==='GET')return {status:state==='withdrawn'&&!applicant?404:409};
    if(path.startsWith('/requests/'+id+'/events/')&&method==='PUT'){
      expect(applicant).toBe(true);
      expect(body).toEqual({expectedVersion:2,state:'withdrawn',note:'Withdraw this unavailable original request.',responseRef:null});
      attempts++;
      if(!accepted){accepted=true;requestPath=path;version=3;state='withdrawn';return {status:0,abort:true};}
      expect(path).toBe(requestPath);
      return {status:200,body:{request:{...item,state,version},event:{state:'withdrawn'}}};
    }
    return {status:404};
  });
  await openFixture(page);
  const picker=page.getByRole('combobox',{name:'Open my internal request',exact:true});
  await picker.selectOption(id);
  await expect(page.getByRole('alert')).toContainText('This version or status changed');
  const withdrawal=page.getByRole('region',{name:'Withdraw my pending requests'});
  await withdrawal.getByText('Synthetic missing source · v1 · In preparation',{exact:true}).click();
  await withdrawal.getByLabel('Withdrawal reason').fill('Withdraw this unavailable original request.');
  await withdrawal.getByRole('button',{name:'Withdraw and end request access'}).click();
  await expect(page.getByRole('button',{name:'Retry the same operation'})).toBeVisible();
  await page.getByRole('button',{name:'Retry the same operation'}).click();
  await expect(page.getByText('Request withdrawn. The assigned officer can no longer open this request.')).toBeVisible();
  await expect(withdrawal).toHaveCount(0);
  expect(attempts).toBe(2);
  applicant=false;
  await page.reload();
  await expect(page.getByText('No currently actionable records requests are assigned to you.')).toBeVisible();
  await expect(picker.locator('option')).toHaveCount(1);
  await expect(page.getByText('Private draft purpose')).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px HOA close receipt is exact, redacted, and not a document release',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const requestId=randomUUID(),documentId=randomUUID(),closedEventId=randomUUID(),documentDigest='1'.repeat(64),
    closedAt='2027-01-01T12:00:00.000Z';
  const doc={id:documentId,title:'Synthetic private policy',revision:1,sourceRef:'INTERNAL-PRIVATE-REF',
    note:'Private note',digest:documentDigest};
  const selected={id:requestId,documentId,requestedRevision:1,requestedDigest:documentDigest,
    purpose:'A private request purpose',state:'closed',version:3};
  const receipt={schemaVersion:1,state:'internal-preparation-closed',requestId,requestVersion:3,documentId,
    documentRevision:1,documentDigest,closedEventId,closedAt};
  let wrongDigest=true,attempts=0,downloads=0;
  page.on('download',()=>downloads++);
  await installBundle(context,({path,method,headers,query})=>{
    expect(method).toBe('GET');
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path==='')return {status:200,body:{documents:[{...doc,revision:2,digest:'2'.repeat(64)}],requests:[selected],officers:[]}};
    if(path==='/requests/'+requestId)return {status:200,body:{request:selected,document:doc,
      requestedVersionSuperseded:true,canStart:false,canClose:false,canWithdraw:false,
      events:[{id:closedEventId,state:'closed',note:'Internal event note',responseRef:'PRIVATE-PREP',occurredAt:closedAt}]}};
    if(path==='/requests/'+requestId+'/preparation-receipt'){
      expect(Object.fromEntries(query)).toEqual({expectedVersion:'3'});
      attempts++;
      return {status:200,body:{...receipt,documentDigest:wrongDigest?'2'.repeat(64):documentDigest,hiddenNote:'Never export extra fields'}};
    }
    return {status:404};
  });
  await openFixture(page);
  await page.getByLabel('Open my internal request').selectOption(requestId);
  const timeline=page.getByRole('region',{name:'Internal request timeline'});
  const download=timeline.getByRole('button',{name:'Download redacted preparation receipt',exact:true});
  await download.click();
  await expect(page.getByRole('alert')).toContainText('This version or status changed');
  expect(downloads).toBe(0);
  wrongDigest=false;
  const [file]=await Promise.all([page.waitForEvent('download'),download.click()]);
  expect(file.suggestedFilename()).toBe('hoa-internal-preparation-receipt.json');
  const bytes:Buffer[]=[];
  for await(const chunk of await file.createReadStream())bytes.push(Buffer.from(chunk));
  expect(JSON.parse(Buffer.concat(bytes).toString('utf8'))).toEqual(receipt);
  await expect(page.getByText('Internal receipt downloaded. No document was released or sent.')).toBeVisible();
  expect(attempts).toBe(2);
  expect(await timeline.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('Private current policy batch validates every receipt and reopens actual request rows at phone and desktop widths',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const officer={id:randomUUID(),name:'Synthetic Packet Officer'};
  const docs=['Agenda policy','Grounds rules','Pool rules'].map((title,i)=>({id:randomUUID(),title,revision:1,digest:String(i+1).repeat(64),sourceRef:'PRIVATE-'+i,note:'Fictional source.'}));
  const requests:Array<Record<string,unknown>>=[];let pathKey='',writes=0;
  await installBundle(context,({path,method,body})=>{
    if(path===''&&method==='GET')return {status:200,body:{documents:docs,requests,officers:[officer]}};
    if(method==='PUT'&&path.startsWith('/request-batches/')){
      const input=body as {documents:Array<{documentId:string;revision:number;digest:string}>;officerId:string;purpose:string};
      expect(input.documents).toEqual(docs.slice(0,2).map(d=>({documentId:d.id,revision:d.revision,digest:d.digest})));expect(input.officerId).toBe(officer.id);
      writes++;if(writes===1){pathKey=path;requests.push(...input.documents.map((d,i)=>({id:`00000000-0000-8000-8000-00000000000${i}`,documentId:d.documentId,requestedRevision:d.revision,requestedDigest:d.digest,purpose:input.purpose,state:'open',version:1,canWithdraw:true})));}
      else expect(path).toBe(pathKey);
      const receipt={batchId:path.split('/').at(-1),officerId:officer.id,purpose:input.purpose,requests:requests.map(r=>({requestId:r.id,documentId:r.documentId,revision:r.requestedRevision,digest:r.requestedDigest}))};
      return {status:writes===1?201:200,body:writes===1?{...receipt,requests:receipt.requests.slice(0,1)}:receipt};
    }
    if(method==='GET'&&path.startsWith('/requests/')){
      const r=requests.find(item=>item.id===path.split('/').at(-1));if(!r)return {status:404};
      return {status:200,body:{request:r,document:docs.find(d=>d.id===r.documentId),events:[],canWithdraw:true}};
    }
    return {status:404};
  });
  await openFixture(page);await page.getByText('Prepare several current records together',{exact:true}).click();
  await page.getByRole('checkbox',{name:'Agenda policy (v1)',exact:true}).check();await page.getByRole('checkbox',{name:'Grounds rules (v1)',exact:true}).check();
  await page.getByLabel('Batch preparation officer').selectOption(officer.id);await page.getByLabel('Shared internal preparation purpose').fill('Prepare fictional board packet references.');
  await page.getByRole('button',{name:'Open exact private preparation requests'}).click();
  await expect(page.getByRole('alert')).toContainText('Could not confirm');await expect(page.getByText('2 private preparation requests recorded.')).toHaveCount(0);
  await page.getByRole('button',{name:'Retry the same operation'}).click();await expect(page.getByRole('status').filter({hasText:'2 private preparation requests recorded'})).toBeVisible();
  await page.getByLabel('Open my internal request').selectOption(String(requests[0].id));await expect(page.getByRole('region',{name:'Internal request timeline'})).toContainText('Agenda policy');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);await page.setViewportSize({width:1280,height:900});
  await page.reload();await expect(page.getByLabel('Open my internal request')).toContainText('Grounds rules');expect(writes).toBe(2);
});


test('390px requester replaces a superseded preparation with latest exact policy and recovers without another write',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const officer={id:randomUUID(),name:'Current officer'},documentId=randomUUID(),oldId=randomUUID(),purpose='Prepare internal policy evidence.',reason='Use the revised current policy instead.';
 const oldDoc={id:documentId,title:'Policy record',revision:1,sourceRef:'OLD-REF',note:'Original internal version.',digest:'a'.repeat(64)},latest={...oldDoc,revision:2,sourceRef:'NEW-REF',note:'Revised internal version.',digest:'b'.repeat(64)};
 const prior={id:oldId,documentId,requestedRevision:1,requestedDigest:oldDoc.digest,purpose,state:'working',version:2,canWithdraw:true};let successor:Record<string,unknown>|null=null,receipt:Record<string,unknown>|null=null,writes=0,reads=0,writePath='';
 await installBundle(context,({path,method,body})=>{
  if(path==='')return {status:200,body:{documents:[latest],requests:successor?[{...prior,state:'withdrawn',version:3,canWithdraw:false},successor]:[prior],officers:[officer]}};
  if(path==='/requests/'+oldId&&method==='GET')return {status:200,body:{request:prior,document:oldDoc,canStart:false,canClose:false,canWithdraw:true,requestedVersionSuperseded:true,replacementSource:latest,events:[]}};
  if(successor&&path==='/requests/'+successor.id)return {status:200,body:{request:successor,document:latest,canStart:false,canClose:false,canWithdraw:true,events:[]}};
  if(path.startsWith('/requests/'+oldId+'/replace-source/')&&method==='PUT'){writes++;writePath=path;expect(body).toEqual({expectedVersion:2,documentDigest:oldDoc.digest,latestRevision:2,latestDigest:latest.digest,reason,replacementConfirmed:true});const eventId=path.split('/').at(-1)!,h=createHash('sha256').update(JSON.stringify(['hoa-policy-request-replacement-v1',tenantId,oldId,eventId])).digest('hex'),newId=`${h.slice(0,8)}-${h.slice(8,12)}-8${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;successor={...prior,id:newId,requestedRevision:2,requestedDigest:latest.digest,state:'open',version:1};receipt={oldRequestId:oldId,oldVersion:3,eventId,newRequestId:newId,documentId,previousRevision:1,previousDigest:oldDoc.digest,revision:2,digest:latest.digest,purpose,reason,replacedAt:'2026-12-28T12:00:00Z'};return {status:0,abort:true};}
  if(path===writePath+'/recover'&&method==='POST'){reads++;return {status:200,body:receipt};}return {status:404};
 });
 await openFixture(page);await page.getByRole('combobox',{name:'Open my internal request'}).selectOption(oldId);
 await expect(page.getByText('Latest internal reference: NEW-REF')).toBeVisible();await page.getByLabel('Reason to replace superseded request').fill(reason);await page.getByLabel('I reviewed the latest exact policy version and authorize a replacement preparation request only.').check();await page.getByRole('button',{name:'Replace superseded preparation request'}).click();
 await page.getByRole('button',{name:'Check saved version replacement without resubmitting'}).click();await expect(page.getByText(/Old preparation request withdrawn/)).toBeVisible();expect(writes).toBe(1);expect(reads).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});


test('390px requester recalls an exact closed preparation and assigns fresh work to another eligible officer',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const priorOfficer={id:randomUUID(),name:'Prior officer'},officer={id:randomUUID(),name:'New officer'},documentId=randomUUID(),oldId=randomUUID(),closedEventId=randomUUID();
 const document={id:documentId,title:'Internal policy',revision:1,sourceRef:'PRIVATE-REF',note:'Exact indexed source.',digest:'a'.repeat(64)},purpose='Prepare the internal policy reference.',reason='Prior preparation requires fresh work.';
 const original={id:oldId,documentId,requestedRevision:1,requestedDigest:document.digest,purpose,state:'closed',version:3};let writes=0,successor:Record<string,unknown>|null=null;
 await installBundle(context,({path,method,body})=>{
  if(path==='')return {status:200,body:{documents:[document],requests:successor?[{...original,state:'withdrawn',version:4},successor]:[original],officers:[priorOfficer,officer]}};
  if(path==='/requests/'+oldId)return {status:200,body:{request:original,document,canStart:false,canClose:false,canWithdraw:false,canRecallPrepared:true,transferCurrentOfficerId:priorOfficer.id,events:[{id:closedEventId,state:'closed',note:'Prepared reference.',responseRef:'PREPARED-OLD',occurredAt:'2026-12-28T12:00:00Z'}]}};
  if(path.startsWith('/requests/'+oldId+'/transfers/')&&method==='PUT'){writes++;expect(body).toEqual({expectedVersion:3,documentDigest:document.digest,officerId:officer.id,closedEventId,reason,transferConfirmed:true});const eventId=path.split('/').at(-1)!;const hash=createHash('sha256').update(JSON.stringify(['hoa-policy-request-transfer-v1',tenantId,oldId,eventId])).digest('hex');const id=`${hash.slice(0,8)}-${hash.slice(8,12)}-8${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;successor={...original,id,state:'open',version:1};return {status:201,body:{oldRequestId:oldId,oldVersion:4,eventId,newRequestId:id,documentId,revision:1,digest:document.digest,officerId:officer.id,closedEventId,reason,purpose,transferredAt:'2026-12-28T13:00:00Z'}};}
  if(successor&&path==='/requests/'+successor.id)return {status:200,body:{request:successor,document,canStart:false,canClose:false,canWithdraw:true,transferCurrentOfficerId:officer.id,events:[]}};return {status:404};
 });await openFixture(page);await page.getByLabel('Open my internal request').selectOption(oldId);
 const form=page.getByRole('form',{name:'Recall and request fresh internal preparation'});await form.getByLabel('Fresh preparation officer').selectOption(officer.id);await form.getByLabel('Reason for fresh internal preparation').fill(reason);await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Recall and assign fresh preparation'}).click();
 await expect(page.getByText('Prior preparation recalled and fresh preparation assigned to another eligible officer. No document was released.')).toBeVisible();await expect(page.getByRole('region',{name:'Internal request timeline'}).getByText('Status: Open')).toBeVisible();expect(writes).toBe(1);
});

test('390px officer closes individually reviewed native preparations and checks original cohort without another closure',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const documents=[1,2].map(i=>({id:randomUUID(),title:'Policy reference '+i,revision:1,sourceRef:'INT-SOURCE-'+i,note:'Retained private source '+i,digest:String(i).repeat(64)}));
 const requests=documents.map((d,i)=>({id:randomUUID(),documentId:d.id,requestedRevision:1,requestedDigest:d.digest,purpose:'Prepare exact internal reference '+i,state:'working',version:2,canWithdraw:false}));
 const queue=requests.map((r,i)=>({...r,title:documents[i].title,superseded:false}));let writes=0,reads=0,command:any,receipts:any=null;
 await installBundle(context,({path,method,body})=>{
  if(path===''&&method==='GET')return {status:200,body:{documents,requests:writes?requests.map(r=>({...r,state:'closed',version:3})):requests,officers:[],preparationQueue:writes?[]:queue}};
  const index=requests.findIndex(r=>path==='/requests/'+r.id);
  if(index>=0&&method==='GET')return {status:200,body:{request:requests[index],document:documents[index],canStart:false,canClose:true,canWithdraw:false,events:[]}};
  if(path==='/preparation-closure-cohort'&&method==='PUT'){writes++;command=body;expect(command.eachPreparationConfirmed).toBe(true);
   expect(command.entries.map((e:any)=>[e.requestId,e.documentDigest,e.note,e.responseRef])).toEqual(requests.map((r,i)=>[r.id,r.requestedDigest,'Prepared source '+i,'PREP-00'+i]));
   receipts=command.entries.map((e:any,i:number)=>({requestId:e.requestId,eventId:e.eventId,documentId:documents[i].id,documentDigest:e.documentDigest,version:3,closedAt:'2026-12-29T12:00:00Z'}));return {status:201,abort:true};}
  if(path==='/preparation-closure-cohort/recover'&&method==='POST'){reads++;expect(body).toEqual(command);return {status:200,body:{receipts}};}
  return {status:404};
 });
 await openFixture(page);
 for(const d of documents)await page.getByRole('button',{name:'Review for preparation cohort: '+d.title}).click();
 const form=page.getByRole('form',{name:'Close separately prepared internal records'});
 for(let i=0;i<documents.length;i++){const section=form.getByRole('group',{name:documents[i].title});await section.getByLabel('Separate preparation note').fill('Prepared source '+i);await section.getByLabel('Separate prepared internal reference').fill('PREP-00'+i);await section.getByLabel('I independently prepared and checked this exact source.').check();}
 await form.getByLabel('All selected internal preparations are complete.').check();await form.getByRole('button',{name:'Close selected internal preparations'}).click();
 await page.getByRole('button',{name:'Check saved preparation cohort'}).click();
 await expect(page.getByText('Separate internal preparations closed and verified. Nothing was released or sent.')).toBeVisible();expect(writes).toBe(1);expect(reads).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
