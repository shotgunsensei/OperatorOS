import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px guided number search separates provider errors, no matches, and a verified number list',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42087',tenant='callcommand-number-fixture';
  const root='/api/modules/callcommand-ai/product/commercial';
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Setup from './src/components/module-shells/CallCommandSetup';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    const app=createRoot(document.getElementById('root')!);
    const render=(includedLocalNumbers)=>app.render(<Setup product={{profiles:[],flows:[],calls:[]}}
      commercial={{numbers:[],pricing:{managedNumbers:{includedLocalNumbers,additionalLocalMonthlyCents:500,tollFreeMonthlyCents:800}}}}
      canAdmin={true} refresh={async()=>{}} hrefFor={(x)=>x}/>);
    window.addEventListener('pricing-fixture',event=>render(event.detail));
    render(1);
  `},bundle:true,write:false,outfile:'guide-number.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  const requests:unknown[]=[],savedDrafts:unknown[]=[];
  let phase='valid';
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===root+'/setup'&&req.method()==='GET')return route.fulfill({json:{order:null}});
    if(url.pathname===root+'/setup/receptionist'&&req.method()==='POST'){
      savedDrafts.push(req.postDataJSON());return route.fulfill({json:{profileId:'profile',flowId:'flow'}});
    }
    if(url.pathname===root+'/numbers/search'&&req.method()==='POST'){
      requests.push(req.postDataJSON());
      if(phase==='unconfigured')return route.fulfill({status:409,json:{code:'CALLCOMMAND_TENANT_TELEPHONY_CONNECTION_REQUIRED',error:'Internal provider config'}});
      if(phase==='offline')return route.fulfill({status:503,json:{code:'CALLCOMMAND_NUMBER_SEARCH_FAILED',error:'Internal provider error'}});
      if(phase==='no-results')return route.fulfill({json:{numbers:[]}});
      const candidate={phoneE164:phase==='wrong-country'?'+19105550100':'+19105550101',isoCountry:'US',numberType:'local',capabilities:{voice:true}};
      if(phase==='wrong-country')return route.fulfill({json:{numbers:[{...candidate,isoCountry:'CA'}]}});
      return route.fulfill({json:{numbers:[candidate]}});
    }
    throw Error('Unexpected '+req.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  const wizard=page.getByTestId('callcommand-guided-setup');
  await wizard.getByLabel('Business name',{exact:true}).fill('Synthetic service business');
  await wizard.getByLabel('What should callers know?',{exact:true}).fill('Take a callback message.');
  const preview=wizard.getByRole('region',{name:'Rehearse your first call'});
  const greeting=wizard.getByRole('textbox',{name:/^Greeting/});
  await preview.getByRole('button',{name:'Play sample scenario'}).click();
  await expect(preview.getByText("Thank you for calling Synthetic service business. I'm your AI receptionist. How can I help?",{exact:false})).toBeVisible();
  await greeting.fill('Thanks for calling our service desk. How can I help today?');
  await expect(preview.getByText('Thanks for calling our service desk. How can I help today?',{exact:false})).toBeVisible();
  await expect(preview.getByText('Opening greeting from your draft',{exact:false})).toBeVisible();
  await preview.getByRole('button',{name:'After-hours answering'}).click();
  await preview.getByRole('button',{name:'Play sample scenario'}).click();
  await expect(preview.getByText('Thanks for calling our service desk.',{exact:false})).toBeVisible();
  await expect(preview.getByText('The office is closed.',{exact:false})).toBeVisible();
  expect(requests).toEqual([]);expect(savedDrafts).toEqual([]);
  await wizard.getByRole('button',{name:'Save and choose a number'}).click();
  expect(savedDrafts).toEqual([{businessName:'Synthetic service business',businessDescription:'Take a callback message.',
    greeting:'Thanks for calling our service desk. How can I help today?'}]);
  const search=wizard.getByRole('button',{name:'Find numbers',exact:true});
  const area=wizard.getByLabel('Preferred area code');
  await area.fill('19');await search.click();
  await expect(wizard.getByRole('alert')).toContainText('Enter a valid three-digit US area code');
  await expect(area).toBeFocused();
  expect(requests).toEqual([]);
  await area.fill('910');await search.click();
  await wizard.getByRole('button',{name:'Choose this number'}).click();
  await wizard.getByRole('checkbox').check();
  await expect(wizard.getByRole('button',{name:'Connect my included number'})).toBeEnabled();
  await area.fill('919');
  await expect(wizard.getByText('+19105550101',{exact:true})).toHaveCount(0);
  await expect(wizard.getByRole('button',{name:'Connect my included number'})).toHaveCount(0);
  await expect(wizard.getByRole('checkbox')).toHaveCount(0);
  phase='unconfigured';await search.click();
  await expect(wizard.getByRole('alert')).toContainText('OperatorOS support needs to check the Twilio connection');
  await expect(wizard.getByText('Internal provider config',{exact:false})).toHaveCount(0);
  phase='no-results';await search.click();
  await expect(wizard.getByRole('status')).toContainText('No local numbers matched area code 919');
  phase='offline';
  await wizard.getByRole('button',{name:'Search all US local numbers'}).click();
  await expect(area).toHaveValue('');
  await expect(wizard.getByRole('alert')).toContainText('Number search is temporarily unavailable');
  await expect(wizard.getByText('Internal provider error',{exact:false})).toHaveCount(0);
  expect(requests).toHaveLength(4);
  phase='wrong-country';await search.click();
  await expect(wizard.getByRole('alert')).toContainText('could not verify that the returned numbers match');
  await expect(wizard.getByRole('button',{name:'Choose this number'})).toHaveCount(0);
  phase='valid';await search.click();
  await expect(wizard.getByRole('button',{name:'Choose this number'})).toBeVisible();
  expect(requests).toEqual([
    {areaCode:'910',numberType:'local',country:'US',limit:8},
    {areaCode:'919',numberType:'local',country:'US',limit:8},
    {areaCode:'919',numberType:'local',country:'US',limit:8},
    {areaCode:'',numberType:'local',country:'US',limit:8},
    {areaCode:'',numberType:'local',country:'US',limit:8},
    {areaCode:'',numberType:'local',country:'US',limit:8},
  ]);
  // Refresh the catalog after consent without performing any purchase.
  await wizard.getByRole('button',{name:'Choose this number'}).click();
  const approval=wizard.getByRole('checkbox');
  await approval.check();
  await expect(wizard.getByRole('button',{name:'Connect my included number'})).toBeEnabled();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('pricing-fixture',{detail:0})));
  const checkout=wizard.getByRole('button',{name:'Continue to secure billing'});
  await expect(approval).not.toBeChecked();
  await expect(checkout).toBeDisabled();
  await expect(wizard.getByText('I approve $5.00 per month',{exact:false})).toBeVisible();
  await approval.check();
  await expect(checkout).toBeEnabled();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('pricing-fixture',{detail:null})));
  await expect(wizard.getByText('Current number pricing is unavailable',{exact:false})).toBeVisible();
  await expect(approval).toHaveCount(0);
  await expect(checkout).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
