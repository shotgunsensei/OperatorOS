import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('390px architecture manager records two independent native inspection conditions in one exact plan',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42091',tenant='synthetic-arc-plan';
  const source={caseId:'case-1',title:'Porch review',unitId:'unit-11',revision:2,decisionHash:'a'.repeat(64),decidedOn:'2026-12-28'};
  const root='/api/modules/hoa-property-management/architectural-conditions';
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Desk from './src/components/industry/PropertyArcConditionDesk';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Desk tenantId={${JSON.stringify(tenant)}}/>);
  `},bundle:true,write:false,outfile:'arc-plan.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  let saved:Array<Record<string,unknown>>=[],requestId='',attempts=0;
  let original:unknown;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===root)return route.fulfill({json:{sources:[source],conditions:saved,officers:[{id:'officer-1',name:'Fixture inspector'}],dueQueue:[]}});
    if(url.pathname.startsWith(root+'/plans/')&&req.method()==='PUT'){
      attempts++;const body=req.postDataJSON();
      if(attempts===1){original=body;requestId=url.pathname.split('/').at(-1)!;
        expect(body.decisionHash).toBe(source.decisionHash);expect(body.conditions).toHaveLength(2);
        saved=body.conditions.map((row:Record<string,unknown>,i:number)=>({...row,id:'condition-'+i,caseId:source.caseId,unitId:source.unitId,
          sourceRevision:source.revision,sourceHash:source.decisionHash,initialDue:row.dueOn,nextDue:row.dueOn,state:'pending',count:0}));
        return route.abort('failed');
      }
      expect(body).toEqual(original);expect(url.pathname.split('/').at(-1)).toBe(requestId);
      return route.fulfill({json:{requestId,created:false,conditions:saved}});
    }
    throw Error('Unexpected '+req.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByText('Build a multi-condition inspection plan',{exact:true}).click();
  const desk=page.getByRole('region',{name:'Architectural multi-condition inspection plan'});
  await desk.getByLabel('Inspection plan source').selectOption(source.caseId);
  for(const [index,title] of ['Railing check','Drainage check'].entries()){
    const number=index+1;await desk.getByLabel('Condition '+number+' title').fill(title);
    await desk.getByLabel('Condition '+number+' scope').fill('Actual internal inspection scope '+number);
    await desk.getByLabel('Condition '+number+' inspector').selectOption('officer-1');
    await desk.getByLabel('Condition '+number+' due').fill('2026-12-30');
  }
  await desk.getByLabel('I reviewed every condition, inspector, due date and exact recommendation. Internal only.').check();
  await desk.getByRole('button',{name:'Record complete inspection plan'}).click();
  await desk.getByRole('button',{name:'Retry exact inspection plan'}).click();
  await expect(desk.getByText('2 internal conditions recorded.')).toBeVisible();
  await expect(page.getByLabel('Open saved condition').locator('option')).toHaveCount(3);
  expect(attempts).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
