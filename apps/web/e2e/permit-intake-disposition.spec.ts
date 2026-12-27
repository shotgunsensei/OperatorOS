import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('phone manager closes saturated intake through exact corrected successor and deliberate no-job disposition',async({page})=>{
 const origin='http://127.0.0.1:42643',path='/api/modules/permit-warranty/job-intake';
 const [tenant,actor,original,successor]=Array.from({length:4},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 let lead:any={id:original,title:'Wrong intake',status:'pending',version:1,site:'Wrong fictional site',contact:'Synthetic contact',targetDate:'2027-03-01',scopeNote:'Initial scope',receipt:null,closure:null};
 let next:any=null;const results=new Map<string,any>();let writes=0,reads=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {ConstructionJobIntake} from './src/components/industry/ConstructionJobIntake';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<ConstructionJobIntake tenantId="+JSON.stringify(tenant)+" canWrite openJob={()=>{throw Error('Unexpected job opening')}}/>);"},
  bundle:true,write:false,outfile:'permit-intake-disposition-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){
   b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const user={id:"+JSON.stringify(actor)+"};const auth={user,loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));
  }}]});
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  const answer=(json:any,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  if(url.pathname===path)return answer({leads:next?[next,lead]:[lead],hasMore:false});
  if(url.pathname===path+'/'+original)return answer({lead,reviewToken:null,matches:[],matchLimitExceeded:lead.status==='pending'});
  if(url.pathname===path+'/'+successor)return answer({lead:next,reviewToken:next.status==='pending'?'a'.repeat(64):null,matches:[],matchLimitExceeded:false});
  if(url.pathname.endsWith('/disposition')&&req.method()==='POST'){
   writes++;const command=req.postDataJSON(),row=url.pathname.includes(original)?lead:next;
   expect(command.expectedVersion).toBe(1);expect(command.confirmed).toBe(true);
   const closure={id:row.id,action:command.action,requestId:command.requestId,reviewedBy:actor,recordedAt:new Date().toISOString(),reason:command.reason,previousVersion:1,successorId:command.action==='correct'?successor:null};
   if(row.id===original){
    expect(command.action).toBe('correct');expect(command.correction.site).toBe('Correct fictional site');
    lead={...lead,status:'superseded',version:2,closure};
    next={id:successor,...command.correction,status:'pending',version:1,receipt:null,closure:null};
    results.set(command.requestId,{lead,closure,successor:next});
   }else{
    expect(command.action).toBe('not_proceeding');next={...next,status:'not_proceeding',version:2,closure};
    results.set(command.requestId,{lead:next,closure,successor:null});
   }
   return route.abort('failed');
  }
  if(url.pathname.endsWith('/disposition')&&req.method()==='GET'){
   reads++;expect(url.searchParams.get('expectedVersion')).toBe('1');return answer({result:results.get(url.searchParams.get('requestId')!)});
  }
  return answer({error:'Not available'},404);
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 const desk=page.getByRole('region',{name:'Lead intake and duplicate review'});
 await desk.getByRole('button',{name:'Wrong intake · pending'}).click();
 await expect(desk).toContainText('Too many matching pending leads');
 await expect(desk.getByRole('button',{name:'Confirm lead disposition'})).toHaveCount(0);
 await desk.getByText('Correct or close this lead without creating a job').click();
 await desk.getByLabel('Intake action',{exact:true}).selectOption('correct');
 await desk.getByLabel('Corrected job name').fill('Corrected intake');
 await desk.getByLabel('Corrected site').fill('Correct fictional site');
 await desk.getByLabel('Internal disposition reason').fill('Correct the recorded site and title');
 await desk.getByRole('checkbox').check();
 await desk.getByRole('button',{name:'Record intake disposition'}).click();
 await expect(desk).toContainText('Original lead superseded; one corrected pending lead recorded.');
 await expect(desk).toContainText('Wrong fictional site');
 expect(writes).toBe(1);expect(reads).toBe(1);
 await desk.getByRole('button',{name:'Review corrected lead'}).click();
 await expect(desk.getByRole('article',{name:'Selected lead review'})).toContainText('Correct fictional site');
 await desk.getByText('Correct or close this lead without creating a job').click();
 await desk.getByLabel('Internal disposition reason').fill('Customer decided not to proceed');
 await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Record intake disposition'}).click();
 await expect(desk).toContainText('Lead marked not proceeding. No job was created or changed.');
 expect(writes).toBe(2);expect(reads).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
