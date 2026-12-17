import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {build} from 'esbuild';
const origin='http://127.0.0.1:55838';
let bundle:string;
test.beforeAll(async()=>{
  const root=resolve(import.meta.dirname,'..'),req=createRequire(resolve(root,'package.json'));
  const palette=readFileSync(resolve(root,'src/components/SaasLayout.tsx'),'utf8').match(/const colors = \{[\s\S]*?\n\};/)?.[0];
  if(!palette)throw new Error('Missing real palette');
  const b=await build({stdin:{resolveDir:root,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import Desk from './src/components/industry/FoodTruckStopStockDesk';
    createRoot(document.getElementById('fixture')).render(<Desk tenant="t" stop="s" station="n" revision={1}
      canManage={location.search.includes('manager')}/>);
  `},write:false,bundle:true,platform:'browser',format:'iife',jsx:'automatic',
    alias:{'@':resolve(root,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))},
    define:{'process.env.NODE_ENV':'"test"'},plugins:[{name:'stock-fixture',setup(plugin){
      plugin.onResolve({filter:/components[\\/]SaasLayout(?:\.tsx)?$/},()=>({path:'colors',namespace:'stock'}));
      plugin.onResolve({filter:/^@\/lib\/auth$/},()=>({path:'api',namespace:'stock'}));
      plugin.onLoad({filter:/.*/,namespace:'stock'},args=>({loader:'js',contents:args.path==='colors'?'export '+palette:`
        const json=async(path,input)=>{const r=await fetch(path,{method:input?'PUT':'GET',headers:{'content-type':'application/json'},
          body:input?JSON.stringify(input):undefined});const v=await r.json();if(!r.ok)throw v;return v;};
        export const foodRegisterApi={stopStockDesk:()=>json('/desk'),stopStockReplan:(_t,_s,_st,cap)=>json('/why/'+cap),
          reviewStopStock:(_t,_s,_st,id,input)=>json('/plan/'+id,input),
          writeStopStock:(_t,_s,_st,drawer,order,id,input)=>json('/command/'+drawer+'/'+order+'/'+id,input)};
      `}));
    }}]});
  bundle=b.outputFiles[0].text;
});
test('390px current count review and exact assigned-ticket claim/release use the displayed evidence',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  let cap='';let state:'empty'|'claimed'|'released'='empty';
  const writes:{path:string;data:Record<string,unknown>}[]=[];
  const mismatched=new Set<string>();
  const old={id:'sealed-old',menuId:'m',itemId:'old-salsa',planRevision:1,countRevision:3,quantity:4,date:'2090-10-19',countAt:'2090-01-01T09:00:00.000Z'};
  const current={...old,id:'new',itemId:'taco',quantity:1,countRevision:7};
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="fixture"></div>'});
    if(url.pathname==='/why/sealed-old')return route.fulfill({json:{prior:old,currentPlanRevision:1,reviewedMenuId:'m',
      successorSupported:false,basisDigest:'a'.repeat(64),latestObservedCount:{revision:4,units:2,countAt:old.countAt,markedSoldOut:false},
      outstanding:{total:'1',units:'1',held:'0',paidOrTendered:'1',other:'0'},reasons:['count_revision_changed','unreleased_claims']}});
    if(url.pathname==='/desk')return route.fulfill({json:{date:current.date,stopId:'s',stationId:'n',planRevision:1,status:'planning_only',
      blockedCaps:[old],plans:cap?[{...current,id:cap}]:[],candidates:cap?[]:[{...current,itemName:'Taco',units:1}],
      tickets:state==='released'||!cap?[]:[{drawerId:'d',orderId:'abcdef-123456',orderVersion:2,capId:cap,itemId:'taco',units:1,
        allocationRevision:3,localStart:'17:15',claimId:state==='claimed'?'claim-original':null,
        canClaim:state==='empty',canRelease:state==='claimed'}],truncated:false}});
    if(url.pathname.startsWith('/command/')||url.pathname.startsWith('/plan/')){
      const data=route.request().postDataJSON() as Record<string,unknown>;
      writes.push({path:url.pathname,data});
      const id=url.pathname.split('/').at(-1)!;
      const first=!mismatched.has(id);
      mismatched.add(id);
      if(url.pathname.startsWith('/plan/')){
        cap=id;
        return route.fulfill({json:{...current,id:first?'wrong-cap':id}});
      }
      state=data.action==='claim'?'claimed':'released';
      return route.fulfill({json:{planningOnly:true,id,quantity:1,capId:cap,action:data.action,orderVersion:2,
        allocationRevision:3,claimId:data.action==='claim'?null:first?'wrong-claim':'claim-original',
        drawerId:'d',orderId:data.action==='claim'&&first?'wrong-order':'abcdef-123456',stopId:'s',stationId:'n',recordedAt:old.countAt}});
    }
    return route.abort();
  });
  await page.goto(origin+'/?manager');await page.addScriptTag({content:bundle});
  await page.getByText('Private stop stock planning',{exact:true}).click();
  await page.getByRole('button',{name:'Load stop stock planning'}).click();
  await expect(page.getByText(/prior count revision 3 stays sealed/)).toBeVisible();
  await page.getByRole('button',{name:'Why is this cap blocked?'}).click();
  const why=page.getByRole('region',{name:'Why replan is blocked'});
  await expect(why.getByText('Latest exact observation: 2 units · Count revision 4')).toBeVisible();
  await expect(why.getByText('Unreleased claims: 1 · Held 0 · Tendered 1 · Other 0')).toBeVisible();
  expect(writes).toHaveLength(0);
  await page.getByLabel('Planned units').fill('1');
  await page.getByRole('checkbox').check();
  await page.getByRole('button',{name:'Review counted cap'}).click();
  await expect(page.getByRole('alert')).toContainText('could not be verified');
  await expect(page.getByText('Private cap reviewed.',{exact:false})).toHaveCount(0);
  await page.getByRole('button',{name:'Retry same stock planning command'}).click();
  await expect(page.getByText('taco · Planning cap 1 · Count revision 7, 2090-01-01 09:00 UTC')).toBeVisible();
  expect(writes[0].data).toEqual({menuId:'m',itemId:'taco',planRevision:1,countRevision:7,quantity:1,internalOnly:true});
  expect(writes[1]).toEqual(writes[0]);
  await page.goto(origin);await page.addScriptTag({content:bundle});
  await page.getByText('Private stop stock planning',{exact:true}).click();
  await page.getByRole('button',{name:'Load stop stock planning'}).click();
  await expect(page.getByRole('button',{name:'Review counted cap'})).toHaveCount(0);
  await page.getByRole('button',{name:'Record planning claim'}).click();
  await expect(page.getByRole('alert')).toContainText('could not be verified');
  await expect(page.getByText('Private planning claim recorded.',{exact:false})).toHaveCount(0);
  await page.getByRole('button',{name:'Retry same stock planning command'}).click();
  await expect(page.getByText('Private planning claim recorded. No stock or payment changed.')).toBeVisible();
  expect(writes[2].path).toMatch(/^\/command\/d\/abcdef-123456\//);
  expect(writes[2].data).toEqual({action:'claim',capId:cap,orderVersion:2,allocationRevision:3});
  expect(writes[3]).toEqual(writes[2]);
  await page.getByRole('button',{name:'Release planning claim'}).click();
  await expect(page.getByRole('alert')).toContainText('could not be verified');
  await expect(page.getByText('Planning claim released.',{exact:false})).toHaveCount(0);
  await page.getByRole('button',{name:'Retry same stock planning command'}).click();
  await expect(page.getByText('Planning claim released. No physical stock was added.')).toBeVisible();
  expect(writes[4].data).toEqual({action:'release',capId:cap,orderVersion:2,claimId:'claim-original'});
  expect(writes[5]).toEqual(writes[4]);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
