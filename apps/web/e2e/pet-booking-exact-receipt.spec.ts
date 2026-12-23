import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const origin='http://127.0.0.1:47859', tenant='fixture-pet-tenant';
test('390px Pet single visit withholds a mismatched booking receipt and keeps the draft',async({page})=>{
  const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import Pet from './src/components/industry/PetServiceOperations';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Pet tenantId={${JSON.stringify(tenant)}} canWrite/>);
  `},bundle:true,write:false,outfile:'pet-booking-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const base={tenantId:tenant,version:1,updatedAt:'2027-06-05T12:00:00Z',status:'active'};
  const records=[
    {...base,id:'house',kind:'household',title:'Fixture House',data:{handoff:''}},
    {...base,id:'pet',kind:'pet_profile',title:'Sample pet',data:{householdId:'house',species:'Dog',handling:''}},
    {...base,id:'other-house',kind:'household',title:'Other House',data:{handoff:''}},
    {...base,id:'other-pet',kind:'pet_profile',title:'Sample pet',data:{householdId:'other-house',species:'Dog',handling:''}},
  ];
  const pack={...base,id:'pass',kind:'visit_package',title:'Fixture pass',status:'issued',data:{petId:'pet',credits:3,noShowPolicy:'release'}};
  let writes=0,reads=0,match=false;
  await page.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    if(!url.pathname.endsWith('/industry-operations'))return route.fulfill({status:404});
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    if(request.method()==='GET'){reads++;return route.fulfill({json:{records:[...records,pack],capabilities:{manager:true},nextCursor:null}});}
    expect(request.method()).toBe('POST');writes++;
    const sent=request.postDataJSON();
    expect(sent.data).toMatchObject({petId:'pet',date:'2027-06-06',startTime:'10:15',duration:45,staff:'Fixture worker',location:'Fixture site',packageId:'pass'});
    return route.fulfill({status:201,json:{...base,id:'new-visit',...sent,data:{...sent.data,startTime:match?'10:15':'11:15'}}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByRole('button',{name:'Book service',exact:true}).click();
  const form=page.getByRole('form',{name:'Book service'});
  const petPicker=form.getByLabel('Pet and household',{exact:true});
  await expect(petPicker).toHaveValue('');
  await expect(form.getByRole('button',{name:'Save appointment',exact:true})).toBeDisabled();
  await form.getByLabel('Find pet or household').fill('sample fixture');
  await expect(petPicker.getByRole('option',{name:/Other House/})).toHaveCount(0);
  await petPicker.selectOption('pet');
  await form.getByLabel('Find pet or household').fill('Other House');
  await expect(petPicker).toHaveValue('pet');
  expect(writes).toBe(0);
  const categories=form.getByRole('group',{name:'Quick visit category'});
  await categories.getByRole('button',{name:'Dog walk',exact:true}).click();
  await expect(form.getByLabel('Service',{exact:true})).toHaveValue('Dog walk');
  await form.getByLabel('Service',{exact:true}).fill('Fixture booking');
  await categories.getByRole('button',{name:'Private training',exact:true}).click();
  await expect(form.getByLabel('Service',{exact:true})).toHaveValue('Fixture booking');
  await form.getByLabel('Visit service category').selectOption('');
  await form.getByLabel('Visit date').fill('2027-06-06');
  await form.getByLabel('Local start time').fill('23:30');
  const duration=form.getByRole('group',{name:'Quick visit duration'});
  await duration.getByRole('button',{name:'90 min',exact:true}).click();
  await expect(form.getByText('Planned end: 01:00 (next day). Confirm availability separately.')).toBeVisible();
  await duration.getByRole('button',{name:'45 min',exact:true}).click();
  await form.getByLabel('Local start time').fill('10:15');
  await form.getByLabel('Assigned staff member').fill('Fixture worker');
  await form.getByLabel('Service location').fill('Fixture site');
  const credits=form.getByLabel('Use a visit package');
  await credits.selectOption('pass');
  await form.getByRole('group',{name:'Calendar shortcuts',exact:true}).getByRole('button',{name:'Next week',exact:true}).click();
  await expect(credits).toHaveValue('');
  await form.getByLabel('Visit date').fill('2027-06-06');
  await credits.selectOption('pass');
  const save=form.getByRole('button',{name:'Save appointment',exact:true});
  const agenda=page.getByRole('region',{name:'Visit agenda',exact:true});
  await save.click();
  await expect(form.getByRole('status')).toContainText('Refresh and check the agenda');
  await expect(save).toBeDisabled();
  await expect(duration.getByRole('button',{name:'90 min',exact:true})).toBeDisabled();
  await expect(categories.getByRole('button',{name:'Dog walk',exact:true})).toBeDisabled();
  await expect(form.getByLabel('Service',{exact:true})).toHaveValue('Fixture booking');
  await expect(form.getByLabel('Local start time')).toHaveValue('10:15');
  await expect(agenda.getByRole('article',{name:'Fixture booking',exact:true})).toHaveCount(0);
  expect(writes).toBe(1);expect(reads).toBe(1);
  match=true;
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(save).toBeEnabled();
  await expect(credits).toHaveValue('pass');
  await expect(form.getByLabel('Service',{exact:true})).toHaveValue('Fixture booking');
  await save.click();
  await expect(form).toHaveCount(0);
  await expect(agenda.getByRole('article',{name:'Fixture booking',exact:true})).toBeVisible();
  expect(writes).toBe(2);expect(reads).toBe(2);
});

test('390px recorded care flag worklist composes with exact pet and date filters without writes',async({page})=>{
  const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import Pet from './src/components/industry/PetServiceOperations';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Pet tenantId={${JSON.stringify(tenant)}} canWrite/>);
  `},bundle:true,write:false,outfile:'pet-care-worklist-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const base={tenantId:tenant,version:1,updatedAt:'2027-06-05T12:00:00Z',status:'active'};
  const profile=(id:string,householdId:string)=>({...base,id,kind:'pet_profile',title:'Sample pet',data:{householdId,species:'Dog',handling:''}});
  const household=(id:string,title:string)=>({...base,id,kind:'household',title,data:{handoff:''}});
  const visit=(id:string,petId:string,date:string,status='completed',data:Record<string,unknown>={})=>({...base,id,kind:'service_booking',title:id,status,
    data:{petId,date,startTime:'10:00',duration:45,staff:'Fixture worker',location:'Fixture site',
      workerQualificationId:'worker',careRecordedAt:date+'T12:00:00Z',careWater:'needs_followup',careCondition:'routine',...data}});
  const records=[household('house-a','House A'),household('house-b','House B'),profile('pet-a','house-a'),profile('pet-b','house-b'),
    visit('First care flag','pet-a','2027-06-05'),visit('Other household flag','pet-b','2027-06-06'),
    visit('Next care flag','pet-a','2027-06-07'),visit('Routine visit','pet-a','2027-06-05','completed',{careWater:'routine'}),
    visit('Unrecorded visit','pet-a','2027-06-05','completed',{careRecordedAt:null}),visit('Unfinished visit','pet-a','2027-06-07','arrived')];
  let mutations=0;
  await page.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    if(request.method()!=='GET'){mutations++;return route.fulfill({status:403});}
    if(!url.pathname.endsWith('/industry-operations'))return route.fulfill({status:404});
    expect(request.headers()['x-tenant-id']).toBe(tenant);
    return route.fulfill({json:{records,capabilities:{manager:true},nextCursor:null}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  const agenda=page.getByRole('region',{name:'Visit agenda',exact:true});
  await agenda.getByLabel('Agenda date').fill('2027-06-05');
  await agenda.getByLabel('Pet filter').selectOption('pet-a');
  const flags=agenda.getByRole('button',{name:'Show recorded care flags'});
  await flags.click();
  await expect(flags).toHaveAttribute('aria-pressed','true');
  await expect(agenda.getByRole('article',{name:'First care flag',exact:true})).toBeVisible();
  await expect(agenda.getByRole('article',{name:'Routine visit',exact:true})).toHaveCount(0);
  await expect(agenda.getByRole('article',{name:'Unrecorded visit',exact:true})).toHaveCount(0);
  await expect(agenda.getByText('1 displayed visit with recorded care flags.',{exact:false})).toBeVisible();
  await agenda.getByRole('button',{name:'Next care-flag day: 2027-06-07'}).click();
  await expect(agenda.getByRole('article',{name:'Next care flag',exact:true})).toBeVisible();
  await expect(agenda.getByRole('article',{name:'Unfinished visit',exact:true})).toHaveCount(0);
  await agenda.getByRole('button',{name:'Show check-ins to finish'}).click();
  await expect(flags).toHaveAttribute('aria-pressed','false');
  await expect(agenda.getByRole('article',{name:'Unfinished visit',exact:true})).toBeVisible();
  await expect(agenda.getByRole('article',{name:'Next care flag',exact:true})).toHaveCount(0);
  expect(mutations).toBe(0);
});

test('390px Pet completion retains draft on unrelated receipt and reconciles the saved report without a duplicate completion',async({page})=>{
  const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import Pet from './src/components/industry/PetServiceOperations';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Pet tenantId={${JSON.stringify(tenant)}} canWrite/>);
  `},bundle:true,write:false,outfile:'pet-completion-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const base={tenantId:tenant,version:1,updatedAt:'2027-06-05T12:00:00Z',status:'active'};
  const house={...base,id:'house',kind:'household',title:'Fixture House',data:{handoff:''}};
  const pet={...base,id:'pet',kind:'pet_profile',title:'Sample pet',data:{householdId:'house',species:'Dog',handling:''}};
  const visit={...base,id:'visit',kind:'service_booking',version:2,status:'arrived',title:'Fixture walk',data:{
    petId:'pet',date:'2027-06-06',startTime:'10:00',duration:30,staff:'Fixture worker',location:'Fixture site',instruction:'',followUp:'',packageId:null}};
  let stored:unknown=visit,writes=0;
  await page.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    if(url.pathname.endsWith('/industry-operations')&&request.method()==='GET'){
      expect(request.headers()['x-tenant-id']).toBe(tenant);
      return route.fulfill({json:{records:[house,pet,stored],capabilities:{manager:true},nextCursor:null}});
    }
    if(url.pathname.endsWith('/industry-operations/visit')&&request.method()==='PATCH'){
      writes++;const sent=request.postDataJSON();
      expect(sent).toMatchObject({expectedVersion:2,status:'completed',data:{petId:'pet',ownerSummary:'A calm walk',careOutcome:'as_planned',followUp:'None needed'}});
      stored={...visit,version:3,status:'completed',data:sent.data};
      return route.fulfill({json:{...visit,version:3,status:'completed',data:{...sent.data,ownerSummary:'Wrong owner summary'}}});
    }
    return route.fulfill({status:404,json:{}});
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  const agenda=page.getByRole('region',{name:'Visit agenda',exact:true});
  await agenda.getByLabel('Agenda date').fill('2027-06-06');
  await agenda.getByRole('button',{name:'Record completion',exact:true}).click();
  const form=agenda.getByRole('form',{name:'Complete visit'});
  await form.getByLabel('Follow-up for staff').fill('None needed');
  await form.getByLabel('Add an owner-facing visit report').check();
  await form.getByLabel('Visit outcome').selectOption('as_planned');
  await form.getByLabel('Summary to share with owner').fill('A calm walk');
  await form.getByRole('button',{name:'Complete visit'}).click();
  await expect(agenda.getByRole('status')).toContainText('Refresh and check the agenda');
  await expect(form.getByLabel('Summary to share with owner')).toHaveValue('A calm walk');
  await expect(form.getByRole('button',{name:'Complete visit'})).toBeDisabled();
  expect(writes).toBe(1);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  const profile=page.getByRole('region',{name:'Households and pets'});
  await expect(profile.getByText('1 completed visits')).toBeVisible();
  await expect(form).toHaveCount(0);
  await profile.getByText('Owner visit reports',{exact:true}).click();
  await expect(profile.getByText('A calm walk',{exact:true})).toBeVisible();
  await expect(profile.getByText('Wrong owner summary',{exact:true})).toHaveCount(0);
  expect(writes).toBe(1);
});

test('390px Pet reschedule checks the exact visit receipt and fresh agenda before retrying',async({page})=>{
  const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import Pet from './src/components/industry/PetServiceOperations';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Pet tenantId={${JSON.stringify(tenant)}} canWrite/>);
  `},bundle:true,write:false,outfile:'pet-reschedule-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const base={tenantId:tenant,version:1,updatedAt:'2027-06-05T12:00:00Z',status:'active'};
  const house={...base,id:'house',kind:'household',title:'Fixture House',data:{handoff:''}};
  const pet={...base,id:'pet',kind:'pet_profile',title:'Sample pet',data:{householdId:'house',species:'Dog',handling:''}};
  const visit={...base,id:'visit',kind:'service_booking',version:2,status:'booked',title:'Fixture walk',data:{
    petId:'pet',date:'2027-06-06',startTime:'10:00',duration:30,staff:'Fixture worker',location:'Fixture site',instruction:'',followUp:'',packageId:null}};
  let stored=visit,writes=0;
  await page.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    if(url.pathname.endsWith('/industry-operations')&&request.method()==='GET'){
      expect(request.headers()['x-tenant-id']).toBe(tenant);
      return route.fulfill({json:{records:[house,pet,stored],capabilities:{manager:true},nextCursor:null}});
    }
    if(url.pathname.endsWith('/industry-operations/visit')&&request.method()==='PATCH'){
      writes++;const sent=request.postDataJSON();
      expect(sent).toMatchObject({expectedVersion:2,data:{petId:'pet',date:'2027-06-07',startTime:'11:00',duration:45}});
      stored={...visit,version:3,data:sent.data};
      return route.fulfill({json:{...stored,data:{...stored.data,startTime:'12:00'}}});
    }
    return route.fulfill({status:404,json:{}});
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  const agenda=page.getByRole('region',{name:'Visit agenda',exact:true});
  await agenda.getByLabel('Agenda date').fill('2027-06-06');
  await agenda.getByRole('button',{name:'Reschedule',exact:true}).click();
  const form=agenda.getByRole('form',{name:'Reschedule visit'});
  await form.getByLabel('New visit date').fill('2027-06-07');
  await form.getByLabel('New local time').fill('11:00');
  await form.getByLabel('Minutes').fill('45');
  await form.getByRole('button',{name:'Save new time'}).click();
  await expect(form.getByLabel('New local time')).toHaveValue('11:00');
  await expect(form.getByRole('button',{name:'Save new time'})).toBeDisabled();
  await expect(agenda.getByRole('button',{name:'Check in',exact:true})).toBeDisabled();
  expect(writes).toBe(1);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(agenda.getByRole('article',{name:'Fixture walk'})).toHaveCount(0);
  await agenda.getByLabel('Agenda date').fill('2027-06-07');
  const saved=agenda.getByRole('article',{name:'Fixture walk'});
  await expect(saved).toBeVisible();
  await expect(saved.getByText(/11:00/)).toBeVisible();
  await expect(saved.getByRole('button',{name:'Save new time'})).toBeDisabled();
  await saved.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(saved.getByRole('button',{name:'Check in',exact:true})).toBeEnabled();
  expect(writes).toBe(1);
});
