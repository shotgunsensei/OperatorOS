import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {build} from 'esbuild';
const origin='http://127.0.0.1:55843',tenant='synthetic-catering-close';
const target='/api/modules/food-truck-ops/register/catering/synthetic-inquiry/quotes/synthetic-quote/prep-close';
let bundle:string;
test.beforeAll(async()=>{
  const root=resolve(import.meta.dirname,'..'),req=createRequire(resolve(root,'package.json'));
  const palette=readFileSync(resolve(root,'src/components/SaasLayout.tsx'),'utf8').match(/const colors = \{[\s\S]*?\n\};/)?.[0];
  if(!palette)throw new Error('Missing production palette');
  const out=await build({stdin:{resolveDir:root,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';\nimport Readiness from './src/components/industry/FoodTruckCateringReadiness';\ncreateRoot(document.getElementById('fixture')).render(<Readiness tenant=\"synthetic-catering-close\" inquiry=\"synthetic-inquiry\" quote=\"synthetic-quote\"/>);"},
    write:false,bundle:true,platform:'browser',format:'iife',jsx:'automatic',
    alias:{'@':resolve(root,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))},
    define:{'process.env.NODE_ENV':'"test"'},plugins:[{name:'catering-close-fixture',setup(plugin){
      plugin.onResolve({filter:/components[\\/]SaasLayout(?:\.tsx)?$/},()=>({path:'colors',namespace:'close-fixture'}));
      plugin.onResolve({filter:/^@\/lib\/auth$/},()=>({path:'api',namespace:'close-fixture'}));
      plugin.onLoad({filter:/.*/,namespace:'close-fixture'},args=>({loader:'js',contents:args.path==='colors'?'export '+palette:"const target='/api/modules/food-truck-ops/register/catering/synthetic-inquiry/quotes/synthetic-quote/prep-close';\nconst read=async(t,path,body,signal)=>{const r=await fetch(path,{method:body?'PUT':'GET',headers:{'content-type':'application/json','x-tenant-id':t},\n  signal,body:body?JSON.stringify(body):undefined});const v=await r.json();if(!r.ok)throw {...v,status:r.status};return v;};\nexport const foodRegisterApi={\n cateringReadiness:(t)=>read(t,target.replace('prep-close','prep-readiness')),\n cateringPrepClose:(t,_i,_q,signal)=>read(t,target,undefined,signal),\n recordCateringPrepClose:(t,_i,_q,key,body)=>read(t,target+'/'+key,body),\n};"}));
    }}]});
  bundle=out.outputFiles[0].text;
});
test('390px supervisor reads every prep line, saves exact counted shortage and keeps the historical receipt',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const due='2090-10-19T20:00:00.000Z',service='2090-10-19T22:00:00.000Z';
  const first={lineNo:1,item:'Synthetic bean trays',lane:'hot',planned:3,stationLabel:'Window A',ready:3,shortfall:0,state:'counted'};
  const second={lineNo:2,item:'Synthetic tea carafes',lane:'cold',planned:2,stationLabel:'Window B',ready:1,shortfall:1,state:'counted'};
  const open=[first,second],blocked=[first,{...second,stationLabel:null,ready:null,shortfall:null,state:'missing_handoff'}];
  let phase:'off'|'blocked'|'ready'|'sealed'|'history'='off',receipt:Record<string,unknown>|null=null;
  const writes:{method:string;id:string;body:Record<string,unknown>}[]=[];
  const blockedPaths:string[]=[];
  let reads=0,shortage=true;
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin){blockedPaths.push(request.url());return route.abort();}
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><div id="fixture"></div>'});
    if(request.headers()['x-tenant-id']!==tenant){blockedPaths.push(request.url());return route.abort();}
    if(url.pathname===target.replace('prep-close','prep-readiness'))return route.fulfill({json:{serviceAt:service,dueAt:due,headcount:15,
      internalHandoffEnabled:true,lines:open.map(o=>({lineNo:o.lineNo,item:o.item,lane:o.lane,quantity:o.planned,review:null}))}});
    if(url.pathname===target&&request.method()==='GET'){
      reads++;
      if(phase==='off')return route.fulfill({status:404,json:{code:'NOT_FOUND'}});
      const historical=phase==='history',complete=phase!=='blocked'&&!historical;
      return route.fulfill({json:{status:phase==='blocked'?'blocked':phase==='ready'?'ready_to_reconcile':
        historical?'reconciled_evidence_changed':'reconciled',complete,independent:true,canClose:phase==='ready',hasShortage:phase==='ready'&&shortage,
        basisDigest:(phase==='blocked'?'a':historical?'c':phase==='ready'&&!shortage?'d':'b').repeat(64),receipt,
        lines:phase==='blocked'?blocked:historical?[first,{...second,state:'changed_readiness'}]:phase==='ready'&&!shortage?[first,{...second,ready:2,shortfall:0}]:open}});
    }
    if(url.pathname.startsWith(target+'/')&&request.method()==='PUT'){
      const id=url.pathname.split('/').at(-1)!;
      const body=request.postDataJSON() as Record<string,unknown>;
      writes.push({id,body,method:request.method()});
      expect(body).toEqual({basisDigest:'b'.repeat(64),countedInternally:true,shortageAcknowledged:true,reference:'SYN-CLOSE-FIX'});
      receipt={id,basisDigest:body.basisDigest,supervisor:'Synthetic Shift Supervisor',reference:body.reference,shortageAcknowledged:true,
        snapshot:open,at:'2090-10-19T20:45:00.000Z',internalOnly:true};
      phase='sealed';
      if(writes.length===1)return route.abort('failed');
      return route.fulfill({status:200,json:receipt});
    }
    blockedPaths.push(request.url());return route.abort();
  });
  await page.goto(origin);await page.addScriptTag({content:bundle});
  const desk=page.getByRole('region',{name:'Supervisor catering reconciliation'});
  await page.getByRole('button',{name:'Load prep readiness',exact:true}).click();
  await expect.poll(()=>reads).toBe(1);
  await expect(desk).toHaveCount(0);
  phase='blocked';
  await page.reload();await page.addScriptTag({content:bundle});
  await page.getByRole('button',{name:'Load prep readiness',exact:true}).click();
  await expect(desk.getByRole('status')).toContainText('Blocked');
  await expect(desk.getByText('No counted handoff recorded.')).toBeVisible();
  await expect(desk.getByRole('form')).toHaveCount(0);
  phase='ready';shortage=false;
  await desk.getByRole('button',{name:'Refresh counted handoffs'}).click();
  const submitForm=desk.getByRole('form',{name:'Reconcile counted catering handoffs'});
  await expect(submitForm).toBeVisible();
  await expect(submitForm.getByLabel('I acknowledge the counted shortages.')).toHaveCount(0);
  shortage=true;
  await desk.getByRole('button',{name:'Refresh counted handoffs'}).click();
  const current=desk.getByRole('region',{name:'Current counted handoffs'});
  await expect(current.getByText('Received 1 · Missing 1')).toBeVisible();
  await expect(current.getByRole('article')).toHaveCount(2);
  const form=desk.getByRole('form',{name:'Reconcile counted catering handoffs'});
  await form.getByLabel('Internal reconciliation reference').fill('SYN-CLOSE-FIX');
  await form.getByLabel('I compared every counted handoff with the approved quantities.').check();
  await form.getByRole('button',{name:'Record supervisor reconciliation'}).click();
  expect(writes).toHaveLength(0);
  await form.getByLabel('I acknowledge the counted shortages.').check();
  await form.getByRole('button',{name:'Record supervisor reconciliation'}).click();
  await desk.getByRole('button',{name:'Retry original supervisor reconciliation'}).click();
  const historical=desk.getByRole('region',{name:'Original supervisor receipt'});
  await expect(historical.getByText(/Synthetic Shift Supervisor/)).toBeVisible();
  await expect(historical.getByText('Received 1 · Missing 1')).toBeVisible();
  expect(writes).toHaveLength(2);expect(writes[0]).toEqual(writes[1]);expect(writes[0].id).toMatch(/^[a-f0-9-]{36}$/);
  phase='history';
  await desk.getByRole('button',{name:'Refresh counted handoffs'}).click();
  await expect(current.getByText('Readiness changed after this handoff.')).toBeVisible();
  await expect(historical.getByRole('alert')).toContainText('The original receipt below is unchanged.');
  await expect(historical.getByText('Received 1 · Missing 1')).toBeVisible();
  await expect(desk.getByRole('form')).toHaveCount(0);
  await expect(desk.getByRole('button',{name:/send|notify|invoice|collect payment/i})).toHaveCount(0);
  expect(blockedPaths).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
