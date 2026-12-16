import type {FastifyInstance} from 'fastify';
const mounted=new WeakSet<FastifyInstance>();
export const isPropertyPreventiveWorkOrderMounted=(app:FastifyInstance)=>mounted.has(app);
export const markPropertyPreventiveWorkOrderMounted=(app:FastifyInstance)=>{mounted.add(app);};
