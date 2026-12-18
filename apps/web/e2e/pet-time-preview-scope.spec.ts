import {expect,test,type Page} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
let fixture:string;
test.beforeAll(async()=>{
 const {build}=req('esbuild') as typeof import('esbuild');
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
 import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
 import {PetVisitTimeReview} from './src/components/industry/PetVisitTimeReview';
 localStorage.setItem('activeTenantId','test-shop');
 const qual={id:'qual',tenantId:'test-shop',kind:'worker_qualification',title:'Jamie',status:'qualified',data:{workerId:'worker'}};
 const visit={id:'visit',tenantId:'test-shop',kind:'service_booking',title:'Recorded test visit',status:'completed',data:{
  date:'2027-06-09',staff:'Jamie',workerQualificationId:'qual',actualArrivedAt:'2027-06-09T13:00:00.000Z',
  actualCompletedAt:'2027-06-09T13:45:00.000Z',actualArrivalWorkerId:'worker',actualCompletionWorkerId:'worker'}};
 function Fixture(){
  const [state,change]=useState('ready');
  const store={records:[qual,visit],canManage:true,loading:state==='loading',error:state==='error'?'Load failed':'',
    refreshRequired:state==='stale',working:false,create(){throw Error('Unexpected write');},reload(){throw Error('Unexpected reload');}};
  return <><button onClick={()=>change('loading')}>Fixture loading</button><button onClick={()=>change('stale')}>Fixture stale</button>
   <button onClick={()=>change('error')}>Fixture load error</button><button onClick={()=>{localStorage.setItem('activeTenantId','different-shop');change('tenant');}}>Fixture tenant changed</button>
   <button onClick={()=>{localStorage.setItem('activeTenantId','test-shop');change('ready');}}>Fixture ready</button>
   <PetVisitTimeReview tenantId="test-shop" defaultDay="2027-06-09" store={store} canWrite={true}/></>;
 }
 createRoot(document.getElementById('root')).render(<Fixture/>);
 `},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outfile:'pet-time-preview-scope.js',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
 nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 fixture=bundle.outputFiles[0].text;
});
async function open(page:Page){
 await page.setViewportSize({width:390,height:844});
 await page.route('**/*',route=>route.request().url()==='https://pet-preview.invalid/'
  ?route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width, initial-scale=1"><main id="root"></main>'})
  :route.abort());
 await page.goto('https://pet-preview.invalid/');await page.addScriptTag({content:fixture});
 await page.getByText('Assigned visit time review',{exact:true}).click();
 await expect(page.getByText('Observed total: 0h 45m 0s')).toBeVisible();
}
test('pet time preview does not report zero observations for missing or reversed dates',async({page})=>{
 await open(page);
 const from=page.getByLabel('Review from'),through=page.getByLabel('Review through');
 const total=page.getByRole('heading',{name:/^Observed total:/});
 await through.fill('');
 await expect(page.getByText('Enter both service dates to view observed time.')).toBeVisible();
 await expect(total).toHaveCount(0);
 await through.fill('2027-06-08');
 await expect(page.getByText('Select a review through date on or after the start date.')).toBeVisible();
 await expect(total).toHaveCount(0);
 await from.fill('2027-06-08');
 await expect(page.getByText('Observed total: 0h 0m 0s')).toBeVisible();
 await through.fill('2027-06-09');
 await expect(page.getByText('Observed total: 0h 45m 0s')).toBeVisible();
});
test('pet time preview withholds prior visit evidence during reload, stale data, error or organization switch',async({page})=>{
 await open(page);
 for(const state of ['loading','stale','load error','tenant changed']){
  await page.getByRole('button',{name:'Fixture '+state}).click();
  await expect(page.getByText('Observed time is unavailable until this workspace is current.')).toBeVisible();
  await expect(page.getByRole('heading',{name:/^Observed total:/})).toHaveCount(0);
  await expect(page.getByText(/Recorded test visit/)).toHaveCount(0);
  await page.getByRole('button',{name:'Fixture ready'}).click();
  await expect(page.getByText('Observed total: 0h 45m 0s')).toBeVisible();
 }
});
test('pet managers can review longer ranges but only save an exact 14-day time snapshot',async({page})=>{
 await open(page);
 await page.getByLabel('Review worker').selectOption('worker');
 const through=page.getByLabel('Review through');
 const save=page.getByRole('button',{name:'Save time evidence snapshot'});
 await through.fill('2027-06-23');
 await expect(save).toBeDisabled();
 await expect(page.getByText('Choose 14 service dates or fewer to save a snapshot. The longer on-screen review is still available.')).toBeVisible();
 await expect(page.getByRole('heading',{name:'Observed total: 0h 45m 0s'})).toBeVisible();
 await through.fill('2027-06-22');
 await expect(save).toBeEnabled();
 await expect(page.getByText(/Choose 14 service dates or fewer/)).toHaveCount(0);
});
