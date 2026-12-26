import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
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
