import type {FastifyInstance} from 'fastify';
import {databasePool} from '../../db.js';
import {registerPropertyVendorOfferRoutes} from '../../routes/property-vendor-offers-routes.js';
import {verifyPropertyVendorOfferSchema} from './property-vendor-offers.js';

export async function mountPropertyVendorOffersIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_VENDOR_OFFERS_ENABLED!=='1')return 'disabled' as const;
  try{await verifyPropertyVendorOfferSchema(databasePool);}
  catch{
    app.log.warn('Scoped HOA vendor offers unavailable: schema was not verified');
    return 'schema_unavailable' as const;
  }
  registerPropertyVendorOfferRoutes(app);
  return 'registered' as const;
}
