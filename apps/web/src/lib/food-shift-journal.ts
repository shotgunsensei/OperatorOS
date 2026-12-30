export type FoodShiftJournalSnapshot={stationId:string;drawerId:string;openedAt:string;closedAt:string;openingFloatCents:number;countedCents:number;
  appliedCashCents:number;movementNetCents:number;refundedCashCents:number;expectedCents:number;varianceCents:number;subtotalCents:number;discountCents:number;
  taxableCents:number;taxCents:number;tipCents:number;receivedCents:number;changeCents:number;externalCardFeesCents:null;externalCardTenderCents:null;pendingNativeOrders:0;
  sales:{receiptId:string;orderId:string;issuedAt:string;subtotalCents:number;discountCents:number;taxableCents:number;taxCents:number;tipCents:number;totalCents:number}[];
  postings:{operationId:string;orderId:string;receiptId:string|null;receivedCents:number;appliedCents:number;remainingCents:number;version:number;postedAt:string}[];
  refunds:{refundId:string;receiptId:string;amountCents:number;recordedAt:string}[];
  movements:{movementId:string;kind:'pay-in'|'pay-out'|'drop';amountCents:number;movedAt:string}[];
  refundCategories:{itemsCents:number;taxCents:number;tipCents:number;refundCount:number;digest:string}|null};
export type FoodShiftJournalInput={basis:string;previousId:string|null;status:'external-followup-pending'|'no-external-tender-observed';note:string;reviewed:true};
export type FoodShiftJournalReview=Omit<FoodShiftJournalInput,'reviewed'>&{id:string;stationId:string;drawerId:string;actorId:string;reviewedAt:string;snapshot:FoodShiftJournalSnapshot};
export type FoodShiftJournal={snapshot:FoodShiftJournalSnapshot;basis:string;canReview:boolean;reviews:FoodShiftJournalReview[];nextCursor:string|null};

export type FoodShiftHandoffEvidence=Pick<FoodShiftJournalSnapshot,'stationId'|'drawerId'|'openedAt'|'closedAt'|'openingFloatCents'|'appliedCashCents'|'movementNetCents'|'refundedCashCents'|'expectedCents'|'countedCents'|'varianceCents'>&{cashierId:string};
export type FoodShiftHandoffInput={basis:string;receivedCents:number;reference:string;note:string;witnessed:true};
export type FoodShiftHandoffReceipt=Omit<FoodShiftHandoffInput,'witnessed'>&{id:string;stationId:string;drawerId:string;actorId:string;cashierId:string;
  differenceCents:number;receivedAt:string;evidence:FoodShiftHandoffEvidence;status:'matches-counted-close'|'handoff-difference-recorded'};
export type FoodShiftHandoff={snapshot:FoodShiftHandoffEvidence;basis:string;canReceive:boolean;receipt:FoodShiftHandoffReceipt|null};

export type FoodShiftHandoffFollowupInput={handoffId:string;basis:string;previousId:string|null;outcome:'investigation-open'|'explanation-documented';reference:string;note:string;reviewed:true};
export type FoodShiftHandoffFollowup=Omit<FoodShiftHandoffFollowupInput,'reviewed'>&{id:string;stationId:string;drawerId:string;actorId:string;reviewedAt:string;countedCents:number;receivedCents:number;differenceCents:number};
export type FoodShiftHandoffFollowupDesk={handoffId:string;basis:string;canReview:boolean;reviews:FoodShiftHandoffFollowup[];nextCursor:string|null};

export type FoodShiftHandoffBatchInput={entries:(FoodShiftHandoffInput&{drawerId:string})[]};
export type FoodShiftHandoffBatchReceipt={id:string;stationId:string;actorId:string;input:FoodShiftHandoffBatchInput;receipts:FoodShiftHandoffReceipt[]};

export type FoodCashCustodyManifestSnapshot={stationId:string;drawerId:string;closedAt:string;countedCents:number;closeVarianceCents:number;
  remainingDrawer:{id:string;reference:string;receivedCents:number;receivedAt:string};
  drops:{movementId:string;commandId:string;reference:string;amountCents:number;acceptedAt:string;movedAt:string}[];preparedCents:number};
export type FoodCashCustodyManifestInput={expectedActorId:string;basis:string;reference:string;note:string;reviewed:true};
export type FoodCashCustodyManifestReceipt={id:string;stationId:string;drawerId:string;actorId:string;basis:string;reference:string;note:string;recordedAt:string;snapshot:FoodCashCustodyManifestSnapshot};
export type FoodCashCustodyManifestDesk={stationId:string;drawerId:string;actorId:string;state:'awaiting-drawer-custody'|'custody-difference'|'awaiting-safe-drops'|'duplicate-reference'|'ready';
  snapshot:FoodCashCustodyManifestSnapshot|null;waitingDrops:number|null;basis:string|null;canPrepare:boolean;receipt:FoodCashCustodyManifestReceipt|null};

export type FoodCashDepositEvidenceInput={expectedActorId:string;manifestId:string;basis:string;reference:string;amountCents:number;
 observedUtcDate:string;note:string;reviewed:true};
export type FoodCashDepositEvidenceReceipt=Omit<FoodCashDepositEvidenceInput,'expectedActorId'|'reviewed'>&{id:string;stationId:string;drawerId:string;
 actorId:string;sequence:number;preparedCents:number;remainingCents:number;recordedAt:string;verification:'manager-observed-external-receipt'};
export type FoodCashDepositEvidenceDesk={stationId:string;drawerId:string;manifestId:string;actorId:string;basis:string;
 preparedCents:number;remainingCents:number;earliestUtcDate:string;canRecord:boolean;reviews:FoodCashDepositEvidenceReceipt[]};
