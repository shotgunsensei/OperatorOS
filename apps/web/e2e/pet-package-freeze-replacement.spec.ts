import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px native package wallet atomically replaces a future freeze and reopens its exact lost-response receipt',async({page})=>{
 const ids=Array.from({length:6},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,actor,packId,freezeId,newFreezeId,receiptId]=ids;
 const origin='http://127.0.0.1:42647',path='/api/modules/pet-service-manager/industry-operations/freeze-replacement';
 const pet={id:'local-pet',title:'Moss',tenantId:tenant,status:'active',version:1,data:{}};
 const pack={id:packId,title:'November walks',tenantId:tenant,status:'issued',version:1,data:{petId:pet.id,serviceType:'walking',validFrom:'2027-11-01',validThrough:'2027-11-30',credits:5,noShowPolicy:'release'}};
 const freeze={id:freezeId,title:'Original freeze',tenantId:tenant,status:'active',version:2,data:{packageId:packId,from:'2027-11-10',through:'2027-11-12',reason:'client_pause'}};
 const pin={packageId:packId,packageVersion:1,freezeId,freezeVersion:2,from:'2027-11-13',through:'2027-11-15',reason:'operating_pause'};
 const preview={tenantId:tenant,...pin,oldFrom:freeze.data.from,oldThrough:freeze.data.through,oldReason:freeze.data.reason,
  validFrom:pack.data.validFrom,validThrough:pack.data.validThrough,reviewDigest:'a'.repeat(64)};
 const receipt={...pin,oldFrom:preview.oldFrom,oldThrough:preview.oldThrough,oldReason:preview.oldReason,reviewDigest:preview.reviewDigest,newFreezeId,receiptId,newFreezeVersion:2,
  currentReplacementStatus:'active',currentReplacementVersion:2,recordedAt:new Date().toISOString()};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import {createRoot} from 'react-dom/client';import {PetPackageWallet} from './src/components/industry/PetPackageWallet';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");const store={canManage:true,loading:false,records:[],refreshRequired:false,working:false,reload:()=>{}};createRoot(document.getElementById('root')!).render(<PetPackageWallet tenantId={"+JSON.stringify(tenant)+"} pet={"+JSON.stringify(pet)+"} packages={"+JSON.stringify([pack])+"} freezes={"+JSON.stringify([freeze])+"} bookings={[]} adjustments={[]} canWrite store={store}/>);"},
  bundle:true,write:false,outfile:'freeze-replacement-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){
   b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(actor)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};export default function Provider({children}){return children};"}));
  }}]});
 let writes=0,reads=0,saved=false;
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown)=>route.fulfill({json,headers:{'Cache-Control':'private, no-store'}});
  if(url.pathname===path+'/preview'){expect(req.postDataJSON()).toEqual(pin);return answer(preview);}
  if(url.pathname===path+'/commit'){writes++;expect(req.postDataJSON()).toEqual({...pin,reviewDigest:preview.reviewDigest,confirmed:true});saved=true;return route.abort('failed');}
  if(url.pathname===path+'/receipt'){reads++;expect(url.searchParams.get('freezeId')).toBe(freezeId);return answer({tenantId:tenant,receipt:saved?receipt:null});}
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 const card=page.getByRole('article',{name:'November walks visit package'});
 await card.getByText('Package freezes',{exact:true}).click();
 const desk=card.getByLabel('Exact future freeze replacement');
 await desk.getByText('Replace future freeze dates',{exact:true}).click();
 await desk.getByLabel('Replacement from').fill(pin.from);await desk.getByLabel('Replacement through').fill(pin.through);
 await desk.getByLabel('Replacement reason').selectOption(pin.reason);
 await desk.getByRole('button',{name:'Review exact replacement dates'}).click();
 await expect(desk.getByText('Current: '+preview.oldFrom+' through '+preview.oldThrough)).toBeVisible();
 await expect(desk.getByText('Replacement: '+pin.from+' through '+pin.through)).toBeVisible();
 const apply=desk.getByRole('button',{name:'Apply reviewed freeze replacement'});await expect(apply).toBeDisabled();
 await desk.getByRole('checkbox').check();await apply.click();
 await expect(desk.getByRole('status')).toContainText('Original package credits, expiry and all visits preserved');
 await expect(desk).toContainText(receiptId);expect(writes).toBe(1);expect(reads).toBe(1);
 await desk.getByRole('button',{name:'Reopen replacement receipt'}).click();await expect(desk).toContainText(newFreezeId);
 expect(writes).toBe(1);expect(reads).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
