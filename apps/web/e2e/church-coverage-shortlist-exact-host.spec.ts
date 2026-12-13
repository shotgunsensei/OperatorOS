import { expect,test,type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';

type FixturePg={
  connect():Promise<void>;end():Promise<void>;
  query<Row=unknown>(text:string,values?:unknown[]):Promise<{rows:Row[];rowCount:number|null}>;
};
const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>FixturePg};
const app='https://app.operatoros.net',auth='https://auth.operatoros.net';
const slug='church-ops',ops='/api/modules/'+slug+'/industry-operations',self=ops+'/volunteer-self';
const managerRoute=app+'/app/apps/'+slug;
type Row={id:string;kind:string;status:string;version:number;data:Record<string,unknown>};

async function login(page:Page,root:string,email:string,password:string){
  await page.goto(root+'/app');
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  await page.getByTestId('button-login').click();
  await expect(page).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
  await expect.poll(async()=>(await page.context().cookies(app)).some(cookie=>cookie.name==='operatoros_session')).toBe(true);
  await expect.poll(()=>new URL(page.url()).searchParams.has('code')).toBe(false);
}
async function json(page:Page,tenant:string,path:string,method='GET',body?:unknown){
  return page.evaluate(async input=>{
    const res=await fetch(input.path,{method:input.method,credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':input.tenant,...(input.body?{'Content-Type':'application/json'}:{})},
      ...(input.body?{body:JSON.stringify(input.body)}:{})});
    return {status:res.status,body:await res.json()};
  },{tenant,path,method,body});
}
const phone={width:390,height:844};
const skinny=(page:Page)=>expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
const exactPath=(path:string)=>(response:{url():string;request():{method():string}})=>
  new URL(response.url()).origin===app&&new URL(response.url()).pathname===path&&response.request().method()==='POST';

test('Exact-host Church manager fills reviewed coverage; only the assigned adult confirms and manager reload sees both receipts',async({page,context,browser,request})=>{
  test.setTimeout(150_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const addresses=['manager','own','other'].map(role=>'church-shortlist-'+role+'-'+randomUUID()+'@example.test');
  const password='Church-Shortlist-Disposable-519!';
  for(const [index,email] of addresses.entries()){
    const res=await request.post(apiUrl+'/v1/auth/register',{headers:{
      host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':'10.78.37.'+(31+index),
    },data:{email,password,name:'Synthetic coverage account '+index}});
    expect(res.status(),await res.text()).toBe(202);
  }
  const pg=new Client({connectionString:database.url});
  const ownContext=await browser.newContext({viewport:phone}),otherContext=await browser.newContext({viewport:phone});
  await page.setViewportSize(phone);
  await pg.connect();
  let promoted=false,moduleId:string|undefined;
  try{
    // This is a network allowlist, not a mock: all allowed calls continue to the real compiled local exact-host stack.
    const permitted=new Set([rootUrl,app,auth]);
    for(const [index,c] of [context,ownContext,otherContext].entries())await c.route('**/*',route=>{
      if(!permitted.has(new URL(route.request().url()).origin))return route.abort();
      return route.continue({headers:{...route.request().headers(),'x-forwarded-for':'10.78.37.'+(31+index)}});
    });
    const identities=await pg.query<{id:string;email:string;current_tenant_id:string}>(
      'SELECT id,email,current_tenant_id FROM users WHERE email=ANY($1)',[addresses]);
    expect(identities.rows).toHaveLength(3);
    const [manager,assignee,unrelated]=addresses.map(email=>identities.rows.find(row=>row.email===email)!);
    const tenant=manager.current_tenant_id;
    const module=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND archived_at IS NULL',[slug]);
    expect(module.rows).toHaveLength(1);
    moduleId=module.rows[0].id;
    if(module.rows[0].status==='coming_soon'){
      const changed=await pg.query("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon'",[moduleId]);
      promoted=changed.rowCount===1;
    }
    await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES ($1,$2,'enabled','admin',false)",[tenant,moduleId]);
    for(const member of [assignee,unrelated]){
      await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'member')",[tenant,member.id]);
      await pg.query("UPDATE users SET current_tenant_id=$1 WHERE id=$2",[tenant,member.id]);
    }
    await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES ($1,$2,$3,'manager')",[tenant,manager.id,moduleId]);
    const ordinary=await pg.query("SELECT id FROM tenant_user_module_access WHERE tenant_id=$1 AND module_id=$2 AND user_id IN ($3,$4)",
      [tenant,moduleId,assignee.id,unrelated.id]);
    expect(ordinary.rows).toHaveLength(0);
    await login(page,rootUrl,addresses[0],password);
    await page.evaluate(id=>localStorage.setItem('activeTenantId',id),tenant);
    async function record(kind:string,title:string,data:Record<string,unknown>):Promise<Row>{
      const res=await json(page,tenant,ops,'POST',{kind,title,data});
      expect(res.status,JSON.stringify(res.body)).toBe(201);
      return res.body as Row;
    }
    const time='23:30',location='Synthetic hall',serviceName='Synthetic shortlisted overnight service';
    const assignedName='Synthetic eligible adult',blockedName='Synthetic unavailable adult',otherName='Synthetic unrelated adult';
    const roleName='Synthetic sound desk',otherRoleName='Synthetic unrelated usher role';
    const baseDate=new Date(Date.now()+7*86_400_000);
    const date=baseDate.toISOString().slice(0,10),nextDay=new Date(baseDate.valueOf()+86_400_000).toISOString().slice(0,10);
    const campus=await record('church_campus','Synthetic staffed campus',{code:'EAST',timeZone:'America/New_York'});
    const series=await record('church_service_series','Synthetic late service series',{campusId:campus.id});
    await record('church_series_version','Synthetic exact late schedule',{
      seriesId:series.id,effectiveFrom:date,weeklyDay:String(baseDate.getUTCDay()),time,durationMinutes:'90',location,serviceName,
    });
    const preview=await json(page,tenant,ops+'/campus-schedule/preview','POST',{seriesId:series.id,date});
    expect(preview.status,JSON.stringify(preview.body)).toBe(200);
    const materialized=await json(page,tenant,ops+'/campus-schedule/materialize','POST',{seriesId:series.id,date,digest:preview.body.review.digest});
    expect(materialized.status,JSON.stringify(materialized.body)).toBe(200);
    const serviceId=materialized.body.serviceId as string;
    const code='SOUND-DESK';
    const target=await record('coverage',roleName,{serviceId,assignment:'',volunteerId:'',handoff:'Private staff handoff',qualificationCode:code});
    const otherRole=await record('coverage',otherRoleName,{serviceId,assignment:'',volunteerId:'',handoff:'Private unrelated handoff'});
    const ready=await record('volunteer',assignedName,{team:'Sound',roleNotes:'Private eligible roster notes'});
    const blocked=await record('volunteer',blockedName,{team:'Sound',roleNotes:'Private unavailable roster notes'});
    const other=await record('volunteer',otherName,{team:'Door',roleNotes:'Private unrelated roster notes'});
    for(const [index,volunteer] of [ready,blocked].entries()){
      await record('volunteer_qualification','Synthetic role proof',{volunteerId:volunteer.id,code,from:date,through:nextDay,
        proofRef:'QF-EXACTSYN00'+index,adultAttestation:'verified'});
    }
    await record('volunteer_blackout','Synthetic unavailable next day',{volunteerId:blocked.id,from:nextDay,through:nextDay});
    const assignedOther=await json(page,tenant,ops+'/'+otherRole.id,'PATCH',{status:'assigned',expectedVersion:otherRole.version,
      data:{assignment:otherName,volunteerId:other.id}});
    expect(assignedOther.status,JSON.stringify(assignedOther.body)).toBe(200);
    for(const [userId,volunteerId] of [[assignee.id,ready.id],[unrelated.id,other.id]]){
      expect(await json(page,tenant,self+'/link','POST',{action:'link',userId,volunteerId})).toMatchObject({status:200,body:{linked:true}});
    }

    await page.goto(managerRoute);
    const serviceButton=page.getByRole('button',{name:date+' · '+time+' · '+serviceName,exact:true});
    await serviceButton.click();
    const article=page.getByRole('region',{name:'Coverage and handoff',exact:true}).getByRole('article')
      .filter({has:page.getByRole('heading',{name:roleName,exact:true})});
    await article.getByText('Compare eligible volunteers',{exact:true}).click();
    const options=article.getByRole('group',{name:'Candidates',exact:true});
    await options.getByRole('checkbox',{name:assignedName,exact:true}).check();
    await options.getByRole('checkbox',{name:blockedName,exact:true}).check();
    const [review]=await Promise.all([page.waitForResponse(exactPath(ops+'/coverage-shortlist/review')),
      article.getByRole('button',{name:'Check shortlist for this service',exact:true}).click()]);
    expect(review.status()).toBe(200);
    expect(review.headers()['cache-control']).toContain('no-store');
    expect(review.request().postDataJSON()).toMatchObject({serviceId,coverageId:target.id,coverageVersion:target.version});
    const reviewPayload=await review.json();
    expect(reviewPayload.candidates).toHaveLength(2);
    expect(reviewPayload.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({candidateId:ready.id,eligible:true,digest:expect.stringMatching(/^[a-f0-9]{64}$/)}),
      expect.objectContaining({candidateId:blocked.id,eligible:false}),
    ]));
    expect(JSON.stringify(reviewPayload)).not.toMatch(/QF-|Private|ushe?r role/i);
    const basis=review.request().postDataJSON() as {serviceVersion:number};
    await article.getByRole('button',{name:'Choose '+assignedName,exact:true}).click();
    await expect(article.getByRole('button',{name:'Choose '+blockedName,exact:true})).toHaveCount(0);
    const verify=article.getByRole('region',{name:'Review exact staffing assignment',exact:true});
    const commit=verify.getByRole('button',{name:'Assign reviewed volunteer',exact:true});
    await expect(commit).toBeDisabled();
    await verify.getByRole('checkbox',{name:'I verified this is an adult volunteer',exact:true}).check();
    const [assigned]=await Promise.all([page.waitForResponse(exactPath(ops+'/coverage-shortlist/assign')),commit.click()]);
    expect(assigned.status()).toBe(200);
    const assignmentReceipt=await assigned.json();
    expect(assignmentReceipt).toMatchObject({state:'recorded-awaiting-volunteer-confirmation',receiptId:expect.stringMatching(/^[a-f0-9-]{36}$/)});
    await expect(article.getByText('Awaiting confirmation · '+assignedName,{exact:true})).toBeVisible();
    await expect.poll(()=>article.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1);

    const unrelatedPage=await otherContext.newPage();
    await login(unrelatedPage,rootUrl,addresses[2],password);
    await unrelatedPage.goto(app+'/church-volunteer');
    await unrelatedPage.evaluate(id=>localStorage.setItem('activeTenantId',id),tenant);
    await unrelatedPage.getByRole('button',{name:'Load my assignments',exact:true}).click();
    await expect(unrelatedPage.getByRole('heading',{name:serviceName+': '+otherRoleName,exact:true})).toBeVisible();
    await expect(unrelatedPage.getByText(roleName,{exact:false})).toHaveCount(0);
    const unauthorized={
      coverageId:target.id,coverageVersion:target.version+1,serviceVersion:basis.serviceVersion,response:'accept',requestId:randomUUID(),
    };
    expect(await json(unrelatedPage,tenant,self+'/respond','POST',unauthorized)).toMatchObject({status:404});
    expect(await json(unrelatedPage,tenant,ops+'/coverage-shortlist/review','POST',review.request().postDataJSON()))
      .toMatchObject({status:403});
    expect(await json(unrelatedPage,tenant,ops)).toMatchObject({status:403});

    const volunteer=await ownContext.newPage();
    await login(volunteer,rootUrl,addresses[1],password);
    await volunteer.goto(app+'/church-volunteer');
    await volunteer.evaluate(id=>localStorage.setItem('activeTenantId',id),tenant);
    await volunteer.getByRole('button',{name:'Load my assignments',exact:true}).click();
    await expect(volunteer.getByRole('heading',{name:serviceName+': '+roleName,exact:true})).toBeVisible();
    await expect(volunteer.getByText(otherRoleName,{exact:false})).toHaveCount(0);
    await expect(volunteer.getByText('Private staff handoff',{exact:false})).toHaveCount(0);
    expect(await json(volunteer,tenant,ops)).toMatchObject({status:403});
    await volunteer.getByRole('button',{name:'Review acceptance',exact:true}).click();
    const [accepted]=await Promise.all([volunteer.waitForResponse(exactPath(self+'/respond')),
      volunteer.getByRole('button',{name:'Confirm acceptance',exact:true}).click()]);
    expect(accepted.status()).toBe(200);
    expect(accepted.request().postDataJSON()).toMatchObject({
      coverageId:target.id,coverageVersion:target.version+1,serviceVersion:basis.serviceVersion,response:'accept',
    });
    const ownReceipt=await accepted.json();
    expect(ownReceipt).toMatchObject({response:'accept',receiptId:expect.stringMatching(/^[a-f0-9-]{36}$/)});
    await expect(volunteer.getByRole('status').filter({hasText:'Assignment accepted.'})).toContainText(ownReceipt.receiptId);
    await volunteer.reload();
    await volunteer.getByRole('button',{name:'Load my assignments',exact:true}).click();
    await expect(volunteer.getByText(date+' at '+time+' · '+location+' · Confirmed',{exact:true})).toBeVisible();
    await skinny(volunteer);

    await page.reload();
    await serviceButton.click();
    await expect(article.getByText('Confirmed · '+assignedName,{exact:true})).toBeVisible();
    await expect(article.getByText('Compare eligible volunteers',{exact:true})).toHaveCount(0);
    const confirmed=await json(page,tenant,ops);
    expect(confirmed.status,JSON.stringify(confirmed.body)).toBe(200);
    const rows=confirmed.body.records as Row[];
    expect(rows.find(row=>row.id===target.id)).toMatchObject({version:target.version+2,status:'confirmed',data:{volunteerId:ready.id}});
    expect(rows.find(row=>row.id===otherRole.id)).toMatchObject({status:'assigned',data:{volunteerId:other.id}});
    expect(rows.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===target.id)).toEqual(expect.arrayContaining([
      expect.objectContaining({id:assignmentReceipt.receiptId,data:expect.objectContaining({source:'reviewed-staffing-shortlist',toStatus:'assigned'})}),
      expect.objectContaining({data:expect.objectContaining({source:'volunteer-self-accept',toStatus:'confirmed'})}),
    ]));
    expect(rows.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===target.id)).toHaveLength(2);
    const privateWitness=await pg.query<{id:string;created_by_user_id:string}>(
      "SELECT id,created_by_user_id FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:volunteer_self_receipt' AND data->>'coverageId'=$3",
      [tenant,slug,target.id]);
    expect(privateWitness.rows).toEqual([{id:ownReceipt.receiptId,created_by_user_id:assignee.id}]);
  }finally{
    await Promise.all([ownContext.close(),otherContext.close()]);
    try {if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[moduleId]);}
    finally{await pg.end();}
  }
});
