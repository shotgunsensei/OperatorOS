import type {FastifyInstance} from 'fastify';
import {databasePool} from '../../db.js';
import {registerPropertyVendorVisitHandoffRoutes} from '../../routes/property-vendor-visit-handoff-routes.js';
import {registerPropertyResidentVisitAvailability} from '../../routes/property-resident-visit-availability-routes.js';
import {registerPropertyVisitProposalRoutes} from '../../routes/property-vendor-visit-proposals-routes.js';
import {verifyPropertyVendorOfferSchema} from './property-vendor-offers.js';
import {verifyPropertyTimeZoneSchema} from './property-time-zone.js';
import {verifyPropertyVendorVisitHandoffSchema} from './property-vendor-visit-handoff.js';
import {verifyPropertyVisitAcknowledgmentSchema,verifyPropertyVisitProposalSchema} from './property-vendor-visit-proposals.js';

export async function mountPropertyVendorVisitProposalsIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
 if(environment.OPERATOROS_HOA_VENDOR_VISIT_PROPOSALS_ENABLED!=='1'||
    environment.OPERATOROS_HOA_VENDOR_OFFERS_ENABLED!=='1'||
    environment.OPERATOROS_HOA_MANAGED_UNIT_TIME_ZONES_ENABLED!=='1')return 'disabled' as const;
 try{
  await verifyPropertyVendorOfferSchema(databasePool);
  await verifyPropertyTimeZoneSchema(databasePool);
  await verifyPropertyVendorVisitHandoffSchema(databasePool);
  await verifyPropertyVisitProposalSchema(databasePool);
 }catch{
  app.log.warn('Scoped HOA internal visit pilot unavailable: schema was not verified');
  return 'schema_unavailable' as const;
 }
 registerPropertyVendorVisitHandoffRoutes(app,true,undefined,{selectedOnly:true});
 let ackEnabled=false;
 if(environment.OPERATOROS_HOA_VENDOR_VISIT_ACK_ENABLED==='1'){
  try{await verifyPropertyVisitAcknowledgmentSchema(databasePool);ackEnabled=true;}
  catch{app.log.warn('Scoped HOA vendor visit acknowledgment unavailable: schema was not verified');}
 }
 registerPropertyVisitProposalRoutes(app,true,undefined,ackEnabled);
 if(ackEnabled)registerPropertyResidentVisitAvailability(app);
 return 'registered' as const;
}
