import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px household viewer corrects exact pending visit preference once and reopens owner-safe receipt after lost response',async({page})=>{
 const [tenant,viewer,grantId,requestId,correctionId]=Array.from({length:5},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42691',endpoint='/api/modules/pet-service-manager/industry-operations/owner-new-visit',oldDate='2027-01-04',newDate='2027-01-05';
 const oldDigest='a'.repeat(64),newDigest='b'.repeat(64),oldAt=new Date().toISOString(),newAt=new Date(Date.now()+1000).toISOString(),expiresAt=new Date(Date.now()+86400000).toISOString();
 let request:any={id:requestId,digest:oldDigest,serviceType:'walking',preferredDate:oldDate,preferredTime:'09:00',recordedAt:oldAt,state:'pending',review:null,booking:null};
 let writes=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import Portal from './src/components/industry/PetNewVisitRequest';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<Portal/>);"},
  bundle:true,write:false,outfile:'pet-owner-correction-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/(AuthProvider|TenantProvider)$/},args=>({path:args.path.endsWith('AuthProvider')?'auth':'tenant',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='auth'?"const auth={user:{id:"+JSON.stringify(viewer)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};":
    "const t={id:"+JSON.stringify(tenant)+",name:'Synthetic tenant'};const state={activeTenant:t,activeRole:'viewer',loading:false,tenants:[t],switchTenant:async()=>{}};export function useTenant(){return state};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===endpoint&&req.method()==='GET')return answer({tenantId:tenant,recipientId:viewer,grants:[{grantId,expiresAt,preview:{petName:'Moss'},request}]});
  if(url.pathname===endpoint+'/correct'&&req.method()==='POST'){writes++;const p=req.postDataJSON();expect(p).toEqual({grantId,requestId,requestDigest:oldDigest,commandId:p.commandId,serviceType:'training',preferredDate:newDate,preferredTime:'13:30',confirmed:true});
   request={...request,digest:newDigest,serviceType:'training',preferredDate:newDate,preferredTime:'13:30',recordedAt:newAt,correction:{id:correctionId,commandId:p.commandId,previousDigest:oldDigest,previousServiceType:'walking',previousDate:oldDate,previousTime:'09:00',recordedAt:newAt}};
   return route.abort('failed');}
  return answer({},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByRole('button',{name:'Load my new visit authorizations'}).click();
 const card=page.getByRole('article',{name:'New visit request for Moss'});await card.getByRole('button',{name:'Correct pending visit preference'}).click();
 const form=card.getByRole('form',{name:'Correct exact pending visit preference'});await expect(form.getByLabel('Corrected preferred local date')).toHaveValue(oldDate);
 await form.getByLabel('Corrected preferred service').selectOption('training');await form.getByLabel('Corrected preferred local date').fill(newDate);await form.getByLabel('Corrected preferred local time').fill('13:30');
 await form.getByRole('button',{name:'Save exact corrected preference'}).click();expect(writes).toBe(0);
 await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Save exact corrected preference'}).click();
 await expect(page.getByRole('status')).toContainText('Exact corrected preference recorded. No appointment reserved.');await expect(card).toContainText(correctionId);
 await expect(card).toContainText(newDate);await expect(card).toContainText(oldDate);await expect(card.getByRole('button',{name:'Correct pending visit preference'})).toHaveCount(0);
 await expect(card.getByRole('button',{name:'Withdraw exact request'})).toBeVisible();expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
