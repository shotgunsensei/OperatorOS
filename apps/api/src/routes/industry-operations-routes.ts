import {registerPetHouseholdServiceHold} from './pet-household-service-hold-routes.js';
import {registerPetUnlinkedVisitAssignment} from './pet-unlinked-visit-assignment-routes.js';
import {registerPetWorkerQualificationRenewal} from './pet-worker-qualification-renewal-routes.js';
import {registerPetCoverageBackupCohort} from './pet-coverage-backup-cohort-routes.js';
import {registerPetCoverageCohort} from './pet-coverage-cohort-routes.js';
import {registerPetWorkerHoursReplacement} from './pet-worker-hours-replacement-routes.js';
import {registerPetArrivalCancellation} from './pet-arrival-cancellation-routes.js';
import {registerPetPracticeProposal} from './pet-practice-proposal-routes.js';
import {registerPetMakeupCohort} from './pet-makeup-cohort-routes.js';
import {registerPetFindVisitSlot} from './pet-find-visit-slot-routes.js';
import {registerPetDelegatedDesk} from './pet-delegated-desk-routes.js';
import {registerPetRenewalPolicy} from './pet-renewal-policy-routes.js';
import {registerPetHouseholdCancellation} from './pet-household-cancellation-routes.js';
import {registerPetGoalSuccessor} from './pet-goal-successor-routes.js';
import {registerPropertyAssetIntake} from './property-asset-intake-routes.js';
import {assertConsignorReferenceAvailable,registerConsignmentNewConsignor} from '../lib/industry/consignment-new-consignor.js';
import {registerConsignmentMixedBinMovement} from '../lib/industry/consignment-mixed-bin-movement.js';
import {registerConsignmentUnpaidHoldBatch} from '../lib/industry/consignment-unpaid-hold-batch.js';
import {registerConsignmentOwnedMissing} from '../lib/industry/consignment-owned-missing.js';
import {registerConsignmentOwnedBinCount} from '../lib/industry/consignment-owned-bin-count.js';
import {registerMixedShelfCount} from '../lib/industry/consignment-mixed-shelf-count.js';
import {registerConsignmentExpiryWorklist} from '../lib/industry/consignment-expiry-worklist.js';
import {registerConsignmentManualFloorRelease} from '../lib/industry/consignment-manual-floor-release.js';
import {registerConsignmentPrivateIntakePhoto} from '../lib/industry/consignment-private-intake-photo.js';
import {registerConsignmentReceivedCatalogCorrection} from '../lib/industry/consignment-received-catalog-correction.js';
import {registerConsignmentPosSourceReplacement} from '../lib/industry/consignment-pos-source-replacement.js';
import {registerPetRenewalScheduleReplacement} from './pet-renewal-schedule-replacement-routes.js';
import {registerPetProactiveRenewal} from './pet-proactive-renewal-routes.js';
import {registerConsignmentFutureTermsCohort} from '../lib/industry/consignment-future-terms-cohort.js';
import {registerConsignmentIntakeResolutionCohort} from '../lib/industry/consignment-intake-resolution-cohort.js';
import {registerPetProspectIntake} from './pet-prospect-intake-routes.js';
import {registerConsignmentLineReturnBatch} from '../lib/industry/consignment-checkout-return-batch.js';
import {registerPetOfferRotation} from './pet-class-offer-rotation-routes.js';
import {registerConsignmentUnpaidHoldRelease} from '../lib/industry/consignment-unpaid-hold-release.js';
import {registerConsignmentWithdrawToPickupBin} from '../lib/industry/consignment-withdraw-to-pickup-bin.js';
import {registerPetMultipetBooking} from './pet-multipet-booking-routes.js';
import {registerConsignmentPickupFollowupBatch} from '../lib/industry/consignment-pickup-followup-batch.js';
import {registerConsignmentBinBatch} from '../lib/industry/consignment-bin-batch.js';
import {registerConsignmentAgreementBatch} from '../lib/industry/consignment-agreement-batch.js';
import {registerConsignmentAgreementDocument} from '../lib/industry/consignment-agreement-document.js';
import {registerPetSlotSwap} from './pet-slot-swap-routes.js';
import {registerPetIrregularVisits} from './pet-irregular-visits-routes.js';
import {registerPetDayMove} from './pet-day-move-routes.js';
import {registerPetTerminalRebook} from './pet-terminal-rebook-routes.js';
import {registerPetReadinessVisitRelease} from './pet-readiness-visit-release-routes.js';
import {registerPetStaleRequestBatch} from './pet-stale-request-batch-routes.js';
import {registerPetRenewalBatch} from './pet-renewal-batch-routes.js';
import {registerPetWorkerAbsence} from './pet-worker-absence-routes.js';
import {registerPetVisitTimeDispute} from './pet-visit-time-dispute-routes.js';
import {registerPetWorkerPeriod} from './pet-worker-period-routes.js';
import {registerPetFreezeReplacement} from './pet-package-freeze-replacement-routes.js';
import {registerPetSeriesExtension} from './pet-series-extension-routes.js';
import {recordPayoutApprovalRequest,recordPayoutApprovalDecision} from '../lib/industry/consignment-payout.js';
import {consignmentPayoutApprovalEnabled} from '../lib/industry/consignment-payout-approval.js';
import {registerPetSummaryRevision} from './pet-summary-revision-routes.js';
import {registerPosSaleBatch,registerPosReconciliation,recordPosRefundAssociation,recordPosReconciliationReceipt,consignmentPosReconciliationEnabled} from '../lib/industry/consignment-pos-reconciliation.js';
import {registerPetWaitlistRequeue} from './pet-class-waitlist-requeue-routes.js';
import {registerPetWaitlistTransfer} from './pet-class-waitlist-transfer-routes.js';
import {registerPetClassReadinessRelease} from './pet-class-readiness-release-routes.js';
import {registerPetClassTransfer} from './pet-class-transfer-routes.js';
import {registerConsignmentLocationCount,recordLocationCount,recordLocationReview,consignmentLocationCountEnabled} from '../lib/industry/consignment-location-count.js';
import {registerPetTrainingFollowup} from './pet-training-followup-routes.js';
import {recordOwnedMovement,registerOwnedMovementBatch} from '../lib/industry/consignment-owned-movement.js';
import {registerPetIntakeCorrection} from './pet-intake-correction-routes.js';
import {registerPetNativeImport} from './pet-native-import-routes.js';
import {consignmentOwnedIntakeEnabled,recordConsignmentOwnedIntake} from '../lib/industry/consignment-owned-intake.js';
import {registerPetOwnerReports,Refusal as PetPrivateRefusal} from './pet-owner-report-routes.js';
import {registerPetOwnerWaiver} from './pet-owner-waiver-routes.js';
import {registerPetOwnerReadiness} from './pet-owner-readiness-routes.js';
import {registerPetPrivateMedia} from './pet-private-media-routes.js';
import {registerPetOwnerTiming} from './pet-owner-timing-routes.js';
import {registerPetStaffNewVisit} from './pet-staff-new-visit-routes.js';
import {registerPetStaffTimingAmendment} from './pet-staff-timing-amendment-routes.js';
import {registerPetNewVisitRequest} from './pet-new-visit-request-routes.js';
import {registerPetClassCloseout} from './pet-class-closeout-routes.js';
import {registerPetSeriesCancellation} from './pet-series-cancellation-routes.js';
import {registerPetOwnerClass} from './pet-owner-class-routes.js';
import {registerPetVisitContacts} from './pet-visit-contact-routes.js';
import {registerPetEligibilityRenewal} from './pet-eligibility-renewal-routes.js';
import {registerPetClassScheduleCorrection} from './pet-class-schedule-correction-routes.js';
import {registerPetClassStaffing} from './pet-class-staffing-routes.js';
import {listPetWorkerCoverage,validCoverageDate} from '../lib/industry/pet-worker-coverage.js';
import { registerChurchStaffingCloseoutRoutes } from './church-staffing-closeout-routes.js';
import {registerPetReturnFollowthrough} from './pet-return-followthrough-routes.js';
import {registerPetActiveCareSupport} from './pet-active-care-support-routes.js';
import {registerPetActiveCareTimeline} from './pet-active-care-timeline-routes.js';
import {registerPetWorkerDispatch} from './pet-worker-dispatch-routes.js';
import {registerPetArrivalException} from './pet-arrival-exception-routes.js';
import {registerPetBookedHandoff} from './pet-booked-handoff-routes.js';
import {registerPetCareFollowupVisit} from './pet-care-followup-visit-routes.js';
import {registerPetCompletedCareHandoff} from './pet-completed-care-handoff-routes.js';
import {petCareRecoveryScope} from '../lib/industry/pet-care-recovery-scope.js';
import { registerChurchRosterDuplicateReviewRoutes } from './church-roster-duplicate-review-routes.js';
import { registerChurchResourceReplacementRoutes } from './church-resource-replacement-routes.js';
import {registerChurchQualificationRenewalRoutes} from './church-qualification-renewal-routes.js';
import { registerChurchCoverageReviewRoutes } from './church-coverage-review-routes.js';
import {petRenewalReceipt} from '../lib/industry/pet-renewal-receipt.js';
import {boundedPetTimeDates} from '../lib/industry/pet-observed-time-export.js';
import {readPetPackageReconciliation,validPetPackagePeriod} from '../lib/industry/pet-package-reconciliation.js';
import { registerChurchResourceAlternativeRoutes } from './church-resource-alternative-routes.js';
import {readPetClassReadiness} from '../lib/industry/pet-class-readiness.js';
import { enforceChurchCampusSchedule } from '../lib/industry/church-campus-schedule.js';
import { registerChurchCampusScheduleRoutes } from './church-campus-schedule-routes.js';
import { enforceChurchProducerCueFence } from '../lib/industry/church-producer-integrity.js';
import {registerFoodCrewPrepBriefRoutes} from './food-crew-prep-brief-routes.js';
import {registerFoodPrepItemBatchRoutes} from './food-prep-item-batch-routes.js';
import {registerChurchBlockerBatchRoutes} from './church-readiness-create-batch-routes.js';
import {registerChurchCueBatchRoutes} from './church-cue-batch-routes.js';
import {registerChurchAdultAttendanceBatch,ChurchAttendanceBatchRefusal} from './church-adult-attendance-batch-routes.js';
import { registerChurchProducerRoutes } from './church-producer-routes.js';
import { enforceChurchNoShow } from '../lib/industry/church-no-show.js';
import { enforceChurchQualificationWrite } from '../lib/industry/church-volunteer-qualification.js';
import { enforceChurchScheduling } from '../lib/industry/church-scheduling-integrity.js';
import {registerConsignmentRollForward} from '../lib/industry/consignment-roll-forward.js';
import {calculateConsignmentClose,verifyConsignmentCloseReplay,ConsignmentCloseReviewError,registerConsignmentClosePreview} from '../lib/industry/consignment-close-preview.js';
import {enforcePetEligibilityDesk,listPetEligibilityDesk,validPetDeskDate} from '../lib/industry/pet-eligibility-desk.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, asc, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db,databasePool } from '../db.js';
import { registerChurchCareConsentRoutes } from './church-care-consent-routes.js';
import { mountChurchGivingLedgerIfEnabled } from './church-giving-ledger-routes.js';
import { activityFeed, moduleWorkflowItems as items } from '../schema.js';
import { requireTenantMember, requireTenantModuleAccess, requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { churchContract } from '../lib/industry/church.js';
import { enforceChurchSubstitution } from '../lib/industry/church-substitution-review.js';
import { enforceChurchResourceReservation } from '../lib/industry/church-resource-reservations.js';
import { enforceChurchReadiness } from '../lib/industry/church-readiness.js';
import { enforceChurchCommunicationDraft } from '../lib/industry/church-communication-drafts.js';
import { enforceChurchAdultAttendance } from '../lib/industry/church-adult-attendance.js';
import { registerChurchRosterImportRoutes } from './church-roster-import-routes.js';
import { registerChurchVolunteerInterestRoutes } from './church-volunteer-interest-routes.js';
import { registerChurchVolunteerSelfRoutes } from './church-volunteer-self-routes.js';
import { registerChurchFreeEventRoutes } from './church-free-events-routes.js';
import { registerChurchAdultServiceDoorRoutes } from './church-adult-service-door-routes.js';
import { registerChurchFreeEventAttendanceRoutes } from './church-free-event-attendance-routes.js';
import {registerChurchGroupScheduleChangeRoutes} from './church-group-schedule-change-routes.js';
import {registerChurchMyWorkRoutes} from './church-my-work-routes.js';
import { registerChurchSmallGroupRoutes } from './church-small-group-routes.js';
import { registerChurchSmallGroupJoinRoutes } from './church-small-group-join-routes.js';
import { registerChurchGroupAvailability } from './church-group-availability-routes.js';
import {registerChurchGroupMeetingIntent} from './church-group-meeting-intent-routes.js';
import { registerChurchServiceFollowupRoutes } from './church-service-followup-routes.js';
import {registerChurchRoomReconciliationRoutes} from './church-room-reconciliation-routes.js';
import {registerChurchResourceSeriesRoutes} from './church-resource-series-routes.js';
import {registerChurchResourceTurnoverRoutes} from './church-resource-turnover-routes.js';
import {registerChurchBlockerWorkRoutes} from './church-blocker-work-routes.js';
import { registerChurchNewcomerFollowupRoutes } from './church-newcomer-followup-routes.js';
import { enforceChurchNewcomerIntake } from '../lib/industry/church-newcomer-intake.js';
import { archiveChurchConcludedService,enforceChurchFollowupCreate } from '../lib/industry/church-service-handoff.js';
import { enforceChurchSmallGroupCreate } from '../lib/industry/church-small-group-integrity.js';
import {assertNoCurrentCrewCompletionHandoff} from '../lib/industry/construction-crew-dispatch.js';
import { constructionContract } from '../lib/industry/construction.js';
import { checkConstructionChangeOrderBaseline } from '../lib/industry/construction-change-order.js';
import { applyConsignmentSaleReturn, applyConsignmentStockHold, consignmentContract, consignmentPeriod, isConsignmentCustodyStage, validateClosedSaleAdjustment, validateConsignmentCustodyDates } from '../lib/industry/consignment.js';
import { registerConstructionCloseoutRoutes } from './construction-closeout-routes.js';
import { consignmentManagerPricingEnabled,recordConsignmentCheckout } from '../lib/industry/consignment-checkout.js';
import {registerConsignmentCheckoutRecovery} from './consignment-checkout-recovery-routes.js';
import {registerConsignmentMarkdownBatchWithdrawal} from '../lib/industry/consignment-markdown-batch-withdrawal.js';
import { applyConsignmentMarkdown, applyConsignmentMarkdownBatch, scheduleConsignmentMarkdown, scheduleConsignmentMarkdownBatch, withdrawConsignmentMarkdown } from '../lib/industry/consignment-markdowns.js';
import { registerConsignmentIntakeReceipt } from '../lib/industry/consignment-intake-receipt.js';
import { registerConsignmentStockCsv } from '../lib/industry/consignment-stock-csv.js';
import { registerConsignmentSettlementWitnesses } from '../lib/industry/consignment-settlement-witnesses.js';
import { registerConsignmentPosException } from '../lib/industry/consignment-pos-exception.js';
import { registerConsignmentPosNativeLine } from '../lib/industry/consignment-pos-native-line.js';
import { registerConsignmentDocumentPreview } from '../lib/industry/consignment-document-preview.js';
import {registerConsignorPortal} from './consignor-portal-routes.js';
import { registerConsignmentStoreCredit } from '../lib/industry/consignment-store-credit.js';
import { registerConsignmentPhysicalHandback } from '../lib/industry/consignment-physical-handback.js';
import { registerConsignmentPayoutException } from '../lib/industry/consignment-payout-exception.js';
import { registerConsignmentPayoutSubset } from '../lib/industry/consignment-payout-subset.js';
import { registerConsignmentPayoutReadback } from '../lib/industry/consignment-payout-readback.js';
import { registerConsignmentStockReport } from '../lib/industry/consignment-stock-report.js';
import { recordConsignmentBinTransfer } from '../lib/industry/consignment-bin-transfer.js';
import { registerConsignmentPickupWorklist } from '../lib/industry/consignment-pickup-window.js';
import {registerConsignmentPeriodJournal} from '../lib/industry/consignment-period-journal.js';
import { registerConsignmentDrawerSourceReview } from '../lib/industry/consignment-drawer-source-review.js';
import { registerConsignmentDrawerRecount } from '../lib/industry/consignment-drawer-recount.js';
import { registerConsignmentDrawerReview } from '../lib/industry/consignment-drawer-review.js';
import { registerConsignmentTagPrintBatch } from '../lib/industry/consignment-tag-print-batch.js';
import { registerConsignmentTagReprint } from '../lib/industry/consignment-tag-reprint.js';
import { registerConsignmentCashShift } from '../lib/industry/consignment-cash-shift.js';
import { attachConsignmentCustodyTermsAtIntake,recordConsignmentCustodyTerms } from '../lib/industry/consignment-custody-terms.js';
import {registerConsignmentPickupBatch,consignmentDonationBatchEnabled} from '../lib/industry/consignment-pickup-batch.js';
import {registerConsignmentIntakeFloorBatch} from '../lib/industry/consignment-intake-floor-batch.js';
import {registerConsignmentOverrideReview} from '../lib/industry/consignment-override-review.js';
import { registerConsignmentReturnQuarantine } from '../lib/industry/consignment-return-quarantine.js';
import {registerConsignmentNativeCashDrop} from '../lib/industry/consignment-native-cash-drop.js';
import {registerConsignmentCashDropPlanning} from '../lib/industry/consignment-cash-drop-proposal.js';
import {registerConsignmentRoleMatrix} from '../lib/industry/consignment-role-matrix.js';
import {registerConsignmentReturnFinanceCase} from '../lib/industry/consignment-return-finance-case.js';
import { recordReturnMediumReview } from '../lib/industry/consignment-return-medium-review.js';
import { recordConsignmentCheckoutLineReturn } from '../lib/industry/consignment-checkout-line-return.js';
import { assertConsignmentBatchSkuAvailable,recordConsignmentBatchIntake,registerConsignmentBatchIntakePreparation } from '../lib/industry/consignment-batch-intake.js';
import { recordConsignmentSplitException,recordConsignmentSplitCohort,consignmentSplitCohortEnabled } from '../lib/industry/consignment-split-exception.js';
import {assertConsignmentIntakeCanMoveToFloor,recordConsignmentIntakeFloorResolution} from '../lib/industry/consignment-intake-resolution.js';
import { recordConsignmentIntakeReview } from '../lib/industry/consignment-intake-review.js';
import { recordConsignmentPosUnknownResolution,registerConsignmentPosUnknownBatch } from '../lib/industry/consignment-pos-unknown-resolution.js';
import { recordConsignmentPosAssociation } from '../lib/industry/consignment-pos-association.js';
import { recordConsignmentPickupReview } from '../lib/industry/consignment-pickup-queue.js';
import { recordConsignmentDiscrepancyReview } from '../lib/industry/consignment-discrepancy-review.js';
import { recordConsignmentCycleCount } from '../lib/industry/consignment-cycle-count.js';
import { assertConsignmentBatchReferenceUnused, createConsignmentPayoutWorksheet, recordConsignmentBatchPayout } from '../lib/industry/consignment-payout.js';
import { foodContract } from '../lib/industry/food.js';
import {registerPropertyInternalMaintenance,assertNoActiveInternalMaintenance,registerNativeVendorCloseout} from './property-internal-maintenance-routes.js';
import { propertyContract,propertyReviewRequiresManager } from '../lib/industry/property.js';
import { petContract } from '../lib/industry/pet.js';
import {enforcePetRoomCapacity} from '../lib/industry/pet-room-capacity.js';
import {enforcePetVisitSchedule} from '../lib/industry/pet-visit-schedule.js';
import { activePetWorker, enforcePetWorker } from '../lib/industry/pet-workers.js';
import { enforceFoodPetIntegrity } from '../lib/industry/food-pet-integrity.js';

type Data = Record<string, string | number | boolean | null>;
type RecordState = { status: string; data: Data };
type KindContract = {
  initial: string;
  managerOnly?: boolean;
  managerWriteOnly?: boolean;
  transitions: Record<string, readonly string[]>;
  parse(input: unknown): Data;
  parent?: { kind: string; field: string };
  validateState?(next: RecordState, current?: RecordState): void;
};
const contracts: Record<string, Record<string, KindContract>> = {
  'church-ops': churchContract, 'permit-warranty': constructionContract,
  consignment: consignmentContract, 'food-truck-ops': foodContract,
  'hoa-property-management': propertyContract, 'pet-service-manager': petContract,
};
const typePrefix = 'industry_v1:';
const pageSize = 200;
const idSchema = z.string().uuid();
const titleSchema = z.string().trim().min(2).max(160);
const dataSchema = z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,49}$/), z.union([
  z.string().max(2000), z.number().finite(), z.boolean(), z.null(),
])).refine(data => Object.keys(data).length <= 30 && JSON.stringify(data).length <= 12000);
const createSchema = z.object({ kind: z.string().min(1).max(40), title: titleSchema, status: z.string().max(40).optional(), data: dataSchema }).strict();
const patchSchema = z.object({ expectedVersion: z.number().int().positive(),
  title: titleSchema.optional(), status: z.string().max(40).optional(), data: dataSchema.optional(), propertyTriageReason:z.string().trim().min(8).max(500).optional(), propertyAssetCorrectionReason:z.string().trim().min(8).max(500).optional(),
}).strict().refine(body => body.title !== undefined || body.status !== undefined || body.data !== undefined);
const querySchema = z.object({ after: idSchema.optional() }).strict();
const validId = (id: unknown): id is string => idSchema.safeParse(id).success;
const typeName = (kind: string) => typePrefix + kind;

type Item = typeof items.$inferSelect;
const represent = ({ id, tenantId, itemType, title, status, data, version, updatedAt, createdByUserId }: Item, actorId?: string) => {
  let visible=data;
  if(itemType===typeName('checkout_line_return')||itemType===typeName('markdown_batch_application')||itemType===typeName('location_cycle_count')||itemType===typeName('location_count_review')||itemType===typeName('payout_approval_request')||itemType===typeName('payout_approval_decision')) visible={...data,recordedByMe:Boolean(actorId&&actorId===createdByUserId)};
  if(itemType===typeName('cycle_count')) visible={...data,sealedByMe:Boolean(actorId&&actorId===createdByUserId)};
  if(itemType===typeName('cycle_discrepancy_review')&&data.outcome==='still_missing')
    visible={...data,reviewedByMe:Boolean(actorId&&actorId===createdByUserId)};
  if(itemType===typeName('crew_ack')&&actorId===createdByUserId) visible={...data,acknowledgedByMe:true};
  if(itemType===typeName('stock_item')&&status==='held'){
    const {holdBy,...publicData}=data;
    visible={...publicData,heldByMe:actorId===holdBy};
  }
  return {id,tenantId,kind:itemType.slice(typePrefix.length),title,status,data:visible,version,updatedAt};
};
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
function hasManagerAccess(request: unknown) {
  const { tenantModuleAccessLevel: level, tenantContext } = request as {
    tenantModuleAccessLevel?: string; tenantContext?: { role: string };
  };
  // The central resolver already validated entitlement. Do not elevate explicit
  // viewer access; organization owners/admins can manage a write-capable module.
  return level === 'manager' || (level === 'user' &&
    (tenantContext?.role === 'owner' || tenantContext?.role === 'admin'));
}

class IndustryError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
const invalid = (error: string) => new IndustryError(400, 'INDUSTRY_RECORD_INVALID', error);
const notFound = () => new IndustryError(404, 'INDUSTRY_RECORD_NOT_FOUND', 'Record not found.');
const badState = (error: string) => new IndustryError(409, 'INDUSTRY_STATE_CONFLICT', error);
const managerRequired = () => new IndustryError(403, 'INDUSTRY_MANAGER_REQUIRED', 'Only a manager can review a substitution.');
const resourceManagerRequired = () => new IndustryError(403, 'INDUSTRY_MANAGER_REQUIRED', 'Only a manager can decide a resource reservation.');
const qualificationManagerRequired = () => new IndustryError(403,'INDUSTRY_MANAGER_REQUIRED','A Church Ops manager must set a role qualification requirement.');
const readinessManagerRequired = () => new IndustryError(403, 'INDUSTRY_MANAGER_REQUIRED', 'Only a manager can sign a readiness exception.');

function respond(reply: FastifyReply, error: unknown) {
  if (error instanceof IndustryError) return reply.code(error.status).send({ code: error.code, error: error.message });
  if (error instanceof z.ZodError) {
    return reply.code(400).send({ code: 'INDUSTRY_RECORD_INVALID', error: 'Check the required fields and their format.' });
  }
  throw error;
}

function parseRecordData(contract: KindContract, input: unknown): Data {
  try { return dataSchema.parse(contract.parse(input)); }
  catch (error) {
    if (error instanceof z.ZodError || (error instanceof Error && /^[A-Z_]+$/.test(error.message))) {
      throw invalid('Check the required fields and their format.');
    }
    throw error;
  }
}

function scope(tenantId: string, slug: string) {
  return [eq(items.tenantId, tenantId), eq(items.moduleSlug, slug), isNull(items.deletedAt)];
}

function statementScope(tenantId:string,consignorId:Data[string]) {
  return [...scope(tenantId,'consignment'),eq(items.itemType,typeName('period_statement')),
    sql`${items.data} ->> 'consignorId' = ${consignorId}`];
}
async function latestConsignmentStatement(tx:Transaction,tenantId:string,consignorId:Data[string]) {
  const [closed]=await tx.select({data:items.data}).from(items).where(and(...statementScope(tenantId,consignorId)))
    .orderBy(desc(sql`${items.data} ->> 'periodThrough'`)).limit(1);
  return closed?.data;
}

async function enforce(
  tx: Transaction, tenantId: string, slug: string, kind: string, contract: KindContract,
  next: RecordState, actorId: string, current?: Item, manager = false,
) {
  if (contract.parent) {
    const link = next.data[contract.parent.field];
    if (!validId(link)) throw invalid('Choose a related record.');
    if (current && current.data[contract.parent.field] !== link) {
      throw badState('A saved record cannot be moved to another parent.');
    }
    const [parent] = await tx.select().from(items).where(and(
      ...scope(tenantId, slug), eq(items.id, link), eq(items.itemType, typeName(contract.parent.kind)),
    )).limit(1);
    if (!parent) throw notFound();
    if(slug==='hoa-property-management'&&(kind==='property_asset'||(kind==='maintenance'&&!current&&next.data.assetId))&&
      parent.status!=='active')throw badState('Select an active property location.');
    if (slug === 'permit-warranty' && kind === 'change_order_plan') {
      try { checkConstructionChangeOrderBaseline(parent, next); }
      catch (error) {
        if (error instanceof Error) throw badState(error.message);
        throw error;
      }
    }
    if (slug === 'church-ops' && ['coverage', 'service_cue'].includes(kind) && parent.status !== 'planned') {
      throw badState('Service assignments and cue items are editable only while planned.');
    }
    if (slug === 'food-truck-ops' && kind === 'prep_item' && !['planned', 'prepping'].includes(parent.status)) {
      throw badState('Prep is editable only while the event is planned or preparing.');
    }
  }
  if(slug==='hoa-property-management'&&kind==='property_asset'){
    if(!current){
      const [prior]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,slug),
        eq(items.itemType,typeName('property_asset')),sql`lower(${items.data}->>'assetTag')=lower(${String(next.data.assetTag)})`)).limit(1);
      if(prior)throw badState('This asset tag is already registered. Refresh and open the existing asset.');
    }
    if(current&&current.status==='active'&&next.status==='retired'){
      const [openWork]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,slug),
        eq(items.itemType,typeName('maintenance')),sql`${items.data}->>'assetId'=${current.id}`,sql`${items.status}<>'accepted'`)).limit(1);
      if(openWork)throw badState('Complete and accept the linked open work order before retiring this asset.');
    }
  }
  if(slug==='hoa-property-management'&&kind==='maintenance'&&!current&&next.data.assetId){
    if(!manager)throw new IndustryError(403,'INDUSTRY_MANAGER_REQUIRED','Only a manager can link a registered asset to new work.');
    const [asset]=await tx.select().from(items).where(and(...scope(tenantId,slug),eq(items.itemType,typeName('property_asset')),
      eq(items.id,String(next.data.assetId)))).limit(1);
    if(!asset)throw notFound();
    if(asset.status!=='active'||asset.version!==next.data.assetVersion||asset.data.unitId!==next.data.unitId)
      throw badState('The asset or property location changed. Reopen the current active asset before creating work.');
    // A repeated submit for the same open maintenance intent never creates a
    // second matching order. A different real issue can still be recorded.
    const [matching]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,slug),
      eq(items.itemType,typeName('maintenance')),sql`${items.status}<>'accepted'`,
      sql`${items.data}->>'assetId'=${asset.id}`,sql`${items.data}->>'dueDate'=${String(next.data.dueDate)}`,
      sql`${items.data}->>'category'=${String(next.data.category)}`,sql`${items.data}->>'description'=${String(next.data.description)}`)).limit(1);
    if(matching)throw badState('This matching open asset work is already recorded. Refresh and open the existing order.');
  }
  if (slug === 'food-truck-ops' && kind === 'service_event' && current && ['serving', 'closed'].includes(next.status)) {
    const prep = await tx.select({ status: items.status }).from(items).where(and(
      ...scope(tenantId, slug), eq(items.itemType, typeName('prep_item')),
      sql`${items.data} ->> 'eventId' = ${current.id}`,
    ));
    if (prep.length === 0 || prep.some(row => row.status !== 'ready')) {
      throw badState('Add prep items and mark every item ready before moving the event forward.');
    }
  }
  if(slug==='pet-service-manager'&&kind==='eligibility_desk_receipt')
    await enforcePetEligibilityDesk(tx,tenantId,actorId,next.data,current,badState,notFound);
  if(slug==='pet-service-manager'&&kind==='service_booking')
    await enforcePetVisitSchedule({tx,tenantId,next,current,badState});
  if (slug === 'church-ops' && kind === 'coverage') {
    const name = String(next.data.assignment ?? '');
    const volunteerId = next.data.volunteerId || null;
    const assignmentChanged = name !== String(current?.data.assignment ?? '') ||
      volunteerId !== (current?.data.volunteerId || null);
    if (assignmentChanged && name) {
      if (!validId(volunteerId)) throw invalid('Choose an active volunteer from the roster.');
      const [volunteer] = await tx.select({ title: items.title }).from(items).where(and(
        ...scope(tenantId, slug), eq(items.id, volunteerId), eq(items.itemType, typeName('volunteer')),
        eq(items.status, 'active'),
      )).limit(1);
      if (!volunteer || volunteer.title !== name) throw notFound();
    } else if (!name && volunteerId !== null) throw invalid('Clear the volunteer when opening a coverage slot.');
  }
  if (slug === 'pet-service-manager') await enforcePetWorker({tx,tenantId,kind,next,current,actorId,manager,badState,notFound});
  await enforceFoodPetIntegrity({ tx, tenantId, slug, kind, next, current, actorId, badState, notFound });
  try { contract.validateState?.(next, current); }
  catch (e) {
    if (e instanceof z.ZodError) throw invalid('Check the required fields and their format.');
    // These handlers provide static domain guidance; never echo database errors here.
    if (e instanceof Error) throw badState(e.message.slice(0, 180));
    throw e;
  }
  await enforceChurchScheduling({tx,tenantId,slug,kind,next,current,badState,notFound});
}

// Serialize domain commands inside a tenant/module, including parent/child state
// checks. Existing records use their original item type and are not migrated.
async function lockScope(tx: Transaction, tenantId: string, slug: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:' + tenantId + ':' + slug}, 0))`);
}

export async function registerIndustryOperationsRoutes(app: FastifyInstance) {
  registerChurchCareConsentRoutes(app,databasePool);
  await mountChurchGivingLedgerIfEnabled(app);
  await registerChurchRosterImportRoutes(app, hasManagerAccess);
  registerChurchVolunteerInterestRoutes(app,hasManagerAccess);
  await registerChurchRosterDuplicateReviewRoutes(app, hasManagerAccess);
  await registerChurchVolunteerSelfRoutes(app,hasManagerAccess);
  registerConstructionCloseoutRoutes(app,hasManagerAccess);
  await registerChurchFreeEventRoutes(app,hasManagerAccess);
  await registerChurchFreeEventAttendanceRoutes(app,hasManagerAccess);
  await registerChurchAdultServiceDoorRoutes(app,hasManagerAccess);
  await registerChurchSmallGroupRoutes(app,hasManagerAccess);
  registerChurchMyWorkRoutes(app);
  registerChurchGroupScheduleChangeRoutes(app,hasManagerAccess);
  registerConsignmentBinBatch(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentFutureTermsCohort(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentAgreementBatch(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentNewConsignor(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentAgreementDocument(app,hasManagerAccess);
  registerConsignmentLocationCount(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentPosSourceReplacement(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentPosUnknownBatch(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerPosReconciliation(app,hasManagerAccess);
  registerPosSaleBatch(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentIntakeReceipt(app,hasManagerAccess);
  registerConsignmentPrivateIntakePhoto(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentPickupBatch(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentIntakeFloorBatch(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentManualFloorRelease(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentCheckoutRecovery(app);
  registerConsignmentOverrideReview(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerOwnedMovementBatch(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentOwnedBinCount(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerMixedShelfCount(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentExpiryWorklist(app,hasManagerAccess);
  registerConsignmentOwnedMissing(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentTagReprint(app,hasManagerAccess);
  registerConsignmentBatchIntakePreparation(app,hasManagerAccess);
  registerConsignmentReceivedCatalogCorrection(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentTagPrintBatch(app,hasManagerAccess);
  registerConsignmentMixedBinMovement(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentMarkdownBatchWithdrawal(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentCashShift(app,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentDrawerReview(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentRoleMatrix(app,hasManagerAccess);
  registerConsignmentNativeCashDrop(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentCashDropPlanning(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentDrawerSourceReview(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentPeriodJournal(app,hasManagerAccess);
  registerConsignmentDrawerRecount(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentIntakeResolutionCohort(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentLineReturnBatch(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'),async(tx,tenantId,consignorId)=>{const last=await latestConsignmentStatement(tx,tenantId,consignorId);return typeof last?.periodThrough==='string'?last.periodThrough:null;});
  registerConsignmentUnpaidHoldRelease(app,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentWithdrawToPickupBin(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentUnpaidHoldRelease(app,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'),hasManagerAccess);
  registerConsignmentUnpaidHoldBatch(app,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentPickupFollowupBatch(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentPickupWorklist(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentStockReport(app,hasManagerAccess);
  registerConsignmentPayoutSubset(app,hasManagerAccess);
  registerConsignmentPayoutReadback(app,hasManagerAccess);
  registerConsignmentPayoutException(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentStoreCredit(app,hasManagerAccess);
  registerConsignmentPhysicalHandback(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentPosException(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentReturnQuarantine(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentReturnFinanceCase(app,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,'consignment'));
  registerConsignmentPosNativeLine(app,hasManagerAccess);
  registerConsignmentDocumentPreview(app,hasManagerAccess);
  registerConsignorPortal(app,hasManagerAccess);
  registerConsignmentSettlementWitnesses(app,hasManagerAccess);
  registerConsignmentStockCsv(app,hasManagerAccess);
  registerConsignmentRollForward(app,hasManagerAccess);
  registerConsignmentClosePreview(app,hasManagerAccess);
  await registerChurchSmallGroupJoinRoutes(app);
  registerChurchGroupAvailability(app);
  registerChurchGroupMeetingIntent(app);
  await registerChurchServiceFollowupRoutes(app,hasManagerAccess);
  await registerChurchResourceAlternativeRoutes(app,hasManagerAccess);
  await registerChurchResourceReplacementRoutes(app,hasManagerAccess);
  await registerChurchCoverageReviewRoutes(app,hasManagerAccess);
  registerChurchQualificationRenewalRoutes(app,hasManagerAccess);
  await registerChurchStaffingCloseoutRoutes(app,hasManagerAccess);
  await registerChurchNewcomerFollowupRoutes(app,hasManagerAccess);
  registerChurchBlockerWorkRoutes(app,hasManagerAccess);
  registerChurchResourceTurnoverRoutes(app,hasManagerAccess);
  registerChurchResourceSeriesRoutes(app,hasManagerAccess);
  registerChurchRoomReconciliationRoutes(app,hasManagerAccess);
  await registerChurchCampusScheduleRoutes(app,hasManagerAccess);
  await registerChurchProducerRoutes(app,hasManagerAccess);
  registerChurchCueBatchRoutes(app,hasManagerAccess);
  registerChurchAdultAttendanceBatch(app,hasManagerAccess,async(tx,tenantId,actorId,title,data)=>{
    const kind='volunteer_attendance',slug='church-ops',contract=churchContract.volunteer_attendance,next={status:contract.initial,data};
    try{await enforce(tx,tenantId,slug,kind,contract,next,actorId,undefined,true);
      await enforceChurchAdultAttendance({tx,tenantId,slug,kind,title,next,badState,notFound});
    }catch(e){if(e instanceof IndustryError)throw new ChurchAttendanceBatchRefusal(e.status,e.message);throw e;}
  });
  registerChurchBlockerBatchRoutes(app,hasManagerAccess);
  registerFoodPrepItemBatchRoutes(app,hasManagerAccess);
  registerFoodCrewPrepBriefRoutes(app,hasManagerAccess);
  for (const [slug, kinds] of Object.entries(contracts)) {
    const readGuards = [requireTenantMember, requireTenantModuleAccess(slug)];
    const writeGuards = [...readGuards, requireTenantModuleWriteAccess];
    const path = `/v1/modules/${slug}/industry-operations`;
    if(slug==='hoa-property-management'){registerPropertyInternalMaintenance(app,path+'/internal-maintenance',writeGuards,hasManagerAccess);registerNativeVendorCloseout(app,path+'/native-vendor-closeout',writeGuards,hasManagerAccess);registerPropertyAssetIntake(app,path+'/asset-intake',writeGuards,hasManagerAccess);}
    if (slug === 'pet-service-manager') {
      registerPetTrainingFollowup(app,path+'/training-followup',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetPracticeProposal(app,path+'/practice-proposal',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetGoalSuccessor(app,path+'/training-goal-successor',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetFreezeReplacement(app,path+'/freeze-replacement',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{
          try{
            const contract=kinds.package_freeze;
            if(current&&!contract.transitions[current.status]?.includes(next.status))throw badState('The exact freeze stage changed.');
            await enforce(tx,tenantId,slug,'package_freeze',contract,next,actorId,current,true);
          }catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetVisitTimeDispute(app,path+'/visit-time-dispute',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetWorkerQualificationRenewal(app,path+'/worker-qualification-renewal',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,kind,next,current)=>{try{await enforce(tx,tenantId,slug,kind,kinds[kind],next,actorId,current,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}});
      registerPetWorkerHoursReplacement(app,path+'/worker-hours-replacement',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{try{await enforce(tx,tenantId,slug,'worker_availability',kinds.worker_availability,next,actorId,current,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}});
      registerPetWorkerPeriod(app,path+'/worker-period',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetRenewalScheduleReplacement(app,path+'/renewal-schedule-replacement',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{
          try{const contract=kinds.package_renewal;if(next.status==='approved'||!['draft','paused','voided'].includes(next.status)||current&&!contract.transitions[current.status]?.includes(next.status))throw badState('Only unissued renewal transitions are allowed.');
            await enforce(tx,tenantId,slug,'package_renewal',contract,next,actorId,current,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetStaffTimingAmendment(app,path+'/staff-timing-amendment',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{
          try{const contract=kinds.staff_request_intake;
            if(current?current.status!=='pending'||next.status!=='declined':next.status!=='pending')throw badState('Only exact pending staff timing amendment is allowed.');
            contract.validateState?.(next,current);await enforce(tx,tenantId,slug,'staff_request_intake',contract,next,actorId,current,true);
          }catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetStaleRequestBatch(app,path+'/stale-request-batch',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{
          try{const contract=kinds.staff_request_intake;if(!contract.transitions[current.status]?.includes(next.status)||next.status!=='closed_stale')throw badState('The exact pending request changed.');
            contract.validateState?.(next,current);await enforce(tx,tenantId,slug,'staff_request_intake',contract,next,actorId,current,true);
          }catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetRenewalBatch(app,path+'/renewal-batch',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{
          try{
            const contract=kinds.package_renewal;
            if(!contract.transitions[current.status]?.includes(next.status)||!['draft','paused','voided'].includes(next.status))throw badState('Exact non-issuing renewal disposition changed.');
            contract.validateState?.(next,current);
            await enforce(tx,tenantId,slug,'package_renewal',contract,next,actorId,current,true);
          }catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetWorkerAbsence(app,path+'/worker-absence',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{
          try{
            const contract=kinds.worker_time_off;
            if(current){if(!contract.transitions[current.status]?.includes(next.status)||next.status!=='withdrawn')throw badState('Exact time-off release changed.');contract.validateState?.(next,current);}
            await enforce(tx,tenantId,slug,'worker_time_off',contract,next,actorId,current,true);
          }catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetProspectIntake(app,path+'/prospect-intake',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,kind,next)=>{
          try{const contract=kinds[kind];if(next.status!==contract.initial)throw badState('Only new native intake stages are allowed.');
            await enforce(tx,tenantId,slug,kind,contract,next,actorId,undefined,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetIntakeCorrection(app,path+'/intake-correction',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{
          try{
            const contract=kinds.household_intake,data=parseRecordData(contract,next.data);
            if(current&&!contract.transitions[current.status]?.includes(next.status))throw badState('Exact intake stage changed.');
            await enforce(tx,tenantId,slug,'household_intake',contract,{status:next.status,data},actorId,current,true);
          }catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetNativeImport(app,path+'/native-import',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,kind,next,current)=>{
          try{
            if(current.status!=='active'||next.status!=='active'||!['household','pet_profile'].includes(kind))throw badState('Only current native active intake identity may be corrected.');
            await enforce(tx,tenantId,slug,kind,kinds[kind],next,actorId,current,true);
          }catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetVisitContacts(app,path+'/visit-contacts',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetUnlinkedVisitAssignment(app,path+'/unlinked-visit-assignment',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{try{await enforce(tx,tenantId,slug,'service_booking',kinds.service_booking,next,actorId,current,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}});
      registerPetCoverageBackupCohort(app,path+'/worker-coverage/backup-cohort',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{try{await enforce(tx,tenantId,slug,'visit_dispatch',kinds.visit_dispatch,next,actorId,current,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}});
      registerPetCoverageCohort(app,path+'/worker-coverage/cohort',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next)=>{try{await enforce(tx,tenantId,slug,'visit_dispatch',kinds.visit_dispatch,next,actorId,undefined,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}});
      app.get(path + '/worker-coverage', {preHandler:writeGuards}, async(request,reply)=>{
        reply.header('Cache-Control','private, no-store');
        if(!hasManagerAccess(request))return reply.code(404).send({error:'Worker coverage review not found.'});
        const parsed=z.object({date:z.string().refine(validCoverageDate)}).strict().safeParse(request.query);
        if(!parsed.success)return reply.code(400).send({error:'Choose one valid recorded visit date.'});
        const {tenantId}=(request as any).tenantContext as {tenantId:string};
        try{return await db.transaction(tx=>listPetWorkerCoverage(tx,tenantId,parsed.data.date),
          {isolationLevel:'repeatable read',accessMode:'read only'});}
        catch{request.log.error('Pet worker coverage review unavailable');
          return reply.code(503).send({error:'Worker coverage could not be verified.'});}
      });
      registerPetProactiveRenewal(app,path+'/proactive-renewal',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetHouseholdServiceHold(app,path+'/household-service-hold',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{try{await enforce(tx,tenantId,slug,'service_eligibility_hold',kinds.service_eligibility_hold,next,actorId,current,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}});
      registerPetEligibilityRenewal(app,path+'/eligibility-renewal',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetClassScheduleCorrection(app,path+'/class-schedule-correction',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetClassStaffing(app,path+'/class-staffing',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetWorkerDispatch(app,path+'/worker-dispatch',writeGuards,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetArrivalException(app,path+'/arrival-exception',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetActiveCareTimeline(app,path+'/active-care-timeline',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetReturnFollowthrough(app,path+'/return-followthrough',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetActiveCareSupport(app,path+'/active-care-support',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetBookedHandoff(app,path+'/booked-handoff',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetCareFollowupVisit(app,path+'/care-followup-visit',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetCompletedCareHandoff(app,path+'/completed-care-handoff',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetPrivateMedia(app,path+'/private-media',readGuards,writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetOwnerReadiness(app,path+'/owner-readiness',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next)=>{try{await enforce(tx,tenantId,slug,'service_eligibility_hold',kinds.service_eligibility_hold,next,actorId,undefined,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}});
      registerPetOwnerWaiver(app,path+'/owner-waiver',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetSummaryRevision(app,path+'/summary-revision',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetOwnerReports(app,path+'/owner-reports',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetOwnerTiming(app,path+'/owner-timing',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetOwnerClass(app,path+'/owner-class',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug),async(tx,tenantId,actorId,kind,input)=>{
          try{
            const contract=kinds[kind],data=parseRecordData(contract,input);
            await enforce(tx,tenantId,slug,kind,contract,{status:contract.initial,data},actorId,undefined,true);
            const [created]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:slug,
              itemType:typeName(kind),title:kind==='class_enrollment'?'Class reservation':'Class waitlist',
              status:contract.initial,data}).returning();
            await tx.insert(activityFeed).values({tenantId,userId:actorId,action:slug+'_industry_created',
              entityType:created.itemType,entityId:created.id,metadata:{moduleSlug:slug,status:created.status,source:'owner_class_review'}});
            return created;
          }catch(error){
            if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);
            throw error;
          }
        });
      registerPetSeriesExtension(app,path+'/series-extension',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug),async(tx,tenantId,actorId,kind,next,current)=>{
          try{
            const contract=kinds[kind];
            if(current&&!contract.transitions[current.status]?.includes(next.status))throw badState('The native series stage changed.');
            await enforce(tx,tenantId,slug,kind,contract,next,actorId,current,true);
          }catch(error){
            if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);
            throw error;
          }
        });
      registerPetMultipetBooking(app,path+'/household-booking',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next)=>{
          try{await enforce(tx,tenantId,slug,'service_booking',kinds.service_booking,next,actorId,undefined,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetTerminalRebook(app,path+'/terminal-rebook',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next)=>{
          try{await enforce(tx,tenantId,slug,'service_booking',kinds.service_booking,next,actorId,undefined,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetSlotSwap(app,path+'/slot-swap',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{
          try{await enforce(tx,tenantId,slug,'service_booking',kinds.service_booking,next,actorId,current,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetRenewalPolicy(app,path+'/renewal-policy',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug));
      registerPetDelegatedDesk(app,path+'/delegated-desk',readGuards,writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next)=>{try{await enforce(tx,tenantId,slug,'service_booking',kinds.service_booking,next,actorId,undefined,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}});
      registerPetFindVisitSlot(app,path+'/find-visit-slot',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next)=>{try{await enforce(tx,tenantId,slug,'service_booking',kinds.service_booking,next,actorId,undefined,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}});
      registerPetIrregularVisits(app,path+'/irregular-visits',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next)=>{try{await enforce(tx,tenantId,slug,'service_booking',kinds.service_booking,next,actorId,undefined,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}});
      registerPetDayMove(app,path+'/day-move',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{
          try{
            const contract=kinds.service_booking;
            if(current.status!=='booked'||next.status!=='booked'||(current.data.packageId??null)!==(next.data.packageId??null))throw badState('Only current booked appointments retaining the exact original package may move.');
            await enforce(tx,tenantId,slug,'service_booking',contract,next,actorId,current,true);
          }catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        },async(tx,tenantId,actorId,next)=>{
          try{await enforce(tx,tenantId,slug,'pet_room_closure',kinds.pet_room_closure,next,actorId,undefined,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetHouseholdCancellation(app,path+'/household-cancellation',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug),async(tx,tenantId,actorId,current)=>{
          try{
            const contract=kinds.service_booking;
            if(current.status!=='booked'||(current.data.packageId??null)!==null||!contract.transitions[current.status]?.includes('cancelled'))throw badState('Only current ordinary uncredited visits can be cancelled.');
            const data=parseRecordData(contract,current.data);
            await enforce(tx,tenantId,slug,'service_booking',contract,{status:'cancelled',data},actorId,current,true);
            const entries=(value:Data)=>Object.entries(value).sort(([a],[b])=>a.localeCompare(b));
            if(JSON.stringify(entries(data))!==JSON.stringify(entries(current.data)))throw badState('This visit requires an independent ordinary cancellation.');
          }catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetArrivalCancellation(app,path+'/arrival-cancellation',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug),async(tx,tenantId,actorId,current)=>{
          try{
            const contract=kinds.service_booking;
            if(current.status!=='booked'||(current.data.packageId??null)!==null||!contract.transitions[current.status]?.includes('cancelled'))throw badState('Only current ordinary uncredited visits can be cancelled.');
            const data=parseRecordData(contract,current.data);
            await enforce(tx,tenantId,slug,'service_booking',contract,{status:'cancelled',data},actorId,current,true);
            const entries=(value:Data)=>Object.entries(value).sort(([a],[b])=>a.localeCompare(b));
            if(JSON.stringify(entries(data))!==JSON.stringify(entries(current.data)))throw badState('This visit requires an independent ordinary cancellation.');
          }catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetReadinessVisitRelease(app,path+'/readiness-visit-release',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug),async(tx,tenantId,actorId,current)=>{
          try{
            const contract=kinds.service_booking;
            if(current.status!=='booked'||(current.data.packageId??null)!==null||!contract.transitions[current.status]?.includes('cancelled'))throw badState('Only current ordinary uncredited visits can be cancelled.');
            const data=parseRecordData(contract,current.data);
            await enforce(tx,tenantId,slug,'service_booking',contract,{status:'cancelled',data},actorId,current,true);
            const entries=(value:Data)=>Object.entries(value).sort(([a],[b])=>a.localeCompare(b));
            if(JSON.stringify(entries(data))!==JSON.stringify(entries(current.data)))throw badState('This visit requires an independent ordinary cancellation.');
          }catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetSeriesCancellation(app,path+'/series-cancellation',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug),async(tx,tenantId,actorId,current)=>{
          try{
            const contract=kinds.service_booking;
            if(current.status!=='booked'||current.data.packageId!==null||!contract.transitions[current.status]?.includes('cancelled'))
              throw badState('Only a current uncredited booked occurrence can be cancelled in this batch.');
            const data=parseRecordData(contract,current.data);
            await enforce(tx,tenantId,slug,'service_booking',contract,{status:'cancelled',data},actorId,current,true);
            // The batch changes only native status/version. If a native guard
            // would alter another field, require a separate ordinary edit.
            const entries=(value:Data)=>Object.entries(value).sort(([a],[b])=>a.localeCompare(b));
            if(JSON.stringify(entries(data))!==JSON.stringify(entries(current.data)))throw badState('This occurrence requires an independent ordinary cancellation.');
          }catch(error){
            if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);
            throw error;
          }
        });
      registerPetOfferRotation(app,path+'/offer-rotation',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{
          try{const contract=kinds.class_waitlist;if(!contract.transitions[current.status]?.includes(next.status))throw badState('The exact waitlist stage changed.');
            await enforce(tx,tenantId,slug,'class_waitlist',contract,next,actorId,current,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetWaitlistRequeue(app,path+'/waitlist-requeue',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next)=>{try{await enforce(tx,tenantId,slug,'class_waitlist',kinds.class_waitlist,next,actorId,undefined,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}});
      registerPetWaitlistTransfer(app,path+'/waitlist-transfer',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{
          try{
            const contract=kinds.class_waitlist;
            if(current&&!contract.transitions[current.status]?.includes(next.status))throw badState('The exact waitlist stage changed.');
            await enforce(tx,tenantId,slug,'class_waitlist',contract,next,actorId,current,true);
          }catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetClassReadinessRelease(app,path+'/class-readiness-release',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{
          try{
            const contract=kinds.class_enrollment,data=parseRecordData(contract,next.data);
            if(!contract.transitions[current.status]?.includes(next.status))throw badState('Exact reservation stage changed.');
            await enforce(tx,tenantId,slug,'class_enrollment',contract,{status:next.status,data},actorId,current,true);
          }catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetClassTransfer(app,path+'/class-transfer',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug),async(tx,tenantId,actorId,next,current)=>{
          try{
            const contract=kinds.class_enrollment,data=parseRecordData(contract,next.data);
            if(current&&!contract.transitions[current.status]?.includes(next.status))throw badState('The exact reservation stage changed.');
            await enforce(tx,tenantId,slug,'class_enrollment',contract,{status:next.status,data},actorId,current,true);
          }catch(error){
            if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);
            throw error;
          }
        });
      registerPetMakeupCohort(app,path+'/makeup-cohort',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next,current)=>{
          try{const contract=kinds.class_makeup;if(current.status!=='draft'||next.status!=='approved'||!contract.transitions[current.status]?.includes(next.status))throw badState('Choose current draft makeup reviews.');await enforce(tx,tenantId,slug,'class_makeup',contract,next,actorId,current,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}
        });
      registerPetClassCloseout(app,path+'/class-closeout',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug),async(tx,tenantId,actorId,current,status)=>{
          try{
            const kind=current.itemType==='industry_v1:class_enrollment'?'class_enrollment':current.itemType==='industry_v1:group_class'?'group_class':null;
            // The private closeout route permits cancellation only after verifying
            // an exact interrupted-class/early-departure evidence pin. Retain
            // ordinary native cancellation guards below (including makeup custody).
            if(!kind||!(kind==='class_enrollment'?['attended','no_show','cancelled']:['completed']).includes(status))
              throw badState('Only explicit native attendance, interruption cancellation and completion are supported.');
            const contract=kinds[kind];
            if(!contract.transitions[current.status]?.includes(status))throw badState('The native class stage changed.');
            const data=parseRecordData(contract,current.data);
            await enforce(tx,tenantId,slug,kind,contract,{status,data},actorId,current,true);
            const entries=(value:Data)=>Object.entries(value).sort(([a],[b])=>a.localeCompare(b));
            if(JSON.stringify(entries(data))!==JSON.stringify(entries(current.data)))throw badState('The native record needs individual review.');
          }catch(error){
            if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);
            throw error;
          }
        });
      registerPetStaffNewVisit(app,path+'/staff-new-visit',writeGuards,hasManagerAccess,(tx,tenantId)=>lockScope(tx,tenantId,slug),
        async(tx,tenantId,actorId,next)=>{try{await enforce(tx,tenantId,slug,'service_booking',kinds.service_booking,next,actorId,undefined,true);}
          catch(error){if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);throw error;}});
      registerPetNewVisitRequest(app,path+'/owner-new-visit',writeGuards,hasManagerAccess,
        (tx,tenantId)=>lockScope(tx,tenantId,slug),async(tx,tenantId,actorId,title,input)=>{
          try{
            const contract=kinds.service_booking,data=parseRecordData(contract,input);
            // Identical native booking domain guards, while the exact private
            // request and ordinary booking are locked in one transaction.
            await enforce(tx,tenantId,slug,'service_booking',contract,{status:contract.initial,data},actorId,undefined,true);
            const [created]=await tx.insert(items).values({tenantId,createdByUserId:actorId,moduleSlug:slug,
              itemType:typeName('service_booking'),title,status:contract.initial,data}).returning();
            await tx.insert(activityFeed).values({tenantId,userId:actorId,action:`${slug}_industry_created`,
              entityType:created.itemType,entityId:created.id,metadata:{moduleSlug:slug,status:created.status}});
            return created;
          }catch(error){
            if(error instanceof IndustryError)throw new PetPrivateRefusal(error.status,error.message);
            throw error;
          }
        });
      app.get(path + '/care-recovery-scope', {preHandler:writeGuards}, async(request,reply)=>{
        reply.header('Cache-Control','private, no-store');
        const errors={error:'Current assigned visit recovery scope was not confirmed.'};
        const input=z.object({visitId:idSchema,expectedVersion:z.string().regex(/^[1-9][0-9]{0,9}$/)
          .transform(Number).refine(n=>n<=2147483646)}).strict().safeParse(request.query);
        if(!input.success)return reply.code(400).send(errors);
        const {tenantContext,user,authTokenFingerprint,authSession}=request as any;
        if(!tenantContext?.membershipRole||!user?.id||typeof authTokenFingerprint!=='string'||
          (authSession?.sessionType!=='platform'&&(authSession?.sessionType!=='module'||authSession.moduleId!==slug)))
          return reply.code(404).send(errors);
        try{
          const proof=await db.transaction(tx=>petCareRecoveryScope(tx,{tenantId:tenantContext.tenantId,userId:user.id,
            fingerprint:authTokenFingerprint,visitId:input.data.visitId,version:input.data.expectedVersion}),
            {accessMode:'read only',isolationLevel:'repeatable read'});
          return proof??reply.code(404).send(errors);
        }catch{
          request.log.error('Pet care restart recovery verification unavailable');
          return reply.code(503).send(errors);
        }
      });
      app.get(path + '/practice-export-scope', {preHandler:readGuards}, async (request,reply)=>{
        reply.header('Cache-Control','private, no-store');
        const errors={error:'This exact practice export could not be verified.'};
        const {tenantContext}=request as unknown as {tenantContext:{tenantId:string;membershipRole:string|null;viaPlatformRole:boolean}};
        if(!hasManagerAccess(request)||tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))
          return reply.code(404).send(errors);
        const input=z.object({id:idSchema,kind:z.enum(['homework_handoff','homework_correction']),
          expectedVersion:z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).refine(n=>n<=2147483646)}).strict().safeParse(request.query);
        if(!input.success)return reply.code(400).send(errors);
        const target=input.data,tenantId=tenantContext.tenantId;
        try{
          const verified=await db.transaction(async tx=>{
            const [record]=await tx.select({id:items.id,version:items.version,data:items.data}).from(items).where(and(
              ...scope(tenantId,slug),eq(items.id,target.id),eq(items.version,target.expectedVersion),
              eq(items.itemType,typeName(target.kind)),eq(items.status,target.kind==='homework_handoff'?'acknowledged':'recorded'),
            )).limit(1);
            if(!record||typeof record.data.visitId!=='string'||typeof record.data.visitVersion!=='number')return null;
            const [visit]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,slug),
              eq(items.id,record.data.visitId),eq(items.version,record.data.visitVersion),
              eq(items.itemType,typeName('service_booking')),eq(items.status,'completed'))).limit(1);
            if(!visit)return null;
            if(target.kind==='homework_correction'){
              if(typeof record.data.handoffId!=='string'||typeof record.data.handoffVersion!=='number')return null;
              const [original]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,slug),
                eq(items.id,record.data.handoffId),eq(items.version,record.data.handoffVersion),
                eq(items.itemType,typeName('homework_handoff')),eq(items.status,'withdrawn'),
                sql`${items.data}->>'visitId'=${record.data.visitId}`,sql`${items.data}->>'withdrawalReason'='record_error'`)).limit(1);
              if(!original)return null;
            }
            return {id:record.id,version:record.version,kind:target.kind};
          },{isolationLevel:'repeatable read',accessMode:'read only'});
          return verified??reply.code(404).send(errors);
        }catch{
          request.log.error('Pet practice export scope unavailable');
          return reply.code(503).send(errors);
        }
      });
      app.get(path+'/renewal-receipt',{preHandler:readGuards},async(request,reply)=>{
        reply.header('Cache-Control','private, no-store');
        const hidden={error:'Renewal receipt not found.'};
        if(!hasManagerAccess(request))return reply.code(404).send(hidden);
        const version=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).refine(n=>n<=2147483646);
        const parsed=z.object({packageId:idSchema,renewalId:idSchema,expectedVersion:version,
          expectedStatus:z.enum(['draft','approved']),includeCurrent:z.literal('1').optional()}).strict().safeParse(request.query);
        if(!parsed.success)return reply.code(400).send({error:'Choose an exact reviewed renewal.'});
        const {tenantContext:{tenantId,viaPlatformRole,membershipRole}}=request as unknown as {
          tenantContext:{tenantId:string;viaPlatformRole:boolean;membershipRole:string|null}
        };
        const {packageId,renewalId,expectedVersion,expectedStatus,includeCurrent}=parsed.data;
        if(includeCurrent&&(viaPlatformRole||!['owner','admin','member'].includes(membershipRole??'')))
          return reply.code(404).send(hidden);
        try{
          const checked=await db.transaction(async tx=>{
            await lockScope(tx,tenantId,slug);
            const read=async(id:string,kind:string)=>{
              const [row]=await tx.select().from(items).where(and(...scope(tenantId,slug),
                eq(items.id,id),eq(items.itemType,typeName(kind)))).limit(1);
              return row;
            };
            const original=await read(packageId,'visit_package'),renewal=await read(renewalId,'package_renewal');
            if(!original||!renewal||renewal.data.packageId!==original.id)return undefined;
            const successor=idSchema.safeParse(renewal.data.successorPackageId);
            const issued=successor.success?await read(successor.data,'visit_package'):undefined;
            const receipt=petRenewalReceipt(original,renewal,issued,expectedVersion,expectedStatus);
            if(!includeCurrent||receipt?.state!=='issued'||!issued)return receipt;
            // Read the current credit evidence on the proved successor under
            // the same tenant lock. Historical issuance is not availability.
            const clock=await tx.execute<{today:string}>(sql`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as today`);
            const today=clock.rows[0]?.today;
            if(!today)throw new Error('Could not verify the package audit date');
            const evidence=await readPetPackageReconciliation(tx,tenantId,issued.id,issued.version,today,today);
            const target={packageId:issued.id,packageVersion:issued.version};
            return {...receipt,creditBalance:evidence.state==='checked'&&evidence.complete&&
              evidence.issuedCredits===receipt.credits&&evidence.currentUnallocated!==null&&evidence.checkedOn===today?
              {...target,state:'verified' as const,asOf:today,unallocated:evidence.currentUnallocated,
                reserved:evidence.current.reserved,consumed:evidence.current.consumed}:
              {...target,state:'unverified' as const}};

          });
          if(checked===undefined)return reply.code(404).send(hidden);
          return checked??reply.code(409).send({error:'Current issuance could not be verified for that exact renewal. Refresh the wallet.'});
        }catch{
          request.log.error('Pet renewal receipt unavailable');
          return reply.code(503).send({error:'Renewal evidence could not be checked. No credits were issued by this check.'});
        }
      });
      app.get(path+'/visit-time-export-scope',{preHandler:readGuards},async(request,reply)=>{
        reply.header('Cache-Control','private, no-store');
        const hidden={error:'Exact visit-time snapshot not found.'};
        if(!hasManagerAccess(request))return reply.code(404).send(hidden);
        const version=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).refine(n=>n<=2147483646);
        const parsed=z.object({id:idSchema,workerId:idSchema,expectedVersion:version,from:z.string(),through:z.string()}).strict()
          .refine(row=>boundedPetTimeDates(row.from,row.through)).safeParse(request.query);
        if(!parsed.success)return reply.code(400).send({error:'Choose the exact saved time snapshot and date range.'});
        const {tenantId}=(request as any).tenantContext as {tenantId:string};
        const {id,workerId,expectedVersion,from,through}=parsed.data;
        try{
          const [record]=await db.select({id:items.id,version:items.version,data:items.data}).from(items).where(and(
            ...scope(tenantId,slug),eq(items.itemType,typeName('visit_time_export_review')),eq(items.id,id),
            eq(items.version,expectedVersion),eq(items.status,'recorded'),
            sql`${items.data}->>'workerId'=${workerId} and ${items.data}->>'from'=${from} and ${items.data}->>'through'=${through}`)).limit(1);
          if(!record||record.data.state!=='recorded'||typeof record.data.snapshotJson!=='string'||
            record.data.snapshotJson.length>1250||typeof record.data.unplaced!=='number'||
            !Number.isSafeInteger(record.data.unplaced)||record.data.unplaced<0)return reply.code(404).send(hidden);
          return {id:record.id,version:record.version,from,through,state:'recorded',snapshotJson:record.data.snapshotJson,
            unplaced:record.data.unplaced};
        }catch{
          request.log.error('Pet visit-time snapshot export unavailable');
          return reply.code(503).send({error:'Current download scope could not be verified.'});
        }
      });
      app.get(path+'/reschedule-room-check',{preHandler:readGuards},async(request,reply)=>{
        reply.header('Cache-Control','private, no-store');
        const hidden={error:'Exact room check not found.'};
        if(!hasManagerAccess(request))return reply.code(404).send(hidden);
        const numeric=(max:number)=>z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(z.number().int().max(max));
        const parsed=z.object({visitId:idSchema,expectedVersion:numeric(2147483646),roomId:idSchema,date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          startTime:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),duration:numeric(480).refine(n=>n>=5)}).strict()
          .refine(({date})=>Number.isFinite(Date.parse(date+'T00:00:00Z'))&&new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date)
          .safeParse(request.query);
        if(!parsed.success)return reply.code(400).send({error:'Select an exact managed room and valid date, time and duration.'});
        const {tenantId}=(request as any).tenantContext as {tenantId:string};
        const input=parsed.data;
        class RoomConflict extends Error{}
        try{
          const result=await db.transaction(async tx=>{
            const [visit]=await tx.select().from(items).where(and(...scope(tenantId,slug),eq(items.itemType,typeName('service_booking')),
              eq(items.id,input.visitId),eq(items.version,input.expectedVersion),eq(items.status,'booked'))).limit(1);
            const [room]=await tx.select({data:items.data}).from(items).where(and(...scope(tenantId,slug),eq(items.itemType,typeName('pet_room')),
              eq(items.id,input.roomId),eq(items.status,'available'))).limit(1);
            if(!visit||!room||typeof room.data.roomLabel!=='string')return null;
            const data={...visit.data,roomId:input.roomId,location:room.data.roomLabel,date:input.date,
              startTime:input.startTime,duration:input.duration};
            try{
              await enforcePetRoomCapacity({tx,tenantId,kind:'service_booking',current:visit,next:{status:'booked',data},
                badState:message=>new RoomConflict(message),notFound:()=>new RoomConflict()});
              return {...input,state:'fits_recorded_capacity'};
            }catch(error){
              if(!(error instanceof RoomConflict))throw error;
              const state=error.message.includes('is at capacity')?'at_capacity':
                error.message.includes('must fit on the same calendar day')?'does_not_fit_day':'unverified_room';
              return {...input,state};
            }
          },{isolationLevel:'repeatable read',accessMode:'read only'});
          return result??reply.code(404).send(hidden);
        }catch{
          request.log.error('Pet reschedule room check unavailable');
          return reply.code(503).send({error:'Recorded room capacity could not be checked.'});
        }
      });
      app.get(path + '/package-reconciliation', {preHandler:readGuards}, async (request,reply) => {
        reply.header('Cache-Control','private, no-store');
        if(!hasManagerAccess(request))return reply.code(404).send({error:'Package reconciliation not found.'});
        const input=z.object({packageId:idSchema,expectedVersion:z.string().regex(/^[1-9][0-9]{0,9}$/)
          .transform(Number).refine(n=>n<=2147483646),from:z.string(),through:z.string()}).strict()
          .refine(row=>validPetPackagePeriod(row.from,row.through)).safeParse(request.query);
        if(!input.success)return reply.code(400).send({error:'Choose a recorded package and up to 366 UTC dates.'});
        const {tenantId}=(request as any).tenantContext as {tenantId:string};
        const {packageId,expectedVersion,from,through}=input.data;
        try{
          const result=await db.transaction(tx=>readPetPackageReconciliation(tx,tenantId,packageId,expectedVersion,from,through),
            {isolationLevel:'repeatable read',accessMode:'read only'});
          if(result.state==='not_found')return reply.code(404).send({error:'Package reconciliation not found.'});
          if(result.state==='stale')return reply.code(409).send({error:'The package version changed. Reload the wallet.'});
          return {...result,packageId};
        }catch{
          request.log.error('Pet package credit reconciliation unavailable');
          return reply.code(503).send({error:'Package history could not be verified. No records were changed.'});
        }
      });
      app.get(path + '/class-readiness', {preHandler:readGuards}, async (request,reply) => {
        reply.header('Cache-Control','private, no-store');
        if(!hasManagerAccess(request))return reply.code(404).send({error:'Class readiness not found.'});
        const input=z.object({classId:idSchema,expectedVersion:z.string().regex(/^[1-9][0-9]{0,9}$/)
          .transform(Number).refine(n=>n<=2147483646)}).strict().safeParse(request.query);
        if(!input.success)return reply.code(400).send({error:'Choose an exact recorded class occurrence.'});
        const {tenantId}=(request as any).tenantContext as {tenantId:string};
        try{
          const result=await db.transaction(tx=>readPetClassReadiness(tx,tenantId,input.data.classId,input.data.expectedVersion),
            {isolationLevel:'repeatable read',accessMode:'read only'});
          if(result.state==='not_found')return reply.code(404).send({error:'Class readiness not found.'});
          if(result.state==='stale')return reply.code(409).send({error:'The class changed or closed. Reload the roster.'});
          return result;
        }catch{
          request.log.error('Pet class readiness verification unavailable');
          return reply.code(503).send({error:'Class readiness is temporarily unavailable. No roster changes were made.'});
        }
      });
      app.get(path + '/eligibility-desk', {preHandler:readGuards}, async (request,reply) => {
        reply.header('Cache-Control','private, no-store');
        if(!hasManagerAccess(request))return reply.code(404).send({error:'Review queue not found.'});
        const selected=z.object({start:z.string().refine(validPetDeskDate),days:z.enum(['1','7','30']).default('7')}).strict().safeParse(request.query);
        if(!selected.success)return reply.code(400).send({error:'Choose a valid review start date.'});
        const {tenantId}=(request as any).tenantContext as {tenantId:string};
        return db.transaction(tx=>listPetEligibilityDesk(tx,tenantId,selected.data.start,Number(selected.data.days)),
          {isolationLevel:'repeatable read',accessMode:'read only'});
      });
      app.post(path + '/worker-lookup', {preHandler: writeGuards,bodyLimit:1024}, async (request,reply) => {
        reply.header('Cache-Control','no-store');
        if (!hasManagerAccess(request)) return reply.code(404).send({error:'Worker not found.'});
        const input=z.object({email:z.string().trim().email().max(254).transform(s=>s.toLowerCase())}).strict().safeParse(request.body);
        if (!input.success) return reply.code(400).send({error:'Enter the full work email.'});
        const {tenantId}=(request as any).tenantContext as {tenantId:string};
        const worker=await activePetWorker(db,tenantId,input.data);
        return worker ?? reply.code(404).send({error:'No active worker with write access in this workspace.'});
      });
    }
    app.get(path, { preHandler: readGuards }, async (request, reply) => {
      const { tenantId } = (request as any).tenantContext as { tenantId: string };
      const parsed = querySchema.safeParse(request.query);
      if (!parsed.success) return respond(reply, parsed.error);
      const manager = hasManagerAccess(request);
      const readableTypes = Object.entries(kinds).filter(([, contract]) => manager || !contract.managerOnly)
        .map(([kind]) => typeName(kind));
      if (slug === 'church-ops') readableTypes.push(typeName('coverage_receipt'));
      const actorId = (request as any).user.id as string;
      const rows = !readableTypes.length ? [] : await db.select().from(items).where(and(...scope(tenantId, slug),
        inArray(items.itemType, readableTypes),
        slug === 'pet-service-manager' && !manager ? sql`(${items.itemType} <> ${typeName('service_booking')}
          or ${items.data}->>'workerQualificationId' is null or exists (
            select 1 from module_workflow_items qualified
            where qualified.tenant_id=${tenantId} and qualified.module_slug=${slug}
              and qualified.item_type=${typeName('worker_qualification')} and qualified.deleted_at is null
              and qualified.id::text=${items.data}->>'workerQualificationId'
              and qualified.status='qualified' and qualified.data->>'workerId'=${actorId}
          ))` : undefined,
        parsed.data.after ? gt(items.id, parsed.data.after) : undefined,
      )).orderBy(asc(items.id)).limit(pageSize + 1);
      const page = rows.slice(0, pageSize);
      reply.header('Cache-Control', 'no-store');
      return { records: page.map(row => represent(row, actorId)), capabilities: { manager,...(slug==='consignment'?{consignmentPricingReview:manager&&consignmentManagerPricingEnabled(),consignmentOwnedIntake:manager&&consignmentOwnedIntakeEnabled(),consignmentLocationCount:manager&&consignmentLocationCountEnabled(),consignmentPosReconciliation:manager&&consignmentPosReconciliationEnabled(),consignmentPayoutApproval:manager&&consignmentPayoutApprovalEnabled(),consignmentDonationBatch:manager&&consignmentDonationBatchEnabled(),consignmentSplitCohort:manager&&consignmentSplitCohortEnabled()}:{}) }, nextCursor: rows.length > pageSize ? page.at(-1)?.id : null };
    });
    app.post(path, { preHandler: writeGuards, bodyLimit: 16384 }, async (request, reply) => {
      try {
        const input = createSchema.parse(request.body);
        const contract = Object.hasOwn(kinds, input.kind) ? kinds[input.kind] : undefined;
        if (!contract || (input.status !== undefined && input.status !== contract.initial)) {
          throw invalid('Choose the correct record type and starting stage.');
        }
        if ((contract.managerOnly || contract.managerWriteOnly) && !hasManagerAccess(request)) {
          throw new IndustryError(403, 'INDUSTRY_MANAGER_REQUIRED', 'This record needs manager access.');
        }
        if(slug==='consignment'&&input.kind==='stock_item'&&
          ['holdBy','holdUntil','heldByMe','checkoutReceiptId','checkoutTenderRef','payoutReceiptId'].some(key=>Object.hasOwn(input.data,key)))
          throw invalid('Use the stock hold action to reserve an item.');
        if(slug==='consignment'&&input.kind==='stock_item'&&Object.hasOwn(input.data,'intakeSplitExceptionId'))
          throw invalid('Use the reviewed split exception intake command.');
        if(slug==='consignment'&&input.kind==='stock_item'&&Object.hasOwn(input.data,'returnReceiptId'))
          throw invalid('Record a native return from its original checkout receipt.');
        if(slug==='consignment'&&input.kind==='stock_item'&&['batchIntakeId','batchCondition','batchCategory'].some(key=>Object.hasOwn(input.data,key)))
          throw invalid('Reviewed batch intake evidence can only be recorded by the batch command.');
        if(slug==='consignment'&&input.kind==='stock_item'&&['custodyTermsId','custodyTermsSnapshot'].some(key=>Object.hasOwn(input.data,key)))
          throw invalid('The workspace freezes separately recorded custody terms at intake.');
        if(slug==='consignment'&&input.kind==='stock_item'&&['binCode','binTransferId'].some(key=>Object.hasOwn(input.data,key)))
          throw invalid('Record a reviewed bin movement to set a stock location.');
        const data = parseRecordData(contract, input.data);
        const { tenantId } = (request as any).tenantContext as { tenantId: string };
        const { id: userId } = (request as any).user as { id: string };
        const row = await db.transaction(async tx => {
          await lockScope(tx, tenantId, slug);
          if(slug==='consignment'&&input.kind==='consignor')await assertConsignorReferenceAvailable(tx,tenantId,data.reference,null,badState);
          if (slug === 'pet-service-manager' && input.kind === 'class_drop_in') {
            const [prior] = await tx.select().from(items).where(and(...scope(tenantId,slug),
              eq(items.itemType,typeName('class_drop_in')),sql`${items.data}->>'classId'=${data.classId}`,
              sql`${items.data}->>'petId'=${data.petId}`)).limit(1);
            if (prior) {
              if (prior.createdByUserId===userId && Object.entries(data).every(([key,value])=>prior.data[key]===value)) return {record:prior,replay:true};
              throw badState('A drop-in receipt already exists for this pet and class.');
            }
          }
          await enforce(tx, tenantId, slug, input.kind, contract, { status: contract.initial, data }, userId, undefined, hasManagerAccess(request));
          await enforceChurchSubstitution({tx,tenantId,slug,kind:input.kind,actorId:userId,canManage:hasManagerAccess(request),next:{status:contract.initial,data},badState,notFound,managerRequired});
          await enforceChurchResourceReservation({tx,tenantId,slug,kind:input.kind,canManage:hasManagerAccess(request),next:{status:contract.initial,data},badState,notFound,managerRequired:resourceManagerRequired});
          await enforceChurchReadiness({tx,tenantId,slug,kind:input.kind,canManage:hasManagerAccess(request),next:{status:contract.initial,data},badState,notFound,managerRequired:readinessManagerRequired});
          await enforceChurchAdultAttendance({tx,tenantId,slug,kind:input.kind,title:input.title,next:{status:contract.initial,data},badState,notFound});
          await enforceChurchCommunicationDraft({tx,tenantId,slug,kind:input.kind,title:input.title,next:{status:contract.initial,data},badState,notFound});
          await enforceChurchSmallGroupCreate({tx,tenantId,slug,kind:input.kind,next:{status:contract.initial,data},badState,notFound});
          await enforceChurchFollowupCreate({tx,tenantId,slug,kind:input.kind,next:{status:contract.initial,data},badState,notFound});
          await enforceChurchNewcomerIntake({tx,tenantId,slug,kind:input.kind,title:input.title,next:{status:contract.initial,data},badState,notFound});
          await enforceChurchCampusSchedule({tx,tenantId,slug,kind:input.kind,next:{status:contract.initial,data},badState,notFound});
          await enforceChurchProducerCueFence({tx,tenantId,slug,kind:input.kind,serviceId:data.serviceId,badState});
          await enforceChurchQualificationWrite({tx,tenantId,slug,kind:input.kind,next:{status:contract.initial,data},canManage:hasManagerAccess(request),badState,notFound,managerRequired:qualificationManagerRequired});
          await enforceChurchNoShow({tx,tenantId,slug,kind:input.kind,actorId:userId,next:{status:contract.initial,data},badState,notFound});
          if(slug==='consignment'&&input.kind==='recorded_cart')return recordConsignmentCheckout(tx,{tenantId,actorId:userId},data,badState,notFound,hasManagerAccess(request));
          if(slug==='consignment'&&input.kind==='markdown_withdrawal')return withdrawConsignmentMarkdown(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='markdown_batch_plan')return scheduleConsignmentMarkdownBatch(tx,{tenantId,actorId:userId},data,badState);
          if(slug==='consignment'&&input.kind==='markdown_plan')return scheduleConsignmentMarkdown(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='markdown_batch_application')return applyConsignmentMarkdownBatch(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='markdown_application')return applyConsignmentMarkdown(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='bin_transfer')return recordConsignmentBinTransfer(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='custody_terms')return recordConsignmentCustodyTerms(tx,{tenantId,actorId:userId},data,badState);
          if(slug==='consignment'&&input.kind==='stock_item')await attachConsignmentCustodyTermsAtIntake(tx,tenantId,data);
          if(slug==='consignment'&&input.kind==='return_medium_review')return recordReturnMediumReview(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='checkout_line_return')return recordConsignmentCheckoutLineReturn(tx,{tenantId,actorId:userId},data,
            async consignorId=>{const last=await latestConsignmentStatement(tx,tenantId,consignorId);return typeof last?.periodThrough==='string'?last.periodThrough:null;},badState,notFound);
          if(slug==='consignment'&&input.kind==='location_cycle_count')return recordLocationCount(tx,{tenantId,actorId:userId},data,badState);
          if(slug==='consignment'&&input.kind==='location_count_review')return recordLocationReview(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='owned_stock_movement')return recordOwnedMovement(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='owned_intake')return recordConsignmentOwnedIntake(tx,{tenantId,actorId:userId},data,badState);
          if(slug==='consignment'&&input.kind==='batch_intake')return recordConsignmentBatchIntake(tx,{tenantId,actorId:userId},data,badState);
          if(slug==='consignment'&&input.kind==='intake_split_cohort')return recordConsignmentSplitCohort(tx,{tenantId,actorId:userId},data,badState);
          if(slug==='consignment'&&input.kind==='intake_split_exception')return recordConsignmentSplitException(tx,{tenantId,actorId:userId},data,badState);
          if(slug==='consignment'&&input.kind==='intake_floor_resolution')return recordConsignmentIntakeFloorResolution(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='intake_review')return recordConsignmentIntakeReview(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='stock_item')await assertConsignmentBatchSkuAvailable(tx,tenantId,data.sku,null,badState);
          if(slug==='consignment'&&input.kind==='pos_unknown_resolution')return recordConsignmentPosUnknownResolution(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='pos_refund_association')return recordPosRefundAssociation(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='pos_reconciliation_receipt')return recordPosReconciliationReceipt(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='pos_sale_association')return recordConsignmentPosAssociation(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='pickup_queue_review')return recordConsignmentPickupReview(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='cycle_discrepancy_review')return recordConsignmentDiscrepancyReview(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='cycle_count')return recordConsignmentCycleCount(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='payout_approval_request')return recordPayoutApprovalRequest(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='payout_approval_decision')return recordPayoutApprovalDecision(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='payout_worksheet')return createConsignmentPayoutWorksheet(tx,{tenantId,actorId:userId},data,badState,notFound);
          if(slug==='consignment'&&input.kind==='recorded_batch_payout')return recordConsignmentBatchPayout(tx,{tenantId,actorId:userId},data,badState,notFound);
          if (slug === 'consignment' && (input.kind==='consignor_agreement'||input.kind==='stock_item')) {
            // Uses the same per-tenant/module transaction lock as intake and
            // updates, so agreement activation and intake cannot race.
            const today=new Date().toISOString().slice(0,10);
            const agreementScope=[...scope(tenantId,slug),eq(items.itemType,typeName('consignor_agreement')),
              sql`${items.data} ->> 'consignorId' = ${data.consignorId}`];
            if(input.kind==='consignor_agreement') {
              if(String(data.effectiveOn)<today)throw invalid('Choose today or a later UTC date.');
              const [sameDay]=await tx.select({id:items.id}).from(items).where(and(...agreementScope,
                sql`${items.data} ->> 'effectiveOn' = ${data.effectiveOn}`)).limit(1);
              if(sameDay)throw badState('An agreement is already recorded for this consignor and date.');
            } else {
              if(Object.hasOwn(data,'agreementId'))throw invalid('The workspace resolves agreement terms at intake.');
              const [active]=await tx.select({id:items.id,data:items.data}).from(items)
                .where(and(...agreementScope,sql`${items.data} ->> 'effectiveOn' <= ${today}`))
                .orderBy(desc(sql`${items.data} ->> 'effectiveOn'`),asc(items.id)).limit(1);
              if(active) {
                if(active.data.consignorShareBps!==data.consignorShareBps)
                  throw badState('The current agreement split has changed. Refresh the records before receiving stock.');
                data.agreementId=active.id;
                data.agreementEffectiveOn=String(active.data.effectiveOn);
              }
            }
          }
          if (slug==='consignment'&&input.kind==='period_adjustment') {
            if(!validId(data.statementId)||!validId(data.saleId))throw invalid('Choose a closed statement and an original sale.');
            const [statement]=await tx.select({data:items.data}).from(items).where(and(
              ...statementScope(tenantId,data.consignorId),eq(items.id,data.statementId),
            )).limit(1);
            const [sale]=await tx.select({data:items.data}).from(items).where(and(
              ...scope(tenantId,'consignment'),eq(items.id,data.saleId),eq(items.itemType,typeName('stock_item')),
              inArray(items.status,['sold','settled','sale_returned']),
              sql`${items.data} ->> 'consignorId' = ${data.consignorId}`,
            )).limit(1);
            if(!statement||!sale)throw notFound();
            let originalShare:number;
            try {originalShare=validateClosedSaleAdjustment(data,statement.data,sale.data,new Date().toISOString().slice(0,10));}
            catch(error){if(error instanceof Error)throw badState(error.message);throw error;}
            const [prior]=await tx.select().from(items).where(and(...scope(tenantId,'consignment'),
              eq(items.itemType,typeName('period_adjustment')),
              sql`(${items.data} ->> 'saleId' = ${data.saleId} OR lower(${items.data} ->> 'reference') = lower(${data.reference}))`,
            )).limit(1);
            if(prior){
              if(Object.keys(data).every(key=>prior.data[key]===data[key]))return {record:prior,replay:true};
              throw badState('This sale or evidence reference already has a correction. Keep the original and refer any change to finance.');
            }
            const latest=await latestConsignmentStatement(tx,tenantId,data.consignorId);
            if(!latest)throw badState('A closed statement is required before posting a correction.');
            Object.assign(data,{originalShareCents:originalShare,effectiveOn:consignmentPeriod(String(latest.month)).nextStart});
          }
          if (slug==='consignment'&&input.kind==='period_statement') {
            const month=String(data.month),consignorId=String(data.consignorId),reviewDigest=typeof data.reviewDigest==='string'?data.reviewDigest:null;
            delete data.reviewDigest; // The review command is transient, not a new archival field.
            const period=consignmentPeriod(month);
            const today=new Date().toISOString().slice(0,10);
            if(period.through>=today)throw badState('Close a completed UTC calendar month only.');
            const existing=await tx.select().from(items).where(and(...statementScope(tenantId,data.consignorId),
              sql`${items.data} ->> 'month' = ${month}`)).limit(reviewDigest?2:1);
            if(existing.length){
              if(reviewDigest){
                try{
                  if(existing.length!==1||!await verifyConsignmentCloseReplay(tx,tenantId,consignorId,month,existing[0].data,reviewDigest))
                    throw badState('The reviewed source does not match the original archived close. Reopen its statement.');
                }catch(error){if(error instanceof ConsignmentCloseReviewError)throw badState(error.message);throw error;}
              }
              return {record:existing[0],replay:true};
            }
            try{
              const calculated=await calculateConsignmentClose(tx,tenantId,consignorId,month,!!reviewDigest);
              if(reviewDigest&&calculated.reviewDigest!==reviewDigest)
                throw badState('The source or preceding archive changed. Review this month again before closing.');
              Object.assign(data,calculated.totals,{sourceDigest:calculated.sourceDigest,consignorTitle:calculated.consignorTitle,consignorReference:calculated.consignorReference});
            }catch(error){
              if(error instanceof ConsignmentCloseReviewError&&error.status===404)throw notFound();
              if(error instanceof Error)throw badState(error.message);throw error;
            }
          }
          if (slug === 'consignment' && (input.kind === 'pos_review' || input.kind === 'pos_evidence_review')) {
            const [prior] = await tx.select().from(items).where(and(
              ...scope(tenantId, slug), eq(items.itemType, typeName(input.kind)),
              sql`${items.data} ->> 'sourceSha256' = ${data.sourceSha256}`,
            )).limit(1);
            if (prior) {
              if (Object.keys(data).every(key => prior.data[key] === data[key])) return { record: prior, replay: true };
              throw badState('That source already has a review receipt with different results. Open the original receipt.');
            }
          }
          const [created] = await tx.insert(items).values({ tenantId, createdByUserId: userId,
            moduleSlug: slug, itemType: typeName(input.kind), title: input.title, status: contract.initial, data,
          }).returning();
          await tx.insert(activityFeed).values({ tenantId, userId, action: `${slug}_industry_created`,
            entityType: created.itemType, entityId: created.id, metadata: { moduleSlug: slug, status: created.status },
          });
          return { record: created, replay: false };
        });
        return reply.code(row.replay ? 200 : 201).send(represent(row.record, userId));
      } catch (error) { return respond(reply, error); }
    });
    app.patch(path + '/:id', { preHandler: writeGuards, bodyLimit: 16384 }, async (request, reply) => {
      try {
        const { id } = request.params as { id: string };
        if (!validId(id)) throw notFound();
        const input = patchSchema.parse(request.body);
        const { tenantId } = (request as any).tenantContext as { tenantId: string };
        const { id: userId } = (request as any).user as { id: string };
        const row = await db.transaction(async tx => {
          await lockScope(tx, tenantId, slug);
          const [current] = await tx.select().from(items).where(and(...scope(tenantId, slug), eq(items.id, id),
            sql`left(${items.itemType}, ${typePrefix.length}) = ${typePrefix}`,
          )).limit(1);
          if (!current) throw notFound();
          const kind = current.itemType.slice(typePrefix.length);
          const contract = Object.hasOwn(kinds, kind) ? kinds[kind] : undefined;
          if (!contract || (contract.managerOnly && !hasManagerAccess(request))) throw notFound();
          if (contract.managerWriteOnly && !hasManagerAccess(request)) {
            throw new IndustryError(403, 'INDUSTRY_MANAGER_REQUIRED', 'This change needs manager access.');
          }
          const conflict = () => new IndustryError(409, 'INDUSTRY_VERSION_CONFLICT', 'Someone changed this record. Reload before retrying.');
          if (current.version !== input.expectedVersion) throw conflict();
          if(slug==='hoa-property-management'&&kind==='maintenance')await assertNoActiveInternalMaintenance(tx,tenantId,current.id,badState);
          if(slug==='hoa-property-management'&&propertyReviewRequiresManager(kind,current.status)&&!hasManagerAccess(request))
            throw new IndustryError(403,'INDUSTRY_MANAGER_REQUIRED','Only a manager can decide or revise maintenance acceptance.');
          if(slug==='hoa-property-management'&&kind==='maintenance'&&current.status==='accepted'&&input.title!==undefined&&input.title!==current.title)
            throw badState('Accepted work details cannot be altered.');
          if(slug==='hoa-property-management'&&kind==='property_asset'&&current.status==='retired'&&
            input.title!==undefined&&input.title!==current.title)throw badState('Retired asset details cannot be changed.');
          if(slug==='consignment'&&kind==='period_statement')throw badState('Closed periods cannot be rewritten.');
          if(slug==='consignment'&&kind==='period_adjustment')throw badState('Recorded adjustments cannot be rewritten.');
          if(slug==='consignment'&&kind==='recorded_cart')throw badState('A recorded checkout receipt cannot be rewritten.');
          if(slug==='consignment'&&(kind==='markdown_batch_application'||kind==='markdown_batch_plan'||kind==='markdown_plan'||kind==='markdown_application'||kind==='markdown_withdrawal'))
            throw badState('Markdown plans, withdrawals and applications cannot be rewritten.');
          if(slug==='consignment'&&kind==='stock_item'&&current.status==='received'&&
            ((input.title!==undefined&&input.title!==current.title)||
             (input.data?.askingPriceCents!==undefined&&input.data.askingPriceCents!==current.data.askingPriceCents)))
            throw badState('Use the reviewed manager receiving catalog correction to change the original title or asking price.');
          if(slug==='consignment'&&kind==='stock_item'&&current.status==='on_floor'&&
            input.data?.askingPriceCents!==undefined&&input.data.askingPriceCents!==current.data.askingPriceCents)
            throw badState('Use a reviewed markdown to lower an on-floor asking price.');
          if(slug==='consignment'&&kind==='bin_transfer')throw badState('A stock bin movement cannot be rewritten.');
          if(slug==='consignment'&&kind==='custody_terms')throw badState('Recorded custody terms cannot be rewritten.');
          if(slug==='consignment'&&kind==='stock_item'&&input.data&&['custodyTermsId','custodyTermsSnapshot'].some(key=>Object.hasOwn(input.data!,key)))
            throw invalid('Frozen custody terms cannot be changed on an existing intake.');
          if(slug==='consignment'&&kind==='return_medium_review')throw badState('Reviewed refund medium evidence cannot be rewritten.');
          if(slug==='consignment'&&kind==='checkout_line_return')throw badState('A recorded checkout line return cannot be rewritten.');
          if(slug==='consignment'&&kind==='stock_item'&&input.data&&Object.hasOwn(input.data,'returnReceiptId'))
            throw invalid('A native return receipt cannot be set directly on a stock line.');
          if(slug==='consignment'&&(kind==='intake_split_exception'||kind==='intake_split_cohort'))throw badState('This reviewed split exception is immutable.');
          if(slug==='consignment'&&kind==='stock_item'&&input.data&&Object.hasOwn(input.data,'intakeSplitExceptionId'))
            throw invalid('This stock link is frozen by reviewed exception intake.');
          if(slug==='consignment'&&kind==='intake_floor_resolution')throw badState('An intake floor resolution is immutable.');
          if(slug==='consignment'&&kind==='intake_review')throw badState('Intake handoff review is immutable.');
          if(slug==='consignment'&&['owned_stock_item','owned_intake','owned_stock_movement'].includes(kind))throw badState('Original shop-owned intake cannot be rewritten.');
          if(slug==='consignment'&&kind==='batch_intake')throw badState('A reviewed batch intake receipt cannot be rewritten.');
          if(slug==='consignment'&&kind==='stock_item'&&input.data&&['batchIntakeId','batchCondition','batchCategory'].some(key=>Object.hasOwn(input.data!,key)))
            throw invalid('Reviewed batch intake facts cannot be changed on a stock record.');
          if(slug==='consignment'&&kind==='pos_unknown_resolution')throw badState('An unknown-SKU evidence resolution cannot be rewritten.');
          if(slug==='consignment'&&['pos_refund_association','pos_reconciliation_receipt'].includes(kind))throw badState('A recorded POS reconciliation cannot be rewritten.');
          if(slug==='consignment'&&kind==='pos_sale_association')throw badState('A recorded POS sale association cannot be rewritten.');
          if(slug==='consignment'&&kind==='pickup_queue_review')throw badState('A recorded pickup follow-up cannot be rewritten.');
          if(slug==='consignment'&&kind==='cycle_discrepancy_review')throw badState('A recorded count review cannot be rewritten.');
          if(slug==='consignment'&&['location_cycle_count','location_count_review'].includes(kind))throw badState('Sealed location count evidence cannot be rewritten.');
          if(slug==='consignment'&&kind==='cycle_count')throw badState('A sealed cycle count cannot be rewritten.');
          if(slug==='consignment'&&(kind==='payout_worksheet'||kind==='recorded_batch_payout'||kind==='payout_approval_request'||kind==='payout_approval_decision'))throw badState('A reviewed payout record cannot be rewritten.');
          const status = input.status ?? current.status;
          if(slug==='church-ops'&&kind==='church_free_event'&&input.title!==undefined&&input.title!==current.title&&
            (current.status!=='draft'||status!=='draft'))throw badState('Save the changed private event title before opening registration. Published titles are locked.');
          if(slug==='permit-warranty'&&kind==='crew_milestone'&&(status==='complete'||status===current.status))await assertNoCurrentCrewCompletionHandoff(tx,tenantId,current,badState);
          if(slug==='permit-warranty'&&kind==='warranty'&&status==='resolved'&&current.status!=='resolved'){
            const [declined]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,slug),
              eq(items.itemType,'construction_warranty_service_v1'),sql`${items.data}->>'claimId'=${current.id}`,
              sql`${items.data}->>'declinedAt' IS NOT NULL`)).limit(1);
            if(declined)throw badState('A homeowner-declined repair is on record. Resolve this callback from a later independently accepted assigned repair.');
          }
          if(slug==='permit-warranty'&&kind==='inspection'&&input.data?.date!==undefined&&input.data.date!==current.data.date&&
            (current.status==='scheduled'||current.status==='passed'||status!=='scheduled'))
            throw badState('Use the reviewed inspection schedule move to change the internal date.');
          if (status !== current.status && !contract.transitions[current.status]?.includes(status)) {
            throw badState('This record cannot move directly to that stage.');
          }
          if(slug==='consignment'&&kind==='stock_item'&&input.data&&
            ['holdBy','holdUntil','heldByMe','checkoutReceiptId','checkoutTenderRef','payoutReceiptId'].some(key=>Object.hasOwn(input.data!,key)))
            throw invalid('Use the stock hold action to reserve an item.');
          if(slug==='consignment'&&kind==='stock_item'&&input.data&&
            ['returnConsignorCents','returnShopCents'].some(key=>Object.hasOwn(input.data!,key)))
            throw invalid('The workspace calculates the accounting reversal.');
          if(slug==='consignment'&&kind==='stock_item'&&status==='settled'&&!hasManagerAccess(request))
            throw new IndustryError(403,'INDUSTRY_MANAGER_REQUIRED','Only a manager can record an already completed settlement.');
          if(slug==='consignment'&&kind==='stock_item'&&status==='sale_returned'&&!hasManagerAccess(request))
            throw new IndustryError(403,'INDUSTRY_MANAGER_REQUIRED','Only a manager can record sale returns.');
          if(slug==='consignment'&&kind==='stock_item'&&(isConsignmentCustodyStage(status)||isConsignmentCustodyStage(current.status))
            &&!hasManagerAccess(request))throw new IndustryError(403,'INDUSTRY_MANAGER_REQUIRED','Only a manager can record or complete a stock withdrawal.');
          if(slug==='consignment'&&kind==='stock_item'&&input.data&&['binCode','binTransferId'].some(key=>Object.hasOwn(input.data!,key)))
            throw invalid('Record a reviewed bin movement to update a stock location.');
          if(slug==='consignment'&&kind==='stock_item'&&current.status==='received'&&status==='on_floor')
            await assertConsignmentIntakeCanMoveToFloor(tx,tenantId,current,badState);
          const data = parseRecordData(contract, { ...current.data, ...input.data });
          if(slug==='consignment'&&kind==='consignor'&&data.reference!==current.data.reference)await assertConsignorReferenceAvailable(tx,tenantId,data.reference,current.id,badState);
          const assetCorrectionFields=['manufacturer','model','serialNumber','installedOn'];
          const assetMetadataChanged=slug==='hoa-property-management'&&kind==='property_asset'&&assetCorrectionFields.some(key=>data[key]!==current.data[key]);
          if(assetMetadataChanged||input.propertyAssetCorrectionReason){
            if(!input.propertyAssetCorrectionReason||slug!=='hoa-property-management'||kind!=='property_asset'||!assetMetadataChanged||
              current.status!=='active'||status!=='active'||input.title!==undefined||!input.data||
              Object.keys(input.data).some(key=>!assetCorrectionFields.includes(key)))throw badState('Use a verified same-asset transcription correction with a reason.');
            if(!hasManagerAccess(request))throw new IndustryError(403,'INDUSTRY_MANAGER_REQUIRED','A manager must review this asset correction.');
            const [open]=await tx.select({id:items.id}).from(items).where(and(...scope(tenantId,slug),
              eq(items.itemType,typeName('maintenance')),sql`${items.data}->>'assetId'=${id}`,sql`${items.status}<>'accepted'`)).limit(1);
            if(open)throw badState('Resolve the linked open work before correcting asset identification details.');
          }
          if(input.propertyTriageReason){
            if(slug!=='hoa-property-management'||kind!=='maintenance')throw invalid('Property triage is only available for native maintenance.');
            if(!hasManagerAccess(request))throw new IndustryError(403,'INDUSTRY_MANAGER_REQUIRED','A manager must review current maintenance triage.');
            const fields=['category','priority','dueDate',...(current.status==='assigned'?['assignee']:[])];
            if(!['reported','assigned'].includes(current.status)||status!==current.status||input.title!==undefined||current.data.assetId||!input.data||
              Object.keys(input.data).some(key=>!fields.includes(key))||!fields.some(key=>data[key]!==current.data[key]))throw badState('Only an exact ordinary unstarted work order can be re-triaged.');
            const table=await tx.execute(sql`select to_regclass('hoa_preventive_work_order_receipts') is not null as present`);
            if(table.rows[0]?.present===true){
              const linked=await tx.execute(sql`select 1 from hoa_preventive_work_order_receipts where tenant_id=${tenantId} and work_key=${id}`);
              if(linked.rows.length)throw badState('Review the original preventive occurrence instead of changing its generated work triage.');
            }
            if(['Preventive inspection work order','Corrective follow-up after preventive inspection'].includes(current.title))throw badState('Review the original preventive occurrence instead.');
          }

          if(slug==='consignment'&&kind==='stock_item'&&data.sku!==current.data.sku){
            if(current.data.batchIntakeId)throw badState('A reviewed batch stock SKU cannot be rewritten.');
            await assertConsignmentBatchSkuAvailable(tx,tenantId,data.sku,current.id,badState);
          }
          if(slug==='consignment'&&kind==='stock_item'){
            if(isConsignmentCustodyStage(status)){
              if(input.title&&input.title!==current.title)throw badState('Keep the original item title in custody records.');
              if(['sku','askingPriceCents'].some(key=>data[key]!==current.data[key]))throw badState('Keep the original item SKU and asking price during withdrawal.');
              try {validateConsignmentCustodyDates({status,data},new Date().toISOString().slice(0,10));}
              catch(error){if(error instanceof Error)throw badState(error.message);throw error;}
            }
            if(status==='sale_returned'&&input.title&&input.title!==current.title)
              throw badState('Keep the original sold item title with its return.');
            if(status==='sale_returned'&&current.status==='sold'){
              if(current.data.checkoutReceiptId)throw badState('Open the immutable original checkout receipt to review a native item return.');
              try {applyConsignmentSaleReturn({status,data},current,new Date().toISOString().slice(0,10));}
              catch(error){if(error instanceof Error)throw badState(error.message);throw error;}
              const [alreadyRecorded]=await tx.select({id:items.id}).from(items).where(and(
                ...scope(tenantId,slug),eq(items.itemType,typeName('stock_item')),eq(items.status,'sale_returned'),
                sql`lower(${items.data} ->> 'refundReceiptReference') = lower(${data.refundReceiptReference})`,
              )).limit(1);
              if(alreadyRecorded)throw badState('This refund reference is already used. Include its item line for a multi-item receipt.');
            }
            if((status==='held'||current.status==='held')&&input.title&&input.title!==current.title)
              throw badState('Release the hold before editing this item.');
            try {applyConsignmentStockHold({status,data},current,userId,Date.now());}
            catch(error){if(error instanceof Error)throw badState(error.message);throw error;}
          }
          if(slug==='pet-service-manager'&&kind==='service_booking'&&Object.hasOwn(data,'applyRequestReviewId')&&input.title!==undefined)
            throw badState('Apply the reviewed timing option without changing the appointment title.');
          await enforce(tx, tenantId, slug, kind, contract, { status, data }, userId, current, hasManagerAccess(request));
          await enforceChurchSubstitution({tx,tenantId,slug,kind,actorId:userId,canManage:hasManagerAccess(request),next:{status,data},current,badState,notFound,managerRequired});
          await enforceChurchResourceReservation({tx,tenantId,slug,kind,canManage:hasManagerAccess(request),next:{status,data},current,badState,notFound,managerRequired:resourceManagerRequired});
          await enforceChurchReadiness({tx,tenantId,slug,kind,canManage:hasManagerAccess(request),next:{status,data},current,badState,notFound,managerRequired:readinessManagerRequired});
          await enforceChurchCommunicationDraft({tx,tenantId,slug,kind,title:input.title??current.title,next:{status,data},current,badState,notFound});
          await enforceChurchNewcomerIntake({tx,tenantId,slug,kind,title:input.title??current.title,next:{status,data},current,badState,notFound});
          await enforceChurchCampusSchedule({tx,tenantId,slug,kind,next:{status,data},current,badState,notFound});
          await enforceChurchProducerCueFence({tx,tenantId,slug,kind,serviceId:data.serviceId,badState});
          await enforceChurchQualificationWrite({tx,tenantId,slug,kind,next:{status,data},current,canManage:hasManagerAccess(request),badState,notFound,managerRequired:qualificationManagerRequired});
          await enforceChurchNoShow({tx,tenantId,slug,kind,actorId:userId,next:{status,data},current,badState,notFound});
          if(slug==='consignment'&&kind==='stock_item'&&status!==current.status){
            const eventDate=status==='sold'?data.saleDate:status==='settled'?data.settledDate:status==='sale_returned'?data.returnDate:null;
            if(typeof eventDate==='string'){
              const closed=await latestConsignmentStatement(tx,tenantId,data.consignorId);
              if(closed&&eventDate<=String(closed.periodThrough))
                throw badState('That date is in a closed period. Keep the original date and refer the correction to finance.');
            }
          }
          if(slug==='consignment'&&kind==='stock_item'&&status==='settled'&&current.status!=='settled')
            await assertConsignmentBatchReferenceUnused(tx,tenantId,data.settlementReference,badState);
          const [updated] = await tx.update(items).set({ title: input.title ?? current.title, status, data,
            version: current.version + 1, updatedAt: new Date(),
          }).where(and(...scope(tenantId, slug), eq(items.id, id), eq(items.itemType, current.itemType),
            eq(items.version, input.expectedVersion))).returning();
          if (!updated) throw conflict();
          await archiveChurchConcludedService({tx,tenantId,actorId:userId,slug,kind,current,updated});
          if (slug === 'church-ops' && kind === 'coverage' && (
            current.status !== updated.status || current.data.assignment !== updated.data.assignment ||
            (current.data.volunteerId || null) !== (updated.data.volunteerId || null)
          )) {
            await tx.insert(items).values({
              tenantId, createdByUserId: userId, moduleSlug: slug,
              itemType: typeName('coverage_receipt'), title: updated.title, status: 'recorded',
              data: { coverageId: id, serviceId: updated.data.serviceId, fromStatus: current.status,
                toStatus: updated.status, previous: String(current.data.assignment ?? ''),
                replacement: String(updated.data.assignment ?? ''), previousVolunteerId: current.data.volunteerId || null,
                replacementVolunteerId: updated.data.volunteerId || null, version: updated.version },
            });
          }
          if(input.propertyAssetCorrectionReason){
            await tx.insert(items).values({tenantId,createdByUserId:userId,moduleSlug:slug,itemType:'private_hoa_asset_metadata_correction_v1',title:'Verified asset identification correction',status:'recorded',
              data:{assetId:id,unitId:String(current.data.unitId),beforeVersion:current.version,afterVersion:updated.version,reason:input.propertyAssetCorrectionReason,
                before:JSON.stringify(Object.fromEntries(assetCorrectionFields.map(k=>[k,current.data[k]??null]))),
                after:JSON.stringify(Object.fromEntries(assetCorrectionFields.map(k=>[k,updated.data[k]??null])))}});
          }
          if(input.propertyTriageReason){
            const fields=['category','priority','dueDate','assignee'];
            await tx.insert(items).values({tenantId,createdByUserId:userId,moduleSlug:slug,itemType:'private_hoa_ordinary_maintenance_triage_v1',title:'Reviewed ordinary maintenance triage',status:'recorded',
              data:{workId:id,unitId:String(current.data.unitId),beforeVersion:current.version,afterVersion:updated.version,reason:input.propertyTriageReason,
                before:JSON.stringify(Object.fromEntries(fields.map(k=>[k,current.data[k]??null]))),after:JSON.stringify(Object.fromEntries(fields.map(k=>[k,updated.data[k]??null])))}});
          }
          await tx.insert(activityFeed).values({ tenantId, userId, action: `${slug}_industry_updated`,
            entityType: updated.itemType, entityId: id,
            metadata: { moduleSlug: slug, from: current.status, status: updated.status, version: updated.version },
          });
          return updated;
        });
        return reply.send(represent(row, userId));
      } catch (error) { return respond(reply, error); }
    });
  }
}
