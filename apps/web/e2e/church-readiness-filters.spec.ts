import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px readiness blocker queue narrows by loaded location and owner without changing the exact target',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41714',tenant='fixture-church';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import {createRoot} from 'react-dom/client';
  import ChurchReadinessQueue from './src/components/industry/ChurchReadinessQueue';
  const tenant='${tenant}',today='2027-06-10';
  localStorage.setItem('activeTenantId',tenant);
  const service=(id,location,tenantId=tenant)=>({id,tenantId,title:'Sunday assembly',kind:'service',status:'planned',version:4,data:{location}});
  const blocker=(id,serviceId,owner,due=today,tenantId=tenant)=>({id,tenantId,title:'Check sound',kind:'service_blocker',status:'open',version:2,data:{serviceId,owner,due}});
  const records=[
   service('east','East Hall'),service('west','West Hall'),service('unknown',''),service('outside','Outside Hall','another-tenant'),
   {...service('old','Old Hall'),status:'complete'},service('future','Future Hall'),
   blocker('east-sound','east','Audio'),blocker('west-sound','west','Audio'),
   blocker('west-stage','west','Stage','2027-06-09'),blocker('no-owner','unknown',''),
   blocker('outside-sound','outside','Outside owner',today,'another-tenant'),
   blocker('bad-date','west','Invalid date','2027-06-32'),
   blocker('no-date','east','No date',null),
   blocker('closed-no-date','old','Closed no date',null),
   blocker('foreign-no-date','outside','Foreign no date',null,'another-tenant'),
   blocker('completed-service','old','Former owner'),blocker('future-sound','future','Future owner','2027-06-12'),
   service('duplicate-service','Duplicated Hall'),{...service('duplicate-service','Duplicated Hall'),version:5,status:'complete'},
   blocker('invalid-service-basis','duplicate-service','Conflict one'),
   blocker('duplicate-blocker','west','Conflict two'),{...blocker('duplicate-blocker','west','Conflict two'),version:3,status:'resolved'},
  ];
  createRoot(document.getElementById('root')!).render(<ChurchReadinessQueue tenantId={tenant} records={records} today={today} disabled={false}
    onOpen={target=>document.body.dataset.target=JSON.stringify(target)}/>);
 `},bundle:true,write:false,outfile:'church-readiness-filters.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
 let writes=0;
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin===origin&&url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(req.method()!=='GET')writes++;
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Readiness blocker queue',{exact:true}).click();
 const desk=page.getByRole('region',{name:'Readiness blocker queue'});
 const location=desk.getByLabel('Loaded service location'),owner=desk.getByLabel('Recorded blocker owner');
 await expect(location.getByRole('option',{name:/Outside Hall|Old Hall|Future Hall/})).toHaveCount(0);
 await expect(owner.getByRole('option',{name:/Invalid date|Conflict one|Conflict two/})).toHaveCount(0);
 await expect(location.getByRole('option',{name:'Duplicated Hall'})).toHaveCount(0);
 const query=desk.getByRole('searchbox',{name:'Find a loaded blocker'});
 await query.fill('outside sound');
 await expect(desk.getByText('No loaded blockers match these filters.')).toBeVisible();
 await expect(desk.getByRole('button',{name:/Open Check sound/})).toHaveCount(0);
 await expect(page.locator('body')).not.toHaveAttribute('data-target',/.+/);
 await query.fill('wést sound audio');
 const exact=desk.getByRole('button',{name:'Open Check sound · Sunday assembly · West Hall'});
 await expect(desk.getByRole('button',{name:/Open Check sound/})).toHaveCount(1);
 await expect(exact).toBeVisible();
 await owner.selectOption({label:'Stage'});
 await expect(exact).toHaveCount(0);
 await desk.getByRole('button',{name:'Clear blocker search'}).click();
 await expect(query).toBeFocused();
 await expect(owner).toHaveValue(JSON.stringify('Stage'));
 await expect(exact).toBeVisible();
 await location.selectOption({label:'West Hall'});
 await owner.selectOption({label:'Audio'});
 await expect(desk.getByRole('button',{name:/Open Check sound/})).toHaveCount(1);
 await desk.getByRole('button',{name:'Open Check sound · Sunday assembly · West Hall'}).click();
 await expect(page.locator('body')).toHaveAttribute('data-target',JSON.stringify({tenantId:tenant,serviceId:'west',serviceVersion:4,blockerId:'west-sound',blockerVersion:2}));
 await location.selectOption({label:'Location not recorded'});
 await expect(desk.getByText('No loaded blockers match these filters.')).toBeVisible();
 await expect(desk.getByRole('button',{name:/Open Check sound/})).toHaveCount(0);
 await desk.getByRole('button',{name:'Clear blocker filters'}).click();
 await expect(location).toBeFocused();
 await expect(desk.getByRole('button',{name:/Open Check sound/})).toHaveCount(4);
 await owner.selectOption({label:'Owner not recorded'});
 await expect(desk.getByRole('button',{name:'Open Check sound · Sunday assembly · Location not recorded'})).toBeVisible();
 const due=desk.getByLabel('Blockers due');
 await due.selectOption('overdue');
 await expect(desk.getByRole('button',{name:/Open Check sound/})).toHaveCount(1);
 await expect(desk.getByText('Overdue as of review date · 2027-06-09 · Stage')).toBeVisible();
 await due.selectOption('today');
 await expect(desk.getByRole('button',{name:/Open Check sound/})).toHaveCount(3);
 await expect(desk.getByText(/Overdue as of review date/)).toHaveCount(0);
 await due.selectOption('week');
 await expect(owner).toHaveValue('');
 await expect(location.getByRole('option',{name:'West Hall'})).toHaveCount(0);
 await expect(desk.getByRole('button',{name:'Open Check sound · Sunday assembly · Future Hall'})).toBeVisible();
 const reviewDate=desk.getByLabel('Readiness review date');
 await reviewDate.fill('');
 await due.selectOption('undated');
 await expect(reviewDate).toBeDisabled();
 await expect(desk.getByText('Due date needs review',{exact:true})).toHaveCount(2);
 await expect(desk.getByText('2027-06-32',{exact:false})).toHaveCount(0);
 await expect(owner.getByRole('option',{name:/Foreign no date|Closed no date/})).toHaveCount(0);
 await owner.selectOption({label:'Invalid date'});
 await expect(desk.getByRole('button',{name:/Open Check sound/})).toHaveCount(1);
 await desk.getByRole('button',{name:'Open Check sound · Sunday assembly · West Hall'}).click();
 await expect(page.locator('body')).toHaveAttribute('data-target',JSON.stringify({tenantId:tenant,serviceId:'west',serviceVersion:4,blockerId:'bad-date',blockerVersion:2}));
 await due.selectOption('today');
 await expect(reviewDate).toBeEnabled();
 await expect(desk.getByText('Choose a calendar date to view due blockers.')).toBeVisible();
 const reset=desk.getByRole('button',{name:'Reset to today’s due blockers'});
 await reset.click();
 await expect(reviewDate).toHaveValue('2027-06-10');
 await expect(due).toHaveValue('current');
 await expect(due).toBeFocused();
 await expect(reset).toHaveCount(0);
 await expect(desk.getByRole('button',{name:/Open Check sound/})).toHaveCount(4);
 await expect(desk.getByText('Overdue as of review date · 2027-06-09 · Stage')).toBeVisible();
 await expect(page.locator('body')).toHaveAttribute('data-target',JSON.stringify({tenantId:tenant,serviceId:'west',serviceVersion:4,blockerId:'bad-date',blockerVersion:2}));
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
 expect(writes).toBe(0);
});
