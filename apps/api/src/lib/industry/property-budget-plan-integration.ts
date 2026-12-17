import type {FastifyInstance} from 'fastify';
import {databasePool} from '../../db.js';
import {registerPropertyBudgetPlanRoutes} from '../../routes/property-budget-plan-routes.js';
import {verifyPropertyBudgetPlanSchema} from './property-budget-plan.js';

// Only a separately selected manager pilot can enable this desk. Startup never applies DDL.
export async function mountPropertyBudgetPlanIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
  if(environment.OPERATOROS_HOA_GOVERNANCE_BUDGET_ENABLED!=='1')return 'disabled' as const;
  try{await verifyPropertyBudgetPlanSchema(databasePool);}
  catch{
    app.log.warn('Private HOA governance planning disabled: schema was not verified');
    return 'schema_unavailable' as const;
  }
  registerPropertyBudgetPlanRoutes(app);
  return 'registered' as const;
}
