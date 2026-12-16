import type {FastifyInstance} from 'fastify';
import type {PoolClient} from 'pg';
import {databasePool} from '../../db.js';
import {registerPropertyAdvisoryPollRoutes} from '../../routes/property-advisory-poll-routes.js';
import {applyPropertyAdvisoryPollSchema,verifyPropertyAdvisoryPollSchema} from './property-advisory-poll.js';

export const propertyAdvisoryPollFlag='OPERATOROS_HOA_ADVISORY_POLLS_ENABLED';
export const propertyAdvisoryPollReleaseKey='hoa_private_advisory_polls';

/** Module-owned additive hook. The host allocates the ordered release ID separately. */
export function propertyAdvisoryPollReleaseHook(db:Pick<PoolClient,'query'>=databasePool){
  return {
    key:propertyAdvisoryPollReleaseKey,
    apply:()=>applyPropertyAdvisoryPollSchema(db),
    verify:()=>verifyPropertyAdvisoryPollSchema(db),
  };
}

/** Default off. An enabled but stale schema omits this module only. Never applies DDL on service startup. */
export async function mountPropertyAdvisoryPollIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env,
  release:Pick<ReturnType<typeof propertyAdvisoryPollReleaseHook>,'verify'>=propertyAdvisoryPollReleaseHook()){
  if(environment[propertyAdvisoryPollFlag]!=='1')return 'disabled' as const;
  try{await release.verify();}
  catch{
    app.log.warn('Private HOA advisory polls disabled: additive schema was not verified');
    return 'schema_unavailable' as const;
  }
  registerPropertyAdvisoryPollRoutes(app);
  return 'registered' as const;
}
