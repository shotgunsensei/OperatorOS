import type {FastifyInstance} from 'fastify';
import {databasePool} from '../../db.js';
import {registerPropertyArcConditionRoutes} from '../../routes/property-arc-condition-routes.js';
import {verifyPropertyArcConditionSchema} from './property-arc-condition.js';

export async function mountPropertyArcConditionIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_ARC_CONDITIONS_ENABLED!=='1')return 'disabled' as const;
  try{await verifyPropertyArcConditionSchema(databasePool);}
  catch{
    app.log.warn('Internal HOA ARC conditions disabled: schema was not verified');
    return 'schema_unavailable' as const;
  }
  registerPropertyArcConditionRoutes(app);
  return 'registered' as const;
}
