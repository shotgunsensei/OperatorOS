import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px manager opens an exact batch, recovers receipt, worker opens only their native concern',async({page})=>{
 const [tenant,manager,worker,first,second,handoff1,handoff2,receiptId]=Array.from({length:8},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42678',path='/api/modules/pet-service-manager/industry-operations/completed-care-handoff',date='2026-12-28';
 const sources=[{visitId:first,visitVersion:3,date,observation:'water'},{visitId:second,visitVersion:4,date,observation:'condition'}];
 const handoffs=[handoff1,handoff2],receiptAt='2026-12-28T13:00:00Z';
 let role='manager',opened=false,ack=false,commandId='',writes=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PetCareQueue} from './src/components/industry/PetCareQueue';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PetCareQueue tenantId="+JSON.stringify(tenant)+" manager={location.pathname==='/manager'} ready defaultDay="+JSON.stringify(date)+" visitLabels={"+JSON.stringify({[first]:'Moss visit',[second]:'Fern visit'})+"}/>);"},
  bundle:true,write:false,outfile:'pet-care-queue-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:location.pathname==='/worker'?"+JSON.stringify(worker)+":"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 const entry=(i:number)=>({...sources[i],state:opened?(i===0&&ack?'acknowledged':'awaiting_worker'):'not_opened',handoffId:opened?handoffs[i]:null,acknowledgedAt:i===0&&ack?receiptAt:null,
  canOpen:role==='manager'&&!opened,canAcknowledge:role==='worker'&&opened&&!ack&&i===0});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(['/worker','/manager'].includes(url.pathname))return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private,no-store'}});
  if(url.pathname===path+'/queue')return answer({tenantId:tenant,from:date,through:date,excluded:0,entries:role==='manager'?[entry(0),entry(1)]:[entry(0)]});
  if(url.pathname===path+'/queue/open'){writes++;const p=req.postDataJSON();expect(p).toEqual({from:date,through:date,commandId:p.commandId,selected:sources,confirmed:true});commandId=p.commandId;opened=true;return route.abort('failed');}
  if(url.pathname===path+'/queue/receipt'){expect(url.searchParams.get('commandId')).toBe(commandId);return answer({tenantId:tenant,receipt:{receiptId,commandId,from:date,through:date,recordedAt:receiptAt,handoffs:sources.map((x,i)=>({...x,handoffId:handoffs[i]}))}});}
  if(url.pathname===path){if(req.method()==='GET'){expect(url.searchParams.get('visitId')).toBe(first);return answer(entry(0));}
   writes++;expect(req.postDataJSON()).toEqual({visitId:first,expectedVersion:3,action:'acknowledge',handoffId:handoff1});ack=true;return answer(entry(0));}
  if(url.pathname===path+'/follow-through')return answer({error:'Not requested'},404);
  return answer({},404);
 });
 const enter=async(who:string)=>{role=who;await page.goto(origin+'/'+who);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});await page.getByText('Completed care action queue',{exact:true}).click();await page.getByRole('button',{name:'Review completed care queue'}).click();};
 await page.setViewportSize({width:390,height:844});await enter('manager');
 const bulk=page.getByRole('group',{name:'Selected new care handoffs'});await bulk.getByRole('button',{name:'Select first 12 eligible concerns'}).click();await expect(bulk.getByRole('button',{name:'Open selected care handoffs'})).toBeDisabled();
 await bulk.getByRole('checkbox').check();await bulk.getByRole('button',{name:'Open selected care handoffs'}).click();
 await expect(page.getByRole('region',{name:'Opened exact care batch'})).toContainText('2 native handoffs opened');expect(writes).toBe(1);
 await enter('worker');await expect(page.getByRole('article',{name:'Care concern Moss visit'})).toBeVisible();await expect(page.getByRole('article',{name:'Care concern Fern visit'})).toHaveCount(0);
 await page.getByRole('button',{name:'Check handoff status'}).click();await page.getByRole('button',{name:'Acknowledge staff review'}).click();
 await expect(page.getByText('Assigned worker acknowledged',{exact:true})).toBeVisible();expect(writes).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
