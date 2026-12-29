import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('CH08 quick entry reviews a complete readiness list and recovers original save on phone and desktop',async({browser})=>{
 const tenant='11111111-1111-1111-1111-111111111111',service='22222222-2222-2222-2222-222222222222',actor='33333333-3333-3333-3333-333333333333';
 const origin='http://127.0.0.1:42684',path='/api/modules/church-ops/industry-operations/readiness-batch/'+service;
 const record={id:service,tenantId:tenant,title:'Synthetic service',kind:'service',version:1,status:'planned',data:{date:'2027-12-19',time:'09:00',location:'Fixture hall'}};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import Batch from './src/components/industry/ChurchReadinessCreateBatch';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')).render(<Batch service={"+JSON.stringify(record)+"} disabled={false} onSaved={()=>{}}/>);"},
  bundle:true,write:false,outfile:'church-readiness-batch-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'\"test\"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const user={id:"+JSON.stringify(actor)+"};const state={user,captureIdentity:()=>()=>true};export function useAuth(){return state};"}));}}]});
 for(const width of [390,1280]){
  const ctx=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block'}),page=await ctx.newPage();let receipt:any=null,writes=0,reads=0,previews=0;
  const basis={tenantId:tenant,serviceId:service,serviceVersion:1,sheetSha256:'a'.repeat(64),blockerCount:1,canAdd:true,serviceDate:'2027-12-19'};
  await page.route('**/*',route=>{
   const r=route.request(),u=new URL(r.url());
   if(u.origin!==origin)return route.abort();
   if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script src="/app.js"></script>'});
   if(u.pathname==='/app.js')return route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text});
   const answer=(json:any,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
   if(u.pathname===path&&r.method()==='GET'){previews++;return answer(basis);}
   if(u.pathname===path&&r.method()==='POST'){
    writes++;const body=r.postDataJSON();expect(body.serviceVersion).toBe(1);expect(body.sheetSha256).toBe(basis.sheetSha256);expect(body.lines).toHaveLength(2);
    receipt={...basis,id:'44444444-4444-4444-4444-444444444444',requestId:body.requestId,recordedAt:'2027-12-18T12:00:00.000Z',lines:body.lines.map((l:any,i:number)=>({...l,id:'55555555-5555-5555-5555-'+String(i).padStart(12,'0'),version:1,status:'open'}))};
    return width===390?route.abort('failed'):answer(receipt,201);
   }
   if(u.pathname===path+'/receipts/'+receipt?.requestId&&r.method()==='GET'){reads++;return answer(receipt);}
   return route.abort();
  });
  await page.goto(origin);
  const editor=page.getByRole('textbox',{name:'Readiness-list lines'}),review=page.getByRole('button',{name:'Review current readiness list'});
  await editor.fill('invalid');await review.click();await expect(page.getByRole('status')).toContainText('2–12');expect(previews).toBe(0);
  await editor.fill('2027-12-18 | Welcome | Host team | Open service\n2027-12-19 | Music | Sound desk | Prepare the room');await review.click();
  await expect(page.getByText('Review 2 new blockers beside 1 existing blockers')).toBeVisible();await expect(page.getByText('Host team · Open service')).toBeVisible();
  const save=page.getByRole('button',{name:'Create all reviewed readiness blockers'});await expect(save).toBeDisabled();await page.getByRole('checkbox').check();await save.click();
  if(width===390){await expect(page.getByRole('status')).toContainText('Save not confirmed');await page.getByRole('button',{name:'Check saved receipt only'}).click();expect(reads).toBe(1);}
  await expect(page.getByText('Recorded batch · 2 open blockers')).toBeVisible();expect(writes).toBe(1);expect(previews).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await ctx.close();
 }
});
