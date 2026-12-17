import { and,eq,inArray,isNull,sql } from 'drizzle-orm';
import type { db } from '../../db.js';
import { moduleWorkflowItems as items } from '../../schema.js';

export type ChurchProducerTx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export const producerControlKind='church_service_producer_control';
export const producerEvidenceKind='church_service_producer_evidence';
export const producerScope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,'church-ops'),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
export const producerField=(key:'serviceId'|'operatorUserId'|'requestKey')=>sql<string>`${items.data} ->> ${key}`;
export async function churchProducerControl(tx:ChurchProducerTx,tenantId:string,serviceId:string) {
  const [control]=await tx.select().from(items).where(and(...producerScope(tenantId,producerControlKind),
    eq(producerField('serviceId'),serviceId))).limit(1);
  return control;
}
/** The independent producer route advances cues directly after an exact named-account check.
 * While a named handoff is reserved, generic cue edits and progress cannot bypass it. */
export async function enforceChurchProducerCueFence({tx,tenantId,slug,kind,serviceId,badState}:{
  tx:ChurchProducerTx;tenantId:string;slug:string;kind:string;serviceId:unknown;badState:(message:string)=>Error;
}) {
  if(slug!=='church-ops'||kind!=='service_cue'||typeof serviceId!=='string')return;
  const [control]=await tx.select({id:items.id}).from(items).where(and(...producerScope(tenantId,producerControlKind),
    eq(producerField('serviceId'),serviceId),inArray(items.status,['offered','active']))).limit(1);
  if(control)throw badState('This run sheet is reserved for the assigned producer. Release producer control before editing cues.');
}
