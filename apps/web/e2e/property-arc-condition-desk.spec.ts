import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47951';
const root='/api/modules/hoa-property-management/architectural-conditions';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyArcConditionDesk from './PropertyArcConditionDesk';
      createRoot(document.getElementById('root')!).render(<PropertyArcConditionDesk tenantId={${JSON.stringify(tenantId)}}/>);`,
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

test('390px ARC condition desk retains original receipt when independent inspector records reinspection',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const source={caseId:randomUUID(),title:'Synthetic recommended exterior',unitId:randomUUID(),revision:2,decisionHash:'a'.repeat(64),decidedOn:'2026-12-11'};
  const inspector={id:randomUUID(),name:'Synthetic Independent Inspector'};
  let independent=false,firstOpenChanged=true;
  let state:Record<string,unknown>|null=null;
  let receipts:Array<Record<string,unknown>>=[];
  await installBundle(context,({path,method,body})=>{
    if(path===''&&method==='GET')return {status:200,body:{sources:independent?[]:[source],conditions:state?[state]:[],officers:[inspector],
      dueQueue:independent&&state&&state.state!=='satisfied'?[{...state,dueOn:state.nextDue,window:'upcoming'}]:[]}};
    if(method==='PUT'&&/^\/[^/]+$/.test(path)){
      expect(body).toEqual({caseId:source.caseId,revision:2,decisionHash:source.decisionHash,title:'Synthetic trim check',directive:'Check the fictional exterior trim finish.',
        inspectorId:inspector.id,dueOn:'2026-12-17',internalOnlyConfirmed:true});
      state={...(body as Record<string,unknown>),id:path.slice(1),unitId:source.unitId,sourceRevision:2,sourceHash:source.decisionHash,
        state:'pending',nextDue:'2026-12-17',count:0,digest:'b'.repeat(64)};
      return {status:201,body:state};
    }
    if(method==='PUT'&&path.includes('/inspections/')&&state){
      expect(independent).toBe(true);
      const input=body as Record<string,unknown>,second=receipts.length===1;
      expect(input).toMatchObject({expectedCount:receipts.length,snapshotDigest:(second?'c':'b').repeat(64),
        outcome:second?'satisfied_internally':'needs_reinspection',nextDue:second?null:'2026-12-20',internalOnlyConfirmed:true});
      const receipt={...input,id:path.split('/').at(-1),attempt:receipts.length+1,scheduledDue:state.nextDue,receiptHash:(second?'e':'d').repeat(64)};
      receipts=[receipt,...receipts];
      state={...state,state:second?'satisfied':'reinspection_due',nextDue:input.nextDue,count:receipts.length,digest:'c'.repeat(64)};
      return {status:201,body:receipt};
    }
    if(method==='GET'&&state&&path==='/'+state.id){
      if(independent&&firstOpenChanged){
        firstOpenChanged=false;
        return {status:200,body:{condition:{...state,sourceHash:'f'.repeat(64)},attempts:receipts,canInspect:true}};
      }
      return {status:200,body:{condition:state,attempts:receipts,
      canInspect:independent&&state.state!=='satisfied'}};
    }
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Exact recommended ARC version',exact:true}).selectOption(source.caseId);
  await page.getByLabel('Condition title',{exact:true}).fill('Synthetic trim check');
  await page.getByLabel('What to inspect',{exact:true}).fill('Check the fictional exterior trim finish.');
  await page.getByRole('combobox',{name:'Independent inspector',exact:true}).selectOption(inspector.id);
  await page.getByLabel('Inspection due date',{exact:true}).fill('2026-12-17');
  await page.getByRole('checkbox',{name:/I checked this exact source/}).check();
  await page.getByRole('button',{name:'Record internal condition',exact:true}).click();
  await expect(page.getByText(/Pending internal inspection · Next due 2026-12-17/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Record immutable inspection',exact:true})).toHaveCount(0);
  independent=true;
  await page.reload();
  const queue=page.getByRole('region',{name:'My due architectural inspections',exact:true});
  await expect(queue.getByRole('heading',{name:'Upcoming',exact:true})).toBeVisible();
  const next=queue.getByRole('button',{name:'Open exact inspection: Synthetic trim check'});
  await next.click();
  await expect(page.getByRole('alert')).toContainText('This exact inspection changed');
  await expect(page.getByRole('button',{name:'Record immutable inspection',exact:true})).toHaveCount(0);
  await next.click();
  await expect(page.getByRole('region',{name:'Condition and retained inspections',exact:true})).toBeFocused();
  const enter=async(final:boolean)=>{
    await page.getByLabel('Actual inspection date',{exact:true}).fill('2026-12-12');
    await page.getByRole('combobox',{name:'Internal finding outcome',exact:true}).selectOption(final?'satisfied_internally':'needs_reinspection');
    if(!final)await page.getByLabel('Next reinspection due date',{exact:true}).fill('2026-12-20');
    await page.getByLabel('Internal evidence reference',{exact:true}).fill(final?'FIXTURE-SECOND':'FIXTURE-FIRST');
    await page.getByLabel('Inspection findings',{exact:true}).fill(final?'The fictional trim meets the internal checklist.':'The fictional trim needs another internal check.');
    await page.getByRole('checkbox',{name:/I inspected this exact version/}).check();
    if(!final){
      const filter=queue.getByRole('searchbox',{name:'Find assigned inspections by unit or title'});
      await filter.fill('NO MATCH');
      await expect(next).toHaveCount(0);
      await expect(queue.getByRole('status')).toContainText('No loaded assignments match');
      await filter.fill('  TRIM  ');
      await expect(next).toBeVisible();
      await queue.getByLabel('Assigned inspection urgency').selectOption('today');
      await expect(next).toHaveCount(0);
      await queue.getByRole('button',{name:'Clear assigned inspection filters'}).click();
      await expect(filter).toBeFocused();
      await expect(next).toBeVisible();
      await expect(page.getByLabel('Inspection findings',{exact:true})).toHaveValue('The fictional trim needs another internal check.');
      await expect(page.getByRole('checkbox',{name:/I inspected this exact version/})).toBeChecked();
      expect(receipts).toHaveLength(0);
    }
    await page.getByRole('button',{name:'Record immutable inspection',exact:true}).click();
  };
  await enter(false);
  await expect(page.getByText(/Reinspection due · Next due 2026-12-20/)).toBeVisible();
  await expect(page.getByText(/Inspection receipt: d{64}/)).toBeVisible();
  await enter(true);
  await expect(page.getByText(/Inspection receipt: e{64}/)).toBeVisible();
  await expect(page.getByText(/Inspection receipt: d{64}/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Record immutable inspection',exact:true})).toHaveCount(0);
  await expect(next).toHaveCount(0);
  expect(receipts).toHaveLength(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
