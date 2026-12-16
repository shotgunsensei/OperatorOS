import type { PoolClient } from 'pg';

export const propertyModuleSlug='hoa-property-management';

export async function isPropertyPortalOnly(client: Pick<PoolClient,'query'>, tenantId:string, userId:string):Promise<boolean> {
  const result=await client.query(`
    SELECT 1 FROM hoa_case_portal_principals WHERE tenant_id=$1 AND user_id=$2
  `,[tenantId,userId]);
  return result.rows.length>0;
}

/** Legacy generic staff can keep operating before this additive release. */
export async function readPropertyPortalBoundary(
  client: Pick<PoolClient,'query'>,tenantId:string,userId:string,requireSchema=false,
):Promise<boolean> {
  try { return await isPropertyPortalOnly(client,tenantId,userId); }
  catch(error) {
    const missing=error && typeof error==='object' && 'code' in error && error.code==='42P01';
    if(missing && !requireSchema && process.env.OPERATOROS_HOA_PRIVATE_CASES_ENABLED!=='1') {
      const state=await client.query<{legacy:boolean}>(`
        SELECT to_regclass('hoa_private_cases') IS NULL AND to_regclass('hoa_case_residents') IS NULL AS legacy
      `);
      if(state.rows[0]?.legacy===true)return false;
    }
    throw error;
  }
}
