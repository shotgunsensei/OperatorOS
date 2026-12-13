import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47871';
const root='/api/modules/hoa-property-management/issue-cure';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyIssueCureDesk from './PropertyIssueCureDesk';
      createRoot(document.getElementById('root')!).render(<PropertyIssueCureDesk tenantId={${JSON.stringify(tenantId)}}/>);`,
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

test('390px issue desk pins verified owner receipt, adds cure evidence and records independent resolution',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const unit={id:randomUUID(),name:'Synthetic Pines · B-17'};
  const investigator={id:randomUUID(),name:'Synthetic Investigator'},reviewer={id:randomUUID(),name:'Synthetic Reviewer'};
  const ownerReceiptId=randomUUID();
  let independent=false;
  let state:Record<string,unknown>|null=null;
  let resolutions=0;
  await installBundle(context,({path,method,body})=>{
    if(path==='/routing-options')return {status:200,body:{units:[unit],officers:[investigator,reviewer]}};
    if(path==='/designation/'+unit.id)return {status:200,body:{receiptId:ownerReceiptId,asOf:'2026-02-01'}};
    if(path==='')return {status:200,body:{issues:state?[state]:[]}};
    if(method==='PUT'&&/^\/[^/]+$/.test(path)){
      expect(body).toMatchObject({unitId:unit.id,title:'Synthetic guard rail observation',dueOn:'2026-12-31',
        representation:{asOf:'2026-02-01',receiptId:ownerReceiptId,confirmed:true}});
      state={id:path.slice(1),unitId:unit.id,title:'Synthetic guard rail observation',dueOn:'2026-12-31',revision:1,status:'unrouted',
        representedOn:'2026-02-01',ownerReceiptId,summary:'Private synthetic observation description.'};
      return {status:201,body:state};
    }
    if(method==='PUT'&&path.endsWith('/route')&&state){
      expect(body).toEqual({revision:1,investigatorId:investigator.id,reviewerId:reviewer.id});
      state={...state,revision:2,status:'routed'};
      return {status:200,body:state};
    }
    if(method==='PUT'&&path.includes('/evidence/')&&state){
      expect(body).toEqual({kind:'cure_check',sourceRef:'SYNTHETIC-CHECK-1',notes:'Fictional observation after the recheck.'});
      const evidence={id:path.split('/').at(-1),order:1,kind:'cure_check',sourceRef:'SYNTHETIC-CHECK-1',notes:'Fictional observation after the recheck.'};
      state={...state,revision:3,evidence:[evidence],digest:'a'.repeat(64)};
      return {status:201,body:{issue:state,evidence}};
    }
    if(method==='PUT'&&path.endsWith('/resolve')&&state){
      expect(independent).toBe(true);
      expect(body).toEqual({revision:3,digest:'a'.repeat(64),outcome:'cure_recorded',reason:'The recorded recheck supports an internal cure.',
        internalOnlyConfirmed:true});
      resolutions++;
      state={...state,status:'reviewed',resolutionHash:'b'.repeat(64),resolutionReason:'The recorded recheck supports an internal cure.'};
      return {status:200,body:state};
    }
    if(method==='GET'&&state&&path==='/'+state.id)return {status:200,body:{current:state,canRoute:!independent&&state.status==='unrouted',
      canAdd:!independent&&state.status!=='reviewed',canResolve:independent&&state.status==='routed'}};
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('button',{name:'Open internal issue',exact:true}).click();
  await page.getByRole('combobox',{name:'Exact property unit',exact:true}).selectOption(unit.id);
  await page.getByLabel('Issue title',{exact:true}).fill('Synthetic guard rail observation');
  await page.getByLabel('Internal observation',{exact:true}).fill('Private synthetic observation description.');
  await page.getByLabel('Internal follow-up date',{exact:true}).fill('2026-12-31');
  await page.getByRole('checkbox',{name:'Attach a verified primary designation',exact:true}).check();
  await page.getByLabel('Designation effective as of',{exact:true}).fill('2026-02-01');
  await page.getByRole('button',{name:'Look up the designation receipt',exact:true}).click();
  await page.getByRole('checkbox',{name:/I verified the recorded designation/}).check();
  await page.getByRole('button',{name:'Save internal issue',exact:true}).click();
  await expect(page.getByText(new RegExp('Verified owner designation as of 2026-02-01: '+ownerReceiptId))).toBeVisible();
  await page.getByRole('combobox',{name:'Investigator',exact:true}).selectOption(investigator.id);
  await page.getByRole('combobox',{name:'Independent reviewer',exact:true}).selectOption(reviewer.id);
  await page.getByRole('button',{name:'Assign both officers',exact:true}).click();
  await page.getByRole('combobox',{name:'Evidence type',exact:true}).selectOption('cure_check');
  await page.getByLabel('Evidence reference',{exact:true}).fill('SYNTHETIC-CHECK-1');
  await page.getByLabel('Evidence notes',{exact:true}).fill('Fictional observation after the recheck.');
  await page.getByRole('button',{name:'Record evidence reference',exact:true}).click();
  await expect(page.getByText('Fictional observation after the recheck.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Record internal resolution',exact:true})).toHaveCount(0);
  independent=true;
  await page.reload();
  await page.getByRole('combobox',{name:'Open existing issue',exact:true}).selectOption({label:'Synthetic guard rail observation · Assigned for review'});
  await page.getByRole('combobox',{name:'Internal resolution',exact:true}).selectOption('cure_recorded');
  await page.getByLabel('Resolution reason',{exact:true}).fill('The recorded recheck supports an internal cure.');
  await page.getByRole('checkbox',{name:/I independently reviewed/}).check();
  await page.getByRole('button',{name:'Record internal resolution',exact:true}).click();
  await expect(page.getByText(/Resolution receipt: b{64}/)).toBeVisible();
  expect(resolutions).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
