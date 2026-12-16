import {expect,test,type Page} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {build} from 'esbuild';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const origin='http://127.0.0.1:54956';
const storage='operatoros-local-sandbox-selection-v1';
let bundle:string;
let external:string[];

test.beforeAll(async()=>{
  const f=await build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import Panel from './src/components/pages/V2SandboxCheckoutPanel';
      const app=createRoot(document.getElementById('root'));
      window.activeTenant='fixture-home';
      window.sandboxOwner={id:'fixture-owner'};
      window.requests=[];
      window.deferCheckout=false;
      window.switchFixture=()=>{
        window.activeTenant='fixture-next';
        app.render(<Panel key="fixture-next" tenantId="fixture-next"/>);
      };
      window.switchOwner=()=>{
        window.sandboxOwner={id:'fixture-new-owner'};
        app.render(<Panel key="fixture-home" tenantId="fixture-home"/>);
      };
      app.render(<Panel key="fixture-home" tenantId="fixture-home"/>);
    `},
    bundle:true,write:false,jsx:'automatic',format:'iife',platform:'browser',outfile:'sandbox-checkout-fixture.js',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),'@operatoros/sdk':resolve(web,'../../packages/sdk/src/index.ts'),
      react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
    plugins:[{name:'sandbox-payment-fixture',setup(plugin){
      plugin.onResolve({filter:/^@\/lib\/auth$/},()=>({path:'isolated',namespace:'fixture'}));
      plugin.onResolve({filter:/^@\/components\/AuthProvider$/},()=>({path:'identity',namespace:'owner-fixture'}));
      plugin.onLoad({filter:/.*/,namespace:'owner-fixture'},()=>({contents:`
        const captureIdentity=candidate=>()=>window.sandboxOwner===candidate;
        export const useAuth=()=>({user:window.sandboxOwner,captureIdentity});
      `,loader:'js'}));
      plugin.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
        export const getActiveTenantId=()=>window.activeTenant;
        export const billingApi={
          v2SandboxAvailable:async tenant=>tenant==='fixture-home'?{mode:'stripe_sandbox',livePayment:false}:null,
          v2SandboxCheckout:(_,plan,interval,id)=>{
            window.requests.push({plan,interval,id});
            return window.deferCheckout ? new Promise(resolve=>{ window.finishCheckout=resolve; })
              : Promise.reject(new Error('synthetic transport failure'));
          },
          v2SandboxVerify:()=>new Promise(resolve=>{ window.finishVerification=resolve; }),
        };
      `,loader:'js'}));
    }}],
  });
  bundle=f.outputFiles.find(x=>x.path.endsWith('.js'))!.text;
});

async function boot(page:Page,path='/'){
  external=[];
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin===origin&&route.request().isNavigationRequest())return route.fulfill({
      contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.origin!==origin)external.push(url.origin);
    return route.abort();
  });
  await page.goto(origin+path);
  await page.addScriptTag({content:bundle});
}

test('local test checkout keeps the same request ID for an uncertain retry of the same quote',async({page})=>{
  await boot(page);
  const start=page.getByRole('button',{name:'Start test checkout',exact:true});
  await start.click();
  await expect(page.getByRole('status')).toContainText('Could not start sandbox checkout');
  await start.click();
  await expect(page.getByRole('status')).toContainText('Could not start sandbox checkout');
  const before=await page.evaluate(()=>Reflect.get(window,'requests'));
  expect(before).toHaveLength(2);
  expect(before[1]).toEqual(before[0]);
  await page.getByRole('combobox',{name:'Test plan'}).selectOption({index:1});
  await start.click();
  await expect(page.getByRole('status')).toContainText('Could not start sandbox checkout');
  const after=await page.evaluate(()=>Reflect.get(window,'requests'));
  expect(after).toHaveLength(3);
  expect(after[2].id).not.toBe(before[0].id);
  expect(external).toEqual([]);
});

test('local test checkout ignores a former tenant’s delayed Stripe reply after switching scope',async({page})=>{
  await boot(page);
  await page.evaluate(()=>Reflect.set(window,'deferCheckout',true));
  await page.getByRole('button',{name:'Start test checkout'}).click();
  await expect(page.getByRole('button',{name:'Working…'})).toBeDisabled();
  await page.evaluate(()=>Reflect.get(window,'switchFixture')());
  await expect(page.getByTestId('v2-local-stripe-sandbox')).toHaveCount(0);
  await page.evaluate(async()=>{
    Reflect.get(window,'finishCheckout')({mode:'stripe_sandbox',livePayment:false,
      sessionId:'cs_test_isolated',checkoutUrl:'https://checkout.stripe.com/c/pay/fixture'});
    await new Promise(resolve=>setTimeout(resolve,0));
  });
  await expect(page).toHaveURL(origin+'/');
  expect(await page.evaluate(k=>sessionStorage.getItem(k),storage)).toBeNull();
  expect(external).toEqual([]);
});

test('a delayed sandbox verification cannot clear a returned session after leaving its tenant',async({page})=>{
  const pending={tenantId:'fixture-home',ownerId:'fixture-owner',plan:'solo',interval:'month',sessionId:'cs_test_isolated'};
  await page.addInitScript(([key,value])=>sessionStorage.setItem(key,JSON.stringify(value)),[storage,pending] as const);
  await boot(page,'/?v2-test=returned&session_id=cs_test_isolated');
  await page.getByRole('button',{name:'Verify test settlement'}).click();
  await expect(page.getByRole('button',{name:'Working…'})).toBeDisabled();
  await page.evaluate(()=>Reflect.get(window,'switchFixture')());
  await expect(page.getByTestId('v2-local-stripe-sandbox')).toHaveCount(0);
  await page.evaluate(async()=>{
    Reflect.get(window,'finishVerification')({mode:'stripe_sandbox',livePayment:false,
      settlementVerified:true,fixtureState:'created'});
    await new Promise(resolve=>setTimeout(resolve,0));
  });
  expect(await page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'null'),storage)).toEqual(pending);
  expect(external).toEqual([]);
});

test('local test checkout also discards a former owner’s reply when the tenant stays the same',async({page})=>{
  await boot(page);
  await page.evaluate(()=>Reflect.set(window,'deferCheckout',true));
  await page.getByRole('button',{name:'Start test checkout'}).click();
  await expect(page.getByRole('button',{name:'Working…'})).toBeDisabled();
  await page.evaluate(async()=>{
    Reflect.get(window,'switchOwner')();
    Reflect.get(window,'finishCheckout')({mode:'stripe_sandbox',livePayment:false,
      sessionId:'cs_test_isolated',checkoutUrl:'https://checkout.stripe.com/c/pay/fixture'});
    await new Promise(resolve=>setTimeout(resolve,0));
  });
  await expect(page.getByRole('button',{name:'Start test checkout'})).toBeEnabled();
  expect(await page.evaluate(k=>sessionStorage.getItem(k),storage)).toBeNull();
  expect(external).toEqual([]);
});
