import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47911';
const root='/api/modules/hoa-property-management/advisory-polls';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyAdvisoryPolls from './PropertyAdvisoryPolls';
      createRoot(document.getElementById('root')!).render(<PropertyAdvisoryPolls tenantId={${JSON.stringify(tenantId)}}/>);`,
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

test('390px advisory desk freezes five officers, hides live counts and suppresses small results',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const officers=[1,2,3,4,5].map(number=>({id:randomUUID(),name:'Synthetic Officer '+number}));
  let poll:Record<string,unknown>|null=null;
  let response=false,closed=false;
  const question='Which maintenance review window should officers explore?';
  await installBundle(context,({path,method,body})=>{
    if(path===''&&method==='GET')return {status:200,body:{polls:poll?[poll]:[],officers}};
    if(method==='PUT'&&/^\/[^/]+$/.test(path)){
      expect(body).toMatchObject({question,officerIds:officers.map(officer=>officer.id),advisoryOnlyConfirmed:true,
        choices:[{label:'Weekday'},{label:'Weekend'}]});
      poll={id:path.slice(1),question,choices:(body as Record<string,unknown>).choices,status:'open',result:null};
      return {status:201,body:poll};
    }
    if(method==='PUT'&&path.endsWith('/ballot')&&poll){
      expect(body).toEqual({choiceId:(poll.choices as Array<{id:string}>)[0].id});
      response=true;
      return {status:201,body:{pollId:poll.id,submitted:true}};
    }
    if(method==='PUT'&&path.endsWith('/close')&&poll){
      expect(body).toEqual({advisoryOnlyConfirmed:true});closed=true;
      poll={...poll,status:'closed',result:{suppressed:true,counts:null}};
      return {status:200,body:poll};
    }
    if(method==='GET'&&poll&&path==='/'+poll.id)return {status:200,body:{poll,submitted:response,canVote:!response&&!closed,canClose:!closed}};
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('button',{name:'Create advisory poll',exact:true}).click();
  await page.getByLabel('Advisory question',{exact:true}).fill(question);
  await page.getByLabel('Choice 1',{exact:true}).fill('Weekday');
  await page.getByLabel('Choice 2',{exact:true}).fill('Weekend');
  for(const officer of officers)await page.getByRole('checkbox',{name:officer.name,exact:true}).check();
  await page.getByRole('checkbox',{name:/Advisory only. Choices/}).check();
  await page.getByRole('button',{name:'Open nonbinding poll',exact:true}).click();
  await expect(page.getByText('Open. No participation totals or results are available before closure.',{exact:true})).toBeVisible();
  await page.getByRole('radio',{name:'Weekday',exact:true}).check();
  await page.getByRole('button',{name:'Submit advisory response',exact:true}).click();
  await expect(page.getByText('Your response is recorded.',{exact:true})).toBeVisible();
  await expect(page.getByRole('radio',{name:'Weekday',exact:true})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Aggregate advisory results',exact:true})).toHaveCount(0);
  await page.getByRole('checkbox',{name:/Close this advisory poll/}).check();
  await page.getByRole('button',{name:'Close nonbinding poll',exact:true}).click();
  await expect(page.getByRole('region',{name:'Aggregate advisory results',exact:true})).toContainText('Aggregate results are withheld');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px advisory desk will not confirm stale readback or close the poll again',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const poll={id:randomUUID(),question:'Review the common-area maintenance schedule?',
    choices:[{id:randomUUID(),label:'Weekday'},{id:randomUUID(),label:'Weekend'}],status:'open',result:null};
  const otherId=randomUUID();
  const closed={...poll,status:'closed',result:{suppressed:true,counts:null}};
  let putCount=0;
  let exactRead=false;
  await installBundle(context,({path,method})=>{
    if(path===''&&method==='GET')return {status:200,body:{polls:[poll],officers:[]}};
    if(path==='/'+poll.id&&method==='GET')return {status:200,body:{
      poll:exactRead?closed:putCount?{...closed,id:otherId}:poll,
      submitted:false,canVote:false,canClose:!putCount}};
    if(path==='/'+poll.id+'/close'&&method==='PUT'){putCount++;return {status:200,body:closed};}
    return {status:404};
  });
  await openFixture(page);
  await page.getByLabel('Open eligible poll',{exact:true}).selectOption(poll.id);
  await page.getByRole('checkbox',{name:/Close this advisory poll/}).check();
  await page.getByRole('button',{name:'Close nonbinding poll',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('exact poll state is not confirmed');
  await expect(page.getByText('Advisory poll closed.',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Aggregate advisory results'})).toHaveCount(0);
  exactRead=true;
  await page.getByRole('button',{name:'Check the saved advisory operation',exact:true}).click();
  await expect(page.getByText('Advisory poll closed.',{exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'Aggregate advisory results'})).toContainText('Aggregate results are withheld');
  expect(putCount).toBe(1);
});


test('390px author cancels frozen advisory poll without publishing or exposing aggregate results',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const id=randomUUID(),question='Which advisory scope is under consideration?',choices=[{id:randomUUID(),label:'One'},{id:randomUUID(),label:'Two'}];
 let poll={id,question,choices,status:'open',result:null as null|{suppressed:boolean;counts:null;cancelled:true;cancellationReason:string}},writes=0;
 await installBundle(context,({path,method,body})=>{
  if(path==='')return {status:200,body:{polls:[poll],officers:[]}};
  if(path==='/drafts')return {status:200,body:{drafts:[]}};
  if(path==='/'+id&&method==='GET')return {status:200,body:{poll,submitted:false,canVote:poll.status==='open',canClose:poll.status==='open'}};
  if(path==='/'+id+'/cancel'&&method==='PUT'){writes++;expect(body).toEqual({expectedDigest:createHash('sha256').update(JSON.stringify(['hoa-advisory-cancel-v1',id,question,choices.map(c=>[c.id,c.label])])).digest('hex'),reason:'eligibility_concern',advisoryOnlyConfirmed:true});poll={...poll,status:'closed',result:{suppressed:true,counts:null,cancelled:true,cancellationReason:'eligibility_concern'}};return {status:200,body:poll};}
  return {status:404};
 });
 await openFixture(page);await page.getByRole('combobox',{name:'Open eligible poll'}).selectOption(id);
 await page.getByLabel('Cancellation reason').selectOption('eligibility_concern');await page.getByLabel('Cancel this exact poll without tallying or exposing responses. It cannot be reopened.').check();await page.getByRole('button',{name:'Cancel without publishing results'}).click();
 await expect(page.getByRole('region',{name:'Cancelled advisory poll'})).toBeVisible();await expect(page.getByText(/Responses were not tallied or published/)).toBeVisible();await expect(page.getByRole('region',{name:'Aggregate advisory results'})).toHaveCount(0);await expect(page.getByRole('button',{name:'Submit advisory response'})).toHaveCount(0);expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
