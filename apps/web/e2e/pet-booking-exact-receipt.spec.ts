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
  await form.getByLabel('Service',{exact:true}).fill('Fixture booking');
  await form.getByLabel('Visit date').fill('2027-06-06');
  await form.getByLabel('Local start time').fill('10:15');
  await form.getByLabel('Assigned staff member').fill('Fixture worker');
  await form.getByLabel('Service location').fill('Fixture site');
  const credits=form.getByLabel('Use a visit package');
  await credits.selectOption('pass');
  const save=form.getByRole('button',{name:'Save appointment',exact:true});
  const agenda=page.getByRole('region',{name:'Visit agenda',exact:true});
  await save.click();
  await expect(form.getByRole('status')).toContainText('Refresh and check the agenda');
  await expect(save).toBeDisabled();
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
