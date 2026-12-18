import {expect,test,type Page} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'), req=createRequire(resolve(web,'package.json'));
const origin='https://pet-contact.invalid', phone='+12025550101';
async function mount(page:Page){
 const app=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
   import {useState} from 'react';import {createRoot} from 'react-dom/client';
   import {PetVisitContactReveal} from './src/components/industry/PetVisitContacts';
   localStorage.setItem('activeTenantId','fixture-tenant');
   function Fixture(){
     const [ready,setReady]=useState(true);
     return <><button onClick={()=>setReady(false)}>Fixture evidence stale</button>
       <button onClick={()=>setReady(true)}>Fixture evidence current</button>
       <PetVisitContactReveal tenantId="fixture-tenant" visitId="fixture-visit" version={7} ready={ready}/></>;
   }
   createRoot(document.getElementById('root')).render(<Fixture/>);
 `},bundle:true,write:false,outfile:'fixture.js',format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 let calls=0;
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(!url.pathname.endsWith('/visit-contacts'))return route.abort();
  expect(request.postDataJSON()).toEqual({action:'reveal',visitId:'fixture-visit',expectedVersion:7,purpose:'pickup',neededNow:true});
  calls++;
  return route.fulfill({json:{purpose:'pickup',phone,visibleMs:30000}});
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(origin);
 await page.addScriptTag({content:app.outputFiles[0].text});
 await page.getByRole('button',{name:'Authorized pickup contact',exact:true}).click();
 await page.getByRole('button',{name:'Reveal for this purpose now'}).click();
 await expect(page.getByText(phone,{exact:true})).toBeVisible();
 return ()=>calls;
}

test('390px visit contact hides as soon as the visit evidence needs rechecking',async({page})=>{
 const calls=await mount(page);
 await page.getByRole('button',{name:'Fixture evidence stale'}).click();
 await expect(page.getByText(phone,{exact:true})).toHaveCount(0,{timeout:2000});
 await page.getByRole('button',{name:'Fixture evidence current'}).click();
 await expect(page.getByText(phone,{exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Authorized pickup contact',exact:true})).toBeEnabled();
 expect(calls()).toBe(1);
});

test('390px visit contact hides and cannot reopen when the selected organization changes in another tab',async({page})=>{
 const calls=await mount(page);
 await page.evaluate(()=>{
  localStorage.setItem('activeTenantId','other-fixture-tenant');
  window.dispatchEvent(new StorageEvent('storage',{key:'activeTenantId',newValue:'other-fixture-tenant'}));
 });
 await expect(page.getByText(phone,{exact:true})).toHaveCount(0,{timeout:2000});
 await expect(page.getByRole('button',{name:'Authorized pickup contact',exact:true})).toBeDisabled();
 expect(calls()).toBe(1);
});
