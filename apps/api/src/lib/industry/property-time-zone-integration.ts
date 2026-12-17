import type {FastifyInstance} from 'fastify';
import {databasePool} from '../../db.js';
import {registerPropertyTimeZoneRoutes} from '../../routes/property-time-zone-routes.js';
import {verifyPropertyTimeZoneSchema} from './property-time-zone.js';

export async function mountPropertyManagedUnitTimeZonesIfEnabled(app:FastifyInstance, environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_MANAGED_UNIT_TIME_ZONES_ENABLED!=='1')return 'disabled' as const;
  try{await verifyPropertyTimeZoneSchema(databasePool);}
  catch{
    app.log.warn('Managed HOA unit time zones unavailable: schema was not verified');
    return 'schema_unavailable' as const;
  }
  registerPropertyTimeZoneRoutes(app,true);
  return 'registered' as const;
}
