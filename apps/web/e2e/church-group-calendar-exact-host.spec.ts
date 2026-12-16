import { expect,test,type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';

type FixtureClient={connect():Promise<void>;end():Promise<void>;
  query<Row=unknown>(statement:string,values?:unknown[]):Promise<{rows:Row[];rowCount:number|null}>};
const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>FixtureClient};
const app='https://app.operatoros.net',auth='https://auth.operatoros.net',slug='church-ops';
const ops='/api/modules/'+slug+'/industry-operations';

async function json(page:Page,tenant:string,path:string,body?:unknown){
  return page.evaluate(async input=>{
    const response=await fetch(input.path,{method:input.body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':input.tenant,...(input.body?{'Content-Type':'application/json'}:{})},
      ...(input.body?{body:JSON.stringify(input.body)}:{})});
    return {status:response.status,body:await response.json()};
  },{tenant,path,body});
}
const exact=(route:string,method='POST')=>(res:{url():string;request():{method():string}})=>
  new URL(res.url()).origin===app&&new URL(res.url()).pathname===route&&res.request().method()===method;

test('Exact-host phone coordinator schedules one adult group meeting and its assigned leader sees the same record',async({page,context,request})=>{
  test.setTimeout(120_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const managerEmail='church-group-calendar-'+randomUUID()+'@example.test';
  const password='Church-Group-Calendar-Disposable-741!';
  const address='10.78.38.92';
  const otherLeaderEmail='church-group-calendar-other-leader-'+randomUUID()+'@example.test';
  const signup=await request.post(apiUrl+'/v1/auth/register',{headers:{
    host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':address,
  },data:{email:managerEmail,password,name:'Synthetic group coordinator'}});
  expect(signup.status(),await signup.text()).toBe(202);
  const otherLeaderSignup=await request.post(apiUrl+'/v1/auth/register',{headers:{
    host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':address,
  },data:{email:otherLeaderEmail,password,name:'Synthetic other adult leader'}});
  expect(otherLeaderSignup.status(),await otherLeaderSignup.text()).toBe(202);
  const pg=new Client({connectionString:database.url});
  await pg.connect();
  let promoted=false,moduleId:string|undefined;
  try{
    // Preserve genuine browser/API traffic; prevent all network access outside the mapped loopback stack.
    const origins=new Set([rootUrl,app,auth]);
    await context.route('**/*',route=>{
      if(!origins.has(new URL(route.request().url()).origin))return route.abort();
      return route.continue({headers:{...route.request().headers(),'x-forwarded-for':address}});
    });
    const users=await pg.query<{id:string;current_tenant_id:string}>('SELECT id,current_tenant_id FROM users WHERE email=$1',[managerEmail]);
    expect(users.rows).toHaveLength(1);
    const user=users.rows[0],tenant=user.current_tenant_id;
    const modules=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND archived_at IS NULL',[slug]);
    expect(modules.rows).toHaveLength(1);
    moduleId=modules.rows[0].id;
    if(modules.rows[0].status==='coming_soon'){
      const change=await pg.query("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon'",[moduleId]);
      promoted=change.rowCount===1;
    }
    await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES ($1,$2,'enabled','admin',false)",[tenant,moduleId]);
    await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES ($1,$2,$3,'manager')",[tenant,user.id,moduleId]);

    await page.setViewportSize({width:390,height:844});
    await page.goto(rootUrl+'/app');
    await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
    await page.getByTestId('input-email').fill(managerEmail);
    await page.getByTestId('input-password').fill(password);
    await page.getByTestId('button-login').click();
    await expect(page).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
    await expect.poll(async()=>(await context.cookies(app)).some(cookie=>cookie.name==='operatoros_session')).toBe(true);
    // The intermediate callback can scrub its code and set the cookie before leaving.
    // Only the final signed workspace may issue the fixture's single seed writes.
    await expect(page).toHaveURL(app+'/');
    await page.waitForLoadState('domcontentloaded');
    const identity=await json(page,tenant,'/api/auth/me');
    expect(identity).toMatchObject({status:200,body:{user:{id:user.id,email:managerEmail}}});
    await expect(page).toHaveURL(app+'/');
    expect(new URL(page.url()).searchParams.has('code')).toBe(false);
    await page.evaluate(selected=>localStorage.setItem('activeTenantId',selected),tenant);

    async function record(kind:string,title:string,data:Record<string,unknown>){
      const result=await json(page,tenant,ops,{kind,title,data});
      expect(result.status,JSON.stringify(result.body)).toBe(201);
      return result.body as {id:string;version:number;status:string;data:Record<string,unknown>};
    }
    const others=await pg.query<{id:string}>('SELECT id FROM users WHERE email=$1',[otherLeaderEmail]);
    expect(others.rows).toHaveLength(1);
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'member')",[tenant,others.rows[0].id]);
    const named=await record('church_small_group','Synthetic Tuesday adults',{leaderUserId:user.id});
    const other=await record('church_small_group','Synthetic separate adults',{leaderUserId:others.rows[0].id});
    const date=new Date(Date.now()+14*86_400_000).toISOString().slice(0,10);
    const time='09:30',title='Synthetic calendar meeting';

    await page.goto(app+'/app/apps/'+slug);
    await page.getByRole('button',{name:/Volunteer roster/}).click();
    await page.getByText('Adult small group coordination',{exact:true}).click();
    const group=page.getByRole('article',{name:'Synthetic Tuesday adults',exact:true});
    const form=group.getByRole('form',{name:'Schedule group meeting'});
    await form.getByLabel('Meeting title',{exact:true}).fill(title);
    await form.getByLabel('Date',{exact:true}).fill(date);
    await form.getByLabel('Local time',{exact:true}).fill(time);
    const [response]=await Promise.all([page.waitForResponse(exact(ops)),
      form.getByRole('button',{name:'Schedule meeting',exact:true}).click()]);
    expect(response.status(),await response.text()).toBe(201);
    const command={kind:'church_group_meeting',status:'planned',title,data:{groupId:named.id,date,time}};
    expect(response.request().postDataJSON()).toMatchObject(command);
    const meeting=await response.json();
    expect(meeting).toMatchObject({...command,tenantId:tenant,version:1});
    await expect(group.getByRole('status')).toContainText('Meeting scheduled: '+title);
    await expect(group.getByRole('list',{name:'Saved group meetings'})).toContainText(title+' · '+date+' at '+time+' · Planned');
    await expect(form.getByLabel('Meeting title',{exact:true})).toHaveValue('');
    await expect(page.getByRole('article',{name:'Synthetic separate adults',exact:true})).not.toContainText(title);

    // Use actual signed leader workspace, not the administrator's generic record list.
    await page.goto(app+'/church-small-groups');
    const base=ops+'/small-groups';
    await page.getByRole('button',{name:'Load my groups',exact:true}).click();
    await page.getByRole('button',{name:'Synthetic Tuesday adults',exact:true}).click();
    await expect(page.getByRole('button',{name:title+' · '+date+' at '+time,exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Synthetic separate adults',exact:true})).toHaveCount(0);
    expect(await json(page,tenant,base+'/'+named.id+'/'+meeting.id)).toMatchObject({
      status:200,body:{meeting:{id:meeting.id,title,date,time,status:'planned',version:1}},
    });
    expect((await json(page,tenant,base+'/'+other.id)).status).toBe(404);
    expect((await json(page,tenant,base+'/'+other.id+'/'+meeting.id)).status).toBe(404);
    const stored=await pg.query<{id:string;version:number;data:unknown}>(
      "SELECT id,version,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:church_group_meeting' AND deleted_at IS NULL",
      [tenant,slug]);
    expect(stored.rows).toEqual([{id:meeting.id,version:1,data:command.data}]);
  } finally {
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[moduleId]);}
    finally{await pg.end();}
  }
});
