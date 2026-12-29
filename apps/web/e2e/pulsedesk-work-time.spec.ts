import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('390px agent records exact actual work minutes once after explicit review',async({page})=>{
 const [tenant,worker,ticketId,entryId]=Array.from({length:4},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const origin='http://127.0.0.1:42731',endpoint='/api/modules/pulsedesk/tickets/'+ticketId+'/time-entries';
 const ticket={id:ticketId,version:2,status:'in_progress',archivedAt:null};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import {PulseDeskWorkTime} from './src/components/module-shells/PulseDeskWorkTime';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<PulseDeskWorkTime tenantKey="+JSON.stringify(tenant)+" ticket={"+JSON.stringify(ticket)+" as any} entries={[]} busy={false} onSaved={()=>{}}/>);"},bundle:true,write:false,outfile:'pulsedesk-work-time.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(worker)+"},captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 let writes=0,key='';
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
 if(url.pathname===endpoint&&req.method()==='POST'){writes++;key=req.headers()['idempotency-key'];expect(req.postDataJSON()).toEqual({minutes:15,workType:'remote',description:'Checked operational configuration',expectedVersion:2,phiAcknowledged:true});return route.abort('failed');}
 if(url.pathname===endpoint+'/by-key'){expect(url.searchParams.get('key')).toBe(key);return route.fulfill({json:{tenantId:tenant,ticketId,timeEntry:{id:entryId,tenantId:tenant,ticketId,userId:worker,idempotencyKey:key,minutes:15,workType:'remote',description:'Checked operational configuration',createdAt:'2027-01-04T12:00:00Z'}},headers:{'Cache-Control':'private, no-store'}});}
 return route.abort();});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByRole('button',{name:'Start local work timer'}).click();await page.getByRole('button',{name:'Stop timer and review minutes'}).click();expect(writes).toBe(0);
 await page.getByRole('button',{name:'15 min',exact:true}).click();await page.getByLabel('Actual operational work summary').fill('Checked operational configuration');
 const save=page.getByRole('button',{name:'Record actual work minutes'});await expect(save).toBeDisabled();await page.getByRole('checkbox').check();await save.click();
 await expect(page.getByRole('status')).toContainText('Exact actual work time recorded. No billing or message created.');expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
