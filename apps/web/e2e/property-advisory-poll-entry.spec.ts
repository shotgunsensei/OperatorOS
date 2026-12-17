import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47921';
const root='/api/modules/hoa-property-management/advisory-polls';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, admitted:boolean, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyAdvisoryPollEntry from './PropertyAdvisoryPollEntry';
      createRoot(document.getElementById('root')!).render(<main aria-label="Staff fixture"><PropertyAdvisoryPollEntry tenantId={${JSON.stringify(tenantId)}} managerDeskAdmitted={${admitted}}/></main>);`,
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

async function openFixture(page:Page,expectRequest:boolean) {
  const errors:string[]=[];
  let access=false;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{if(response.url()===origin+root+'/access')access=true;});
  await page.goto(origin+'/portal');
  if(expectRequest)await expect.poll(()=>access||errors.length>0).toBe(true);
  await expect(page.getByRole('main',{name:'Staff fixture'})).toBeVisible();
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}

test('advisory entry never probes from a fenced branch, and hides disabled or unauthorized capability',async({browser})=>{
  for(const [admitted,status] of [[false,403],[true,404],[true,403]] as const){
    const context=await browser.newContext({viewport:{width:390,height:844}});
    try{
      const calls:string[]=[];
      await installBundle(context,admitted,({path})=>{calls.push(path);return {status};});
      const page=await context.newPage();
      await openFixture(page,admitted);
      await expect(page.getByRole('button',{name:'Officer advisory polls',exact:true})).toHaveCount(0);
      expect(calls).toEqual(admitted?['/access']:[]);
    }finally{await context.close();}
  }
});
test('eligible staff must explicitly open the verified advisory desk before accessing poll metadata',async({page,context})=>{
  const calls:string[]=[];
  await installBundle(context,true,({path})=>{
    calls.push(path);
    return path==='/access'?{status:200,body:{enabled:true}}:{status:200,body:{polls:[],officers:[]}};
  });
  await openFixture(page,true);
  await expect(page.getByRole('button',{name:'Officer advisory polls',exact:true})).toBeVisible();
  expect(calls).toEqual(['/access']);
  await page.getByRole('button',{name:'Officer advisory polls',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Nonbinding board input',exact:true})).toBeVisible();
  await expect.poll(()=>calls).toEqual(['/access','']);
});
