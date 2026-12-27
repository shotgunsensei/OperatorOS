import { expect, test } from '@playwright/test';
import { createCipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import https from 'node:https';
import { Client } from 'pg';
import { assertLocalBrowserTestEnvironment, assertLocalProxyEnvironment } from '../../../scripts/parity/lib/database.mjs';
import { CALLCOMMAND_PROVIDER_CALLBACK_HOST as host, CALLCOMMAND_PROVIDER_CALLBACK_PATHS as paths } from '../../../packages/modules/callcommand-provider-callbacks.mjs';

// These requests never resolve a public DNS name or follow redirects. Connect
// to the guarded loopback TLS proxy while preserving the canonical Host/SNI.
function localRequest(hostname:string,path:string,method:string,form:Record<string,string>={},signature?:string) {
  const target=assertLocalProxyEnvironment(process.env);
  const body=method==='POST'?new URLSearchParams(form).toString():'';
  return new Promise<{status:number;type:string;location:string;body:string}>((resolve,reject)=>{
    const request=https.request({hostname:target.host,port:target.port,servername:hostname,rejectUnauthorized:false,
      method,path,headers:{host:hostname,...(method==='POST'?{'content-type':'application/x-www-form-urlencoded','content-length':Buffer.byteLength(body)}:{}),
        ...(signature?{'x-twilio-signature':signature}:{})}},response=>{
      let text='';response.setEncoding('utf8');response.on('data',chunk=>{text+=chunk;});
      response.on('end',()=>resolve({status:response.statusCode??0,type:String(response.headers['content-type']??''),location:String(response.headers.location??''),body:text}));
    });
    request.setTimeout(10_000,()=>request.destroy(new Error('Local callback probe timed out')));
    request.on('error',reject);request.end(body);
  });
}

test('exact canonical provider callbacks reach actual signature verification and return TwiML, without widening SSO bypass',async()=>{
  const {database}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const user=randomUUID(),tenant=randomUUID(),secret=randomUUID(),account=randomUUID(),channel=randomUUID(),profile=randomUUID();
  const accountSid=`AC${randomBytes(16).toString('hex')}`,token=randomBytes(24).toString('hex');
  const inputKey=String(process.env.SHARED_SECRET_ENCRYPTION_KEY??'');
  const key=/^[0-9a-f]{64}$/i.test(inputKey)?Buffer.from(inputKey,'hex'):Buffer.from(inputKey,'base64');
  expect(key.length,'disposable shared-vault key').toBe(32);
  const plaintext=JSON.stringify({provider:'twilio',providerAccountId:accountSid,authToken:token});
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  const encrypted=Buffer.concat([cipher.update(plaintext,'utf8'),cipher.final()]);
  // A paused synthetic 555-01xx line proves exact tenant-side token authority
  // while ensuring no call, lane, SIP, provider work or billing can be created.
  const phone='+12025550197';const sid=`CA${randomBytes(16).toString('hex')}`;
  const db=new Client({connectionString:database.url});await db.connect();
  let seeded=false;
  try {
    await db.query('BEGIN');
    await db.query('INSERT INTO users(id,email,name,password_hash) VALUES($1,$2,$3,$4)',[user,`${user}@example.invalid`,'Synthetic callback probe','fixture-no-login']);
    await db.query('INSERT INTO tenants(id,name,slug,owner_user_id) VALUES($1,$2,$3,$4)',[tenant,'Synthetic callback probe',`callback-${tenant}`,user]);
    await db.query(`INSERT INTO shared_secret_references(id,tenant_id,purpose,ciphertext,iv,auth_tag,key_version,fingerprint,created_by_user_id)
      VALUES($1,$2,'callcommand.twilio-subaccount-auth-token',$3,$4,$5,$6,$7,$8)`,[secret,tenant,encrypted,iv,cipher.getAuthTag(),process.env.SHARED_SECRET_ENCRYPTION_KEY_VERSION?.trim()||'v1',createHash('sha256').update(plaintext).digest('hex'),user]);
    await db.query(`INSERT INTO callcommand_telephony_accounts(id,tenant_id,created_by_user_id,provider,provider_account_sid,secret_reference_id,status)
      VALUES($1,$2,$3,'twilio',$4,$5,'active')`,[account,tenant,user,accountSid,secret]);
    await db.query(`INSERT INTO callcommand_channels(id,tenant_id,created_by_user_id,name,phone_e164,timezone,consent_script,status,telephony_account_id)
      VALUES($1,$2,$3,'Synthetic paused callback probe',$4,'UTC','No recording','paused',$5)`,[channel,tenant,user,phone,account]);
    await db.query('COMMIT');seeded=true;
    const form={CallSid:sid,To:phone,From:'+12025550196'};
    const incoming=paths[0]+'?probe=exact%2Bquery';
    const sign=(path:string,params:Record<string,string>)=>createHmac('sha1',token).update(`https://${host}${path}`+Object.keys(params).sort().map(k=>k+params[k]).join('')).digest('base64');
    const valid=await localRequest(host,incoming,'POST',form,sign(incoming,form));
    expect(valid.status,valid.body).toBe(200);expect(valid.type).toMatch(/^text\/xml/);expect(valid.location).toBe('');
    expect(valid.body).toBe('<?xml version="1.0" encoding="UTF-8"?><Response><Say>This line is unavailable.</Say><Hangup/></Response>');
    const wrongQuery=await localRequest(host,incoming,'POST',form,sign(paths[0],form));
    expect(wrongQuery.status,wrongQuery.body).toBe(403);expect(JSON.parse(wrongQuery.body).code).toBe('CALLCOMMAND_SIGNATURE_INVALID');
    for(const path of paths){
      const unsigned=await localRequest(host,path,'POST',form);
      expect(unsigned.status,`${path}: ${unsigned.body}`).toBe(403);expect(unsigned.location,path).toBe('');
      expect(JSON.parse(unsigned.body).code,path).toBe('CALLCOMMAND_SIGNATURE_INVALID');
    }
    const get=await localRequest(host,paths[0],'GET');expect(get.status).toBe(405);
    for(const [hostname,path] of [[host,paths[0]+'/private'],[host,'/v1/modules/callcommand-ai/product/commercial/setup'],['techdeck.operatoros.net',paths[0]]] as const){
      const privateResponse=await localRequest(hostname,path,'POST',form,sign(path,form));
      expect(privateResponse.status,`${hostname}${path}`).toBe(307);expect(new URL(privateResponse.location).hostname).toBe('auth.operatoros.net');
    }
    const existing=await db.query('SELECT count(*)::int count FROM callcommand_calls WHERE tenant_id=$1',[tenant]);expect(existing.rows[0].count).toBe(0);
    // Prove an actual native admitted call can return its configured greeting
    // and an exact continuation without any real SIP, recording or provider
    // activity. Production-artifact mode intentionally disables external AI.
    const moduleId=(await db.query("SELECT id FROM modules WHERE slug='callcommand-ai' AND status='live'")).rows[0]?.id;
    expect(moduleId).toBeTruthy();
    await db.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',TRUE)",[tenant,moduleId]);
    await db.query(`INSERT INTO callcommand_profiles(id,tenant_id,created_by_user_id,name,mode,greeting,status,product_mode,recording_policy,transcription_policy)
      VALUES($1,$2,$3,'Synthetic ingress receptionist','receptionist','Synthetic ingress greeting','active','general','disabled','disabled')`,[profile,tenant,user]);
    await db.query(`UPDATE callcommand_channels SET status='active',profile_id=$1,live_behavior='ai_receptionist',
      business_hours='{"always":true}'::jsonb,recording_enabled=FALSE,require_recording_consent=FALSE WHERE id=$2`,[profile,channel]);
    const activeForm={...form,CallSid:`CA${randomBytes(16).toString('hex')}`};
    const active=await localRequest(host,paths[0],'POST',activeForm,sign(paths[0],activeForm));
    expect(active.status,active.body).toBe(200);expect(active.type).toMatch(/^text\/xml/);expect(active.location).toBe('');
    expect(active.body).toContain('Synthetic ingress greeting');expect(active.body).toContain('<Gather input="speech"');
    expect(active.body).not.toMatch(/<Sip|<Dial|<Record/);
    const call=await db.query('SELECT id,channel_id,recording_status FROM callcommand_calls WHERE tenant_id=$1 AND provider_call_sid=$2',[tenant,activeForm.CallSid]);
    expect(call.rowCount).toBe(1);expect(call.rows[0].channel_id).toBe(channel);expect(call.rows[0].recording_status).toBe('disabled');
    expect(active.body).toContain(`/v1/modules/callcommand-ai/twilio/voice/gather?call_id=${call.rows[0].id}`);
    const lane=await db.query("SELECT count(*)::int count FROM callcommand_lane_leases WHERE tenant_id=$1 AND call_id=$2 AND status='active'",[tenant,call.rows[0].id]);
    expect(lane.rows[0].count).toBe(1);
  } finally {
    if(seeded){await db.query('UPDATE callcommand_calls SET capacity_lease_id=NULL WHERE tenant_id=$1',[tenant]);
      for(const table of ['callcommand_ingestion_events','callcommand_live_sessions','callcommand_lane_leases','callcommand_events','callcommand_calls','tenant_modules']) await db.query(`DELETE FROM ${table} WHERE tenant_id=$1`,[tenant]);
      await db.query('DELETE FROM callcommand_channels WHERE id=$1',[channel]);await db.query('DELETE FROM callcommand_profiles WHERE id=$1',[profile]);await db.query('DELETE FROM callcommand_telephony_accounts WHERE id=$1',[account]);await db.query('DELETE FROM shared_secret_references WHERE id=$1',[secret]);await db.query('DELETE FROM tenants WHERE id=$1',[tenant]);await db.query('DELETE FROM users WHERE id=$1',[user]);}
    else await db.query('ROLLBACK');
    await db.end();
  }
});
