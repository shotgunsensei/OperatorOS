import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47881';
const root='/api/modules/hoa-property-management/board-followthrough';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyBoardFollowthrough from './PropertyBoardFollowthrough';
      createRoot(document.getElementById('root')!).render(<PropertyBoardFollowthrough tenantId={${JSON.stringify(tenantId)}}/>);`,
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
    const result=fixture({path:url.pathname.slice(root.length),method:req.method(),headers:req.headers(),body});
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

test('390px independent reviewer individually confirms selected evidence and recovers exact grouped receipts',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const meetingId=randomUUID(),officerId=randomUUID();
 const actions=[1,2].map(index=>{
  const itemId=randomUUID(),sourceDigest=String(index).repeat(64),id=randomUUID(),evidenceDigest=String(index+4).repeat(64);
  return {meetingId,meetingTitle:'Synthetic reviewed meeting',revision:1,itemId,topic:'Evidence action '+index,decision:'recorded',
   sourceOwnerId:officerId,sourceDueOn:'2027-01-02',sourceAction:'Perform internal action '+index+'.',signedAt:'2026-12-28T09:00:00Z',sourceDigest,
   followthrough:{id,meetingId,revision:1,itemId,sourceDigest,officerId,dueOn:'2027-01-02',directive:'Perform exact internal action '+index,
    acknowledgment:'Accepted assignment.',acknowledgedAt:'2026-12-28T09:00:00Z'},canAcknowledge:false,timing:'acknowledged',dueTiming:'upcoming',
   completion:{status:'submitted',canSubmit:false,canVerify:true,evidenceReference:'REF-'+index,completionSummary:'Verified work details '+index,evidenceDigest}};
 });
 const pins=actions.map(action=>({followId:action.followthrough.id,sourceDigest:action.sourceDigest,evidenceDigest:action.completion.evidenceDigest,evidenceReviewedConfirmed:true}));
 const receipts=pins.map(({followId,sourceDigest,evidenceDigest})=>({followId,sourceDigest,evidenceDigest,status:'internally-reviewed',reviewedAt:'2026-12-28T12:00:00Z'}));
 let writes=0,reads=0,done=false;
 await installBundle(context,({path,method,body,headers})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path===''&&method==='GET')return {status:200,body:{current:[],superseded:[],officers:[]}};
  if(path==='/my-completion-reviews'&&method==='GET')return {status:200,body:{current:done?[]:actions,more:false}};
  if(path==='/review-cohort'&&method==='PUT'){expect(body).toEqual({items:pins});writes++;done=true;return {status:201,abort:true};}
  if(path==='/review-cohort/recover'&&method==='POST'){expect(body).toEqual({items:pins});reads++;return {status:200,body:{created:false,receipts}};}
  return {status:404};
 });
 await openFixture(page);
 await page.getByRole('button',{name:'Reviews assigned to me'}).click();
 const section=page.getByRole('region',{name:'Review selected assigned evidence'});
 await section.getByRole('button',{name:'Review several assigned actions'}).click();
 await expect(section.getByText('Evidence reference: REF-1')).toBeVisible();
 await expect(section.getByText('Recorded work: Verified work details 2')).toBeVisible();
 const save=section.getByRole('button',{name:'Record selected independent reviews'});
 await section.getByRole('checkbox',{name:'I reviewed the exact evidence for Evidence action 1.'}).check();await expect(save).toBeDisabled();
 await section.getByRole('checkbox',{name:'I reviewed the exact evidence for Evidence action 2.'}).check();await save.click();
 await expect(page.getByRole('alert')).toContainText('Could not confirm');
 await page.getByRole('button',{name:'Check saved evidence reviews without resubmitting'}).click();
 await expect(page.getByText('Selected evidence independently reviewed for internal tracking. Confirmed by exact retained receipts; no write repeated.')).toBeVisible();
 expect(writes).toBe(1);expect(reads).toBe(1);
 await expect(page.getByText('No current completion reviews are assigned to you.')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px manager hands off exact signed meeting actions and verifies a lost receipt without resubmitting',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const officers=[{id:randomUUID(),name:'Officer A'},{id:randomUUID(),name:'Officer B'}],meetingId=randomUUID();
 const sources=officers.map((officer,index)=>({meetingId,meetingTitle:'Synthetic handoff meeting',revision:2,itemId:randomUUID(),
  topic:'Board action '+(index+1),decision:'recorded',sourceOwnerId:officer.id,sourceDueOn:'2027-01-0'+(index+2),
  sourceAction:'Perform internal action '+(index+1)+'.',signedAt:'2026-12-28T09:00:00Z',sourceDigest:String(index+1).repeat(64)}));
 type Pin={followId:string;itemId:string;sourceDigest:string};
 let savedBody:unknown=null,entries:Array<Record<string,unknown>>=[],writes=0,reads=0;
 await installBundle(context,({path,method,body,headers})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path===''&&method==='GET')return {status:200,body:{officers,superseded:[],current:sources.map(source=>({...source,
    followthrough:entries.find(row=>row.itemId===source.itemId)??null,canAcknowledge:false,timing:'upcoming',dueTiming:'upcoming'}))}};
  if(path==='/signed-handoff'&&method==='PUT'){
   const data=body as {meetingId:string;revision:number;items:Pin[];signedAssignmentsConfirmed:boolean};
   expect(data.meetingId).toBe(meetingId);expect(data.revision).toBe(2);expect(data.signedAssignmentsConfirmed).toBe(true);
   expect(data.items.map(({itemId,sourceDigest})=>({itemId,sourceDigest}))).toEqual(sources.map(({itemId,sourceDigest})=>({itemId,sourceDigest})));
   savedBody=body;writes++;
   entries=data.items.map(pin=>{
    const source=sources.find(row=>row.itemId===pin.itemId)!;
    return {id:pin.followId,meetingId,revision:2,itemId:pin.itemId,sourceDigest:pin.sourceDigest,officerId:source.sourceOwnerId,
      dueOn:source.sourceDueOn,directive:source.sourceAction,assignedAt:'2026-12-28T12:00:00Z',acknowledgment:null,acknowledgedAt:null};
   });
   return {status:201,abort:true};
  }
  if(path==='/signed-handoff/recover'&&method==='POST'){expect(body).toEqual(savedBody);reads++;return {status:200,body:{created:false,entries}};}
  return {status:404};
 });
 await openFixture(page);
 const section=page.getByRole('region',{name:'Signed meeting action handoff'});
 await section.getByRole('button',{name:'Hand off signed meeting actions'}).click();
 await section.getByLabel('Signed meeting').selectOption(meetingId+':2');
 await section.getByRole('checkbox',{name:/Board action 1/}).check();await section.getByRole('checkbox',{name:/Board action 2/}).check();
 const submit=section.getByRole('button',{name:'Record selected signed assignments'});
 await expect(submit).toBeDisabled();await section.getByRole('checkbox',{name:/I reviewed these exact signed actions/}).check();await submit.click();
 await expect(page.getByRole('alert')).toContainText('Could not confirm');
 await page.getByRole('button',{name:'Check saved signed handoff without resubmitting'}).click();
 await expect(page.getByText('Selected signed actions assigned in one internal handoff. Confirmed by exact retained receipts; no write repeated.')).toBeVisible();
 expect(writes).toBe(1);expect(reads).toBe(1);
 await expect(page.getByRole('article',{name:'Board action 1'}).getByText('Follow-through due 2027-01-02',{exact:false})).toBeVisible();
 await expect(page.getByRole('article',{name:'Board action 2'}).getByText('Follow-through due 2027-01-03',{exact:false})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px follow-through desk records a separately assigned action and keeps superseded history',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const officer={id:randomUUID(),name:'Synthetic Officer'};
  const source={meetingId:randomUUID(),meetingTitle:'Synthetic board session',revision:1,itemId:randomUUID(),topic:'Shared gate follow-through',
    decision:'recorded',sourceOwnerId:officer.id,sourceDueOn:'2026-12-10',sourceAction:'Arrange a fictional gate inspection.',
    signedAt:'2026-12-11T00:00:00.000Z',sourceDigest:'a'.repeat(64)};
  type Track={id:string;meetingId:string;revision:number;itemId:string;sourceDigest:string;officerId:string;dueOn:string;directive:string;assignedAt:string;acknowledgment:string|null;acknowledgedAt:string|null};
  let tracking:Track|null=null;
  let superseded=false;
  let assignedViewer=false;
  const assignmentPaths:string[]=[], acknowledgmentPaths:string[]=[];
  const wrongRecord=randomUUID();
  await installBundle(context,({path,method,body,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path===''&&method==='GET'){
      return {status:200,body:{officers:[officer],superseded:superseded?[tracking]:[],current:[
        superseded?{...source,revision:2,sourceDigest:'b'.repeat(64),sourceDueOn:'2026-12-28',followthrough:null,canAcknowledge:false,timing:'upcoming',dueTiming:'upcoming'}:
          {...source,followthrough:tracking,canAcknowledge:assignedViewer&&Boolean(tracking&&!tracking.acknowledgedAt),
            timing:tracking?.acknowledgedAt?'acknowledged':'overdue',dueTiming:'overdue'}]}};
    }
    if(method==='PUT'&&!path.endsWith('/acknowledge')){
      expect(body).toEqual({meetingId:source.meetingId,revision:1,itemId:source.itemId,sourceDigest:source.sourceDigest,officerId:officer.id,
        dueOn:'2026-12-12',directive:'Record the synthetic follow-through.'});
      assignmentPaths.push(path);
      tracking??={id:path.slice(1),meetingId:source.meetingId,revision:1,itemId:source.itemId,sourceDigest:source.sourceDigest,
        officerId:officer.id,dueOn:'2026-12-12',directive:'Record the synthetic follow-through.',assignedAt:'2026-12-12T01:00:00.000Z',
        acknowledgment:null,acknowledgedAt:null};
      return assignmentPaths.length===1?{status:201,body:{...tracking,id:wrongRecord}}:{status:200,body:tracking};
    }
    if(method==='PUT'&&path.endsWith('/acknowledge')&&tracking){
      expect(assignedViewer).toBe(true);
      expect(body).toEqual({sourceDigest:source.sourceDigest,notes:'Logged the fictional follow-through.'});
      acknowledgmentPaths.push(path);
      tracking={...tracking,acknowledgment:'Logged the fictional follow-through.',acknowledgedAt:'2026-12-13T04:00:00.000Z'};
      return {status:200,body:acknowledgmentPaths.length===1?{...tracking,acknowledgment:'Other response'}:tracking};
    }
    return {status:404};
  });
  await openFixture(page);
  await expect(page.getByText(/Original due 2026-12-10/)).toBeVisible();
  await page.getByRole('combobox',{name:'Follow-through officer',exact:true}).selectOption(officer.id);
  await page.getByLabel('Next due date',{exact:true}).fill('2026-12-12');
  await page.getByLabel('Next step',{exact:true}).fill('Record the synthetic follow-through.');
  const timingFilter=page.getByRole('combobox',{name:'Action timing'});
  const stageFilter=page.getByRole('combobox',{name:'Follow-through stage'});
  const target=page.getByRole('article',{name:'Shared gate follow-through'});
  await timingFilter.selectOption('upcoming');
  await expect(target).toBeHidden();
  await stageFilter.selectOption('unacknowledged');
  await timingFilter.selectOption('all');
  await expect(target).toBeHidden();
  await stageFilter.selectOption('unassigned');
  await expect(target.getByRole('combobox',{name:'Follow-through officer'})).toHaveValue(officer.id);
  await expect(target.getByLabel('Next due date')).toHaveValue('2026-12-12');
  await expect(target.getByLabel('Next step')).toHaveValue('Record the synthetic follow-through.');
  expect(assignmentPaths).toHaveLength(0);
  await stageFilter.selectOption('all');
  await page.getByRole('button',{name:'Assign follow-through',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Could not confirm');
  await expect(page.getByText('Follow-through officer and due date recorded.',{exact:true})).toHaveCount(0);
  expect(assignmentPaths).toHaveLength(1);
  await page.getByRole('button',{name:'Retry the same assignment'}).click();
  await expect.poll(()=>assignmentPaths.length).toBe(2);
  expect(new Set(assignmentPaths).size).toBe(1);
  await expect(page.getByText(/Follow-through due 2026-12-12/)).toBeVisible();
  const original=target.getByRole('region',{name:'Original signed action'});
  const next=target.getByRole('region',{name:'Assigned follow-through'});
  await expect(original).toContainText('Original due 2026-12-10');
  await expect(next).toContainText('Follow-through due 2026-12-12');
  await expect(target.getByText('Acknowledgment pending',{exact:true})).toBeVisible();
  const digest=target.getByText('Signed action digest: '+source.sourceDigest,{exact:true});
  await expect(digest).toBeHidden();
  const disclosure=target.getByText('Signed action audit details',{exact:true});
  await disclosure.focus();
  await disclosure.press('Enter');
  await expect(digest).toBeVisible();
  await disclosure.press('Enter');
  await expect(digest).toBeHidden();
  const bounds=async()=>{
    const one=await original.boundingBox(),two=await next.boundingBox();
    expect(one).not.toBeNull();
    expect(two).not.toBeNull();
    return {one:one!,two:two!};
  };
  const phone=await bounds();
  expect(phone.two.y).toBeGreaterThanOrEqual(phone.one.y+phone.one.height);
  await page.setViewportSize({width:1150,height:900});
  const desktop=await bounds();
  expect(Math.abs(desktop.one.y-desktop.two.y)).toBeLessThanOrEqual(1);
  expect(desktop.two.x).toBeGreaterThanOrEqual(desktop.one.x+desktop.one.width);
  await page.setViewportSize({width:390,height:844});
  expect(assignmentPaths).toHaveLength(2);
  expect(acknowledgmentPaths).toHaveLength(0);
  await expect(page.getByRole('button',{name:'Acknowledge assigned follow-through',exact:true})).toHaveCount(0);
  assignedViewer=true;
  await page.getByRole('button',{name:'Reload current signed actions',exact:true}).click();
  await page.getByLabel('Acknowledgment notes',{exact:true}).fill('Logged the fictional follow-through.');
  await page.getByRole('button',{name:'Acknowledge assigned follow-through',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Could not confirm');
  await expect(page.getByText('Officer acknowledgment recorded.',{exact:true})).toHaveCount(0);
  expect(acknowledgmentPaths).toHaveLength(1);
  await page.getByRole('button',{name:'Retry the same acknowledgment'}).click();
  await expect(page.getByText(/Officer acknowledgment: Logged the fictional/)).toBeVisible();
  expect(acknowledgmentPaths).toHaveLength(2);
  expect(new Set(acknowledgmentPaths).size).toBe(1);
  await page.getByRole('combobox',{name:'Action timing'}).selectOption('overdue');
  const work=page.getByRole('article',{name:'Shared gate follow-through'});
  await expect(work).toContainText('Overdue');
  await expect(work).toContainText('Acknowledged; completion not tracked');
  await page.getByRole('combobox',{name:'Action timing'}).selectOption('acknowledged');
  await expect(work).toBeVisible();
  await page.getByRole('combobox',{name:'Action timing'}).selectOption('all');
  superseded=true;
  await page.getByRole('button',{name:'Reload current signed actions',exact:true}).click();
  await expect(page.getByText(/Original due 2026-12-28/)).toBeVisible();
  await expect(page.getByRole('region',{name:'Superseded follow-through history'})).toContainText('Logged the fictional follow-through.');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px board action records actual completion privately and an independent assigned manager verifies it',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const performer={id:randomUUID(),name:'Synthetic Performer'},reviewer={id:randomUUID(),name:'Independent Officer'};
 const followId=randomUUID(),sourceDigest='a'.repeat(64),acknowledgmentDigest='b'.repeat(64);
 const reference='OPS-PRIVATE-248',summary='The actual internal gate checklist was recorded.';
 const evidenceDigest=createHash('sha256').update(JSON.stringify(['hoa-board-completion-evidence-v1',tenantId,followId,
   sourceDigest,acknowledgmentDigest,performer.id,reviewer.id,reference,summary])).digest('hex');
 const unrelatedDigest=createHash('sha256').update(JSON.stringify(['hoa-board-completion-evidence-v1',tenantId,followId,
   sourceDigest,acknowledgmentDigest,performer.id,reviewer.id,reference,'Different recorded work.'])).digest('hex');
 const attempts:unknown[]=[];
 const source={meetingId:randomUUID(),meetingTitle:'Synthetic board session',revision:1,itemId:randomUUID(),topic:'Shared gate follow-through',
  decision:'recorded',sourceOwnerId:performer.id,sourceDueOn:'2026-12-10',sourceAction:'Arrange a fictional gate inspection.',
  signedAt:'2026-12-11T00:00:00.000Z',sourceDigest,canAcknowledge:false,timing:'acknowledged',dueTiming:'overdue'};
 const followthrough={id:followId,officerId:performer.id,dueOn:'2026-12-12',directive:'Complete the assigned internal work.',
  acknowledgment:'Work accepted for tracking.',acknowledgedAt:'2026-12-13T04:00:00.000Z'};
 let currentRole:'performer'|'reviewer'|'other'='performer',state:'none'|'submitted'|'internally-reviewed'='none',writes=0;
 await installBundle(context,({path,method,headers,body})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(!path&&method==='GET')return {status:200,body:{officers:[performer,reviewer],superseded:[],current:[{...source,followthrough,completion:{
   status:state,canSubmit:currentRole==='performer'&&state==='none',canVerify:currentRole==='reviewer'&&state==='submitted',
   ...(currentRole==='performer'?{acknowledgmentDigest,reviewerChoices:[reviewer]}:{}),
   ...(state!=='none'&&currentRole!=='other'?{evidenceReference:reference,completionSummary:summary,evidenceDigest}:{}),
  }}]}};
  if(path==='/'+followId+'/completion'&&method==='PUT'){
   writes++;expect(currentRole).toBe('performer');
   expect(body).toEqual({sourceDigest,acknowledgmentDigest,reviewerId:reviewer.id,evidenceReference:reference,completionSummary:summary,workPerformedConfirmed:true});
   attempts.push(body);
   if(attempts.length===1){
    state='submitted';
    return {status:201,body:{status:state,evidenceDigest:unrelatedDigest}};
   }
   return {status:200,body:{status:state,evidenceDigest}};
  }
  if(path==='/'+followId+'/completion/verify'&&method==='PUT'){
   writes++;expect(currentRole).toBe('reviewer');
   expect(body).toEqual({sourceDigest,evidenceDigest,evidenceReviewedConfirmed:true});
   state='internally-reviewed';return {status:201,body:{status:state,evidenceDigest}};
  }
  return {status:404};
 });
 await openFixture(page);
 const action=page.getByRole('article',{name:'Shared gate follow-through'});
 const submit=action.getByRole('button',{name:'Record completion for review'});
 await expect(submit).toBeDisabled();
 await action.getByLabel('Independent reviewing officer').selectOption(reviewer.id);
 await action.getByLabel('Internal evidence reference').fill(reference);
 await action.getByLabel('Actual work recorded').fill(summary);
 await action.getByRole('checkbox',{name:'I performed the signed follow-through and recorded the evidence above.'}).check();
 await submit.click();
 await expect(page.getByRole('alert')).toContainText('Could not confirm');
 await expect(page.getByText('Completion evidence recorded for independent review.',{exact:true})).toHaveCount(0);
 await expect(action.getByText('Completion evidence submitted; independent review pending.')).toHaveCount(0);
 expect(attempts).toHaveLength(1);
 await page.getByRole('button',{name:'Retry the same completion evidence',exact:true}).click();
 await expect(action.getByText('Completion evidence submitted; independent review pending.')).toBeVisible();
 expect(attempts).toEqual([attempts[0],attempts[0]]);
 await expect(action.getByRole('button',{name:'Verify internal completion evidence'})).toHaveCount(0);
 currentRole='other';
 await page.getByRole('button',{name:'Reload current signed actions'}).click();
 await expect(action.getByText('Completion evidence submitted; independent review pending.')).toBeVisible();
 await expect(action.getByText(reference,{exact:false})).toHaveCount(0);
 currentRole='reviewer';
 await page.getByRole('button',{name:'Reload current signed actions'}).click();
 await expect(action.getByText(reference,{exact:false})).toBeVisible();
 const verify=action.getByRole('button',{name:'Verify internal completion evidence'});
 await expect(verify).toBeDisabled();
 await action.getByRole('checkbox',{name:'I independently checked the exact evidence above.'}).check();
 await verify.click();
 await expect(action.getByText('Completion evidence independently reviewed for internal tracking.')).toBeVisible();
 await expect(action.getByText(/Officer acknowledgment: Work accepted/)).toBeVisible();
 await page.getByRole('combobox',{name:'Action timing'}).selectOption('overdue');
 await expect(action).toHaveCount(0);
 await page.getByRole('combobox',{name:'Action timing'}).selectOption('internally-reviewed');
 await expect(action).toBeVisible();
 expect(writes).toBe(3);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px assigned board review inbox reaches an older exact action and clears private evidence on refresh denial',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const followId=randomUUID(),sourceDigest='a'.repeat(64),evidenceDigest='c'.repeat(64);
 const source={meetingId:randomUUID(),meetingTitle:'Older synthetic minutes',revision:2,itemId:randomUUID(),topic:'Older assigned review',
  decision:'recorded',sourceOwnerId:randomUUID(),sourceDueOn:'2026-12-01',sourceAction:'Check shared gate completion.',
  signedAt:'2026-12-02T00:00:00.000Z',sourceDigest,canAcknowledge:false,timing:'acknowledged',dueTiming:'overdue'};
 const reference='OPS-EXACT-HISTORY-28';
 const followthrough={id:followId,officerId:source.sourceOwnerId,dueOn:'2026-12-03',directive:'Record observed work.',
  acknowledgment:'Accepted by synthetic staff.',acknowledgedAt:'2026-12-04T00:00:00.000Z'};
 let open=true,denied=false,reads=0,writes=0;
 await installBundle(context,({path,method,headers,body})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(!path&&method==='GET')return {status:200,body:{current:[],superseded:[],officers:[]}};
  if(path==='/my-completion-reviews'&&method==='GET'){
   reads++;
   if(denied)return {status:403};
   return {status:200,body:{current:open?[{...source,followthrough,completion:{status:'submitted',
    canSubmit:false,canVerify:true,evidenceReference:reference,completionSummary:'The exact internal checklist was documented.',evidenceDigest}}]:[],
    more:open}};
  }
  if(path==='/'+followId+'/completion/verify'&&method==='PUT'){
   writes++;expect(body).toEqual({sourceDigest,evidenceDigest,evidenceReviewedConfirmed:true});
   open=false;return {status:201,body:{status:'internally-reviewed',evidenceDigest}};
  }
  return {status:404};
 });
 await openFixture(page);
 const action=page.getByRole('article',{name:'Older assigned review'});
 await expect(action).toHaveCount(0);
 await page.getByRole('button',{name:'Reviews assigned to me'}).click();
 await expect(action).toContainText(reference);
 const search=page.getByRole('searchbox',{name:'Find signed action'});
 await search.fill(reference);
 await expect(action).toBeHidden();
 await expect(page.getByText('No loaded actions match this search.')).toBeVisible();
 await search.fill('OLDER minutes');
 await expect(action).toBeVisible();
 await expect(page.getByText('More reviews are pending.')).toBeVisible();
 const verify=action.getByRole('button',{name:'Verify internal completion evidence'});
 await expect(verify).toBeDisabled();
 await action.getByRole('checkbox',{name:'I independently checked the exact evidence above.'}).check();
 denied=true;
 await page.getByRole('button',{name:'Reload my assigned reviews'}).click();
 await expect(page.getByRole('alert')).toContainText('Current HOA manager access is required.');
 await expect(action).toHaveCount(0);
 expect(writes).toBe(0);
 denied=false;
 await page.getByRole('button',{name:'Reload my assigned reviews'}).click();
 await expect(action).toContainText(reference);
 await expect(verify).toBeDisabled();
 await action.getByRole('checkbox',{name:'I independently checked the exact evidence above.'}).check();
 await verify.click();
 await expect(page.getByText('No current completion reviews are assigned to you.')).toBeVisible();
 await expect(action).toHaveCount(0);
 expect(reads).toBe(4);
 expect(writes).toBe(1);
 await page.getByRole('button',{name:'All current actions'}).click();
 await expect(page.getByRole('combobox',{name:'Action timing'})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px HOA board can find overdue actions by exact next step without marking evidence complete',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const officer={id:randomUUID(),name:'Synthetic board officer'};
  const make=(topic:string,dueTiming:string,stage:string)=>{
    const meetingId=randomUUID(),itemId=randomUUID(),sourceDigest='a'.repeat(64);
    const followthrough=stage==='unassigned'?null:{id:randomUUID(),meetingId,itemId,sourceDigest,revision:1,officerId:officer.id,
      dueOn:'2027-01-15',directive:'Synthetic follow-through',acknowledgment:stage==='unacknowledged'?null:'Acknowledged',
      acknowledgedAt:stage==='unacknowledged'?null:'2027-01-16T00:00:00Z'};
    const status=stage==='pending'?'submitted':stage==='reviewed'?'internally-reviewed':stage==='missing'?'unavailable':'none';
    return {meetingId,itemId,revision:1,topic,meetingTitle:'Synthetic action meeting',decision:'recorded',sourceOwnerId:officer.id,
      sourceDueOn:'2027-01-14',sourceAction:'Synthetic board task.',signedAt:'2027-01-01T00:00:00Z',sourceDigest,
      followthrough,canAcknowledge:false,dueTiming,timing:dueTiming,completion:{status,canSubmit:false,canVerify:stage==='pending',evidenceDigest:'b'.repeat(64)}};
  };
  const tasks=[
    make('Find an owner','overdue','unassigned'),make('Confirm handoff','overdue','unacknowledged'),
    make('Record gate repair','overdue','evidence'),make('Check pool evidence','overdue','pending'),
    make('Already reviewed','overdue','reviewed'),make('Unverified evidence','overdue','missing'),
    make('Future review','upcoming','pending'),
  ];
  let forbidden=false;
  const writes:string[]=[];
  await installBundle(context,({path,method,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(method!=='GET'){writes.push(method);return {status:400};}
    if(path!==''||forbidden)return {status:403};
    return {status:200,body:{current:tasks,officers:[officer],superseded:[],more:false}};
  });
  await openFixture(page);
  const desk=page.getByRole('region',{name:'Signed board action follow-through'});
  const timing=desk.getByRole('combobox',{name:'Action timing'});
  const stage=desk.getByRole('combobox',{name:'Follow-through stage'});
  await timing.selectOption('overdue');
  await stage.selectOption({label:'Awaiting independent review (1)'},{timeout:3500});
  await expect(desk.getByRole('article')).toHaveCount(1);
  const pending=desk.getByRole('article',{name:'Check pool evidence'});
  await expect(pending).toContainText('independent review pending');
  await expect(pending).toContainText('Overdue');
  await expect(desk.getByRole('article',{name:'Already reviewed'})).toHaveCount(0);
  await timing.selectOption('all');
  await expect(desk.getByRole('article')).toHaveCount(2);
  await expect(stage.locator('option:checked')).toHaveText('Awaiting independent review (2)');
  await stage.selectOption({label:'Needs completion evidence (1)'});
  await expect(desk.getByRole('article',{name:'Record gate repair'})).toBeVisible();
  await stage.selectOption({label:'Evidence unavailable (1)'});
  await expect(desk.getByRole('article',{name:'Unverified evidence'})).toBeVisible();
  forbidden=true;
  await desk.getByRole('button',{name:'Reload current signed actions'}).click();
  await expect(desk.getByRole('alert')).toContainText('Current HOA manager access is required');
  await expect(desk.getByRole('article')).toHaveCount(0);
  await expect(stage).toBeDisabled();
  await expect(stage.locator('option:checked')).toHaveText('Evidence unavailable');
  expect(writes).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px board action lookup separates duplicate topics and retains an unsent assignment',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const officer={id:randomUUID(),name:'Synthetic Officer'};
  const make=(meetingTitle:string)=>({meetingId:randomUUID(),itemId:randomUUID(),revision:1,topic:'Gate repair',
    meetingTitle,decision:'recorded',sourceOwnerId:officer.id,sourceDueOn:'2027-01-14',sourceAction:'Synthetic internal inspection.',
    signedAt:'2027-01-01T00:00:00.000Z',sourceDigest:'a'.repeat(64),followthrough:null,canAcknowledge:false,timing:'overdue'});
  let reads=0,writes=0,denied=false;
  await installBundle(context,({path,method,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(method!=='GET'){writes++;return {status:400};}
    reads++;
    return path||denied?{status:403}:{status:200,body:{current:[make('North Board'),make('South Board')],officers:[officer],superseded:[]}};
  });
  await openFixture(page);
  const north=page.getByRole('article',{name:'Gate repair'}).filter({hasText:'North Board'});
  const south=page.getByRole('article',{name:'Gate repair'}).filter({hasText:'South Board'});
  await north.getByLabel('Follow-through officer').selectOption(officer.id);
  await north.getByLabel('Next due date').fill('2027-01-20');
  await north.getByLabel('Next step').fill('Keep this unsent assignment draft.');
  const search=page.getByRole('searchbox',{name:'Find signed action'});
  await expect(search).toBeVisible({timeout:3500});
  await search.fill(' SOUTH   gate ');
  await expect(south).toBeVisible();
  await expect(north).toBeHidden();
  await search.fill('internal inspection');
  await expect(page.getByText('No loaded actions match this search.')).toBeVisible();
  await page.getByRole('button',{name:'Clear action search'}).click();
  await expect(search).toBeFocused();
  await expect(north.getByLabel('Next step')).toHaveValue('Keep this unsent assignment draft.');
  await expect(north.getByLabel('Next due date')).toHaveValue('2027-01-20');
  await expect(north.getByLabel('Follow-through officer')).toHaveValue(officer.id);
  const timing=page.getByRole('combobox',{name:'Action timing'});
  const stage=page.getByRole('combobox',{name:'Follow-through stage'});
  await timing.selectOption('due');
  await stage.selectOption('unacknowledged');
  await search.fill('other action');
  const reset=page.getByRole('button',{name:'Reset action filters'});
  await reset.click();
  await expect(timing).toHaveValue('all');
  await expect(stage).toHaveValue('all');
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(reset).toHaveCount(0);
  await expect(north.getByLabel('Next step')).toHaveValue('Keep this unsent assignment draft.');
  await expect(north.getByLabel('Next due date')).toHaveValue('2027-01-20');
  await expect(north.getByLabel('Follow-through officer')).toHaveValue(officer.id);
  await expect(south).toBeVisible();
  expect(reads).toBe(1);
  expect(writes).toBe(0);
  denied=true;
  await page.getByRole('button',{name:'Reload current signed actions'}).click();
  await expect(page.getByRole('alert')).toContainText('Current HOA manager access is required');
  await expect(search).toBeDisabled();
  await expect(north).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px responsible officer filter preserves draft and uses exact current assignment',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const one={id:randomUUID(),name:'Same Officer'},two={id:randomUUID(),name:'Same Officer'};
  const removed=randomUUID();
  const source=(topic:string,owner:string,timing:string='due')=>({meetingId:randomUUID(),meetingTitle:'Synthetic board',
    revision:1,itemId:randomUUID(),topic,decision:'recorded',sourceOwnerId:owner,sourceDueOn:'2026-12-10',
    sourceAction:'Review synthetic work.',signedAt:'2026-12-01T00:00:00Z',sourceDigest:'a'.repeat(64),
    canAcknowledge:false,timing,dueTiming:timing});
  const current=(officerId:string)=>({id:randomUUID(),officerId,dueOn:'2026-12-12',directive:'Synthetic tracking.',
    acknowledgment:null,acknowledgedAt:null});
  const records=[
    {...source('Draft assignment',one.id),followthrough:null},
    {...source('Reassigned exact action',one.id),followthrough:current(two.id)},
    {...source('Unavailable current officer',one.id),followthrough:current(removed)},
    {...source('Upcoming exact action',two.id,'upcoming'),followthrough:null},
  ];
  let writes=0;
  await installBundle(context,({path,method,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path===''&&method==='GET')return {status:200,body:{officers:[one,two],current:records,superseded:[]}};
    if(method!=='GET')writes++;
    return {status:404};
  });
  await openFixture(page);
  const card=page.getByRole('article',{name:'Draft assignment',exact:true});
  await card.getByLabel('Next step').fill('Unsaved synthetic draft');
  const officer=page.getByRole('combobox',{name:'Responsible officer',exact:true});
  const timing=page.getByRole('combobox',{name:'Action timing',exact:true});
  const stage=page.getByRole('combobox',{name:'Follow-through stage',exact:true});
  const reassigned=page.getByRole('article',{name:'Reassigned exact action',exact:true});
  const unavailable=page.getByRole('article',{name:'Unavailable current officer',exact:true});
  await expect(officer).toHaveAccessibleName('Responsible officer');
  await expect(officer).toHaveAccessibleDescription('Uses the assigned follow-through officer when present, otherwise the original signed owner.');
  await expect(officer.locator('option[value="officer:'+one.id+'"]')).toHaveText('Same Officer · '+one.id.slice(-6));
  await expect(officer.locator('option[value="officer:'+two.id+'"]')).toHaveText('Same Officer · '+two.id.slice(-6));
  await officer.selectOption('officer:'+one.id);
  await expect(card).toBeVisible();
  await expect(reassigned).toBeHidden();
  await expect(unavailable).toBeHidden();
  await officer.selectOption('officer:'+two.id);
  await timing.selectOption('due');
  await expect(reassigned).toBeVisible();
  await expect(card).toBeHidden();
  await expect(stage.locator('option[value="unacknowledged"]')).toHaveText('Acknowledgment pending (1)');
  await stage.selectOption('unacknowledged');
  await expect(reassigned).toBeVisible();
  await officer.selectOption('unverified');
  await expect(unavailable).toBeVisible();
  await expect(reassigned).toBeHidden();
  await page.getByRole('button',{name:'Reset action filters'}).click();
  await expect(card).toBeVisible();
  await expect(card.getByLabel('Next step')).toHaveValue('Unsaved synthetic draft');
  await expect(officer).toHaveValue('all');
  expect(writes).toBe(0);
});

test('390px board checklist refreshes the exact open worklist before downloading and never writes',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const officer={id:randomUUID(),name:'Synthetic officer'};
  const action={meetingId:randomUUID(),meetingTitle:'Synthetic meeting',revision:1,itemId:randomUUID(),topic:'Gate follow-up',
    decision:'recorded',sourceOwnerId:officer.id,sourceDueOn:'2027-01-10',sourceAction:'PRIVATE source wording',
    sourceDigest:'a'.repeat(64),signedAt:'2027-01-01T00:00:00Z',followthrough:null,canAcknowledge:false,timing:'overdue',dueTiming:'overdue'};
  let reads=0,writes=0,changed=false,downloads=0;
  await installBundle(context,({path,method,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path!==''||method!=='GET'){writes++;return {status:403};}
    reads++;
    return {status:200,body:{officers:[officer],superseded:[],current:[changed?{...action,sourceDueOn:'2027-01-11',revision:2,sourceDigest:'b'.repeat(64)}:action]}};
  });
  page.on('download',()=>{downloads++;});
  await openFixture(page);
  const button=page.getByRole('button',{name:'Download open action checklist (1)',exact:true});
  await expect(button).toBeEnabled();
  changed=true;
  await button.click();
  await expect(page.getByRole('alert')).toContainText('Current open board actions changed');
  expect(downloads).toBe(0);
  expect(writes).toBe(0);
  await page.getByRole('button',{name:'Reload current signed actions',exact:true}).click();
  await expect(button).toBeEnabled();
  const received=page.waitForEvent('download');
  await button.click();
  const download=await received;
  expect(download.suggestedFilename()).toBe('open-board-action-checklist.html');
  const stream=await download.createReadStream();
  const chunks:Buffer[]=[];
  for await(const chunk of stream)chunks.push(Buffer.from(chunk));
  const html=Buffer.concat(chunks).toString('utf8');
  expect(html).toContain('Due 2027-01-11');
  expect(html).not.toContain('PRIVATE source wording');
  expect(html).not.toContain('Due 2027-01-10');
  expect(reads).toBe(4);
  expect(writes).toBe(0);
});

test('390px board assignment fills signed details by exact officer identity and preserves manager edits',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const officers=[{id:randomUUID(),name:'Alex Officer'},{id:randomUUID(),name:'Alex Officer'}];
  const source={meetingId:randomUUID(),meetingTitle:'Synthetic board session',revision:1,itemId:randomUUID(),topic:'Gate inspection',
    decision:'recorded',sourceOwnerId:officers[1].id,sourceDueOn:'2026-12-31',sourceAction:'Arrange the shared gate inspection.',
    signedAt:'2026-12-22T00:00:00.000Z',sourceDigest:'a'.repeat(64),canAcknowledge:false,timing:'upcoming',dueTiming:'upcoming'};
  const unavailable={...source,itemId:randomUUID(),topic:'Unverified owner',sourceOwnerId:randomUUID(),sourceDueOn:'2026-02-30',sourceAction:'x'.repeat(601),sourceDigest:'b'.repeat(64)};
  let tracking:any=null,writes=0;
  await installBundle(context,({method,path,body,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(method==='GET'&&path==='')return {status:200,body:{officers,superseded:[],current:[{...source,followthrough:tracking},{...unavailable,followthrough:null}]}};
    if(method==='PUT'){
      writes++;
      expect(body).toEqual({meetingId:source.meetingId,revision:source.revision,itemId:source.itemId,sourceDigest:source.sourceDigest,
        officerId:officers[1].id,dueOn:'2027-01-05',directive:'Use manager-approved inspection instructions.'});
      tracking={...(body as object),id:path.slice(1),acknowledgment:null,acknowledgedAt:null};
      return {status:201,body:tracking};
    }
    return {status:404};
  });
  await openFixture(page);
  const item=page.getByRole('article',{name:'Gate inspection'});
  const officer=item.getByRole('combobox',{name:'Follow-through officer'});
  await expect(officer.getByRole('option',{name:'Alex Officer · '+officers[1].id.slice(-6)})).toHaveCount(1);
  await item.getByLabel('Next due date').fill('2027-01-05');
  await item.getByLabel('Next step').fill('Use manager-approved inspection instructions.');
  await item.getByRole('button',{name:'Use signed details'}).click();
  await expect(officer).toHaveValue(officers[1].id);
  await expect(item.getByLabel('Next due date')).toHaveValue('2027-01-05');
  await expect(item.getByLabel('Next step')).toHaveValue('Use manager-approved inspection instructions.');
  expect(writes).toBe(0);
  const other=page.getByRole('article',{name:'Unverified owner'});
  await expect(other.getByRole('button',{name:'Use signed details'})).toBeDisabled();
  await expect(other.getByRole('button',{name:'Assign follow-through'})).toBeDisabled();
  await item.getByRole('button',{name:'Assign follow-through'}).click();
  await expect(item.getByRole('region',{name:'Assigned follow-through'})).toContainText('Use manager-approved inspection instructions.');
  expect(writes).toBe(1);
});


test('390px officer acknowledges multiple exact assigned actions with individual notes',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const meetingId=randomUUID(),officerId=randomUUID();
 const actions=[1,2].map(n=>{const itemId=randomUUID(),sourceDigest=String(n).repeat(64);return {meetingId,meetingTitle:'Officer assignment meeting',revision:1,itemId,topic:'Assigned action '+n,decision:'recorded',sourceOwnerId:officerId,sourceDueOn:'2027-01-02',sourceAction:'Perform internal task '+n,signedAt:'2026-12-28T00:00:00Z',sourceDigest,canAcknowledge:true,timing:'upcoming',followthrough:{id:randomUUID(),meetingId,revision:1,itemId,sourceDigest,officerId,dueOn:'2027-01-02',directive:'Exact assignment '+n,acknowledgment:null as string|null,acknowledgedAt:null as string|null}};});
 let writes=0,recovered=0;
 const items=actions.map((a,i)=>({followId:a.followthrough.id,sourceDigest:a.sourceDigest,notes:'Officer reviewed task '+(i+1)}));
 await installBundle(context,({path,method,body})=>{
  if(path==='')return {status:200,body:{current:actions,superseded:[],officers:[{id:officerId,name:'Officer'}]}};
  if(path==='/acknowledge-cohort'&&method==='PUT'){expect(body).toEqual({items,assignmentsReviewedConfirmed:true});writes++;actions.forEach((a,i)=>{a.canAcknowledge=false;a.followthrough.acknowledgment=items[i].notes;a.followthrough.acknowledgedAt='2026-12-28T01:00:00Z';});return {status:0,abort:true};}
  if(path==='/acknowledge-cohort/recover'&&method==='POST'){expect(body).toEqual({items,assignmentsReviewedConfirmed:true});recovered++;return {status:200,body:{entries:actions.map(a=>a.followthrough)}};}
  return {status:404};
 });
 await openFixture(page);
 await page.getByLabel('Include acknowledgment for Assigned action 1').check();await page.getByLabel('Include acknowledgment for Assigned action 2').check();
 await page.getByLabel('Acknowledgment for Assigned action 1',{exact:true}).fill(items[0].notes);await page.getByLabel('Acknowledgment for Assigned action 2',{exact:true}).fill(items[1].notes);
 await expect(page.getByRole('button',{name:'Record selected officer acknowledgments'})).toBeDisabled();
 await page.getByLabel('I reviewed each selected assignment and its individual acknowledgment.').check();
 await page.getByRole('button',{name:'Record selected officer acknowledgments'}).click();
 await page.getByRole('button',{name:'Check saved officer acknowledgments without resubmitting'}).click();
 await expect(page.getByText(/Selected assigned actions acknowledged in one operation/)).toBeVisible();
 expect(writes).toBe(1);expect(recovered).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});


test('390px recorder reassigns unchanged board evidence when original reviewer loses eligibility',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const meetingId=randomUUID(),officerId=randomUUID(),newReviewer=randomUUID(),itemId=randomUUID(),id=randomUUID(),sourceDigest='1'.repeat(64),acknowledgmentDigest='2'.repeat(64),evidenceDigest='3'.repeat(64),evidenceReference='BOARD-EXACT-PROOF',completionSummary='Original completed work remains unchanged.',reason='Original officer is no longer eligible.';
 const expected=createHash('sha256').update(JSON.stringify(['hoa-board-completion-evidence-v1',tenantId,id,sourceDigest,acknowledgmentDigest,officerId,newReviewer,evidenceReference,completionSummary])).digest('hex');
 const followthrough={id,meetingId,revision:1,itemId,sourceDigest,officerId,dueOn:'2027-01-02',directive:'Inspect exact shared gate.',acknowledgment:'Accepted assignment.',acknowledgedAt:'2026-12-28T09:00:00Z'};
 let writes=0,done=false;
 await installBundle(context,({path,method,body})=>{
  if(path===''&&method==='GET')return {status:200,body:{current:[{meetingId,meetingTitle:'Synthetic board meeting',revision:1,itemId,topic:'Gate inspection',decision:'recorded',sourceOwnerId:officerId,sourceDueOn:'2027-01-02',sourceAction:'Inspect shared gate.',signedAt:'2026-12-28T09:00:00Z',sourceDigest,followthrough,canAcknowledge:false,timing:'acknowledged',dueTiming:'upcoming',completion:{status:'submitted',canSubmit:false,canVerify:false,evidenceReference,completionSummary,evidenceDigest:done?expected:evidenceDigest,...(!done?{acknowledgmentDigest,replacementChoices:[{id:newReviewer,name:'Eligible officer'}]}:{})}}],superseded:[],officers:[{id:officerId,name:'Recorder'},{id:newReviewer,name:'Eligible officer'}]}};
  if(path==='/'+id+'/completion/replace-reviewer'&&method==='PUT'){
   expect(body).toEqual({sourceDigest,evidenceDigest,reviewerId:newReviewer,reason,replacementConfirmed:true});writes++;done=true;return {status:201,body:{status:'submitted',evidenceDigest:expected}};
  }
  return {status:404};
 });
 await openFixture(page);
 const form=page.getByRole('form',{name:'Replace unavailable board evidence reviewer'});
 await form.getByLabel('Replacement independent reviewer').selectOption(newReviewer);
 await form.getByLabel('Reason for reviewer replacement').fill(reason);
 await form.getByRole('checkbox',{name:/I confirmed the original evidence/}).check();
 await form.getByRole('button',{name:'Assign replacement reviewer'}).click();
 await expect(page.getByText('Existing completion evidence assigned to a new eligible independent reviewer.')).toBeVisible();
 await expect(form).toHaveCount(0);await expect(page.getByText('Evidence reference: '+evidenceReference)).toBeVisible();expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('390px acknowledged board officer records actual blocker and working forecast without changing signed due date',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const meetingId=randomUUID(),officerId=randomUUID(),itemId=randomUUID(),sourceDigest='a'.repeat(64),id=randomUUID();const action={meetingId,meetingTitle:'Synthetic board meeting',revision:1,itemId,topic:'Gate inspection',decision:'recorded',sourceOwnerId:officerId,sourceDueOn:'2027-01-01',sourceAction:'Inspect gate.',signedAt:'2026-12-28T09:00:00Z',sourceDigest,followthrough:{id,meetingId,revision:1,itemId,sourceDigest,officerId,dueOn:'2027-01-01',directive:'Inspect gate.',acknowledgment:'Accepted.',acknowledgedAt:'2026-12-28T09:00:00Z'},canAcknowledge:false,timing:'acknowledged',dueTiming:'upcoming',progressAccess:true,completion:{status:'none',canSubmit:false,canVerify:false}};
 let writes=0;let history:Record<string,unknown>[]=[];await installBundle(context,({path,method,body})=>{
  if(path===''&&method==='GET')return {status:200,body:{current:[action],superseded:[],officers:[]}};
  if(path==='/'+id+'/progress'&&method==='GET')return {status:200,body:{followId:id,sourceDigest,canRecord:true,history}};
  if(path==='/'+id+'/progress'&&method==='PUT'){expect(body).toMatchObject({sourceDigest,previousDigest:null,stage:'blocked',note:'Awaiting verified parts delivery.',forecastOn:'2027-01-05',progressConfirmed:true});const input=body as Record<string,unknown>;writes++;const event={followId:id,sourceDigest,requestId:input.requestId,sequence:1,previousDigest:null,stage:input.stage,note:input.note,forecastOn:input.forecastOn,recordedAt:'2026-12-29T09:00:00Z',digest:'b'.repeat(64)};history=[event];return {status:201,body:event};}
  return {status:404};});await openFixture(page);await page.getByText('Internal action progress',{exact:true}).click();const pane=page.getByRole('region',{name:'Board work checkpoints'});await pane.getByRole('button',{name:'Load current work checkpoints'}).click();await pane.getByLabel('Current work status').selectOption('blocked');await pane.getByLabel('Observed progress or blocker').fill('Awaiting verified parts delivery.');await pane.getByLabel('Working completion forecast (optional)').fill('2027-01-05');await pane.getByLabel('I confirm this actual current work update; the original due date does not change.').check();await pane.getByRole('button',{name:'Record work checkpoint'}).click();await expect(pane.getByText(/Internal work checkpoint recorded/)).toBeVisible();await expect(pane.getByText('Awaiting verified parts delivery.',{exact:true})).toBeVisible();await expect(pane.getByText(/Working forecast 2027-01-05/)).toBeVisible();expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
