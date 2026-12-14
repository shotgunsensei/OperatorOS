import type {FastifyInstance} from 'fastify';
import {databasePool} from '../../db.js';
import {registerPropertyMaintenanceHandoffRoutes} from '../../routes/property-maintenance-handoff-routes.js';
import {verifyPropertyMaintenanceHandoffSchema} from './property-maintenance-handoff.js';

export async function mountPropertyMaintenanceHandoffIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_MAINTENANCE_HANDOFF_ENABLED!=='1')return 'disabled' as const;
  try{await verifyPropertyMaintenanceHandoffSchema(databasePool);}
  catch{
    app.log.warn('Internal HOA maintenance handoff disabled: schema was not verified');
    return 'schema_unavailable' as const;
  }
  registerPropertyMaintenanceHandoffRoutes(app);
  return 'registered' as const;
}
