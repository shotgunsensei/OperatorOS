import {expect,test,type Page} from '@playwright/test';
import {signInToExactAppRoot} from './exact-host-sso';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';
const slug='consignment',app='https://app.operatoros.net',auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug,operations='/api/modules/'+slug+'/industry-operations';
const portal=operations+'/consignor-portal';
const grantKind='industry_v1:private_consignor_document_grant';
type Row={id:string;version:number;status:string;data:Record<string,unknown>};
async function api(page:Page,tenant:string,path:string,method='GET',payload?:object){
 return page.evaluate(async({tenant,path,method,payload})=>{
  const res=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  return {status:res.status,body:await res.json(),cache:res.headers.get('cache-control')};
 },{tenant,path,method,payload});
}
test('Consignment manager releases only one exact verified archive and current stock to a signed consignor viewer',async({page,request,browser,context})=>{
 test.setTimeout(180_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const tenant=process.env.OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID;expect(tenant).toMatch(/^[a-f0-9-]{36}$/);
 if(!tenant)throw Error('Dedicated pilot tenant required');
 expect(process.env.OPERATOROS_CONSIGNOR_PORTAL_ENABLED).toBe('1');
 const emails=['manager','consignor','neighbor'].map(n=>'consignor-portal-'+n+'-'+randomUUID()+'@example.test');
 const password='Synthetic-Consignment-Portal-108!'+randomUUID();
 const pg=new Client({connectionString:database.url});
 const ownerContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 const neighborContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 let promoted:string|undefined,connected=false;
 try{
  const permitted=new Set([rootUrl,auth,app]);
  for(const [i,c] of [context,ownerContext,neighborContext].entries())await c.route('**/*',route=>{
   const req=route.request();if(!permitted.has(new URL(req.url()).origin))return route.abort();
   return route.continue({headers:{...req.headers(),'x-forwarded-for':'10.77.58.'+String(31+i)}});
  });
  for(const [i,email] of emails.entries()){
   const res=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net',
    'x-forwarded-proto':'https','x-forwarded-for':'10.77.59.'+String(31+i)},data:{email,password,name:'Synthetic consignor actor '+i}});
   expect(res.status(),await res.text()).toBe(202);
  }
  await pg.connect();connected=true;
  const identities=await pg.query<{id:string;email:string;home:string}>('SELECT id,email,current_tenant_id AS home FROM users WHERE email=ANY($1)',[emails]);
  expect(identities.rows).toHaveLength(3);
  const [manager,owner,neighbor]=emails.map(email=>identities.rows.find(r=>r.email===email)!);
  const modules=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL',[slug,workspace]);
  expect(modules.rows).toHaveLength(1);const module=modules.rows[0];
  if(module.status==='coming_soon'){
   const change=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[module.id]);
   promoted=change.rows[0]?.id;expect(promoted).toBe(module.id);
  }else expect(['live','active','beta']).toContain(module.status);
  await pg.query("INSERT INTO tenants(id,name,slug,type,owner_user_id,status) VALUES($1,'Synthetic Consignment shop',$2,'company',$3,'active')",[tenant,'consignor-portal-fixture-'+tenant,manager.id]);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'viewer'),($1,$4,'viewer')",[tenant,manager.id,owner.id,neighbor.id]);
  await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=ANY($2)',[tenant,[manager.id,owner.id,neighbor.id]]);
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',true)",[tenant,module.id]);
  await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES($1,$2,$3,'manager'),($1,$4,$3,'none'),($1,$5,$3,'none')",[tenant,manager.id,module.id,owner.id,neighbor.id]);
  await page.setViewportSize({width:1440,height:900});
  await signInToExactAppRoot(page,rootUrl,emails[0],password);
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',true) ON CONFLICT(tenant_id,module_id) DO UPDATE SET status='enabled',allow_all_members=true",[manager.home,module.id]);
  expect(await api(page,manager.home,portal+'/admin/availability')).toMatchObject({status:200,body:{tenantId:manager.home,enabled:false}});
  expect(await api(page,tenant,portal+'/admin/availability')).toMatchObject({status:200,body:{tenantId:tenant,enabled:true}});
  const post=async(kind:string,title:string,data:object)=>{
   const r=await api(page,tenant,operations,'POST',{kind,title,data});expect(r.status,JSON.stringify(r.body)).toBe(201);return r.body as Row;
  };
  const stage=async(row:Row,status:string,data?:object)=>{
   const r=await api(page,tenant,operations+'/'+row.id,'PATCH',{expectedVersion:row.version,status,...(data?{data}:{})});
   expect(r.status,JSON.stringify(r.body)).toBe(200);return r.body as Row;
  };
  const party=await post('consignor','Synthetic consignor selected',{reference:'PRIVATE-CONSIGNOR-REFERENCE'});
  const otherParty=await post('consignor','Synthetic other consignor',{reference:'PRIVATE-NEIGHBOR-REFERENCE'});
  const utc=(delta:number,d:number)=>{const now=new Date();return new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+delta,d)).toISOString().slice(0,10);};
  const month=utc(-3,1).slice(0,7),saleDay=utc(-3,5);
  const intake=(id:string,sku:string,title:string,cents:number)=>post('stock_item',title,{consignorId:id,sku,askingPriceCents:cents,consignorShareBps:6000,
   saleCents:null,saleDate:null,settledDate:null,settlementReference:null});
  const sold=await stage(await stage(await intake(party.id,'PRIVATE-SOLD-TAG','Historical lamp',10000),'on_floor'),'sold',{saleDate:saleDay,saleCents:10000});
  const stock=await intake(party.id,'ACTIVE-TAG-ONE','Approved display item',2015);
  const otherStock=await intake(otherParty.id,'FOREIGN-TAG','Foreign inventory item',3000);
  const archive=await post('period_statement','Synthetic closed archive',{consignorId:party.id,month});
  const originalIds=[party.id,otherParty.id,sold.id,stock.id,otherStock.id,archive.id];
  const snapshot=async()=>(await pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",[originalIds])).rows;
  const before=await snapshot();
  const customer=await ownerContext.newPage(),other=await neighborContext.newPage();
  await signInToExactAppRoot(customer,rootUrl,emails[1],password);
  await signInToExactAppRoot(other,rootUrl,emails[2],password);
  const read=(p:Page=customer)=>api(p,tenant,portal);
  expect((await read()).body).toEqual({tenantId:tenant,recipientId:owner.id,grant:null});
  expect((await api(customer,tenant,operations)).status).toBe(403);
  expect((await api(customer,tenant,operations+'/consignor-document-preview/'+archive.id+'?version='+archive.version)).status).toBe(403);
  const pair={statementId:archive.id,statementVersion:archive.version,recipientId:owner.id};
  const reviewPath=portal+'/admin?'+new URLSearchParams(Object.entries(pair).map(([k,v])=>[k,String(v)]));
  const review=await api(page,tenant,reviewPath);expect(review.status,JSON.stringify(review.body)).toBe(200);
  expect(review.body).toMatchObject({state:'available',canRelease:true,recipient:{userId:owner.id},document:{statement:{closingCents:6000},inventory:{lines:[{label:'Approved display item',sku:'ACTIVE-TAG-ONE',askingCents:2015}]}}});
  const release={...pair,action:'release',consignorId:review.body.consignorId,consignorVersion:review.body.consignorVersion,sourceDigest:review.body.sourceDigest,
   snapshot:review.body.snapshot,membershipId:review.body.recipient.membershipId,accessId:review.body.recipient.accessId,priorGrantId:null,reviewedPages:[{offset:0,proof:review.body.pageProof}],confirmed:true};
  expect((await api(page,tenant,portal+'/admin','POST',{...release,snapshot:'0'.repeat(64)})).status).toBe(409);
  expect((await api(customer,tenant,portal+'/admin','POST',release)).status).toBe(403);
  await page.goto(app+workspace);
  await page.getByRole('button',{name:'Settlements',exact:true}).click();
  await page.getByLabel('Show settlements for').selectOption(party.id);
  const desk=page.getByRole('region',{name:'Private consignor document release'});
  await expect(desk).toBeVisible();
  const check=async()=>{await desk.getByLabel('Verified consignor account user ID').fill(owner.id);await desk.getByRole('button',{name:'Review consignor account and document'}).click();};
  await check();await expect(desk.getByText('Balance at period close: $60.00',{exact:true})).toBeVisible();
  await expect(desk.getByText(/Approved display item/)).toBeVisible();
  await desk.getByRole('button',{name:'Mark this stock page reviewed'}).click();
  await desk.getByRole('checkbox').check();
  let writes=0;
  await page.route(app+portal+'/admin',async route=>{
   if(route.request().method()!=='POST')return route.continue();
   writes++;
   const res=await route.fetch({url:webUrl+portal+'/admin',maxRedirects:0,headers:{...await route.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
   expect(res.status()).toBe(200);await route.abort('failed');
  },{times:1});
  await desk.getByRole('button',{name:'Release exact consignor document'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact document authorization released');expect(writes).toBe(1);
  const first=await read();expect(first.status).toBe(200);expect(first.cache).toBe('private, no-store');
  expect(first.body.grant.document.statement.closingCents).toBe(6000);expect(first.body.grant.document.inventory.lines).toHaveLength(1);
  for(const privateValue of ['PRIVATE-CONSIGNOR-REFERENCE','PRIVATE-NEIGHBOR-REFERENCE','PRIVATE-SOLD-TAG','FOREIGN-TAG','Foreign inventory item',party.id,archive.id,manager.id,emails[0]])
   expect(JSON.stringify(first.body.grant)).not.toContain(privateValue);
  expect((await api(page,tenant,portal+'/admin','POST',release)).body.grantId).toBe(first.body.grant.grantId);
  // A previously persisted v1 single-page authorization can still reopen
  // against its exact original source; new releases require complete proof.
  const initialGrant=(await pg.query<{data:Record<string,unknown>}>('SELECT data FROM module_workflow_items WHERE id=$1 AND tenant_id=$2',[first.body.grant.grantId,tenant])).rows[0].data;
  await pg.query("UPDATE module_workflow_items SET data=data-'reviewedPagesDigest'-'reviewedStockCount'-'reviewedPageCount' WHERE id=$1 AND tenant_id=$2",[first.body.grant.grantId,tenant]);
  expect((await read()).body.grant.document.inventory.knownActive).toBe(1);
  await pg.query('UPDATE module_workflow_items SET data=$1 WHERE id=$2 AND tenant_id=$3',[initialGrant,first.body.grant.grantId,tenant]);
  expect((await read(other)).body.grant).toBeNull();
  expect((await api(other,tenant,portal+'?entry=1')).body.active).toBe(0);
  const another=await api(page,tenant,portal+'/admin?'+new URLSearchParams(Object.entries({...pair,recipientId:neighbor.id}).map(([k,v])=>[k,String(v)])));
  expect(another.status).toBe(409);
  await customer.goto(app+'/app');
  const entry=customer.getByRole('region',{name:'My consignor documents'});
  await expect(entry.getByRole('link',{name:'Open my consignor statement and stock'})).toBeVisible();
  await entry.getByRole('link',{name:'Open my consignor statement and stock'}).click();
  await expect(customer.getByRole('heading',{name:'My consignor statement and stock'})).toBeVisible();
  await customer.getByRole('button',{name:'Check my current document'}).click();
  const doc=customer.getByRole('article',{name:'Shared consignor document'});
  await expect(doc.getByText('Balance at period close: $60.00',{exact:true})).toBeVisible();
  await expect(doc.getByText(/Approved display item/)).toBeVisible();
  await expect(doc.getByText(/Foreign inventory item/)).toHaveCount(0);
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await other.goto(app+'/app');await expect(other.getByRole('region',{name:'My consignor documents'})).toHaveCount(0);
  expect(await snapshot()).toEqual(before);
  // A retained archive with changed source semantics must not produce a stale financial document.
  await pg.query("UPDATE module_workflow_items SET data=data||jsonb_build_object('saleCents',20000) WHERE id=$1 AND tenant_id=$2",[sold.id,tenant]);
  expect((await read()).body.grant).toBeNull();
  await pg.query('UPDATE module_workflow_items SET data=$1 WHERE id=$2 AND tenant_id=$3',[sold.data,sold.id,tenant]);
  expect((await read()).body.grant.grantId).toBe(first.body.grant.grantId);
  // Revocation clears both the owner document and its My Apps discovery on fresh reads.
  await page.reload();await page.getByRole('button',{name:'Settlements',exact:true}).click();await page.getByLabel('Show settlements for').selectOption(party.id);
  await check();await expect(desk.getByText(/Document authorization: released/)).toBeVisible();
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Revoke exact consignor document'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact document access revoked');
  expect((await read()).body.grant).toBeNull();
  expect((await api(customer,tenant,portal+'?entry=1')).body.active).toBe(0);
  await customer.reload();await customer.getByRole('button',{name:'Check my current document'}).click();
  await expect(customer.getByRole('status')).toContainText('No current consignor document');
  await expect(doc).toHaveCount(0);
  await customer.goto(app+'/app');await expect(entry).toHaveCount(0);
  expect(await snapshot()).toEqual(before);
  // Reissue and verify membership lifetime and stale current stock separately.
  await desk.getByRole('button',{name:'Mark this stock page reviewed'}).click();await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Release exact consignor document'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact document authorization released');
  const fresh=(await read()).body.grant;expect(fresh.grantId).not.toBe(first.body.grant.grantId);
  await pg.query('DELETE FROM tenant_users WHERE tenant_id=$1 AND user_id=$2',[tenant,owner.id]);
  expect((await read()).status).toBe(404);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'viewer')",[tenant,owner.id]);
  expect((await read()).body.grant).toBeNull();
  await check();await expect(desk.getByText(/Document authorization: stale/)).toBeVisible();
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Revoke exact consignor document'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact document access revoked');
  await desk.getByRole('button',{name:'Mark this stock page reviewed'}).click();await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Release exact consignor document'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact document authorization released');
  expect((await read()).body.grant).not.toBeNull();
  await stage(stock,'on_floor');
  expect((await read()).body.grant).toBeNull();
  expect((await api(customer,tenant,portal+'?entry=1')).body.active).toBe(0);
  expect((await api(page,tenant,reviewPath)).body.state).toBe('stale');
  const grants=await pg.query<{status:string;n:number}>("SELECT status,count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type=$2 GROUP BY status ORDER BY status",[tenant,grantKind]);
  expect(grants.rows).toEqual([{status:'active',n:1},{status:'revoked',n:2}]);
  const ordinary=await api(page,tenant,operations);expect(JSON.stringify(ordinary.body)).not.toContain(grantKind);
  const generic=await api(page,tenant,operations+'/'+fresh.grantId,'PATCH',{expectedVersion:2,status:'active'});
  expect(generic.status).toBe(404);
  // Real larger consignor: 51 active tags across three exact pages, with the
  // original archive unchanged. A late page may never build on stale review.
  await check();await expect(desk.getByText(/Document authorization: stale/)).toBeVisible();
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Revoke exact consignor document'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact document access revoked');
  const added:Row[]=[];
  for(let i=1;i<=50;i++)added.push(await intake(party.id,'WIDE-'+String(i).padStart(2,'0'),'Wide active stock '+i,2500+i));
  const activeIds=[stock.id,...added.map(row=>row.id)];
  const wideSource=async()=>(await pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",[[...originalIds,...activeIds]])).rows;
  const reviewPage=async(offset:number,snapshot?:string)=>{
   const path=reviewPath+(snapshot?'&offset='+offset+'&snapshot='+snapshot:'');
   const r=await api(page,tenant,path);expect(r.status,JSON.stringify(r.body)).toBe(200);
   expect(r.body.document.inventory.offset).toBe(offset);expect(r.body.document.inventory.knownActive).toBe(51);
   expect(r.body.document.statement.closingCents).toBe(6000);return r.body;
  };
  const old0=await reviewPage(0),old1=await reviewPage(25,old0.snapshot),old2=await reviewPage(50,old0.snapshot);
  expect([old0,old1,old2].map(x=>x.document.inventory.lines.length)).toEqual([25,25,1]);
  expect(old0.document.inventory.nextOffset).toBe(25);expect(old1.document.inventory.nextOffset).toBe(50);expect(old2.document.inventory.nextOffset).toBeNull();
  expect(new Set([old0,old1,old2].flatMap(x=>x.document.inventory.lines.map((line:{sku:string})=>line.sku))).size).toBe(51);
  expect([old0,old1,old2].every(x=>x.snapshot===old0.snapshot)).toBe(true);
  const internalPreview=await api(page,tenant,operations+'/consignor-document-preview/'+archive.id+'?version='+archive.version);
  expect(internalPreview.status).toBe(200);expect(internalPreview.body.inventory.knownActive).toBe(51);
  expect(internalPreview.body.inventory.lines).toHaveLength(25);expect(internalPreview.body.allStockLines).toBeUndefined();
  const makeRelease=(p:typeof old0,reviews:Array<{offset:number;proof:string}>)=>({...pair,action:'release',
    consignorId:p.consignorId,consignorVersion:p.consignorVersion,sourceDigest:p.sourceDigest,snapshot:p.snapshot,
    membershipId:p.recipient.membershipId,accessId:p.recipient.accessId,priorGrantId:p.priorGrantId,reviewedPages:reviews,confirmed:true});
  const proofs=[old0,old1,old2].map((r,n)=>({offset:n*25,proof:r.pageProof}));
  expect((await api(page,tenant,portal+'/admin','POST',makeRelease(old0,proofs.slice(0,1)))).status).toBe(409);
  expect((await api(page,tenant,portal+'/admin','POST',makeRelease(old0,[proofs[0],proofs[0],proofs[2]]))).status).toBe(409);
  expect((await api(page,tenant,portal+'/admin','POST',makeRelease(old0,[proofs[0],{offset:25,proof:'0'.repeat(64)},proofs[2]]))).status).toBe(409);

  await check();await expect(desk.getByText(/Showing 1–25 of 51/)).toBeVisible();
  await expect(desk.getByRole('button',{name:'Release exact consignor document'})).toBeDisabled();
  await desk.getByRole('button',{name:'Mark this stock page reviewed'}).click();
  await expect(desk.getByText(/Reviewed 1 of 3 stock pages/)).toBeVisible();
  await desk.getByRole('button',{name:'Next stock page'}).click();
  await expect(desk.getByText(/Showing 26–50 of 51/)).toBeVisible();
  await desk.getByRole('button',{name:'Mark this stock page reviewed'}).click();
  await expect(desk.getByText(/Reviewed 2 of 3 stock pages/)).toBeVisible();
  // A legitimate stock change on another page invalidates the full snapshot.
  await stage(added[0],'on_floor');
  await desk.getByRole('button',{name:'Next stock page'}).click();
  await expect(desk.getByRole('status')).toContainText('Previous page reviews cleared');
  await expect(desk.getByText(/Showing 26–50 of 51/)).toHaveCount(0);
  expect((await api(page,tenant,portal+'/admin','POST',makeRelease(old0,proofs))).status).toBe(409);
  expect((await api(page,tenant,reviewPath+'&offset=50&snapshot='+old0.snapshot)).status).toBe(409);

  const current0=await reviewPage(0),current1=await reviewPage(25,current0.snapshot),current2=await reviewPage(50,current0.snapshot);
  expect(current0.snapshot).not.toBe(old0.snapshot);
  const nowProofs=[current0,current1,current2].map((r,n)=>({offset:n*25,proof:r.pageProof}));
  expect(nowProofs).not.toEqual(proofs);
  const wideBefore=await wideSource();
  await check();await expect(desk.getByText(/Reviewed 0 of 3 stock pages/)).toBeVisible();
  for(const [n,range] of [[0,'1–25'],[1,'26–50'],[2,'51–51']] as const){
   await expect(desk.getByText(new RegExp('Showing '+range+' of 51'))).toBeVisible();
   await expect(desk.getByRole('button',{name:'Release exact consignor document'})).toBeDisabled();
   await desk.getByRole('button',{name:'Mark this stock page reviewed'}).click();
   await expect(desk.getByText(new RegExp('Reviewed '+(n+1)+' of 3 stock pages'))).toBeVisible();
   if(n<2)await desk.getByRole('button',{name:'Next stock page'}).click();
  }
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Release exact consignor document'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact document authorization released');
  const wideGrant=(await read()).body.grant;expect(wideGrant.snapshot).toBe(current0.snapshot);
  const pinned=(g:{snapshot:string;grantId:string},offset:number)=>portal+'?'+new URLSearchParams({offset:String(offset),snapshot:g.snapshot,grantId:g.grantId});
  for(const pageNo of [0,25,50]){
   const ownerPage=await api(customer,tenant,pinned(wideGrant,pageNo));
   expect(ownerPage.status).toBe(200);expect(ownerPage.cache).toBe('private, no-store');
   expect(ownerPage.body.grant.document).toEqual([current0,current1,current2][pageNo/25].document);
   expect((await api(other,tenant,pinned(wideGrant,pageNo))).body.grant).toBeNull();
   expect(JSON.stringify(ownerPage.body.grant)).not.toMatch(/PRIVATE-CONSIGNOR-REFERENCE|FOREIGN-TAG|PRIVATE-SOLD-TAG/);
  }
  expect((await api(customer,tenant,pinned({...wideGrant,grantId:randomUUID()},50))).body.grant).toBeNull();
  expect((await api(customer,tenant,pinned({...wideGrant,snapshot:'0'.repeat(64)},50))).body.grant).toBeNull();
  expect((await api(customer,tenant,pinned(wideGrant,75))).body.grant).toBeNull();
  // Durable complete proof counts and aggregate digest, without retaining the
  // sensitive page payload or modifying any original financial or stock row.
  const receipt=(await pg.query<{data:Record<string,unknown>}>('SELECT data FROM module_workflow_items WHERE id=$1 AND tenant_id=$2',[wideGrant.grantId,tenant])).rows[0].data;
  expect(receipt.reviewedPageCount).toBe(3);expect(receipt.reviewedStockCount).toBe(51);expect(receipt.reviewedPagesDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(await wideSource()).toEqual(wideBefore);

  await customer.goto(app+'/app');await expect(entry.getByRole('link',{name:'Open my consignor statement and stock'})).toBeVisible();
  await entry.getByRole('link',{name:'Open my consignor statement and stock'}).click();
  await customer.getByRole('button',{name:'Check my current document'}).click();
  await expect(doc.getByText(/Showing 1–25 of 51/)).toBeVisible();
  await doc.getByRole('button',{name:'Next stock page'}).click();await expect(doc.getByText(/Showing 26–50 of 51/)).toBeVisible();
  await doc.getByRole('button',{name:'Next stock page'}).click();await expect(doc.getByText(/Showing 51–51 of 51/)).toBeVisible();
  await expect(doc.getByRole('button',{name:'Next stock page'})).toHaveCount(0);
  await expect(doc.getByText('Balance at period close: $60.00',{exact:true})).toBeVisible();
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Revoke exact consignor document'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact document access revoked');
  expect((await api(customer,tenant,pinned(wideGrant,50))).body.grant).toBeNull();
  expect((await api(customer,tenant,portal+'?entry=1')).body.active).toBe(0);
  // The still-visible last page cannot navigate to another stale page.
  await expect(doc).toHaveCount(0,{timeout:20_000});
  const afterRevoke=await reviewPage(0);
  const afterRevoke1=await reviewPage(25,afterRevoke.snapshot),afterRevoke2=await reviewPage(50,afterRevoke.snapshot);
  const releaseWideAgain=makeRelease(afterRevoke,[afterRevoke,afterRevoke1,afterRevoke2].map((r,n)=>({offset:n*25,proof:r.pageProof})));
  const renewed=await api(page,tenant,portal+'/admin','POST',releaseWideAgain);
  expect(renewed.status,JSON.stringify(renewed.body)).toBe(200);
  const newWide=(await read()).body.grant;expect(newWide.grantId).not.toBe(wideGrant.grantId);
  expect((await api(customer,tenant,pinned(wideGrant,25))).body.grant).toBeNull();
  await customer.getByRole('button',{name:'Check my current document'}).click();
  await expect(doc.getByText(/Showing 1–25 of 51/)).toBeVisible();
  await doc.getByRole('button',{name:'Next stock page'}).click();
  await expect(doc.getByText(/Showing 26–50 of 51/)).toBeVisible();
  await stage(added[1],'on_floor');
  await doc.getByRole('button',{name:'Next stock page'}).click();
  await expect(customer.getByRole('status')).toContainText('No current consignor document');
  await expect(doc).toHaveCount(0);
  expect((await api(customer,tenant,pinned(newWide,50))).body.grant).toBeNull();
  expect((await api(customer,tenant,portal+'?entry=1')).body.active).toBe(0);

  // The existing full-inventory 500-row bound is still enforced; no first
  // page or partial authorization can be prepared when 501 rows are active.
  await pg.query(`INSERT INTO module_workflow_items(id,tenant_id,module_slug,item_type,title,status,created_by_user_id,data)
   SELECT gen_random_uuid(),$1,'consignment','industry_v1:stock_item','Synthetic cap item','received',$2,
   jsonb_build_object('consignorId',$3::text,'sku','CAP-'||n,'askingPriceCents',1000)
   FROM generate_series(1,450) n`,[tenant,manager.id,party.id]);
  const overflow=await api(page,tenant,portal+'/admin?'+new URLSearchParams(Object.entries({...pair,recipientId:neighbor.id}).map(([k,v])=>[k,String(v)])));
  expect(overflow.status).toBe(409);expect(overflow.body.document).toBeUndefined();
  const legacyPreview=await api(page,tenant,operations+'/consignor-document-preview/'+archive.id+'?version='+archive.version);
  expect(legacyPreview.status).toBe(409);expect(legacyPreview.body.inventory).toBeUndefined();
  // CS-15: record a synthetic native batch outside this portal; release its
  // exact receipt only, independently of even the now-over-cap stock snapshot.
  if(process.env.OPERATOROS_CONSIGNOR_PAYOUT_HISTORY_ENABLED==='1'){
   const payoutPath=portal+'/payout-history',admin=payoutPath+'/admin',paidOn=new Date().toISOString().slice(0,10);
   const worksheet=await post('payout_worksheet','Synthetic original worksheet',{consignorId:party.id,statementId:archive.id});
   const payout=await post('recorded_batch_payout','Synthetic external record',{worksheetId:worksheet.id,externalPayoutRef:'PRIVATE-BATCH-REF-CS15',externalPaidOn:paidOn,recordedPayoutCents:6000,externalMethod:'external_transfer'});
   const payoutRows=()=>pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",[[archive.id,sold.id,worksheet.id,payout.id]]).then(r=>r.rows);
   const nativeBefore=await payoutRows();
   const own=()=>api(customer,tenant,payoutPath);expect((await own()).body.grants).toEqual([]);
   const payoutReview=()=>api(page,tenant,admin+'?'+new URLSearchParams(Object.entries(pair).map(([k,v])=>[k,String(v)])));
   const pReview=await payoutReview();expect(pReview.status,JSON.stringify(pReview.body)).toBe(200);expect(pReview.body).toMatchObject({state:'available',canRelease:true,receiptId:payout.id,document:{month,recordedOn:paidOn,recordedCents:6000,status:'recorded_external'}});
   const pRelease={...pair,action:'release',receiptId:payout.id,receiptDigest:pReview.body.receiptDigest,consignorId:pReview.body.consignorId,consignorVersion:pReview.body.consignorVersion,membershipId:pReview.body.recipient.membershipId,accessId:pReview.body.recipient.accessId,priorGrantId:null,commandId:randomUUID(),confirmed:true};
   expect((await api(page,tenant,admin,'POST',{...pRelease,receiptDigest:'0'.repeat(64)})).status).toBe(409);
   expect((await api(customer,tenant,admin,'POST',pRelease)).status).toBe(403);
   expect((await api(page,manager.home,admin,'POST',pRelease)).status).toBe(404);
   const otherRecipient=await api(page,tenant,admin+'?'+new URLSearchParams(Object.entries({...pair,recipientId:neighbor.id}).map(([k,v])=>[k,String(v)])));expect(otherRecipient.status).toBe(409);
   await page.reload();await page.getByRole('button',{name:'Settlements',exact:true}).click();await page.getByLabel('Show settlements for').selectOption(party.id);
   const payoutDesk=page.getByRole('region',{name:'Private recorded payout release'});
   const reviewPayout=async()=>{await payoutDesk.getByLabel('Verified payout recipient account ID').fill(owner.id);await payoutDesk.getByRole('button',{name:'Review recorded payout'}).click();};
   await reviewPayout();await expect(payoutDesk.getByText('Recorded amount: $60.00',{exact:true})).toBeVisible();await payoutDesk.getByRole('checkbox').check();
   let releaseWrites=0;let exactCommand:object|undefined;
   await page.route(app+admin,async route=>{if(route.request().method()!=='POST')return route.fallback();releaseWrites++;exactCommand=route.request().postDataJSON();const res=await route.fetch({url:webUrl+admin,maxRedirects:0,headers:{...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});expect(res.status()).toBe(200);await route.abort('failed');},{times:1});
   await payoutDesk.getByRole('button',{name:'Release exact recorded payout'}).click();await expect(payoutDesk.getByRole('status')).toHaveText('Exact recorded payout access released. Nothing was sent.');expect(releaseWrites).toBe(1);
   const firstPayout=await own();expect(firstPayout.status).toBe(200);expect(firstPayout.cache).toBe('private, no-store');expect(firstPayout.body.grants).toHaveLength(1);
   const grant=firstPayout.body.grants[0];expect(grant.document).toEqual({month,recordedOn:paidOn,recordedCents:6000,status:'recorded_external'});expect(Object.keys(grant).sort()).toEqual(['document','expiresAt','grantId']);
   for(const secret of [party.id,archive.id,sold.id,payout.id,worksheet.id,'PRIVATE-SOLD-TAG','PRIVATE-BATCH-REF-CS15','external_transfer','closingCents','receiptDigest','worksheetLines',emails[0]])expect(JSON.stringify(firstPayout.body)).not.toContain(secret);
   expect((await api(other,tenant,payoutPath)).body.grants).toEqual([]);expect((await api(page,tenant,admin,'POST',exactCommand)).body.grantId).toBe(grant.grantId);
   await customer.goto(app+'/app');const payoutEntry=customer.getByRole('region',{name:'My recorded payout history'});await expect(payoutEntry.getByRole('link',{name:'Open my recorded payouts'})).toBeVisible();
   await payoutEntry.getByRole('link',{name:'Open my recorded payouts'}).click();const history=customer.getByRole('region',{name:'Shared recorded payout history'});await expect(history.getByText('Recorded amount: $60.00',{exact:true})).toBeVisible();
   expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);expect(await customer.getByRole('article',{name:'Shared consignor document'}).count()).toBe(0);
   if(process.env.OPERATOROS_CONSIGNOR_STATEMENT_HISTORY_ENABLED==='1'){
    const cross=portal+'/history-crosswalk',archiveAdmin=portal+'/statement-history/admin';expect((await api(customer,tenant,cross)).body.pairs).toEqual([]);
    const review=await api(page,tenant,archiveAdmin+'?'+new URLSearchParams(Object.entries(pair).map(([k,v])=>[k,String(v)])));expect(review.status).toBe(200);
    const a=review.body;const released=await api(page,tenant,archiveAdmin,'POST',{...pair,action:'release',receiptId:a.receiptId,receiptDigest:a.receiptDigest,consignorId:a.consignorId,consignorVersion:a.consignorVersion,membershipId:a.recipient.membershipId,accessId:a.recipient.accessId,priorGrantId:a.priorGrantId,commandId:randomUUID(),confirmed:true});expect(released.status).toBe(200);
    const both=await api(customer,tenant,cross);expect(both.status).toBe(200);expect(both.body.pairs).toHaveLength(1);const matched=both.body.pairs[0];expect(matched.payoutGrantId).toBe(grant.grantId);expect(matched.statement.month).toBe(month);expect(matched.statement.closingCents).toBe(6000);expect(matched.payout).toEqual(grant.document);
    for(const secret of [party.id,archive.id,sold.id,payout.id,worksheet.id,'PRIVATE-BATCH-REF-CS15','receiptDigest','worksheetLines',emails[0]])expect(JSON.stringify(both.body)).not.toContain(secret);expect((await api(other,tenant,cross)).body.pairs).toEqual([]);
    const crossUi=customer.getByRole('region',{name:'My matched historical statements and payout records'});await crossUi.getByRole('button',{name:'Check my matching historical records'}).click();await expect(crossUi.getByText('Historical closing balance: $60.00')).toBeVisible();await expect(crossUi.getByText('Exact linked archived period '+month)).toBeVisible();
    await pg.query("UPDATE module_workflow_items SET data=data||jsonb_build_object('recordedPayoutCents',6100) WHERE id=$1 AND tenant_id=$2",[payout.id,tenant]);expect((await api(customer,tenant,cross)).body.pairs).toEqual([]);await pg.query('UPDATE module_workflow_items SET data=$1 WHERE id=$2 AND tenant_id=$3',[payout.data,payout.id,tenant]);expect((await api(customer,tenant,cross)).body.pairs).toHaveLength(1);
    const revoke=await api(page,tenant,archiveAdmin,'POST',{action:'revoke',statementId:archive.id,recipientId:owner.id,grantId:matched.archiveGrantId,expectedVersion:1,confirmed:true});expect(revoke.status).toBe(200);expect((await api(customer,tenant,cross)).body.pairs).toEqual([]);expect((await own()).body.grants).toHaveLength(1);await expect(crossUi.getByText('Exact linked archived period '+month)).toHaveCount(0,{timeout:20000});
   }
   // Current receipt or retained settled item changes withhold this historical projection.
   await pg.query("UPDATE module_workflow_items SET data=data||jsonb_build_object('recordedPayoutCents',6100) WHERE id=$1 AND tenant_id=$2",[payout.id,tenant]);expect((await own()).body.grants).toEqual([]);
   await pg.query('UPDATE module_workflow_items SET data=$1 WHERE id=$2 AND tenant_id=$3',[payout.data,payout.id,tenant]);expect((await own()).body.grants).toHaveLength(1);
   const originalGrant=(await pg.query<{data:object}>('SELECT data FROM module_workflow_items WHERE id=$1 AND tenant_id=$2',[grant.grantId,tenant])).rows[0].data;
   const past=Date.now()-8*86400000;await pg.query("UPDATE module_workflow_items SET data=data||jsonb_build_object('releasedAt',$1::text,'expiresAt',$2::text) WHERE id=$3 AND tenant_id=$4",[new Date(past).toISOString(),new Date(past+7*86400000).toISOString(),grant.grantId,tenant]);expect((await own()).body.grants).toEqual([]);
   await pg.query('UPDATE module_workflow_items SET data=$1 WHERE id=$2 AND tenant_id=$3',[originalGrant,grant.grantId,tenant]);
   await reviewPayout();await expect(payoutDesk.getByText(/Authorization: released/)).toBeVisible();await payoutDesk.getByRole('checkbox').check();await payoutDesk.getByRole('button',{name:'Revoke recorded payout access'}).click();await expect(payoutDesk.getByRole('status')).toHaveText('Exact recorded payout access revoked.');
   expect((await own()).body.grants).toEqual([]);await expect(history).toHaveCount(0,{timeout:20_000});
   const next=(await payoutReview()).body;const again=await api(page,tenant,admin,'POST',{...pRelease,receiptDigest:next.receiptDigest,priorGrantId:next.priorGrantId,commandId:randomUUID()});expect(again.status).toBe(200);expect(again.body.grantId).not.toBe(grant.grantId);
   expect((await own()).body.grants).toHaveLength(1);
   await pg.query('DELETE FROM tenant_users WHERE tenant_id=$1 AND user_id=$2',[tenant,owner.id]);await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'viewer')",[tenant,owner.id]);
   const denied=await own();expect([200,404]).toContain(denied.status);if(denied.status===200)expect(denied.body.grants).toEqual([]);
   expect(await payoutRows()).toEqual(nativeBefore);
  }
  // Independent statement-history purpose, not a relaxed stock or payout grant.
  if(process.env.OPERATOROS_CONSIGNOR_STATEMENT_HISTORY_ENABLED==='1'){
   const historyPath=portal+'/statement-history',admin=historyPath+'/admin';
   const correctedMonth=utc(-2,1).slice(0,7);
   const correction=await post('period_adjustment','Documented synthetic correction',{consignorId:party.id,statementId:archive.id,saleId:sold.id,
    adjustmentCents:275,externalDate:saleDay,reference:'PRIVATE-ARCHIVE-CORRECTION',reason:'Synthetic exact source evidence'});
   const corrected=await post('period_statement','Corrected historical archive',{consignorId:party.id,month:correctedMonth});
   expect(corrected.data.closingCents).toBe(6275);expect(corrected.data.adjustmentCents).toBe(275);
   const native=()=>pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",[[archive.id,corrected.id,correction.id,sold.id]]).then(r=>r.rows);
   const original=await native();
   const own=()=>api(customer,tenant,historyPath);
   expect((await own()).body.grants).toEqual([]);
   const historyReview=async(row:Row,recipientId=owner.id)=>api(page,tenant,admin+'?'+new URLSearchParams({statementId:row.id,statementVersion:String(row.version),recipientId}));
   const oldReview=await historyReview(archive);expect(oldReview.status,JSON.stringify(oldReview.body)).toBe(200);
   const payload=(row:Row,r:typeof oldReview.body)=>({statementId:row.id,statementVersion:row.version,recipientId:owner.id,action:'release',receiptId:r.receiptId,receiptDigest:r.receiptDigest,consignorId:r.consignorId,consignorVersion:r.consignorVersion,membershipId:r.recipient.membershipId,accessId:r.recipient.accessId,priorGrantId:r.priorGrantId,commandId:randomUUID(),confirmed:true});
   const oldCommand=payload(archive,oldReview.body);
   const saved=await Promise.all([api(page,tenant,admin,'POST',oldCommand),api(page,tenant,admin,'POST',oldCommand)]);
   expect(saved.map(r=>r.status)).toEqual([200,200]);expect(saved[0].body).toEqual(saved[1].body);
   const ready=await historyReview(corrected);expect(ready.status,JSON.stringify(ready.body)).toBe(200);expect(ready.body.document.adjustmentCents).toBe(275);
   const exact=payload(corrected,ready.body);
   expect((await api(page,tenant,admin,'POST',{...exact,receiptDigest:'0'.repeat(64)})).status).toBe(409);
   expect((await api(customer,tenant,admin,'POST',exact)).status).toBe(403);
   expect((await api(page,manager.home,admin,'POST',exact)).status).toBe(404);
   expect((await historyReview(corrected,neighbor.id)).status).toBe(409);
   await page.reload();await page.getByRole('button',{name:'Settlements',exact:true}).click();await page.getByLabel('Show settlements for').selectOption(party.id);
   const correctedRow=page.getByRole('article').filter({has:page.getByText('Closed '+correctedMonth,{exact:true})});
   const archiveDesk=correctedRow.getByRole('region',{name:'Private archived statement release'});
   const reviewArchive=async()=>{await archiveDesk.getByLabel('Verified statement recipient account ID').fill(owner.id);await archiveDesk.getByRole('button',{name:'Review archived statement'}).click();};
   await reviewArchive();await expect(archiveDesk.getByText('Recorded adjustments: $2.75',{exact:true})).toBeVisible();await archiveDesk.getByRole('checkbox').check();
   let writes=0;
   await page.route(app+admin,async route=>{if(route.request().method()!=='POST')return route.fallback();writes++;const res=await route.fetch({url:webUrl+admin,maxRedirects:0,headers:{...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});expect(res.status()).toBe(200);await route.abort('failed');},{times:1});
   await archiveDesk.getByRole('button',{name:'Release exact archived statement'}).click();await expect(archiveDesk.getByRole('status')).toHaveText('Exact archived statement access released. Nothing was sent.');expect(writes).toBe(1);
   const all=await own();expect(all.status).toBe(200);expect(all.cache).toBe('private, no-store');expect(all.body.grants).toHaveLength(2);
   const originalGrant=all.body.grants[0];
   const ordinaryRecords=await api(page,tenant,operations);expect(ordinaryRecords.status).toBe(200);expect(JSON.stringify(ordinaryRecords.body)).not.toContain(originalGrant.grantId);
   expect(originalGrant.document).toMatchObject({month:correctedMonth,openingCents:6000,adjustmentCents:275,closingCents:6275});
   for(const secret of [party.id,archive.id,corrected.id,sold.id,correction.id,'PRIVATE-ARCHIVE-CORRECTION','PRIVATE-SOLD-TAG','ACTIVE-TAG-ONE','receiptDigest','sourceDigest',emails[0]])expect(JSON.stringify(all.body)).not.toContain(secret);
   expect((await api(other,tenant,historyPath)).body.grants).toEqual([]);
   expect((await api(customer,tenant,portal)).body.grant).toBeNull();
   await customer.goto(app+'/app');const archiveEntry=customer.getByRole('region',{name:'My archived statement history'});await expect(archiveEntry.getByRole('link',{name:'Open my archived statements'})).toBeVisible();
   await archiveEntry.getByRole('link',{name:'Open my archived statements'}).click();const history=customer.getByRole('region',{name:'Shared archived statement history'});await expect(history.getByText('Balance at historical period close: $62.75',{exact:true})).toBeVisible();
   expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
   // Active stock changes cannot invalidate a separately authorized immutable historical source.
   await stage(added[2],'on_floor');expect((await own()).body.grants).toEqual(all.body.grants);
   await pg.query("UPDATE module_workflow_items SET data=data||jsonb_build_object('adjustmentCents',300) WHERE id=$1 AND tenant_id=$2",[correction.id,tenant]);
   expect((await own()).body.grants.map((g:{document:{month:string}})=>g.document.month)).toEqual([month]);
   await pg.query('UPDATE module_workflow_items SET data=$1 WHERE id=$2 AND tenant_id=$3',[correction.data,correction.id,tenant]);expect((await own()).body.grants).toEqual(all.body.grants);
   const originalData=(await pg.query<{data:object}>('SELECT data FROM module_workflow_items WHERE id=$1 AND tenant_id=$2',[originalGrant.grantId,tenant])).rows[0].data;
   const past=Date.now()-8*86400000;await pg.query("UPDATE module_workflow_items SET data=data||jsonb_build_object('releasedAt',$1::text,'expiresAt',$2::text) WHERE id=$3 AND tenant_id=$4",[new Date(past).toISOString(),new Date(past+7*86400000).toISOString(),originalGrant.grantId,tenant]);expect((await own()).body.grants).toHaveLength(1);
   await pg.query('UPDATE module_workflow_items SET data=$1 WHERE id=$2 AND tenant_id=$3',[originalData,originalGrant.grantId,tenant]);
   await reviewArchive();await expect(archiveDesk.getByText(/Authorization: released/)).toBeVisible();await archiveDesk.getByRole('checkbox').check();await archiveDesk.getByRole('button',{name:'Revoke archived statement access'}).click();await expect(archiveDesk.getByRole('status')).toHaveText('Exact archived statement access revoked.');
   expect((await own()).body.grants).toHaveLength(1);
   // Restore the previously withdrawn archive independently, then withdraw the two exact selected grants together.
   const reissue=await historyReview(corrected);expect((await api(page,tenant,admin,'POST',payload(corrected,reissue.body))).status).toBe(200);expect((await own()).body.grants).toHaveLength(2);
   const offboard=page.getByText('Withdraw several archived statement authorizations',{exact:true});await offboard.click();
   await page.getByLabel('Exact previous statement recipient account ID').fill(owner.id);await page.getByRole('button',{name:'Review current archived statement authorizations'}).click();
   const group=page.getByRole('region',{name:'Exact archived statement authorizations'});await expect(group.getByText('2 currently active records')).toBeVisible();await group.getByRole('checkbox').nth(0).check();await group.getByRole('checkbox').nth(1).check();await group.getByRole('checkbox').nth(2).check();await group.getByRole('button',{name:'Revoke selected archived statements'}).click();
   await expect(page.getByText('Confirmed 2 selected archived statement authorizations were revoked. Other access and financial records are untouched.')).toBeVisible();expect((await own()).body.grants).toEqual([]);
   await pg.query('DELETE FROM tenant_users WHERE tenant_id=$1 AND user_id=$2',[tenant,owner.id]);await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'viewer')",[tenant,owner.id]);
   const denied=await own();expect([200,404]).toContain(denied.status);if(denied.status===200)expect(denied.body.grants).toEqual([]);
   expect(await native()).toEqual(original);
  }

 }finally{
  try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
  finally{if(connected)await pg.end();await ownerContext.close();await neighborContext.close();}
 }
});
