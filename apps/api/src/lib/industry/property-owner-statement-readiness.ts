/**
 * HOA-07 readiness response for the currently integrated evidence sources.
 * No network endpoint: the caller must later establish authenticated manager
 * and exact tenant/unit/ownership scope before exposing this status.
 */
export type PropertyOwnerStatementEvidence = Readonly<{
  exactDatedDesignation: 'verified' | 'unresolved';
  assessmentReview: 'confirmed-internal-review' | 'not-confirmed';
}>;
export type PropertyOwnerStatementReadiness = Readonly<{
  state: 'unresolved';
  reasons: readonly (
    'OWNERSHIP_SCOPE_UNRESOLVED' |
    'NO_POSTED_ASSESSMENT_SOURCE' |
    'NO_SIGNED_RECEIPT_AND_REVERSAL_SOURCE' |
    'NO_VERIFIED_OPENING_OR_RANGE_COVERAGE'
  )[];
  assessmentReviewIsNotAnObligation: true;
}>;

export function propertyOwnerStatementReadiness(
  evidence: PropertyOwnerStatementEvidence,
): PropertyOwnerStatementReadiness {
  // A confirmed assessment review is explicitly internal and is not a posted obligation.
  // Synthetic ledgers are deliberately excluded from this readiness boundary.
  return {
    state: 'unresolved',
    reasons: [
      ...(evidence.exactDatedDesignation === 'verified' ? [] : ['OWNERSHIP_SCOPE_UNRESOLVED' as const]),
      'NO_POSTED_ASSESSMENT_SOURCE',
      'NO_SIGNED_RECEIPT_AND_REVERSAL_SOURCE',
      'NO_VERIFIED_OPENING_OR_RANGE_COVERAGE',
    ],
    assessmentReviewIsNotAnObligation: true,
  };
}
