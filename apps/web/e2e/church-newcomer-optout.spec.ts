import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Phone assigned owner and desktop coordinator record only explicit suppression and recover exact lost receipts',async({page,browser})=>{
 const origin='http://127.0.0.1:41897',tenant='22222222-2222-2222-2222-222222222222',owner='33333333-3333-3333-3333-333333333333';
 const manager='44444444-4444-4444-4444-444444444444',id1='55555555-5555-5555-5555-555555555555',id2='66666666-6666-6666-6666-666666666666';
 const path='/api/modules/church-ops/industry-operations/newcomer-followups',date='2027-01-02',stamp='2027-01-02T00:00:00.000Z';
 const tasks=[{id:id1,reference:'VC-PHONE01',alias:'Synthetic alias',status:'assigned',version:1,visitDate:date,due:date,contact:'not-recorded'},
  {id:id2,reference:'VC-DESK01',alias:null,status:'acknowledged',version:3,visitDate:date,due:date,contact:'not-recorded'}];
 const asRecord=(t:typeof tasks[number])=>({id:t.id,tenantId:tenant,kind:'church_newcomer_intake',title:'Newcomer internal intake',status:t.status,version:t.version,updatedAt:stamp,
  data:{reference:t.reference,alias:t.alias??'',ownerUserId:owner,visitDate:t.visitDate,due:t.due,contact:t.contact}});
 const writes:any[]=[],receipts=new Map<string,any>(),reads:any[]=[];
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import Owner,{ChurchNewcomerCoordinator} from './src/components/industry/ChurchNewcomerFollowup';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");function Desk(){const [records,setRecords]=React.useState(JSON.parse(localStorage.getItem('fixtureRecords')||'[]'));return <ChurchNewcomerCoordinator tenantId={"+JSON.stringify(tenant)+"} records={records} disabled={false} create={async()=>{throw Error('unexpected')}} run={async(f)=>f()} onReassigned={()=>{throw Error('unexpected')}} onOptOut={()=>{}}/>};createRoot(document.getElementById('root')).render(location.pathname==='/owner'?<Owner/>:<Desk/>);"},
  bundle:true,write:false,outfile:'church-optout-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth',setup(b){
   b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:
    "const user={id:location.pathname==='/owner'?"+JSON.stringify(owner)+":"+JSON.stringify(manager)+"};const state={user,captureIdentity:()=>()=>true};export function useAuth(){return state};"}));
  }}]});
 const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'}),phone=await context.newPage();
 const setup=async(target:typeof page)=>target.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method(),answer=(json:any,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'no-store'}});
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/owner'||url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  if(url.pathname===path)return answer({tasks:[tasks[0]]});
  const match=url.pathname.match(/\/newcomer-followups\/(coordinator\/)?([a-f0-9-]{36})\/opt-out$/);if(!match)return answer({},404);
  const coordinator=!!match[1],id=match[2],task=tasks.find(t=>t.id===id)!;
  if(method==='POST'){
   const command=req.postDataJSON();writes.push({id,coordinator,command});
   expect(command).toEqual({requestId:expect.stringMatching(/^[a-f0-9-]{36}$/),expectedVersion:task.version,explicitRequestConfirmed:true});
   const r={id:coordinator?'88888888-8888-8888-8888-888888888888':'77777777-7777-7777-7777-777777777777',intakeId:id,requestId:command.requestId,fromVersion:task.version,resultVersion:task.version+1,actorRole:coordinator?'coordinator':'assigned-owner',recordedAt:stamp};
   receipts.set(id,r);task.version++;task.contact='opted-out';task.alias=null;return route.abort('failed');
  }
  reads.push({id,coordinator,requestId:url.searchParams.get('requestId')});
  const receipt=receipts.get(id);if(!receipt)return answer({},404);
  if(url.searchParams.has('requestId')&&url.searchParams.get('requestId')!==receipt.requestId)return answer({},404);
  return answer({receipt,currentVersion:task.version,...(!coordinator?{task}:{})});
 });
 try{
  await setup(phone);await setup(page);await page.setViewportSize({width:1280,height:900});
  const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
  await phone.goto(origin+'/owner');await phone.addScriptTag({content:js});
  await phone.getByRole('button',{name:'Load my newcomer tasks'}).click();
  const ownerCard=phone.getByRole('article',{name:'VC-PHONE01'});
  await expect(ownerCard.getByRole('heading')).toContainText('Synthetic alias');
  await ownerCard.getByRole('button',{name:'Review explicit opt-out'}).click();
  await expect(ownerCard.getByRole('button',{name:'Record permanent opt-out'})).toBeDisabled();
  await ownerCard.getByRole('checkbox').check();await ownerCard.getByRole('button',{name:'Record permanent opt-out'}).click();
  await expect(ownerCard.getByRole('status')).toContainText('Exact permanent opt-out recorded');
  await expect(ownerCard.getByRole('heading')).not.toContainText('Synthetic alias');
  await expect(ownerCard).toContainText('Explicit opt-out: do not contact.');
  await expect(ownerCard).toContainText('Assigned staff member');
  await expect(ownerCard.getByRole('button',{name:'Review task acknowledgement'})).toBeVisible();
  expect(writes).toHaveLength(1);expect(reads).toContainEqual({id:id1,coordinator:false,requestId:writes[0].command.requestId});
  expect(await phone.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // Load current coordinator records from the fixture's server-side state.
  await page.goto(origin+'/manager');await page.evaluate(records=>localStorage.setItem('fixtureRecords',JSON.stringify(records)),tasks.map(asRecord));await page.addScriptTag({content:js});
  await page.getByText('Newcomer internal intake',{exact:true}).click();
  const reviewed=page.getByRole('article',{name:'VC-PHONE01'}),desk=page.getByRole('article',{name:'VC-DESK01'});
  await reviewed.getByRole('button',{name:'Review recorded opt-out receipt'}).click();
  await expect(reviewed).toContainText('Assigned staff member');expect(writes).toHaveLength(1);
  await desk.getByRole('button',{name:'Review explicit opt-out'}).click();
  await expect(desk.getByRole('button',{name:'Record permanent opt-out'})).toBeDisabled();
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Record permanent opt-out'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact permanent opt-out recorded');
  await expect(desk).toContainText('Coordinator');expect(writes).toHaveLength(2);
  expect(reads).toContainEqual({id:id2,coordinator:true,requestId:writes[1].command.requestId});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  await expect(page.getByRole('button',{name:/send|contact now/i})).toHaveCount(0);
 }finally{await context.close();}
});
