import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('390px Church manager checks a giving deposit without recording people, money or a ledger',async({page})=>{
 const origin='http://127.0.0.1:41992', tenant='synthetic-giving', api='/api/modules/church-ops/industry-operations';
 const requests:string[]=[];
 let manager=true;
 const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';
  import Church from './src/components/industry/ChurchOperations';
  localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
  createRoot(document.getElementById('root')!).render(<Church tenantId={${JSON.stringify(tenant)}} canWrite/>);
 `},write:false,bundle:true,outfile:'church-giving.js',format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 await page.route('**/*',route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin===origin&&url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  requests.push(request.method()+' '+url.pathname);
  if(url.origin===origin&&url.pathname===api&&request.method()==='GET')return route.fulfill({json:{records:[],nextCursor:null,capabilities:{manager}}});
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(origin);
 await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname===api),
  page.addScriptTag({content:built.outputFiles.find(file=>file.path.endsWith('.js'))!.text})]);
 const launch=page.getByRole('button',{name:'Check a giving deposit',exact:true});
 const worksheet=page.getByRole('region',{name:'Giving deposit check'});
 const check=worksheet.getByRole('button',{name:'Compare counted deposit'});
 expect(requests).toEqual(['GET '+api]);
 await expect(launch).toBeVisible({timeout:1600});
 await launch.click();
 await expect(worksheet.getByText(/Nothing is saved or sent/)).toBeVisible();
 const general=worksheet.getByLabel('General giving total');
 const designated=worksheet.getByLabel('Designated giving total');
 const counted=worksheet.getByLabel('Independently counted deposit');
 const result=worksheet.getByRole('status');
 await general.fill('0.10');
 await counted.fill('0.30');
 await check.click();
 await expect(worksheet.getByRole('alert')).toContainText('Enter all three totals');
 for(const invalid of ['0.201','1e2','-0.05','1,000','10000000']){
  await designated.fill(invalid);
  await check.click();
  await expect(worksheet.getByRole('alert')).toContainText('Use dollars with no more than two decimal places');
  await expect(result).toHaveCount(0);
 }
 await designated.fill('0.20');
 await check.click();
 await expect(result).toContainText('Totals match: $0.30');
 await counted.fill('0.29');
 await expect(result).toHaveCount(0);
 await check.click();
 await expect(result).toContainText('Count is $0.01 below the giving total');
 await counted.fill('0.31');
 await check.click();
 await expect(result).toContainText('Count is $0.01 above the giving total');
 await designated.fill('0');
 await counted.fill('0.10');
 await check.click();
 await expect(result).toContainText('Totals match: $0.10');
 await worksheet.getByRole('button',{name:'Count cash by denomination'}).click();
 await expect(result).toHaveCount(0);
 await general.fill('30');
 await designated.fill('16');
 await worksheet.getByLabel('$20 quantity',{exact:true}).fill('2');
 await worksheet.getByLabel('25¢ quantity',{exact:true}).fill('3');
 await worksheet.getByLabel('1¢ quantity',{exact:true}).fill('4');
 await check.click();
 await expect(worksheet.getByRole('alert')).toContainText('counted check total');
 await worksheet.getByLabel('Counted checks total',{exact:true}).fill('5.21');
 await check.click();
 await expect(result).toContainText('Totals match: $46.00');
 await expect(result).toContainText('Cash $40.79 · Checks $5.21');
 await worksheet.getByLabel('1¢ quantity',{exact:true}).fill('3');
 await expect(result).toHaveCount(0);
 await check.click();
 await expect(result).toContainText('Count is $0.01 below');
 await worksheet.getByRole('button',{name:'Enter one counted deposit total instead'}).click();
 await expect(counted).toHaveValue('');
 await expect(result).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await worksheet.getByRole('button',{name:'Clear worksheet'}).click();
 await expect(general).toHaveValue('');
 await expect(result).toHaveCount(0);
 await general.fill('2');
 await expect(worksheet.locator('input')).toHaveCount(3);
 await expect(worksheet.locator('[type="file"]')).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await page.getByRole('button',{name:'Service plan',exact:true}).click();
 await launch.click();
 await expect(general).toHaveValue('');
 await expect(designated).toHaveValue('');
 await expect(counted).toHaveValue('');
 await expect(result).toHaveCount(0);
 manager=false;
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(worksheet).toHaveCount(0);
 await expect(launch).toHaveCount(0);
 expect(requests).toEqual(['GET '+api,'GET '+api]);
 expect(await page.evaluate(()=>({local:Object.keys(localStorage),session:sessionStorage.length}))).toEqual({local:['activeTenantId'],session:0});
});
