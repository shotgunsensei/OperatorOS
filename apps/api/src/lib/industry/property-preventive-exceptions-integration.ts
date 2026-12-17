import type {FastifyInstance} from 'fastify';
import {databasePool} from '../../db.js';
import {registerPropertyPreventiveExceptionRoutes} from '../../routes/property-preventive-exception-routes.js';
import {verifyPropertyPreventiveExceptionsSchema} from './property-preventive-exceptions.js';

export async function mountPropertyPreventiveExceptionsIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_PREVENTIVE_EXCEPTIONS_ENABLED!=='1')return 'disabled' as const;
  try{await verifyPropertyPreventiveExceptionsSchema(databasePool);}
  catch{app.log.warn('HOA preventive exception review schema unavailable');return 'schema_unavailable' as const;}
  registerPropertyPreventiveExceptionRoutes(app,true);
  return 'registered' as const;
}
