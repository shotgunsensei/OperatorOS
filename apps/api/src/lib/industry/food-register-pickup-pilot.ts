import type { TenantContext } from '../tenant-auth.js';

export const FOOD_PICKUP_PILOT_TENANT_ENV='OPERATOROS_FOOD_REGISTER_PICKUP_PILOT_TENANT_ID';
const canonical=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function validPickupPilotTenant(input:unknown):string|null {
  // Deliberately no booleans, wildcards, CSV or default tenant. Hidden spaces,
  // invalid/non-canonical UUIDs and unsupported values disable the pilot.
  return typeof input==='string'&&input.length===36&&canonical.test(input)?input:null;
}
export function foodPickupPilotTenant(env:NodeJS.ProcessEnv=process.env) {
  return validPickupPilotTenant(env[FOOD_PICKUP_PILOT_TENANT_ENV]);
}
export function isSelectedPickupPilotTenant(ctx:TenantContext,pilotTenantId:string|null) {
  return pilotTenantId!==null&&ctx.tenantId===pilotTenantId&&ctx.status==='active'&&!ctx.suspended;
}
export function pickupPilotAuthority(ctx:TenantContext,level:string|undefined,pilotTenantId:string|null) {
  if(!isSelectedPickupPilotTenant(ctx,pilotTenantId)||ctx.viaPlatformRole||
    !ctx.membershipRole||!['owner','admin','member'].includes(ctx.membershipRole)||
    (level!=='user'&&level!=='manager'))return null;
  // Role advertising must match the pilot's station/operator checks. A
  // platform-admin override, read-only membership or module viewer is not enough.
  return {manager:level==='manager'||['owner','admin'].includes(ctx.membershipRole)};
}
