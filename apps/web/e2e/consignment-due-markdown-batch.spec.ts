import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager applies exact due markdown batch and checks original receipt without repeating price changes',async({page})=>{
  const origin='http://127.0.0.1:42688',tenant='fixture-org',today=new Date().toISOString().slice(0,10),reference='SYN-BATCH';
  const uid=(n:number)=>'a1000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const stock=[0,1].map(i=>({id:uid(i+1),tenantId:tenant,version:2,kind:'stock_item',title:'Item '+i,status:'on_floor',data:{sku:'MD-'+i,askingPriceCents:9500}}));
  const lines=stock.map((s,i)=>({stockId:s.id,expectedVersion:s.version,oldCents:9500,newCents:7500+i}));
  const plans=lines.map((line,i)=>({id:uid(i+3),tenantId:tenant,kind:'markdown_plan',version:1,status:'scheduled',title:'Scheduled markdown',data:{...line,sku:stock[i].data.sku,effectiveOn:today,reference:reference+'/'+(i+1),reason:'Synthetic review'}}));
  const batch={id:uid(5),tenantId:tenant,version:1,kind:'markdown_batch_plan',status:'scheduled',title:'Batch',data:{effectiveOn:today,reference,reason:'Synthetic review',lines:JSON.stringify(lines),planIds:JSON.stringify(plans.map(p=>p.id))}};
  let records:unknown[]=[...stock,...plans,batch],writes=0,reads=0;
  const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {useState} from 'react';import {createRoot} from 'react-dom/client';import {ConsignmentDueMarkdownBatch} from './src/components/industry/ConsignmentDueMarkdownBatch';
    function Harness(){const [records,setRecords]=useState(${JSON.stringify(records)}),[loading,setLoading]=useState(false),[working,setWorking]=useState(false),[refreshRequired,setRefresh]=useState(false),[notice,setNotice]=useState('');
      const ops={records,loading,working,refreshRequired,create:async(payload,verify)=>{setWorking(true);try{const res=await fetch('/fixture-due',{method:'POST',body:JSON.stringify(payload)});const saved=await res.json();if(!verify(saved))throw Error('Wrong receipt');return saved;}catch(e){setRefresh(true);throw Error('Original response could not be confirmed');}finally{setWorking(false);}},
      reload(){setLoading(true);void fetch('/fixture-due').then(res=>res.json()).then(saved=>{setRecords(saved);setRefresh(false);setLoading(false);});}};
      return <><ConsignmentDueMarkdownBatch ops={ops} canEdit={!loading&&!refreshRequired} onResult={setNotice}/>{notice&&<p role="status">{notice}</p>}</>;}
    createRoot(document.querySelector('main')).render(<Harness/>);
  `},bundle:true,write:false,outfile:'batch.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  await page.route('**/*',async r=>{
    const url=new URL(r.request().url());if(url.origin!==origin)return r.abort();
    if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><main></main>'});
    if(url.pathname!=='/fixture-due')return r.abort();
    if(r.request().method()==='POST'){
      const body=r.request().postDataJSON();expect(body).toMatchObject({kind:'markdown_batch_application',data:{batchId:batch.id,expectedBatchVersion:1,effectiveOn:today,reference,expectedLines:batch.data.lines,expectedPlanIds:batch.data.planIds,requestId:expect.any(String),reviewed:true}});
      writes++;
      const applications=lines.map((l,i)=>({id:uid(i+6),tenantId:tenant,kind:'markdown_application',version:1,status:'applied',data:{planId:plans[i].id,stockId:l.stockId,oldCents:l.oldCents,newCents:l.newCents,priorVersion:l.expectedVersion,newVersion:l.expectedVersion+1,appliedOn:today,reference:plans[i].data.reference}}));
      const {reviewed:_,...command}=body.data;
      records=[...stock.map((s,i)=>({...s,version:3,data:{...s.data,askingPriceCents:lines[i].newCents}})),...plans,batch,...applications,{id:uid(8),tenantId:tenant,kind:'markdown_batch_application',status:'applied',version:1,data:{...command,recordedByMe:true,applicationIds:JSON.stringify(applications.map(a=>a.id)),appliedOn:today}}];
      return r.abort('connectionreset');
    }
    reads++;return r.fulfill({json:records});
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByRole('button',{name:'Review due batch '+reference}).click();
  await expect(page.getByText('MD-0: $95.00 → $75.00')).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Apply all 2 reviewed due prices'}).click();await expect(page.getByRole('alert')).toContainText('Original response could not be confirmed');
  await page.getByRole('button',{name:'Check original saved batch without resubmitting'}).click();await expect(page.getByRole('status')).toContainText('Exact saved batch receipt and every application confirmed');
  expect(writes).toBe(1);expect(reads).toBe(1);await page.setViewportSize({width:1280,height:900});await expect(page.getByText('Exact applied batch receipt',{exact:false})).toBeVisible();
  await expect(page.getByRole('button',{name:'Review due batch '+reference})).toHaveCount(0);
});
