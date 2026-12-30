import { expect,test,type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname,resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
const origin='http://127.0.0.1:41973',tenant='synthetic-church-substitution-tenant';
const operations='/api/modules/church-ops/industry-operations',self=operations+'/volunteer-self',api=self+'/substitution-offers';
const phone={width:390,height:844};
// Response recovery persists only canonical request/coverage UUIDs, as the signed API requires.
const coverageId='5e445e59-a617-4a6b-9d6a-95affe6708ec';
type Actor='manager'|'candidate'|'other'|'original';
type Offer={id:string;version:number;status:'offered'|'available'};
type MutableRecord={id:string;version:number;kind:string;status:string;title:string;tenantId:string;updatedAt:string;data:Record<string,unknown>};

// Routed browser smoke for the real components. No listener, live sign-in, provider or PostgreSQL is used.
// From apps/web with installed dependencies: node node_modules/@playwright/test/cli.js test --retries=0 e2e/church-volunteer-substitution-offer-phone.spec.ts
test('Phone manager retains the original until ratification, and only the exact substitute confirms the replacement',async({page,browser})=>{
  const serviceName='Synthetic midnight briefing',role='Sound desk',oldName='Existing confirmed volunteer',newName='Named adult substitute';
  const when='2027-12-05',time='23:30',zone='America/New_York';
  const meta={tenantId:tenant,version:1,updatedAt:'2027-12-01T12:00:00.000Z'};
  const coverage:MutableRecord={...meta,id:coverageId,kind:'coverage',status:'confirmed',title:role,data:{
    serviceId:'service',assignment:oldName,volunteerId:'original',handoff:'Staff-only handoff sentinel',
  }};
  const records:MutableRecord[]=[
    {...meta,id:'service',kind:'service',status:'planned',title:serviceName,data:{date:when,time,location:'Fixture Hall',handoff:'Staff-only handoff sentinel',
      recurringCampusId:'campus',durationMinutes:'90'}},
    {...meta,id:'campus',kind:'church_campus',status:'active',title:'Fixture campus',data:{code:'CAMPUS',timeZone:zone}},
    {...meta,id:'original',kind:'volunteer',status:'active',title:oldName,data:{team:'Sound',roleNotes:'Private original roster sentinel'}},
    {...meta,id:'replacement',kind:'volunteer',status:'active',title:newName,data:{team:'Sound',roleNotes:'Private candidate roster sentinel'}},
    {...meta,id:'unrelated',kind:'volunteer',status:'active',title:'Unrelated roster sentinel',data:{team:'Other',roleNotes:'Private unrelated roster sentinel'}},
    coverage,
  ];
  let offer:Offer|null=null,created=0,applied=0,blocked=false;
  let replacementRequest:{id:string;version:number;status:string;coverageId:string;coverageVersion:number}|null=null;
  const writes:Array<{actor:Actor;url:string;body:Record<string,unknown>}>=[];
  const unexpected:string[]=[];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchOperations from './src/components/industry/ChurchOperations';
    import ChurchVolunteerSelf from './src/components/industry/ChurchVolunteerSelf';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(window.location.pathname === '/manager'
      ? <ChurchOperations tenantId={${JSON.stringify(tenant)}} canWrite />
      : <ChurchVolunteerSelf />);
  `},bundle:true,write:false,outfile:'church-private-substitute-phone.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const code=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!code)throw new Error('Missing compiled phone fixture script.');

  async function open(p:Page,actor:Actor){
    await p.setViewportSize(phone);
    await p.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),method=req.method();
      if(url.origin!==origin){
        unexpected.push(req.url());return route.abort();
      }
      if(url.pathname===('/'+actor)&&req.isNavigationRequest()){
        return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
      }
      if(method==='GET'&&req.resourceType()==='image'&&['/app-brand/church-ops-mark.svg','/app-brand/church-ops-hero.webp'].includes(url.pathname))
        return route.fulfill({path:resolve(web,'public',url.pathname.slice(1))});
      if(url.pathname===operations&&actor==='manager'&&method==='GET')
        return route.fulfill({json:{records,nextCursor:null,capabilities:{manager:true}}});
      if(!url.pathname.startsWith(self)){unexpected.push(req.url());return route.abort();}
      expect(req.headers()['x-tenant-id']).toBe(tenant);
      if(method==='GET'&&url.pathname===self+'/calendar-subscription')return route.fulfill({status:404,json:{error:'Private calendar pilot unavailable.'}});
      if(method==='GET'&&url.pathname===self){
        return route.fulfill({json:{assignments:(actor==='candidate'&&applied||actor==='original'&&!applied)?[
          {coverageId:coverage.id,coverageVersion:coverage.version,serviceVersion:1,
            role,service:serviceName,date:when,time,location:'Fixture Hall',status:coverage.status},
        ]:[]}});
      }
      if(method==='GET'&&url.pathname===api+'/manage/'+coverageId&&actor==='manager')
        return route.fulfill({json:{offer:offer?{...offer,candidate:newName}:null,request:replacementRequest?.status==='requested'?replacementRequest:null}});
      if(method==='GET'&&url.pathname===api&&actor!=='manager')
        return route.fulfill({json:{offers:actor==='candidate'&&offer?[{...offer,role,service:serviceName,date:when,time,zone}]:[]}});
      if(method==='GET'&&url.pathname===api+'/requests/manage'&&actor==='manager')
        return route.fulfill({json:{requests:replacementRequest?.status==='requested'?[{...replacementRequest,serviceId:'service',serviceVersion:1,role,service:serviceName,date:when,time}]:[]}});
      if(method==='GET'&&url.pathname===api+'/requests'&&actor==='original')
        return route.fulfill({json:{requests:replacementRequest?[replacementRequest]:[]}});
      if(method==='POST'){
        const body=req.postDataJSON() as Record<string,unknown>;
        writes.push({actor,url:url.pathname,body});
        if(url.pathname===api+'/request'&&actor==='original'){
          expect(body).toEqual({coverageId,coverageVersion:1,serviceVersion:1});
          replacementRequest={id:'fixture-request',version:1,status:'requested',coverageId,coverageVersion:1};
          return route.fulfill({json:{request:replacementRequest}});
        }
        if(url.pathname===self+'/respond'&&actor==='candidate'&&applied){
          expect(coverage.status).toBe('assigned');
          expect(coverage.data.volunteerId).toBe('replacement');
          expect(body).toEqual({coverageId,coverageVersion:2,serviceVersion:1,response:'accept',
            requestId:expect.stringMatching(/^[0-9a-f-]{36}$/i)});
          coverage.status='confirmed';coverage.version++;
          return route.fulfill({status:201,json:{receiptId:'fixture-replacement-confirmation',response:'accept'}});
        }
        if(url.pathname===api+'/offer'&&actor==='manager'){
          expect(body).toEqual({coverageId,coverageVersion:1,serviceVersion:1,candidateId:'replacement',candidateVersion:1,verifiedAdult:true});
          expect(coverage.status).toBe('confirmed');expect(offer).toBeNull();
          offer={id:'fixture-offer-'+ ++created,version:1,status:'offered'};
          return route.fulfill({json:{offer}});
        }
        if(url.pathname===api+'/respond'&&actor==='candidate'&&offer){
          const decision=created===1?'decline':offer.status==='available'?'withdraw-availability':'available';
          expect(body).toEqual({offerId:offer.id,offerVersion:offer.version,decision});
          expect(coverage.status).toBe('confirmed');expect(coverage.data.volunteerId).toBe('original');
          if(decision==='decline'||decision==='withdraw-availability'){
            offer=null;return route.fulfill({json:{offer:{status:decision==='decline'?'decline':'availability-withdrawn'}}});
          }
          offer={...offer,status:'available',version:2};
          return route.fulfill({json:{offer}});
        }
        if(url.pathname===api+'/manage'&&actor==='manager'&&offer){
          expect(body).toEqual({offerId:offer.id,offerVersion:2,action:'assign'});
          expect(offer.status).toBe('available');expect(coverage.data.volunteerId).toBe('original');
          if(blocked)return route.fulfill({status:409,json:{error:'The replacement is not eligible for this exact future service.'}});
          applied++;
          if(replacementRequest)replacementRequest={...replacementRequest,status:'fulfilled',version:2};
          offer=null;
          coverage.status='assigned';coverage.version++;
          coverage.data={...coverage.data,assignment:newName,volunteerId:'replacement'};
          return route.fulfill({json:{offer:{status:'applied'}}});
        }
      }
      unexpected.push(method+' '+url.pathname);
      return route.abort();
    });
    await p.goto(origin+'/'+actor);
    await p.addScriptTag({content:code!.text});
  }

  const candidate=await browser.newPage({viewport:phone}),other=await browser.newPage({viewport:phone}),original=await browser.newPage({viewport:phone});
  try {
    await open(page,'manager');
    const area=page.getByRole('region',{name:'Coverage and handoff',exact:true});
    const article=area.getByRole('article').filter({has:page.getByRole('heading',{name:role,exact:true})});
    const oldDuty=article.getByText('Confirmed · '+oldName,{exact:true});
    await expect(oldDuty).toBeVisible();
    await article.getByText('Check a substitute before replacing',{exact:true}).click();
    const refresh=article.getByRole('button',{name:'Load current substitution offer',exact:true});
    const approve=article.getByRole('button',{name:'Assign available substitute',exact:true});
    await refresh.click();
    const create=article.getByRole('form',{name:'Offer private substitution',exact:true});
    await expect(approve).toHaveCount(0);
    expect(writes).toHaveLength(0);
    async function postOffer(){
      await create.getByRole('combobox',{name:'Replacement volunteer',exact:true}).selectOption('replacement');
      await create.getByRole('checkbox',{name:'I verified this is an adult volunteer',exact:true}).check();
      await create.getByRole('button',{name:'Post private substitution offer',exact:true}).click();
      await expect(article.getByRole('region',{name:'Current substitution offer',exact:true})).toContainText(newName+' · Waiting for a private response');
      await expect(approve).toHaveCount(0);
      await expect(oldDuty).toBeVisible();
    }
    await open(original,'original');
    await original.getByRole('button',{name:'Load my assignments',exact:true}).click();
    await original.getByText('Request a replacement without releasing my duty',{exact:true}).click();
    await original.getByRole('button',{name:'Load my replacement request',exact:true}).click();
    await original.getByRole('button',{name:'Request coordinator replacement',exact:true}).click();
    await expect(original.getByText('Replacement requested. You are still responsible for this duty.',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Load replacement queue',exact:true}).click();
    await page.getByRole('button',{name:'Open requested duty',exact:true}).click();
    await refresh.click();
    await expect(article.getByRole('region',{name:'Volunteer replacement request'})).toContainText('currently assigned volunteer requested');
    await expect(oldDuty).toBeVisible();
    await postOffer();
    await open(candidate,'candidate');await open(other,'other');
    for(const p of [candidate,other])await p.getByText('My private substitution offers',{exact:true}).click();
    await other.getByRole('button',{name:'Load my substitution offers',exact:true}).click();
    await expect(other.getByText('No current substitution offers.',{exact:true})).toBeVisible();
    await expect(other.getByRole('heading',{name:serviceName+': '+role,exact:true})).toHaveCount(0);
    const ownLoad=candidate.getByRole('button',{name:'Load my substitution offers',exact:true});
    await ownLoad.click();
    await expect(candidate.getByRole('heading',{name:serviceName+': '+role,exact:true})).toBeVisible();
    for(const notVisible of [oldName,newName,'Staff-only handoff sentinel','Private candidate roster sentinel','Unrelated roster sentinel'])
      await expect(candidate.getByText(notVisible,{exact:false})).toHaveCount(0);
    await candidate.getByRole('button',{name:'Decline substitution offer',exact:true}).click();
    await expect(candidate.getByText('Private offer declined.',{exact:true})).toBeVisible();
    await refresh.click();
    await expect(approve).toHaveCount(0);
    await expect(oldDuty).toBeVisible();
    await postOffer();
    await ownLoad.click();
    await candidate.getByRole('button',{name:'I am available for this substitution',exact:true}).click();
    await expect(candidate.getByText('Availability recorded. No assignment changed.',{exact:true})).toBeVisible();
    await expect(candidate.getByRole('button',{name:'Review acceptance',exact:true})).toHaveCount(0);
    await expect(oldDuty).toBeVisible();
    expect(applied).toBe(0);
    await refresh.click();
    await expect(approve).toBeEnabled();
    await candidate.getByRole('button',{name:'Withdraw my substitution availability',exact:true}).click();
    await expect(candidate.getByText('Availability withdrawn. The existing assignment did not change.',{exact:true})).toBeVisible();
    await refresh.click();
    await expect(approve).toHaveCount(0);
    await expect(oldDuty).toBeVisible();
    await postOffer();
    await ownLoad.click();
    await candidate.getByRole('button',{name:'I am available for this substitution',exact:true}).click();
    await expect(candidate.getByText('Availability recorded. No assignment changed.',{exact:true})).toBeVisible();
    await refresh.click();
    await expect(approve).toBeEnabled();
    blocked=true;
    await approve.click();
    await expect(article.getByRole('alert').filter({hasText:'not eligible for this exact future service'})).toBeVisible();
    await expect(oldDuty).toBeVisible();
    expect(applied).toBe(0);
    blocked=false;
    await refresh.click();
    await approve.click();
    await expect(article.getByText('Awaiting confirmation · '+newName,{exact:true})).toBeVisible();
    expect(applied).toBe(1);
    await original.getByText('My private substitution offers',{exact:true}).click();
    await original.getByRole('button',{name:'Load my replacement request history',exact:true}).click();
    await expect(original.getByRole('list',{name:'Replacement request history'})).toContainText('Coordinator assigned a substitute');
    await other.getByRole('button',{name:'Load my assignments',exact:true}).click();
    await expect(other.getByText('No current assignments were found for this account.',{exact:true})).toBeVisible();
    await expect(other.getByRole('button',{name:'Review acceptance',exact:true})).toHaveCount(0);
    await candidate.getByRole('button',{name:'Load my assignments',exact:true}).click();
    await candidate.getByRole('button',{name:'Review acceptance',exact:true}).click();
    await expect(candidate.getByRole('button',{name:'Confirm acceptance',exact:true})).toBeVisible();
    expect(coverage.status).toBe('assigned');
    await candidate.getByRole('button',{name:'Confirm acceptance',exact:true}).click();
    await expect(candidate.getByRole('status').filter({hasText:'Assignment accepted. Receipt: fixture-replacement-confirmation'})).toBeVisible();
    await expect(candidate.getByRole('button',{name:'Download service calendar file',exact:true})).toBeVisible();
    await page.reload();
    await page.addScriptTag({content:code.text});
    await expect(article.getByText('Confirmed · '+newName,{exact:true})).toBeVisible();
    await expect(oldDuty).toHaveCount(0);
    expect(writes.map(event=>event.actor+' '+event.url)).toEqual([
      'original '+api+'/request','manager '+api+'/offer','candidate '+api+'/respond','manager '+api+'/offer','candidate '+api+'/respond',
      'candidate '+api+'/respond','manager '+api+'/offer','candidate '+api+'/respond',
      'manager '+api+'/manage','manager '+api+'/manage','candidate '+self+'/respond',
    ]);
    expect(unexpected).toEqual([]);
  } finally {
    await Promise.all([candidate.close(),other.close(),original.close()]);
  }
});
