import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('Leader exact release and phone member personal intent receipts remain separate from attendance',async({page,browser})=>{
 const origin='http://127.0.0.1:42681',tenant='11111111-1111-1111-1111-111111111111',leader='22222222-2222-2222-2222-222222222222',member='33333333-3333-3333-3333-333333333333';
 const groupId='44444444-4444-4444-4444-444444444444',meetingId='55555555-5555-5555-5555-555555555555',approvalId='66666666-6666-6666-6666-666666666666',memberId='77777777-7777-7777-7777-777777777777',grantId='88888888-8888-8888-8888-888888888888';
 const base='/api/modules/church-ops/industry-operations/small-group-availability',leaderPath=base+'/leader/'+groupId+'/'+meetingId,memberPath=base+'/member/'+approvalId;
 const date='2027-12-05',time='09:00',stamp='2027-12-01T12:00:00.000Z';
 let release:any=null,receipt:any=null;const actions:string[]=[],reads:string[]=[],leaderReceipts=new Map<string,any>();
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {ChurchGroupAvailabilityLeader as Leader,ChurchGroupAvailabilityMember as Member} from './src/components/industry/ChurchGroupAvailability';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");const common={tenant:"+JSON.stringify(tenant)+",groupId:"+JSON.stringify(groupId)+",disabled:false};createRoot(document.getElementById('root')).render(location.pathname==='/leader'?<Leader {...common} meeting={"+JSON.stringify({id:meetingId,version:1,date,time})+"}/>:<Member {...common} approvalId="+JSON.stringify(approvalId)+"/>);"},
  bundle:true,write:false,outfile:'church-group-availability-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const user={id:location.pathname==='/leader'?"+JSON.stringify(leader)+":"+JSON.stringify(member)+"};const state={user,captureIdentity:()=>()=>true};export function useAuth(){return state};"}));
  }}]});
 const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'}),phone=await ctx.newPage();
 const setup=async(target:typeof page,isLeader:boolean)=>target.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method(),answer=(json:any,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/leader'||url.pathname==='/member')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  if(url.pathname===leaderPath&&isLeader)return answer({tenantId:tenant,groupId,groupVersion:2,meetingId,meetingVersion:1,recordedDate:date,recordedTime:time,deadlineLimit:'2027-12-04T19:00:00.000Z',
   members:[{approvalId,approvalVersion:2,memberId,memberVersion:1,name:'Verified adult member',release:release?.status==='active'?{id:grantId,version:release.version,deadline:release.deadline,current:true,canRevoke:true,intent:receipt}:null}]});
  if(url.pathname===memberPath&&!isLeader){reads.push('member');if(release?.status!=='active')return answer({},404);
   return answer({tenantId:tenant,approvalId,groupId,groupTitle:'Synthetic adult group',activeMembership:true,
    meetings:[{grantId,grantVersion:release.version,meetingId,recordedDate:date,recordedTime:time,deadline:release.deadline,intent:receipt}]});}
  if(url.pathname===base+'/release'&&isLeader&&method==='POST'){
   const c=req.postDataJSON();expect(c.confirmed).toBe(true);expect(c.groupId).toBe(groupId);expect(c.meetingId).toBe(meetingId);expect(c.approvalId).toBe(approvalId);
   expect(c.memberId).toBe(memberId);expect(c.deadline).toBe('2027-12-02T12:00:00.000Z');
   actions.push('release');release={...c,id:grantId,version:1,status:'active'};leaderReceipts.set(c.requestId,release);return route.abort('failed');
  }
  if(url.pathname===base+'/intent'&&!isLeader&&method==='POST'){
   const c=req.postDataJSON();expect(c.grantId).toBe(grantId);expect(c.grantVersion).toBe(1);expect(c.confirmed).toBe(true);
   actions.push('intent');receipt={id:crypto.randomUUID(),...c,recordedAt:stamp};return route.abort('failed');
  }
  if(url.pathname===base+'/revoke'&&isLeader&&method==='POST'){
   const c=req.postDataJSON();expect(c.grantId).toBe(grantId);expect(c.grantVersion).toBe(1);expect(c.confirmed).toBe(true);
   actions.push('revoke');release={...release,status:'revoked',version:2,revokeRequestId:c.requestId};leaderReceipts.set(c.requestId,release);return route.abort('failed');
  }
  if(url.pathname.startsWith(base+'/leader-receipt/')&&isLeader&&method==='GET'){reads.push('leader-receipt');return answer({receipt:leaderReceipts.get(url.pathname.split('/').at(-1)!)});}
  return answer({},404);
 });
 try{
  await setup(page,true);await setup(phone,false);await page.setViewportSize({width:1280,height:900});const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
  await page.goto(origin+'/leader');await page.addScriptTag({content:js});await phone.goto(origin+'/member');await phone.addScriptTag({content:js});
  const lead=page.getByRole('region',{name:'Private meeting availability planning'}),own=phone.getByRole('region',{name:'My private released meetings'});
  const loadLead=()=>lead.getByRole('button',{name:'Load exact release-eligible memberships'}).click(),loadMember=()=>own.getByRole('button',{name:'Check my privately released meeting dates'}).click();
  await loadMember();await expect(own).toContainText('unavailable or unconfirmed');await expect(own).not.toContainText(date);
  await loadLead();await lead.getByLabel('Exact approved adult membership').selectOption(approvalId);
  await lead.getByLabel('Response deadline (UTC, not local time)').fill('2027-12-02T12:00');
  await lead.getByRole('button',{name:'Review exact private schedule release'}).click();
  await expect(lead.getByRole('button',{name:'Confirm exact private release action'})).toBeDisabled();await lead.getByRole('checkbox').check();
  await lead.getByRole('button',{name:'Confirm exact private release action'}).click();
  await expect(lead).toContainText('Private availability release recorded');
  await loadMember();await expect(own).toContainText('active approved membership');await expect(own).toContainText('Timezone is unverified');
  await expect(own).not.toContainText('Verified adult member');await own.getByRole('button',{name:'I plan to attend'}).click();
  await expect(own.getByRole('button',{name:'Confirm my availability intent'})).toBeDisabled();await own.getByRole('checkbox').check();await own.getByRole('button',{name:'Confirm my availability intent'}).click();
  await expect(own).toContainText('Personal availability intent recorded');await expect(own).toContainText('Not attendance.');
  await loadLead();await expect(lead).toContainText('Plans to attend');await lead.getByRole('button',{name:'Review withdrawal of release for Verified adult member'}).click();
  await lead.getByRole('checkbox').check();await lead.getByRole('button',{name:'Confirm exact private release action'}).click();await expect(lead).toContainText('Release revoked');
  await loadMember();await expect(own).toContainText('unavailable or unconfirmed');await expect(own).not.toContainText(date);
  expect(actions).toEqual(['release','intent','revoke']);expect(reads.filter(r=>r==='leader-receipt')).toHaveLength(2);
  expect(await phone.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
 }finally{await ctx.close();}
});
