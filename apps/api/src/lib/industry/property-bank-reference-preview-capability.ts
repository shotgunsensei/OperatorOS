import type {FastifyInstance} from 'fastify';
const mounted=new WeakSet<FastifyInstance>();
export const isPropertyBankReferencePreviewMounted=(app:FastifyInstance)=>mounted.has(app);
export const markPropertyBankReferencePreviewMounted=(app:FastifyInstance)=>{mounted.add(app);};
