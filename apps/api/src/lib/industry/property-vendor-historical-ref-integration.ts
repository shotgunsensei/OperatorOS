import type {FastifyInstance} from 'fastify';
import {databasePool} from '../../db.js';
import {registerPropertyHistoricalVendorRefRoutes} from '../../routes/property-vendor-historical-ref-routes.js';
import {verifyPropertyHistoricalVendorRefSchema} from './property-vendor-historical-ref.js';

export async function mountPropertyHistoricalVendorRefIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_VENDOR_REFERENCE_ENABLED!=='1')return 'disabled' as const;
  try{await verifyPropertyHistoricalVendorRefSchema(databasePool);}
  catch{
    app.log.warn('Private HOA historical reference review disabled: schema was not verified');
    return 'schema_unavailable' as const;
  }
  registerPropertyHistoricalVendorRefRoutes(app);
  return 'registered' as const;
}
