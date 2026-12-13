import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:48001';
const planId=randomUUID();
const root='/api/modules/hoa-property-management/vendor-visit-proposals/'+planId;
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyVendorVisitProposal from './PropertyVendorVisitProposal';
      createRoot(document.getElementById('root')!).render(<PropertyVendorVisitProposal tenantId={${JSON.stringify(tenantId)}} jobId={${JSON.stringify(planId)}}/>);`,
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
      '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Private property portal</title><link rel="stylesheet" href="/portal.css"></head><body><div id="root"></div><script src="/portal.js"></script></body></html>'});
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



test('390px internal visit proposal pins the unit zone and never claims booking',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const source={offerHash:'a'.repeat(64),holdHash:'b'.repeat(64),zoneHash:'c'.repeat(64),zone:'America/New_York'};
 const localStart='2027-03-14T09:30',localEnd='2027-03-14T10:00';
 let record:null|Record<string,unknown>=null;
 await installBundle(context,({path,method,body})=>{
  if(path===''&&method==='GET')return {status:200,body:{source,current:record,history:record?[record]:[],priorHash:record?.proposalHash??null}};
  if(path.startsWith('/proposals/')&&method==='PUT'){
   expect(body).toEqual({offerHash:source.offerHash,holdHash:source.holdHash,zoneHash:source.zoneHash,priorHash:null,
     localStart,localEnd,internalOnlyConfirmed:true});
   record={id:path.split('/').at(-1),zone:source.zone,localStart,localEnd,revision:1,proposalHash:'d'.repeat(64)};
   return {status:201,body:record};
  }
  return {status:404};
 });
 await openFixture(page);
 await expect(page.getByText('Use the unit\'s declared time zone: America/New_York.')).toBeVisible();
 await page.getByLabel('Local start').fill(localStart);
 await page.getByLabel('Local end').fill(localEnd);
 await page.getByRole('checkbox',{name:'Record this as an internal proposal only.'}).check();
 await page.getByRole('button',{name:'Record proposed window'}).click();
 await expect(page.getByRole('status')).toHaveText('Internal proposal version 1 saved. No visit was booked.');
 await page.reload();
 await expect(page.getByText(/Current internal proposal: 2027-03-14T09:30/)).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
