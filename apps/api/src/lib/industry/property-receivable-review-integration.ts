import type {FastifyInstance} from 'fastify';
import {databasePool} from '../../db.js';
import {registerPropertyReceivableReviewRoutes} from '../../routes/property-receivable-review-routes.js';
import {verifyPropertyReceivableReviewSchema} from './property-receivable-review.js';
import {verifyPropertyAssessmentReviewSchema} from './property-assessment-review.js';

const mounted=new WeakSet<FastifyInstance>();
export function isPropertyReceivableReviewMounted(app:FastifyInstance){
 return mounted.has(app);
}
/** Call only from the existing guarded module-shell registrar after prerequisite releases. */
export async function mountPropertyReceivableReviewIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
 if(environment.OPERATOROS_HOA_RECEIVABLE_SOURCE_REVIEW_ENABLED!=='1')return 'disabled' as const;
 if(mounted.has(app))return 'registered' as const;
 try{
  await verifyPropertyAssessmentReviewSchema(databasePool);
  await verifyPropertyReceivableReviewSchema(databasePool);
 }catch{
  app.log.warn('Scoped HOA receivable source review unavailable: schemas not verified');
  return 'schema_unavailable' as const;
 }
 registerPropertyReceivableReviewRoutes(app,true);
 mounted.add(app);
 return 'registered' as const;
}
