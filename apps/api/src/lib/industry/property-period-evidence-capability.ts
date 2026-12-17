import type {FastifyInstance} from 'fastify';
const mounted=new WeakSet<FastifyInstance>();
export const isPropertyPeriodEvidenceMounted=(app:FastifyInstance)=>mounted.has(app);
export const markPropertyPeriodEvidenceMounted=(app:FastifyInstance)=>{mounted.add(app);};
