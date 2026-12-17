import type {FastifyInstance} from 'fastify';
const mounted=new WeakSet<FastifyInstance>();
export const isPropertyBoardCloseBundleMounted=(app:FastifyInstance)=>mounted.has(app);
export const markPropertyBoardCloseBundleMounted=(app:FastifyInstance)=>{mounted.add(app);};
