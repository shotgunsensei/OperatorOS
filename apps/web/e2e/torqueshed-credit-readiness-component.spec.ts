import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
const origin='http://127.0.0.1:42646';
const canonical='https://app.operatoros.net/app/platform/credit-catalog';
const endpoint='/api/platform/torqueshed/credit-catalog';
const checks=[
 {key:'feature',ready:false,code:'TORQUE_CREDIT_PURCHASES_DISABLED',administratorAction:'Keep the purchase kill switch closed until every revenue readiness check is green.'},
 {key:'stripe',ready:false,code:'TORQUE_PAYMENT_PROVIDER_DISABLED',administratorAction:'Configure the approved Stripe account, mode, and canonical webhook secret.'},
 {key:'mode',ready:true,code:'TORQUE_PAYMENT_MODE_MISMATCH',administratorAction:'No action required.'},
 {key:'catalog',ready:true,code:'TORQUE_CATALOG_UNAVAILABLE',administratorAction:'No action required.'},
 {key:'webhook',ready:false,code:'TORQUE_WEBHOOK_NOT_READY',administratorAction:'Validate the canonical Stripe webhook URL and all required event subscriptions.'},
 {key:'database',ready:true,code:'TORQUE_DATABASE_RELEASE_REQUIRED',administratorAction:'No action required.'},
 {key:'returnRoute',ready:true,code:'TORQUE_RETURN_ROUTE_INVALID',administratorAction:'No action required.'},
 {key:'release',ready:false,code:'TORQUE_RELEASE_IDENTITY_MISMATCH',administratorAction:'Compare the reviewed deployed commit with TORQUESHED_CREDIT_PURCHASES_EXPECTED_RELEASE_COMMIT; verify the exact release before enabling purchases.'},
];
const readiness={ready:false,code:checks[0].code,userMessage:'Credit purchases are temporarily unavailable. Nothing was charged.',retryable:false,administratorAction:checks[0].administratorAction,providerMode:'test',catalogVersion:'torqueshed-credit-v1',checks};
const catalog={ready:true,catalogVersion:'torqueshed-credit-v1',stripeMode:'test',purchaseReadiness:readiness,packages:[
 {packageKey:'roadside-25000',name:'Roadside',units:25000,amountMinor:500,currency:'usd',lookupKey:'fixture',productId:'fixture_product',priceId:'fixture_price',active:true,validationStatus:'validated',driftCode:null,validatedAt:null},
]};

test('TorqueShed checkout blocker directs only platform admin to all read-only readiness actions and refresh clears stale proof at 390px',async({browser})=>{
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  `import React from 'react';import {createRoot} from 'react-dom/client';import PlatformPage from './src/components/pages/PlatformPage';import Notice from './src/components/module-shells/TorqueShedCreditReadinessNotice';import {useAuth} from './src/components/AuthProvider';
   const fixture=${JSON.stringify(readiness)};function App(){const {user}=useAuth();return location.pathname.startsWith('/app/platform')?<PlatformPage view={{kind:'credit-catalog'}} showNavigation={false}/>:<Notice readiness={fixture} finished platformAdmin={user.platformRole==='super_admin'} buttonStyle={{}}/>;}createRoot(document.getElementById('root')).render(<App/>);`},
  bundle:true,write:false,outfile:'credit-readiness-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"export function useAuth(){return {user:{id:'fixture',platformRole:window.fixtureRole}};}"}));}}]});
 const code=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 let reads=0,fail=false;const methods:string[]=[];
 const make=async(role:'user'|'super_admin')=>{const context=await browser.newContext({viewport:{width:390,height:844}});
  await context.addInitScript(role=>{(window as unknown as {fixtureRole:string}).fixtureRole=role;},role);
  await context.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());
   if(![origin,new URL(canonical).origin].includes(url.origin))return route.abort('blockedbyclient');
   if(url.pathname===endpoint){methods.push(req.method());reads++;return route.fulfill({status:fail?503:200,json:fail?{error:'Fixture readiness unavailable'}:catalog});}
   if(url.pathname==='/fixture.js')return route.fulfill({contentType:'application/javascript',body:code});
   if(url.pathname==='/credits'||url.pathname==='/app/platform/credit-catalog')return route.fulfill({contentType:'text/html',body:'<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>'});
   return route.abort();});return context;};
 const customer=await make('user'),admin=await make('super_admin');
 try{
  const regular=await customer.newPage();await regular.goto(origin+'/credits');
  await expect(regular.getByText('Ask your OperatorOS platform administrator to review checkout setup, then refresh credits and pricing.')).toBeVisible();
  await expect(regular.getByRole('link',{name:'Open platform credit checkout setup'})).toHaveCount(0);
  await expect(regular.getByText(checks[0].administratorAction,{exact:true})).toHaveCount(0);
  await regular.goto(canonical);await expect(regular.getByTestId('platform-unauthorized')).toBeVisible();expect(reads).toBe(0);
  const manager=await admin.newPage();await manager.goto(origin+'/credits');
  const link=manager.getByRole('link',{name:'Open platform credit checkout setup'});await expect(link).toHaveAttribute('href',canonical);await link.click();await expect(manager).toHaveURL(canonical);
  const desk=manager.getByTestId('platform-torque-checkout-readiness');await expect(manager.getByText('catalog mappings validated',{exact:true})).toBeVisible();await expect(desk).toContainText('Checkout closed or unavailable');
  for(const check of checks.filter(x=>!x.ready)){await expect(desk.getByText(check.code,{exact:true})).toBeVisible();await expect(desk).toContainText(check.administratorAction);}
  await expect(desk.getByText('TORQUE_CATALOG_UNAVAILABLE',{exact:true})).toHaveCount(0);
  expect(await manager.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await manager.setViewportSize({width:1440,height:900});fail=true;await desk.getByRole('button',{name:'Refresh checkout readiness'}).click();await expect(manager.getByTestId('error-block')).toContainText('Fixture readiness unavailable');await expect(desk).toHaveCount(0);await expect(manager.getByText('catalog mappings validated',{exact:true})).toHaveCount(0);
  fail=false;await manager.getByRole('button',{name:'Retry',exact:true}).click();await expect(desk).toContainText('Checkout closed or unavailable');expect(reads).toBe(3);expect(methods).toEqual(['GET','GET','GET']);
 }finally{await customer.close();await admin.close();}
});
