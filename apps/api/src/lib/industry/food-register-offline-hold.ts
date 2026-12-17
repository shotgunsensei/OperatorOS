import { sql } from 'drizzle-orm';
import type { db } from '../../db.js';

type Executor=Pick<typeof db,'execute'>;
// A grant is outstanding until reconciled. Expiration ends capture eligibility,
// never releases the drawer or declares collected cash accounted for.
export async function drawerHasOfflineHold(tx:Executor,tenant:string,drawer:string) {
  return (await tx.execute(sql`SELECT 1 FROM food_register_offline_grants
    WHERE tenant_id=${tenant} AND drawer_id=${drawer} AND reconciled_at IS NULL LIMIT 1`)).rows.length>0;
}
export async function stationHasOfflineHold(tx:Executor,tenant:string,station:string) {
  return (await tx.execute(sql`SELECT 1 FROM food_register_offline_grants
    WHERE tenant_id=${tenant} AND station_id=${station} AND reconciled_at IS NULL LIMIT 1`)).rows.length>0;
}

