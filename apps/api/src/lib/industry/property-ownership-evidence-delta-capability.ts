import type {FastifyInstance} from 'fastify';
const mounted=new WeakSet<FastifyInstance>();
export const isPropertyOwnershipEvidenceDeltaMounted=(app:FastifyInstance)=>mounted.has(app);
export const markPropertyOwnershipEvidenceDeltaMounted=(app:FastifyInstance)=>{mounted.add(app);};
