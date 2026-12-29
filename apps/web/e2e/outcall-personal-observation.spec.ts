import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px owner records exact personal callback experience, recovers without retry, keeps uncertain platform evidence separate',async({page})=>{
 const [tenant,user,id,receipt]=Array.from({length:4},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42718',endpoint='/api/modules/outcall/calls/'+id+'/owner-observation',at='2027-01-04T12:00:00.123Z',call={id,category:'unconfirmed',updatedAt:at};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {OutCallPersonalObservation} from './src/components/module-shells/OutCallPersonalObservation';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<OutCallPersonalObservation tenantId="+JSON.stringify(tenant)+" userId="+JSON.stringify(user)+" call={"+JSON.stringify(call)+"} canWrite/>);"},
 bundle:true,write:false,outfile:'outcall-personal-observation-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 let writes=0,recorded=false,historical=false;
 await page.route('**/*',route=>{const req=route.request(),u=new URL(req.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});if(u.pathname!==endpoint)return route.abort();
 if(req.method()==='POST'){writes++;expect(req.postDataJSON()).toEqual({choice:'not_received',observedCategory:'unconfirmed',observedUpdatedAt:at,confirmed:true});recorded=true;return route.abort('failed');}
 return route.fulfill({json:{tenantId:tenant,userId:user,callId:id,currentCategory:historical?'service_completed':'unconfirmed',currentUpdatedAt:historical?'2027-01-04T12:02:00.123Z':at,providerContacted:false,canRecord:!recorded,observation:recorded?{id:receipt,choice:'not_received',observedCategory:'unconfirmed',observedUpdatedAt:at,recordedAt:'2027-01-04T12:01:00Z',matchesCurrentEvidence:!historical}:null},headers:{'Cache-Control':'private, no-store'}});});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByRole('button',{name:'Check personal callback observation'}).click();await page.getByLabel('Personal callback experience').selectOption('not_received');
 await expect(page.getByRole('button',{name:'Record personal observation'})).toBeDisabled();await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Record personal observation'}).click();
 await expect(page.getByRole('status')).toContainText('Your personal observation is recorded. No provider was contacted.');expect(writes).toBe(1);
 await expect(page.getByText('I did not receive it',{exact:true})).toBeVisible();
 historical=true;await page.getByRole('button',{name:'Check personal callback observation'}).click();await expect(page.getByText(/Platform evidence changed after this observation/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Record personal observation'})).toHaveCount(0);expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
