import type {FastifyInstance} from 'fastify';
const mounted=new WeakSet<FastifyInstance>();
export const isPropertyAgingReviewMounted=(app:FastifyInstance)=>mounted.has(app);
export const markPropertyAgingReviewMounted=(app:FastifyInstance)=>{mounted.add(app);};
