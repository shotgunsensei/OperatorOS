// Private correction proof is deliberately a controlled opt-in, never a public
// asset bucket. An operator must approve exact tenants, retention and storage.
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export type PrivateProofServiceStatus={
  storage:{adapter:string;configured:boolean};
  scanner:{name:string;configured:boolean};
  maxBytes:number;
};
export type PrivateProofPolicy={tenantIds:ReadonlySet<string>;retentionDays:number};
export function validPrivateProofRetention(days:number){
  return Number.isSafeInteger(days)&&days>=1&&days<=3650;
}
export function configuredPrivateProofPolicy(env:NodeJS.ProcessEnv,
  services:PrivateProofServiceStatus):PrivateProofPolicy|null {
  // Ordinary test fixtures use an explicit isolated registration option; an
  // inherited production opt-in must never make a test route available.
  if(env.NODE_ENV==='test'||env.APP_ENV==='test'||env.PERMIT_PRIVATE_PROOF_ENABLED!=='1')return null;
  if(services.storage.adapter!=='postgres'||!services.storage.configured||
    services.scanner.name!=='clamav'||!services.scanner.configured||
    !Number.isSafeInteger(services.maxBytes)||services.maxBytes<2*1024*1024)return null;
  const raw=env.PERMIT_PRIVATE_PROOF_TENANT_IDS??'';
  if(!raw||raw.length>3700)return null;
  const tenantIds=raw.split(',').map(v=>v.trim().toLowerCase());
  if(tenantIds.length>100||tenantIds.some(id=>!uuid.test(id))||new Set(tenantIds).size!==tenantIds.length)return null;
  const retention=env.PERMIT_PRIVATE_PROOF_RETENTION_DAYS??'';
  if(!/^[1-9][0-9]{0,3}$/.test(retention))return null;
  const retentionDays=Number(retention);
  if(!validPrivateProofRetention(retentionDays))return null;
  return {tenantIds:new Set(tenantIds),retentionDays};
}

export function privateProofPolicyForTenant(policy:PrivateProofPolicy|null,tenantId:string):number|null {
  return policy&&uuid.test(tenantId)&&policy.tenantIds.has(tenantId)?policy.retentionDays:null;
}
