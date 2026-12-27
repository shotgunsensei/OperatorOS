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
    let voice=true,price=1,parent=true,accounts=[];const render=(includedLocalNumbers)=>{price=includedLocalNumbers;app.render(<Setup actorId="fixture-actor" product={{profiles:[],flows:[],calls:[]}}
      commercial={{numbers:[],provider:{runtimeCredentialAvailable:parent},providerAccounts:accounts,readiness:{realtimeConfigured:voice},pricing:{managedNumbers:{includedLocalNumbers,additionalLocalMonthlyCents:500,tollFreeMonthlyCents:800}}}}
      canAdmin={true} refresh={async()=>{}} hrefFor={(x)=>x}/>);};
    window.addEventListener('voice-fixture',event=>{voice=event.detail;render(price);});
    window.addEventListener('parent-fixture',event=>{parent=event.detail;render(price);});
    window.addEventListener('accounts-fixture',event=>{accounts=event.detail;render(price);});
    window.addEventListener('pricing-fixture',event=>render(event.detail));
    render(1);
  `},bundle:true,write:false,outfile:'guide-number.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  const requests:unknown[]=[],savedDrafts:unknown[]=[];
  let phase='valid', setupReads=0;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===root+'/setup'&&req.method()==='GET'){
      setupReads++;
      if(setupReads===1)return route.fulfill({status:503,json:{error:'Internal database setup error'}});
      if(setupReads===2)return route.fulfill({json:{}});
      return route.fulfill({json:{order:null}});
    }
    if(url.pathname===root+'/setup/receptionist'&&req.method()==='POST'){
      savedDrafts.push(req.postDataJSON());return route.fulfill({json:{profileId:'profile',flowId:'flow'}});
    }
    if(url.pathname===root+'/numbers/search'&&req.method()==='POST'){
      requests.push(req.postDataJSON());
      if(phase==='unconfigured')return route.fulfill({status:409,json:{code:'CALLCOMMAND_TENANT_TELEPHONY_CONNECTION_REQUIRED',error:'Internal provider config'}});
      if(phase==='offline')return route.fulfill({status:503,json:{code:'CALLCOMMAND_NUMBER_SEARCH_FAILED',error:'Internal provider error'}});
      if(phase==='provider-auth')return route.fulfill({status:409,json:{code:'PROVIDER_SEARCH_AUTH_REQUIRED',error:'Raw provider credential error'}});
      if(phase==='rate-limit')return route.fulfill({status:503,json:{code:'PROVIDER_SEARCH_RATE_LIMITED',error:'Raw provider throttle detail'}});
      if(phase==='filters')return route.fulfill({status:400,json:{code:'PROVIDER_SEARCH_FILTER_REJECTED',error:'Raw provider filter detail'}});
      if(phase==='no-results')return route.fulfill({json:{numbers:[]}});
      const candidate={phoneE164:phase==='wrong-country'?'+19105550100':'+19105550101',isoCountry:'US',numberType:'local',capabilities:{voice:true}};
      if(phase==='wrong-country')return route.fulfill({json:{numbers:[{...candidate,isoCountry:'CA'}]}});
      return route.fulfill({json:{numbers:[candidate]}});
    }
    throw Error('Unexpected '+req.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  const wizard=page.getByTestId('callcommand-guided-setup');
  await expect(wizard.getByRole('alert')).toContainText('could not verify your saved setup');
  await expect(wizard.getByLabel('Business name',{exact:true})).toHaveCount(0);
  await expect(wizard.getByText('Internal database setup error',{exact:false})).toHaveCount(0);
  await wizard.getByRole('button',{name:'Retry loading setup'}).click();
  await expect(wizard.getByRole('alert')).toContainText('could not verify your saved setup');
  await expect(wizard.getByLabel('Business name',{exact:true})).toHaveCount(0);
  expect(savedDrafts).toEqual([]);expect(requests).toEqual([]);
  await wizard.getByRole('button',{name:'Retry loading setup'}).click();
  await wizard.getByLabel('Business name',{exact:true}).fill('Synthetic service business');
  expect(setupReads).toBe(3);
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
  phase='provider-auth';await search.click();
  await expect(wizard.getByRole('alert')).toContainText('OperatorOS support needs to check the Twilio connection');
  phase='rate-limit';await search.click();
  await expect(wizard.getByRole('alert')).toContainText('too many requests right now');
  phase='filters';await search.click();
  await expect(wizard.getByRole('alert')).toContainText('Try fewer filters');
  await expect(wizard.getByText('Raw provider',{exact:false})).toHaveCount(0);
  await expect(wizard.getByRole('button',{name:'Choose this number'})).toHaveCount(0);
  phase='no-results';await search.click();
  await expect(wizard.getByRole('status')).toContainText('No local numbers matched area code 919');
  phase='offline';
  await wizard.getByRole('button',{name:'Search all US local numbers'}).click();
  await expect(area).toHaveValue('');
  await expect(wizard.getByRole('alert')).toContainText('Number search is temporarily unavailable');
  await expect(wizard.getByText('Internal provider error',{exact:false})).toHaveCount(0);
  expect(requests).toHaveLength(7);
  phase='wrong-country';await search.click();
  await expect(wizard.getByRole('alert')).toContainText('could not verify that the returned numbers match');
  await expect(wizard.getByRole('button',{name:'Choose this number'})).toHaveCount(0);
  phase='valid';await search.click();
  await expect(wizard.getByRole('button',{name:'Choose this number'})).toBeVisible();
  expect(requests).toEqual([
    {areaCode:'910',numberType:'local',country:'US',limit:8},
    {areaCode:'919',numberType:'local',country:'US',limit:8},
    {areaCode:'919',numberType:'local',country:'US',limit:8},
    {areaCode:'919',numberType:'local',country:'US',limit:8},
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
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('parent-fixture',{detail:false})));
  await expect(approval).not.toBeChecked();await expect(approval).toBeDisabled();await expect(checkout).toBeDisabled();
  await expect(wizard.getByText('Twilio parent connection needs support attention',{exact:false})).toBeVisible();
  // The parent isn't needed if an existing tenant provider account is selected by the server.
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('accounts-fixture',{detail:[{provider:'twilio',status:'active',credentialReady:true}]})));
  await expect(approval).toBeEnabled();await expect(approval).not.toBeChecked();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('parent-fixture',{detail:true})));
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('accounts-fixture',{detail:[]})));
  await approval.check();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('voice-fixture',{detail:false})));
  await expect(approval).not.toBeChecked();await expect(approval).toBeDisabled();await expect(checkout).toBeDisabled();
  await expect(wizard.getByText('The voice service is not configured.',{exact:false})).toBeVisible();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('voice-fixture',{detail:true})));
  await expect(approval).toBeEnabled();await expect(approval).not.toBeChecked();await expect(checkout).toBeDisabled();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('pricing-fixture',{detail:null})));
  await expect(wizard.getByText('Current number pricing is unavailable',{exact:false})).toBeVisible();
  await expect(approval).toHaveCount(0);
  await expect(checkout).toHaveCount(0);
  await page.evaluate(()=>localStorage.setItem('activeTenantId','another-organization'));
  await search.click();
  await expect(wizard.getByRole('alert')).toContainText('Organization changed. Reopen CallCommand setup.');
  expect(requests).toHaveLength(9);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px guided setup retries only the selected order and gates activation on exact verified connection',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42088',tenant='callcommand-exact-fixture';
  const root='/api/modules/callcommand-ai/product/commercial';
  const id='44444444-4444-4444-8444-444444444444',channelId='33333333-3333-4333-8333-333333333333';
  const phone='+19105550101',profileId='profile',flowId='flow';
  const product={profiles:[{id:profileId,productMode:'general',status:'active',businessName:'Synthetic Desk',businessDescription:'Take callback messages.'}],
    flows:[{id:flowId,productMode:'general',status:'active'}],calls:[]};
  const prices={managedNumbers:{includedLocalNumbers:1,additionalLocalMonthlyCents:500,tollFreeMonthlyCents:800}};
  const requests:any[]=[],activations:unknown[]=[];let continues=0,lookupReads=0,order:any=null;
  await page.clock.install();
  let connection:'missing-workflow'|'wrong-phone'|'ready'='missing-workflow',realtimeEnabled=false,parentReady=true;
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';import Setup from './src/components/module-shells/CallCommandSetup';
    import {moduleShellApi} from './src/lib/auth';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    const app=createRoot(document.getElementById('root')!);
    let workspace={numbers:[],pricing:${JSON.stringify(prices)},readiness:{realtimeConfigured:true}};
    const refresh=async()=>{workspace=await moduleShellApi.callcommand.commercialWorkspace();render();};
    const render=()=>app.render(<Setup actorId="fixture-actor" product={${JSON.stringify(product)}} commercial={workspace} canAdmin={true} refresh={refresh} hrefFor={x=>x}/>);
    render();
  `},bundle:true,write:false,outfile:'guide-exact.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===root+'/setup'&&req.method()==='GET')return route.fulfill({json:{order:order&&requests.length===1&&lookupReads===0?{...order,id:'55555555-5555-4555-8555-555555555555'}:order}});
    if(url.pathname===root+'/setup/orders/by-key'&&req.method()==='GET'){lookupReads++;expect(url.searchParams.get('key')).toBe(requests[0].idempotencyKey);return route.fulfill({json:{order:lookupReads===1?null:lookupReads===2?{...order,monthlyAmountCents:999}:order}});}
    if(url.pathname===root+'/setup/receptionist'&&req.method()==='POST')return route.fulfill({json:{profileId,flowId}});
    if(url.pathname===root+'/numbers/search'&&req.method()==='POST')return route.fulfill({json:{numbers:[{phoneE164:phone,isoCountry:'US',numberType:'local',capabilities:{voice:true}}]}});
    if(url.pathname===root+'/setup/orders'&&req.method()==='POST'){
      const choice=req.postDataJSON();requests.push(choice);
      order={id,tenantId:tenant,phone,profileId,flowId,monthlyAmountCents:0,idempotencyKey:choice.idempotencyKey,status:'selected',channelId:null,expiresAt:'2026-12-26T05:00:00.000Z',selectionExpired:false,providerOrderExists:false};
      return route.fulfill({json:{orderId:id}});
    }
    if(url.pathname===root+'/setup/orders/'+id+'/continue'&&req.method()==='POST'){
      continues++;order={...order,status:'ready',channelId};return route.fulfill({json:{state:'ready',channelId}});
    }
    if(url.pathname===root+'/workspace'&&req.method()==='GET'){
      const actualPhone=connection==='wrong-phone'?'+19105550102':phone;
      return route.fulfill({json:{pricing:prices,provider:{runtimeCredentialAvailable:parentReady,runtimeCredentialSource:parentReady?'connector':null},providerAccounts:[],readiness:{realtimeConfigured:true},runtime:{realtimeEnabled},numbers:order?.channelId?[{
        id:channelId,dialNumber:actualPhone,profileId,activeFlowId:flowId,status:'active',lifecycleState:'ACTIVE',
        providerReady:true,profileReady:true,workflowReady:connection!=='missing-workflow',providerNumberStatus:'active',providerVerifiedAt:'2026-12-22T12:00:00Z',
        healthStatus:'healthy',healthCheckedAt:'2026-12-22T12:00:00Z',routingMode:'general',billingStatus:'included',acquisitionMode:'platform_provisioned',numberType:'local'
      }]:[]}});
    }
    if(url.pathname===root+'/runtime-settings'&&req.method()==='PATCH'){
      activations.push(req.postDataJSON());if(activations.length===1)return route.fulfill({json:{activationChannelId:'wrong',runtime:{realtimeEnabled:true}}});
      realtimeEnabled=true;return route.fulfill({json:{activationChannelId:channelId,runtime:{realtimeEnabled:true}}});
    }
    throw Error('Unexpected fixture request '+req.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  const wizard=page.getByTestId('callcommand-guided-setup');
  await wizard.getByRole('button',{name:'Save and choose a number'}).click();
  await wizard.getByRole('button',{name:'Find numbers'}).click();
  await wizard.getByRole('button',{name:'Choose this number'}).click();
  await wizard.getByRole('checkbox').check();
  await wizard.getByRole('button',{name:'Connect my included number'}).click();
  await expect(wizard.getByRole('alert')).toContainText('did not match your exact number');
  expect(continues).toBe(0);
  // A refresh after the dispatch preserves the signed actor's reviewed request.
  const storageKey='callcommand:setup-selection:'+JSON.stringify(['fixture-actor',tenant]);
  const durable=await page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)!),storageKey);
  expect(durable).toMatchObject({actor:'fixture-actor',tenant,phone,idempotencyKey:requests[0].idempotencyKey,monthlyAmountCents:0});
  await page.reload();await page.addScriptTag({content:code.outputFiles[0].text});
  parentReady=false;
  await expect(wizard.getByText('Review the original number selection.',{exact:false})).toBeVisible();
  expect(requests).toHaveLength(1);expect(continues).toBe(0);
  await expect(wizard.getByLabel('Preferred area code')).toBeDisabled();
  await wizard.getByRole('button',{name:'Check original selection'}).click();
  await expect(wizard.getByText('The original selection is not visible yet.',{exact:false})).toBeVisible();
  await wizard.getByRole('button',{name:'Check original selection'}).click();
  await expect(wizard.getByRole('alert')).toContainText('did not match your reviewed number');
  await wizard.getByRole('button',{name:'Check original selection'}).click();
  await expect(wizard.getByRole('heading',{name:'3. Start answering calls'})).toBeVisible();
  await page.clock.runFor(5000);
  expect(requests).toHaveLength(1);expect(lookupReads).toBe(3);expect(continues).toBe(0);
  expect(await page.evaluate(key=>sessionStorage.getItem(key),storageKey)).toBeNull();
  await wizard.getByRole('button',{name:'Check progress'}).click();
  expect(continues).toBe(0);
  await expect(wizard.getByTestId('callcommand-setup-next-action')).toHaveAttribute('data-state','parent');
  await expect(wizard.getByRole('button',{name:'Continue saved setup'})).toBeDisabled();
  parentReady=true;
  await wizard.getByRole('button',{name:'Check progress'}).click();
  await expect(wizard.getByRole('button',{name:'Continue saved setup'})).toBeEnabled();
  await expect(wizard.getByTestId('callcommand-setup-deadline').locator('time')).toHaveAttribute('datetime','2026-12-26T05:00:00.000Z');
  await expect(wizard.getByTestId('callcommand-setup-credential-source')).toContainText('Replit connector');
  await expect(wizard.getByTestId('callcommand-setup-provider-order')).toContainText('No carrier-order record');
  // The authoritative saved read, not the browser clock, reports expiry.
  order={...order,selectionExpired:true};
  await wizard.getByRole('button',{name:'Check progress'}).click();
  await expect(wizard.getByTestId('callcommand-setup-next-action')).toHaveAttribute('data-state','expired');
  await expect(wizard.getByRole('button',{name:'Continue saved setup'})).toBeDisabled();
  expect(continues).toBe(0);
  // A recorded provider order must remain available for exact recovery, not be
  // treated as an unpurchased expired selection or a confirmed active number.
  order={...order,providerOrderExists:true};
  await wizard.getByRole('button',{name:'Check progress'}).click();
  await expect(wizard.getByTestId('callcommand-setup-provider-order')).toContainText('Carrier-order record exists');
  await expect(wizard.getByRole('button',{name:'Continue saved setup'})).toBeEnabled();
  expect(continues).toBe(0);
  await wizard.getByRole('button',{name:'Continue saved setup'}).click();
  await expect.poll(()=>continues).toBe(1);
  const action=wizard.getByTestId('callcommand-setup-next-action');
  await expect(action).toHaveAttribute('data-state','repair');
  const checks=wizard.locator('details').filter({hasText:'Connection checks'});
  await expect(checks).toHaveJSProperty('open',false);
  await checks.locator('summary').press('Enter');
  await expect(wizard.getByText('Exact answering workflow — Not verified')).toBeVisible();
  await expect(wizard.getByRole('button',{name:'Turn on my receptionist'})).toHaveCount(0);
  connection='wrong-phone';
  await wizard.getByRole('button',{name:'Check progress'}).click();
  await expect(action).toHaveAttribute('data-state','review');
  await expect(wizard.getByText('Matching phone number — Not verified')).toBeVisible();
  await expect(wizard.getByRole('button',{name:'Check and repair connection'})).toHaveCount(0);
  connection='ready';
  await wizard.getByRole('button',{name:'Check progress'}).click();
  const activate=wizard.getByRole('button',{name:'Turn on my receptionist'});
  await expect(activate).toBeVisible();
  await activate.click();
  await expect(wizard.getByRole('alert')).toContainText('Answering activation was not confirmed');
  await expect(wizard.getByRole('link',{name:'Call your receptionist'})).toHaveCount(0);
  await activate.click();
  await expect(wizard.getByRole('link',{name:'Call your receptionist'})).toHaveAttribute('href','tel:'+phone);
  expect(activations).toEqual([1,2].map(()=>({realtimeEnabled:true,activationChannelId:channelId,activationOnly:true,activationSetupOrderId:id})));
});

test('390px uncertain purchase recovers the original line, repairs routing and requires explicit activation',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42089',tenant='callcommand-recovery-fixture';
  const root='/api/modules/callcommand-ai/product/commercial';
  const id='44444444-4444-4444-8444-444444444444',numberOrderId='55555555-5555-4555-8555-555555555555',channelId='33333333-3333-4333-8333-333333333333';
  const phone='+19105550604',profileId='profile',flowId='flow';
  const product={profiles:[{id:profileId,productMode:'general',status:'active',businessName:'Synthetic desk',businessDescription:'Take callback messages.'}],
    flows:[{id:flowId,productMode:'general',status:'active'}],calls:[]};
  const prices={managedNumbers:{includedLocalNumbers:1,additionalLocalMonthlyCents:500,tollFreeMonthlyCents:800}};
  let order:any={id,tenantId:tenant,phone,profileId,flowId,monthlyAmountCents:500,idempotencyKey:'setup-recovery-fixture',
    status:'selected',channelId:null,lastErrorCode:'CALLCOMMAND_NUMBER_RECONCILIATION_REQUIRED'};
  let reviews=0,recoveries=0,repairs=0,activations=0,continues=0,cancels=0,active=false,healthy=false;
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';import Setup from './src/components/module-shells/CallCommandSetup';
    import {moduleShellApi} from './src/lib/auth';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    const app=createRoot(document.getElementById('root')!);
    let workspace={numbers:[],pricing:${JSON.stringify(prices)},readiness:{realtimeConfigured:true},runtime:{realtimeEnabled:true}};
    const refresh=async()=>{workspace=await moduleShellApi.callcommand.commercialWorkspace();render();};
    const render=()=>app.render(<Setup actorId="fixture-actor" product={${JSON.stringify(product)}} commercial={workspace} canAdmin={true} refresh={refresh} hrefFor={x=>x}/>);
    render();
  `},bundle:true,write:false,outfile:'guide-recovery.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===root+'/setup'&&req.method()==='GET')return route.fulfill({json:{order}});
    if(url.pathname===root+'/setup/orders/'+id+'/continue'&&req.method()==='POST'){continues++;throw Error('Uncertain order must not auto-continue');}
    if(url.pathname===root+'/setup/orders/'+id+'/cancel'&&req.method()==='POST'){cancels++;throw Error('Uncertain order cannot be canceled');}
    if(url.pathname===root+'/setup/orders/'+id+'/provider-review'&&req.method()==='GET'){
      reviews++;
      return route.fulfill({json:{tenantId:tenant,setupOrderId:id,phone:reviews===1?'+19105550601':phone,
        numberOrderId,ownership:'confirmed',changed:false,readyForLiveCalls:false}});
    }
    if(url.pathname===root+'/setup/orders/'+id+'/recover-existing'&&req.method()==='POST'){
      recoveries++;expect(req.postDataJSON()).toEqual({numberOrderId,phone,confirmExistingOwnership:true});
      order={...order,status:'attention',channelId,lastErrorCode:'NUMBER_RECOVERED_REPAIR_REQUIRED'};
      // Actual local write succeeded, but the browser must not trust a wrong response.
      return route.fulfill({json:{tenantId:tenant,setupOrderId:id,phone,numberOrderId,channelId:'wrong',state:'attention',duplicate:false,readyForLiveCalls:false}});
    }
    if(url.pathname===root+'/numbers/'+channelId+'/repair'&&req.method()==='POST'){
      repairs++;healthy=true;order={...order,status:'ready',lastErrorCode:null};
      return route.fulfill({json:{tenantId:tenant,channelId,phone,repaired:true,readyForActivation:true,readyForLiveCalls:false,lifecycleState:'ACTIVE'}});
    }
    if(url.pathname===root+'/workspace'&&req.method()==='GET'){
      return route.fulfill({json:{pricing:prices,readiness:{realtimeConfigured:true},runtime:{realtimeEnabled:true},numbers:order?.channelId?[{
        id:channelId,dialNumber:phone,profileId,activeFlowId:flowId,status:active?'active':'paused',lifecycleState:healthy?'ACTIVE':'RECONCILIATION_REQUIRED',
        providerReady:true,profileReady:true,workflowReady:true,providerNumberStatus:'active',providerVerifiedAt:'2026-12-22T12:00:00Z',
        healthStatus:healthy?'healthy':'unknown',healthCheckedAt:healthy?'2026-12-22T12:05:00Z':null,routingMode:'general',billingStatus:'active',
        acquisitionMode:'platform_provisioned',numberType:'local'
      }]:[]}});
    }
    if(url.pathname===root+'/runtime-settings'&&req.method()==='PATCH'){
      activations++;expect(req.postDataJSON()).toEqual({realtimeEnabled:true,activationChannelId:channelId,activationOnly:true,activationSetupOrderId:id});
      active=true;return route.fulfill({json:{activationChannelId:channelId,runtime:{realtimeEnabled:true}}});
    }
    throw Error('Unexpected fixture request '+req.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.clock.install();await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  const wizard=page.getByTestId('callcommand-guided-setup');
  await expect(wizard.getByText('Number ownership needs review')).toBeVisible();
  await page.clock.runFor(5000);expect(continues).toBe(0);
  await expect(wizard.getByRole('button',{name:'Choose another number'})).toHaveCount(0);
  await wizard.getByRole('button',{name:'Check progress'}).click();expect(continues).toBe(0);
  const review=wizard.getByRole('button',{name:'Check provider ownership'});
  await review.click();await expect(wizard.getByRole('alert')).toContainText('exact provider review could not be verified');
  await expect(wizard.getByRole('button',{name:'Recover existing number (no new purchase)'})).toHaveCount(0);
  await review.click();
  await wizard.getByRole('button',{name:'Recover existing number (no new purchase)'}).click();
  await expect(wizard.getByRole('alert')).toContainText('exact recovered line could not be verified');
  await wizard.getByRole('button',{name:'Check progress'}).click();
  await expect(wizard.getByText('Number ownership needs review')).toHaveCount(0);
  const repair=wizard.getByRole('button',{name:'Check and repair connection'});
  await expect(repair).toBeVisible();await repair.click();
  await expect(wizard.getByText('Phone routing is verified.',{exact:false})).toBeVisible();
  await expect(wizard.getByRole('link',{name:'Call your receptionist'})).toHaveCount(0);
  const activate=wizard.getByRole('button',{name:'Turn on my receptionist'});
  await expect(activate).toBeVisible();await activate.click();
  await expect(wizard.getByRole('link',{name:'Call your receptionist'})).toHaveAttribute('href','tel:'+phone);
  expect({reviews,recoveries,repairs,activations,continues,cancels}).toEqual({reviews:2,recoveries:1,repairs:1,activations:1,continues:0,cancels:0});
});

test('390px saved number preflight confirms exact selection read-only and retires failed evidence',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42089',tenant='callcommand-preflight-fixture';
  const root='/api/modules/callcommand-ai/product/commercial';
  const id='11111111-2222-4333-8444-555555555555',phone='+19105550661',profileId='profile',flowId='flow';
  const order={id,tenantId:tenant,phone,profileId,flowId,numberType:'local',status:'selected',channelId:null,monthlyAmountCents:0,idempotencyKey:'setup:preflight-fixture-1',providerOrderExists:false,selectionExpired:false,expiresAt:'2030-01-01T12:00:00Z'};
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Setup from './src/components/module-shells/CallCommandSetup';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    const app=createRoot(document.getElementById('root')!);
    const render=(canAdmin)=>app.render(<Setup actorId="fixture-actor" product={{profiles:[{id:'profile',productMode:'general',status:'active'}],flows:[{id:'flow',productMode:'general',status:'active'}],calls:[]}}
      commercial={{numbers:[],provider:{runtimeCredentialAvailable:true},providerAccounts:[],readiness:{realtimeConfigured:true},pricing:{managedNumbers:{includedLocalNumbers:1,additionalLocalMonthlyCents:500,tollFreeMonthlyCents:800}}}}
      canAdmin={canAdmin} refresh={async()=>{}} hrefFor={x=>x}/>);
    render(true);window.addEventListener('read-only',()=>render(false));
  `},bundle:true,write:false,outdir:'test-results/callcommand-preflight',loader:{'.module.css':'local-css','.css':'css'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
  let checks=0, writes=0;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(req.method()!=='GET'){writes++;throw Error('Unexpected setup mutation');}
    if(url.pathname===root+'/setup')return route.fulfill({json:{order}});
    if(url.pathname===root+'/setup/orders/'+id+'/preflight'){
      checks++;if(checks===3)return route.fulfill({status:503,json:{error:'Inventory temporarily unavailable'}});
      return route.fulfill({json:{tenantId:tenant,setupOrderId:id,phone:checks===2?'+19105550662':phone,profileId,flowId,savedMonthlyAmountCents:0,currentMonthlyAmountCents:0,
        selection:'current',price:'matches',assignment:'current',voice:'configured',callback:'canonical',inventory:'listed',checkedAt:'2026-12-27T00:00:00Z',changed:false,availabilityNotReserved:true,readyForLiveCalls:false}});
    }
    throw Error('Unexpected fixture request '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.clock.install();await page.goto(origin);
  for(const file of code.outputFiles){if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});else if(file.path.endsWith('.js'))await page.addScriptTag({content:file.text});}
  const wizard=page.getByTestId('callcommand-guided-setup'),check=wizard.getByRole('button',{name:'Check selected number (read-only)'});
  await expect(check).toBeVisible();expect((await check.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.clock.runFor(5000);expect(writes).toBe(0);expect(checks).toBe(0);
  await check.click();const result=wizard.getByTestId('callcommand-saved-number-preflight-result');
  await expect(result).toContainText('Still matches $0.00/month');await expect(result).toContainText('Listed as voice capable at check time; not reserved');await expect(result).toContainText('platform parent connection separately');
  await expect(wizard.getByRole('button',{name:'Turn on my receptionist'})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await check.click();await expect(wizard.getByRole('alert')).toContainText('selected number check could not be verified');await expect(result).toHaveCount(0);
  await check.click();await expect(wizard.getByRole('alert')).toContainText('Inventory temporarily unavailable');await expect(result).toHaveCount(0);
  await check.click();await expect(result).toContainText('Exact number listing');await wizard.getByRole('button',{name:'Check progress'}).click();await expect(result).toHaveCount(0);
  await page.evaluate(()=>window.dispatchEvent(new Event('read-only')));await expect(check).toHaveCount(0);
  expect(checks).toBe(4);expect(writes).toBe(0);
});
