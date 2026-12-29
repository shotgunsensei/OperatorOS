import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {fieldNodeGatewayConfig} from '../../api/src/lib/fieldnode-management-gateway.js';
import {registerFieldNodeManagementGatewayRoutes} from '../../api/src/routes/fieldnode-management-gateway-routes.js';
const requireApi=createRequire(new URL('../../api/package.json',import.meta.url));
const Fastify=requireApi('fastify') as typeof import('fastify').default;

test('FieldNode canonical management recovery is readable on phone, offers a safe read retry and preserves the unavailable status',async({page})=>{
  const app=Fastify({logger:false});let transportCalls=0,reads=0;
  await registerFieldNodeManagementGatewayRoutes(app,{config:null,trustProxy:false,now:Date.now,transport:async()=>{transportCalls++;throw new Error('Unexpected provider transport');}});
  await app.ready();
  const origin='https://fieldnode.operatoros.net';
  try{
    // All network requests are intercepted. The actual gateway supplies the
    // response for this synthetic already-signed browser; no deployed host is contacted.
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==origin||url.pathname!=='/manage'||req.method()!=='GET')return route.abort();
      reads++;
      const response=await app.inject({method:'GET',url:'/v1/modules/fieldnode/manage',headers:{host:url.hostname,accept:req.headers().accept??'text/html',cookie:'operatoros_session=synthetic-current-session'}});
      const headers=Object.fromEntries(Object.entries(response.headers).filter((entry):entry is [string,string]=>typeof entry[1]==='string'&&['content-type','content-security-policy','cache-control','referrer-policy','x-frame-options','x-content-type-options','vary'].includes(entry[0])));
      return route.fulfill({status:response.statusCode,headers,body:response.body});
    });
    await page.setViewportSize({width:390,height:844});
    const response=await page.goto(origin+'/manage');expect(response?.status()).toBe(503);
    const recovery=page.getByTestId('fieldnode-management-recovery');
    await expect(recovery).toHaveAttribute('data-error-code','FIELDNODE_GATEWAY_UNCONFIGURED');
    await expect(recovery.getByRole('heading',{name:'Remote management is not connected yet'})).toBeVisible();
    await expect(recovery.getByText(/local console/)).toBeVisible();
    await expect(recovery.getByRole('link',{name:'My Apps',exact:true})).toHaveAttribute('href','https://app.operatoros.net/');
    await expect(recovery.getByRole('link',{name:'About FieldNode'})).toHaveAttribute('href',origin+'/');
    const retry=recovery.getByRole('link',{name:'Check management again'});
    await expect(retry).toHaveAttribute('href',origin+'/manage');expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await retry.focus();await expect(retry).toBeFocused();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(reads).toBe(1);const [second]=await Promise.all([page.waitForResponse(r=>r.request().isNavigationRequest()&&r.url()===origin+'/manage'),page.keyboard.press('Enter')]);
    expect(second.status()).toBe(503);await expect(recovery.getByRole('heading',{name:'Remote management is not connected yet'})).toBeVisible();
    expect(reads).toBe(2);expect(transportCalls).toBe(0);
    await page.setViewportSize({width:1440,height:1000});await expect(recovery).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
  }finally{await app.close();}
});


test('390px registered FieldNode status distinguishes a paired device from pending pairing without device actions',async({page})=>{
 const app=Fastify({logger:false}),origin='https://fieldnode.operatoros.net';
 const config=fieldNodeGatewayConfig({FIELDNODE_OPERATOROS_AUTHORITY_ORIGIN:'https://authority.invalid',FIELDNODE_MANAGEMENT_UPSTREAM_ORIGIN:'https://consumer.invalid'})!;
 const identity=()=>({contractVersion:1,issuer:'https://operatoros.net',subject:'synthetic-user',tenantId:'synthetic-team',module:'fieldnode',membershipRole:'owner',moduleAccessLevel:'manager',sessionExpiresAt:new Date(Date.now()+60000).toISOString(),authenticationAssurance:'not_attested'});
 const nodes=[{id:'12345678-1234-4123-8123-123456789012',name:'Paired workshop appliance',site:'Workshop',paired:true,online:true,revoked:false,last_seen:1700000000,connection_state:'connected',effective_role:'readonly',pairing_expires:null},
 {id:'22345678-1234-4123-8123-123456789012',name:'Unpaired storage appliance',site:'Storage',paired:false,online:false,revoked:false,last_seen:null,connection_state:'awaiting_pairing',effective_role:null,pairing_expires:1700000100}];
 const calls:string[]=[];
 await registerFieldNodeManagementGatewayRoutes(app,{config,trustProxy:false,now:Date.now,transport:async input=>{calls.push(input.method+' '+input.url.pathname);return {statusCode:200,contentType:'application/json',setCookies:[],body:JSON.stringify(input.url.origin===config.authorityOrigin?identity():nodes)};}});
 await app.ready();try{
  await page.route('**/*',async route=>{const request=route.request(),u=new URL(request.url());if(u.origin!==origin||!['/manage/device-status','/manage/device-status/attention','/manage/device-status/connected','/manage/device-status/pairing'].includes(u.pathname)||request.method()!=='GET')return route.abort();
   const result=await app.inject({method:'GET',url:'/v1/modules/fieldnode'+u.pathname,headers:{host:u.hostname,accept:'text/html',cookie:'operatoros_session=synthetic-current; portal_session=synthetic-local'}});
   return route.fulfill({status:result.statusCode,contentType:'text/html',body:result.body});
  });
  await page.setViewportSize({width:390,height:844});const response=await page.goto(origin+'/manage/device-status');expect(response?.status()).toBe(200);
  const desk=page.getByTestId('fieldnode-fleet-status');await expect(desk.getByText('Awaiting pairing',{exact:true})).toBeVisible();await expect(desk.getByText('Connected',{exact:true})).toBeVisible();
  await expect(desk.getByRole('link',{name:'Open native pairing and management'})).toHaveAttribute('href','/manage');
  await expect(desk.getByRole('button')).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(calls).toEqual(['GET /v1/modules/fieldnode/identity','GET /portal/nodes','GET /v1/modules/fieldnode/identity']);
  await desk.getByRole('link',{name:'Needs attention',exact:true}).click();
  await expect(desk.getByRole('heading',{name:'Unpaired storage appliance'})).toBeVisible();
  await expect(desk.getByRole('heading',{name:'Paired workshop appliance'})).toHaveCount(0);
  await expect(desk.getByRole('link',{name:'Needs attention',exact:true})).toHaveAttribute('aria-current','page');
  await desk.getByRole('link',{name:'Reported connected',exact:true}).click();
  await expect(desk.getByRole('heading',{name:'Paired workshop appliance'})).toBeVisible();
  await expect(desk.getByRole('heading',{name:'Unpaired storage appliance'})).toHaveCount(0);
  expect(calls).toEqual(Array.from({length:3},()=>['GET /v1/modules/fieldnode/identity','GET /portal/nodes','GET /v1/modules/fieldnode/identity']).flat());
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

 }finally{await app.close();}
});
