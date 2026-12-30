import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Adult group phone leader marks, closes and corrects attendance with retained history',async({page})=>{
  const origin='http://127.0.0.1:41896',tenant='church-group-tenant';
  const path='/api/modules/church-ops/industry-operations/small-groups';
  const actions:Array<Record<string,unknown>>=[],history:Array<Record<string,unknown>>=[];
  const group={id:'group-a',title:'Synthetic Group A'},member={id:'member-a',name:'Synthetic Adult Member'};
  const other={id:'member-b',name:'Second Roster Member'};
  const meeting={id:'meeting-a',title:'Synthetic meeting',date:'2027-12-05',time:'09:00',status:'planned',version:1};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchSmallGroupLeader from './src/components/industry/ChurchSmallGroups';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchSmallGroupLeader/>);
  `},bundle:true,write:false,outfile:'church-small-group-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path)return route.fulfill({json:{groups:[group]}});
    if(url.pathname===path+'/'+group.id)return route.fulfill({json:{group,members:[member],meetings:[meeting]}});
    if(url.pathname===path+'/'+group.id+'/'+meeting.id)return route.fulfill({json:{meeting,members:[member,other],history}});
    if(url.pathname===path+'/record'){
      const body=route.request().postDataJSON();actions.push(body);
      if(body.action==='close'){meeting.status='closed';meeting.version=2;}
      else history.push({id:'evidence-'+(history.length+1),memberId:member.id,state:body.state,sequence:history.length+1,
        reason:body.reason??'',previousId:body.previousId??null});
      return route.fulfill({json:{receiptId:'receipt-'+actions.length}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church small-group fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load my groups',exact:true}).click();
  await page.getByRole('button',{name:'Synthetic Group A',exact:true}).click();
  await page.getByRole('button',{name:'Synthetic meeting · 2027-12-05 at 09:00',exact:true}).click();
  const roster=page.getByRole('region',{name:'Meeting attendance'});
  const search=roster.getByRole('searchbox',{name:'Find adult on this meeting roster'});
  await search.fill('synthetic adult',{timeout:3000});
  await expect(roster.getByRole('article',{name:other.name})).toHaveCount(0);
  await roster.getByLabel('Attendance filter').selectOption('unmarked');
  expect(actions).toHaveLength(0);
  await page.getByRole('button',{name:'Mark present',exact:true}).click();
  await page.getByRole('button',{name:'Confirm mark',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'Recorded. Receipt'})).toContainText('receipt-1');
  await expect(roster.getByText('No loaded attendees match these filters.')).toBeVisible();
  await page.getByRole('button',{name:'Review meeting closure',exact:true}).click();
  await expect(page.getByRole('region',{name:'Review small group action'})).toContainText('1 of 2 roster entries is still unmarked.');
  await page.getByRole('button',{name:'Confirm close',exact:true}).click();
  await expect(page.getByText('Meeting closed',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Mark absent',exact:true})).toHaveCount(0);
  await roster.getByRole('button',{name:'Clear attendance filters'}).click();
  await expect(search).toBeFocused();
  await page.getByLabel('Reason for correction (no sensitive details)',{exact:true}).fill('Roll call error');
  await page.getByRole('button',{name:'Review correction to absent',exact:true}).click();
  await page.getByRole('button',{name:'Confirm correct',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'Recorded. Receipt'})).toContainText('receipt-3');
  await page.getByText('Attendance changes',{exact:true}).click();
  await expect(page.getByRole('list').getByText('present',{exact:true})).toBeVisible();
  await expect(page.getByRole('list').getByText('absent · Roll call error',{exact:true})).toBeVisible();
  expect(actions.map(action=>action.action)).toEqual(['mark','close','correct']);
  expect(actions[2]).toMatchObject({previousId:'evidence-1',memberId:'member-a',meetingVersion:2});
});

test('Phone coordinator schedules an exact adult group meeting and sees its saved calendar entry',async({page})=>{
  const origin='http://127.0.0.1:41895',tenant='church-group-schedule-fixture';
  const commands:unknown[]=[],seriesCommands:unknown[]=[];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {ChurchSmallGroupCoordinator as Coordinator} from './src/components/industry/ChurchSmallGroups';
    localStorage.setItem('activeTenantId', '${tenant}');
    function Fixture(){
      const [records,setRecords]=useState([
        {id:'one',tenantId:'${tenant}',kind:'church_small_group',title:'Synthetic group one',status:'active',version:1,data:{leaderUserId:'leader-a'}},
        {id:'two',tenantId:'${tenant}',kind:'church_small_group',title:'Synthetic group two',status:'active',data:{leaderUserId:'leader-b'}},
        {id:'earlier',tenantId:'${tenant}',kind:'church_group_meeting',title:'Previous gathering',status:'closed',
          version:2,data:{groupId:'one',date:'2027-12-05',time:'08:30'}},
        {id:'foreign',tenantId:'other',kind:'church_group_meeting',title:'Foreign meeting',status:'planned',
          version:1,data:{groupId:'one',date:'2027-12-10',time:'08:30'}},
      ]);
      const create=async input=>{
        const r=await fetch('/schedule',{method:'POST',body:JSON.stringify(input)});
        const saved=await r.json();
        if(!r.ok)throw Error(saved.error);
        setRecords(old=>[saved,...old]);return saved;
      };
      return <Coordinator records={records} disabled={false} create={create} update={async()=>{throw Error('Unexpected update')}}
        run={async(action,success)=>{await action();success?.();}}/>;
    }
    createRoot(document.getElementById('root')!).render(<Fixture/>);
  `},bundle:true,write:false,outfile:'church-group-schedule.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    if(url.pathname==='/schedule'&&route.request().method()==='POST'){
      const command=route.request().postDataJSON();commands.push(command);
      return route.fulfill({status:201,json:{...command,tenantId:tenant,id:'saved-meeting',version:1}});
    }
    if(url.pathname.endsWith('/manager/series/review')){
      const p=route.request().postDataJSON();seriesCommands.push(p);
      return route.fulfill({headers:{'cache-control':'private, no-store'},json:{groupId:p.groupId,groupVersion:p.groupVersion,occurrences:[0,1,2,3].map(i=>({date:new Date(Date.parse(p.startDate+'T00:00:00Z')+i*7*86400000).toISOString().slice(0,10),time:p.time,issue:i===1?'Existing meeting':null}))}});
    }
    if(url.pathname.endsWith('/manager/series/confirm')){
      const p=route.request().postDataJSON();seriesCommands.push(p);
      return route.fulfill({headers:{'cache-control':'private, no-store'},json:{requestId:p.requestId,groupId:p.groupId,meetings:p.dates.map((date:string,i:number)=>({id:'series-'+i,date,time:p.time,version:1}))}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Adult small group coordination',{exact:true}).click();
  const group=page.getByRole('article',{name:'Synthetic group one',exact:true});
  const schedule=group.getByRole('list',{name:'Saved group meetings'});
  await expect(schedule).toContainText('Previous gathering · 2027-12-05 at 08:30 · Closed');
  await expect(group).not.toContainText('Foreign meeting');
  const form=group.getByRole('form',{name:'Schedule group meeting'});
  await form.getByLabel('Meeting title').fill('Next gathering');
  await form.getByLabel('Date',{exact:true}).fill('2027-12-12');
  await form.getByLabel('Local time').fill('09:30');
  await form.getByRole('button',{name:'Schedule meeting'}).click();
  await expect(group.getByRole('status')).toContainText('Meeting scheduled: Next gathering');
  await expect(schedule).toContainText('Next gathering · 2027-12-12 at 09:30 · Planned');
  await expect(form.getByLabel('Meeting title')).toHaveValue('');
  await expect(page.getByRole('article',{name:'Synthetic group two'})).not.toContainText('Next gathering');
  expect(commands).toEqual([{kind:'church_group_meeting',status:'planned',title:'Next gathering',
    data:{groupId:'one',date:'2027-12-12',time:'09:30'}}]);
  await group.getByText('Schedule recurring group meetings',{exact:true}).click();
  const recurring=group.getByRole('form',{name:'Recurring group meeting plan'});
  await recurring.getByLabel('Series title').fill('Weekly meeting');await recurring.getByLabel('First date').fill('2027-12-01');await recurring.getByLabel('Local time').fill('16:00');
  await recurring.getByRole('button',{name:'Review recurring meetings'}).click();
  const reviewed=group.getByRole('region',{name:'Reviewed meeting occurrences'});
  await expect(reviewed.getByLabel(/2027-12-08/)).toBeDisabled();
  await reviewed.getByLabel(/2027-12-22/).uncheck();
  await reviewed.getByRole('button',{name:'Create 2 selected group meetings'}).click();
  await expect(group.getByText('Scheduled 2 separate native group meetings.')).toBeVisible();
  expect(seriesCommands).toHaveLength(2);expect(seriesCommands[1]).toMatchObject({dates:['2027-12-01','2027-12-15'],confirmed:true});
});

test('Phone leader completes physical roll call without inferring attendance',async({page})=>{
  const origin='http://127.0.0.1:41894',tenant='church-group-tenant';
  const path='/api/modules/church-ops/industry-operations/small-groups';
  const actions:Array<Record<string,unknown>>=[],history:Array<Record<string,unknown>>=[];
  const group={id:'group-a',title:'Synthetic Group A'},member={id:'member-a',name:'Synthetic Adult Member'};
  const other={id:'member-b',name:'Second Roster Member'};
  const meeting={id:'meeting-a',title:'Synthetic meeting',date:'2027-12-05',time:'09:00',status:'planned',version:1};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchSmallGroupLeader from './src/components/industry/ChurchSmallGroups';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchSmallGroupLeader/>);
  `},bundle:true,write:false,outfile:'church-small-group-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path)return route.fulfill({json:{groups:[group]}});
    if(url.pathname===path+'/'+group.id)return route.fulfill({json:{group,members:[member],meetings:[meeting]}});
    if(url.pathname===path+'/'+group.id+'/'+meeting.id)return route.fulfill({json:{meeting,members:[member,other],history}});
    if(url.pathname===path+'/close-roll-call'){
      const body=route.request().postDataJSON();actions.push(body);
      meeting.status='closed';meeting.version=2;
      for(const entry of body.entries)if(entry.state!=='unmarked')history.push({id:'new-evidence',memberId:entry.memberId,state:entry.state,sequence:1,reason:'',previousId:null});
      return route.fulfill({json:{receiptId:'roll-close',groupId:group.id,meetingId:meeting.id,requestId:body.requestId,meetingVersion:1,resultVersion:2,present:1,absent:0,unmarked:1}});
    }
    if(url.pathname===path+'/record'){
      const body=route.request().postDataJSON();actions.push(body);
      if(body.action==='close'){meeting.status='closed';meeting.version=2;}
      else history.push({id:'evidence-'+(history.length+1),memberId:member.id,state:body.state,sequence:history.length+1,
        reason:body.reason??'',previousId:body.previousId??null});
      return route.fulfill({json:{receiptId:'receipt-'+actions.length}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church small-group fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load my groups',exact:true}).click();
  await page.getByRole('button',{name:'Synthetic Group A',exact:true}).click();
  await page.getByRole('button',{name:/Synthetic meeting/}).click();
  await page.getByText('Finish meeting roll call',{exact:true}).click();
  const review=page.getByRole('button',{name:'Review final roll call and close'});
  await expect(review).toBeDisabled();
  await page.getByLabel('Roll call for '+member.name).selectOption('present');
  await page.getByLabel('Roll call for '+other.name).selectOption('unmarked');
  await review.click();
  await expect(page.getByRole('region',{name:'Review small group action'})).toContainText('1 present, 0 absent, 1 deliberately unmarked');
  expect(actions).toHaveLength(0);
  await page.getByRole('button',{name:'Confirm roll-call',exact:true}).click();
  await expect(page.getByText('Meeting closed',{exact:true})).toBeVisible();
  await expect(page.getByRole('status').filter({hasText:'Recorded. Receipt'})).toContainText('roll-close');
  expect(actions).toHaveLength(1);
  expect(actions[0]).toMatchObject({entries:[{memberId:member.id,previousId:null,state:'present'},{memberId:other.id,previousId:null,state:'unmarked'}],confirmed:true});
  await expect(page.getByRole('article',{name:other.name})).toContainText('Not marked');
});
