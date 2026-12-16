import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47931';
const root='/api/modules/hoa-property-management/governance-budget';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyGovernanceBudget from './PropertyGovernanceBudget';
      createRoot(document.getElementById('root')!).render(<PropertyGovernanceBudget tenantId={${JSON.stringify(tenantId)}}/>);`,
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

test('390px budget desk freezes operating and reserve assumptions for independent approval only',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const title='Synthetic governance budget';
  const detailText='I independently reviewed these exact planned amounts.';
  let state:Record<string,unknown>|null=null;
  let independent=false;
  let approvals=0;
  await installBundle(context,({path,method,body})=>{
    if(path===''&&method==='GET')return {status:200,body:{plans:state?[state]:[]}};
    if(method==='PUT'&&path.includes('/drafts/')){
      expect(body).toMatchObject({title,startsOn:'2027-01-01',endsOn:'2027-12-31',expectedRevision:null,revisionReason:null,planningOnlyConfirmed:true,
        items:[{fund:'operating',direction:'planned_inflow',category:'Annual planning',cents:120001},
          {fund:'reserve',direction:'planned_use',category:'Gate refurbishment',cents:9002}]});
      const [,id,,draftId]=path.split('/');
      const input=body as Record<string,unknown>;
      state={id,draftId,title,startsOn:input.startsOn,endsOn:input.endsOn,items:input.items,revision:1,digest:'a'.repeat(64),
        approvedAt:null,approvalHash:null,planned:{operating:{plannedInflowCents:120001,plannedUseCents:0},reserve:{plannedInflowCents:0,plannedUseCents:9002}}};
      return {status:201,body:state};
    }
    if(method==='PUT'&&path.endsWith('/approve')&&state){
      expect(independent).toBe(true);expect(body).toEqual({digest:'a'.repeat(64),planningOnlyConfirmed:true});
      approvals++;
      state={...state,approvedAt:'2026-12-13T04:00:00.000Z',approvalHash:'b'.repeat(64)};
      return {status:200,body:state};
    }
    if(method==='GET'&&state&&path==='/'+state.id)return {status:200,body:{current:state,
      canRevise:!independent,canApprove:independent&&!state.approvedAt,history:[{revision:1,approvedAt:state.approvedAt}]}};
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('button',{name:'Draft a governance plan',exact:true}).click();
  await page.getByLabel('Plan title',{exact:true}).fill(title);
  await page.getByLabel('Plan start date',{exact:true}).fill('2027-01-01');
  await page.getByLabel('Plan end date',{exact:true}).fill('2027-12-31');
  const operating=page.getByRole('group',{name:'Planning line 1',exact:true});
  const reserve=page.getByRole('group',{name:'Planning line 2',exact:true});
  await operating.getByRole('combobox',{name:'Planned direction',exact:true}).selectOption('planned_inflow');
  await operating.getByLabel('Category',{exact:true}).fill('Annual planning');
  await operating.getByLabel('Planned amount (USD)',{exact:true}).fill('1200.01');
  await reserve.getByLabel('Category',{exact:true}).fill('Gate refurbishment');
  await reserve.getByLabel('Planned amount (USD)',{exact:true}).fill('90.02');
  await page.getByRole('checkbox',{name:/These are plan assumptions only/}).check();
  await page.getByRole('button',{name:'Save frozen plan revision',exact:true}).click();
  await expect(page.getByRole('region',{name:'Operating plan',exact:true})).toContainText('Planned inflows: $1200.01');
  await expect(page.getByRole('region',{name:'Reserve plan',exact:true})).toContainText('Planned uses: $90.02');
  await expect(page.getByRole('button',{name:'Approve exact planning revision',exact:true})).toHaveCount(0);
  independent=true;
  await page.reload();
  await page.getByRole('combobox',{name:'Open governance plan',exact:true}).selectOption({label:title+' · 2027-01-01'});
  await page.getByRole('checkbox',{name:new RegExp(detailText)}).check();
  await page.getByRole('button',{name:'Approve exact planning revision',exact:true}).click();
  await expect(page.getByText(/Planning approval receipt: b{64}/)).toBeVisible();
  await expect(page.getByText('Independent planning approval recorded. Nothing was posted.',{exact:true})).toBeVisible();
  expect(approvals).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
