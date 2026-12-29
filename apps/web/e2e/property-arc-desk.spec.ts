import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47861';
const root='/api/modules/hoa-property-management/architectural-review';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyArchitecturalReview from './PropertyArchitecturalReview';
      createRoot(document.getElementById('root')!).render(<PropertyArchitecturalReview tenantId={${JSON.stringify(tenantId)}}/>);`,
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
  page.on('response',response=>{if(response.url()===origin+root+'/routing-options')access=true;});
  await page.goto(origin+'/portal');
  await expect.poll(()=>access||errors.length>0,{message:'Ownership fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}

test('390px ARC desk hides recused evidence and records the exact independent revision',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const unit={id:randomUUID(),name:'Synthetic Pines · B-17'};
  const reviewerA={id:randomUUID(),name:'Synthetic First Reviewer'},reviewerB={id:randomUUID(),name:'Synthetic Alternate Reviewer'};
  let actor:'author'|'reviewerA'|'reviewerB'='author';
  let state:Record<string,unknown>|null=null;
  let final=0;
  const summary='Fictional description for a private architectural request.';
  await installBundle(context,({path,method,body})=>{
    if(path==='/routing-options')return {status:200,body:{units:[unit],reviewers:[reviewerA,reviewerB]}};
    if(path==='')return {status:200,body:{requests:state?[{id:state.id,unitId:unit.id,title:state.title,revision:state.revision,status:state.status}]:[]}};
    if(method==='PUT'&&path.includes('/drafts/')){
      const draft=body as Record<string,unknown>;
      expect(actor).toBe('author');
      expect(draft).toMatchObject({unitId:unit.id,title:'Synthetic porch review',summary});
      const [,id,,draftId]=path.split('/');
      state={id,draftId,unitId:unit.id,title:draft.title,summary,revision:state?2:1,status:'unassigned',digest:'a'.repeat(64)};
      return {status:201,body:state};
    }
    if(method==='PUT'&&path.endsWith('/assign')&&state){
      expect(body).toEqual({reviewerId:state.revision===1?reviewerA.id:reviewerB.id});
      state={...state,status:'assigned',digest:(state.revision===1?'b':'c').repeat(64)};
      return {status:200,body:state};
    }
    if(method==='PUT'&&path.endsWith('/recuse')&&state){
      expect(actor).toBe('reviewerA');
      expect(body).toEqual({reason:'Relevant personal conflict.'});
      state={...state,status:'recused'};
      return {status:200,body:{id:state.id,title:state.title,unitId:state.unitId,revision:state.revision,status:'recused'}};
    }
    if(method==='PUT'&&path.endsWith('/decide')&&state){
      expect(actor).toBe('reviewerB');
      expect(body).toEqual({digest:'c'.repeat(64),outcome:'recommended',reason:'The revised packet fits the internal criteria.',internalOnlyConfirmed:true});
      final++;
      state={...state,status:'decided',outcome:'recommended',decisionReason:'The revised packet fits the internal criteria.',decisionHash:'d'.repeat(64)};
      return {status:200,body:state};
    }
    if(method==='GET'&&state&&path==='/'+state.id){
      const assigned=(state.revision===1&&actor==='reviewerA')||(state.revision===2&&actor==='reviewerB');
      const author=actor==='author';
      const visible=author||(assigned&&state.status!=='recused');
      return {status:200,body:{current:visible?state:{id:state.id,unitId:unit.id,title:state.title,revision:state.revision,status:state.status},
        canEdit:author&&state.status!=='decided',canAssign:author&&state.status==='unassigned',
        canDecide:assigned&&state.status==='assigned',canRecuse:assigned&&state.status==='assigned',history:[]}};
    }
    return {status:404};
  });
  const reopen=async(status:string)=>{
    await page.reload();
    await page.getByRole('combobox',{name:'Open request',exact:true}).selectOption({label:'Synthetic porch review · '+status});
  };
  async function assign(id:string){
    await page.getByRole('combobox',{name:'Designated reviewer',exact:true}).selectOption(id);
    await page.getByRole('button',{name:'Assign reviewer',exact:true}).click();
    await expect(page.getByText('Reviewer assigned privately.',{exact:true})).toBeVisible();
  }
  await openFixture(page);
  await page.getByRole('button',{name:'Create request draft',exact:true}).click();
  await page.getByRole('combobox',{name:'Exact property unit',exact:true}).selectOption(unit.id);
  await page.getByLabel('Request title',{exact:true}).fill('Synthetic porch review');
  await page.getByLabel('Packet summary',{exact:true}).fill(summary);
  await page.getByRole('button',{name:'Save frozen request version',exact:true}).click();
  await assign(reviewerA.id);
  actor='reviewerA';
  await reopen('Assigned');
  await expect(page.getByText(summary,{exact:true})).toBeVisible();
  await page.getByLabel('Recusal reason',{exact:true}).fill('Relevant personal conflict.');
  await page.getByRole('button',{name:'Recuse from this request',exact:true}).click();
  await expect(page.getByText(summary,{exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Record internal decision',exact:true})).toHaveCount(0);
  actor='author';
  await reopen('Reviewer recused');
  await page.getByRole('button',{name:'Prepare next version',exact:true}).click();
  await page.getByLabel('Why this version changes',{exact:true}).fill('Refined revision for an alternate reviewer.');
  await page.getByRole('button',{name:'Save frozen request version',exact:true}).click();
  await assign(reviewerB.id);
  actor='reviewerB';
  await reopen('Assigned');
  await page.getByRole('combobox',{name:'Internal outcome',exact:true}).selectOption('recommended');
  await page.getByLabel('Decision reason',{exact:true}).fill('The revised packet fits the internal criteria.');
  await page.getByRole('checkbox',{name:/I reviewed this exact version/}).check();
  await page.getByRole('button',{name:'Record internal decision',exact:true}).click();
  await expect(page.getByText(/Decision receipt: d{64}/)).toBeVisible();
  expect(final).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px author resubmits an exact declined ARC version and retains its decision history',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const unit={id:randomUUID(),name:'Synthetic Pines · B-17'},id=randomUUID(),decisionHash='a'.repeat(64);
  const original={id,unitId:unit.id,title:'Synthetic fence proposal',revision:1,status:'decided',
    summary:'Fictional fence with no documented dimensions.',outcome:'not_recommended',decisionReason:'Dimensions are missing.',decisionHash};
  const changed='Fictional fence with a revised drawing and full documented dimensions.';
  const reason='Added dimensions to address the prior internal decision.';
  let current:Record<string,unknown>=original,initialPath='',attempts=0;
  await installBundle(context,({path,method,body,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path==='/routing-options')return {status:200,body:{units:[unit],reviewers:[]}};
    if(path==='')return {status:200,body:{requests:[current]}};
    if(path==='/'+id&&method==='GET')return {status:200,body:{current,canEdit:current.revision===2,canResubmit:current.revision===1,
      canAssign:false,canDecide:false,canRecuse:false,history:[original]}};
    if(path.startsWith('/'+id+'/drafts/')&&method==='PUT'){
      expect(body).toEqual({unitId:unit.id,title:original.title,expectedRevision:1,summary:changed,
        amendmentReason:reason,previousDecisionHash:decisionHash});
      attempts++;
      if(attempts===1){
        initialPath=path;
        current={id,unitId:unit.id,title:original.title,revision:2,status:'unassigned',summary:changed};
        return {status:0,abort:true};
      }
      expect(path).toBe(initialPath);
      return {status:200,body:current};
    }
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Open request',exact:true}).selectOption(id);
  await page.getByRole('button',{name:'Revise and resubmit for another review',exact:true}).click();
  await page.getByLabel('Why this version changes',{exact:true}).fill(reason);
  await page.getByRole('checkbox',{name:'I changed the proposal and understand that it needs a new independent review.'}).check();
  await page.getByRole('button',{name:'Save revised proposal',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Change the proposal summary');
  expect(attempts).toBe(0);
  await page.getByRole('textbox',{name:'Packet summary',exact:true}).fill(changed);
  await page.getByRole('button',{name:'Save revised proposal',exact:true}).click();
  await page.getByRole('button',{name:'Retry the same resubmit',exact:true}).click();
  await expect(page.getByText('Revised proposal saved for a new review. The previous decision is unchanged.')).toBeVisible();
  await expect(page.getByText('Version 2 · Awaiting reviewer')).toBeVisible();
  await page.getByText('Earlier internal decisions',{exact:true}).click();
  await expect(page.getByText(decisionHash,{exact:false})).toBeVisible();
  await expect(page.getByRole('button',{name:'Record internal decision',exact:true})).toHaveCount(0);
  expect(attempts).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('390px author replaces unavailable architectural reviewer without altering the frozen proposal',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const unit={id:randomUUID(),name:'Synthetic unit'},old={id:randomUUID(),name:'Previous reviewer'},next={id:randomUUID(),name:'Current independent reviewer'},id=randomUUID();
 const initial={id,unitId:unit.id,title:'Synthetic patio request',revision:1,status:'assigned',reviewerId:old.id,summary:'Original fictional proposal remains unchanged.',digest:'a'.repeat(64)};let current:Record<string,unknown>=initial,writes=0;
 await installBundle(context,({path,method,body})=>{
  if(path==='/routing-options')return {status:200,body:{units:[unit],reviewers:[next]}};
  if(path==='')return {status:200,body:{requests:[current]}};
  if(path==='/'+id&&method==='GET')return {status:200,body:{current,canEdit:true,canReplaceUnavailable:current.revision===1,canAssign:false,canDecide:false,canRecuse:false,history:current.revision===2?[initial]:[]}};
  if(path==='/'+id+'/revisions/1/replace-unavailable'&&method==='PUT'){
   expect(body).toMatchObject({digest:initial.digest,replacementId:next.id,reason:'Previous officer is no longer eligible.',unchangedEvidenceConfirmed:true});expect((body as any).requestId).toMatch(/^[a-f0-9-]{36}$/);writes++;current={...initial,revision:2,reviewerId:next.id,digest:'b'.repeat(64)};return {status:201,body:current};}
  return {status:404};});
 await openFixture(page);await page.getByRole('combobox',{name:'Open request',exact:true}).selectOption(id);await page.getByLabel('Replacement independent reviewer').selectOption(next.id);await page.getByLabel('Replacement reason').fill('Previous officer is no longer eligible.');await page.getByText('Preserve the unchanged packet in a new version for independent review.').click();await page.getByRole('button',{name:'Assign unchanged packet to replacement'}).click();await expect(page.getByText('Unchanged evidence assigned to an independent replacement in a new revision. Original packet preserved.')).toBeVisible();await expect(page.getByText(initial.summary)).toBeVisible();await expect(page.getByRole('button',{name:'Assign unchanged packet to replacement'})).toHaveCount(0);await page.getByText('Earlier reviewer routing').click();await expect(page.getByText(/Version 1.*Assigned previously/)).toBeVisible();expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
