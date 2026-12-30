import type {FastifyInstance} from 'fastify';
import {databasePool} from '../../db.js';
import {registerPropertyFinanceLedgerRoutes} from '../../routes/property-finance-ledger-routes.js';
import {verifyPropertyFinanceLedgerSchema} from './property-finance-ledger-schema.js';

/** Root must explicitly mount this only after the additive migration is
 * allocated and reviewed. Runtime never provisions grants or applies DDL. */
export async function mountPropertyFinanceLedgerIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
 if(environment.OPERATOROS_HOA_FINANCE_LEDGER_ENABLED!=='1')return 'disabled' as const;
 try{await verifyPropertyFinanceLedgerSchema(databasePool);}
 catch{app.log.warn('Private HOA finance ledger disabled: schema was not verified');return 'schema_unavailable' as const;}
 registerPropertyFinanceLedgerRoutes(app);
 return 'registered' as const;
}
