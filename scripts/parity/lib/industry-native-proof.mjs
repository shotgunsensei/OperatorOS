// A small cross-industry acceptance slice, not the complete feature ledger.
export const industryNativeProofCases = Object.freeze([
  Object.freeze({ id: 'church', file: 'church-staffing-closeout.spec.ts', title: 'Phone manager seals service staffing evidence without treating missing arrival as no-show' }),
  Object.freeze({ id: 'consignment', file: 'consignment-stock-tag.spec.ts', title: 'manager sees archived payable cents, opens signed source lines, and never displays mismatched evidence' }),
  Object.freeze({ id: 'food-truck', file: 'food-stop-stock-desk-component.spec.ts', title: '390px current count review and exact assigned-ticket claim/release use the displayed evidence' }),
  Object.freeze({ id: 'permit-warranty', file: 'permit-inspection-windows.spec.ts', title: 'inspection manager compares two internal UTC alternatives and editing clears the result' }),
  Object.freeze({ id: 'pet', file: 'pet-service-workflows.spec.ts', title: 'Pet independent manager opens a completed care handoff and assigned worker acknowledges it on a phone' }),
  Object.freeze({ id: 'hoa', file: 'property-bank-reference-preview.spec.ts', title: '390px checks sanitized references in one private selected assessment and clears input' }),
  Object.freeze({ id: 'shared-sign-in', file: 'six-industry-launchpad-exact-host.spec.ts', title: 'Exact-host desktop Launchpad opens the six industry desks through one OperatorOS sign-in' }),
  Object.freeze({ id: 'church-saved-location-schedule', file: 'industry-operations-component.spec.ts', title: '390px Church coordinator filters same-name services by their saved location and coverage' }),
  Object.freeze({ id: 'church-volunteer-handoff', file: 'church-coverage-shortlist-exact-host.spec.ts', title: 'Exact-host Church manager fills reviewed coverage; only the assigned adult confirms and manager reload sees both receipts' }),
  Object.freeze({ id: 'consignment-pickup-attestation', file: 'consignment-stock-tag.spec.ts', title: '390px consignment attestation stays with the exact selected pickup cases' }),
  Object.freeze({ id: 'consignment-pickup-verified-recovery', file: 'consignment-stock-tag.spec.ts', title: 'manager verifies the exact dated pickup work-list receipt on a phone (wrong-case)' }),
  Object.freeze({ id: 'consignment-pickup-unverified-recovery', file: 'consignment-stock-tag.spec.ts', title: 'manager verifies the exact dated pickup work-list receipt on a phone (wrong-read)' }),
  Object.freeze({ id: 'food-receipt-export-validation', file: 'food-receipt-export.spec.ts', title: 'Food Truck phone blocks inconsistent receipt exports and preserves the original verified file' }),
  Object.freeze({ id: 'consignment-current-holds', file: 'consignment-stock-tag.spec.ts', title: '390px counter quickly isolates its own current holds and preserves exact tag lookup' }),
  Object.freeze({ id: 'consignment-checkout-exact-basket', file: 'consignment-stock-tag.spec.ts', title: 'Consignment phone keeps the basket after a successful response for the wrong checkout lines' }),
  Object.freeze({ id: 'consignment-checkout-release', file: 'consignment-stock-tag.spec.ts', title: 'phone register removes a held item only after the exact release receipt (wrong item)' }),
  Object.freeze({ id: 'consignment-bin-correction-readback', file: 'consignment-stock-tag.spec.ts', title: 'Consignment phone verifies the original bin correction without sending it twice' }),
  Object.freeze({ id: 'consignment-receiving-triage', file: 'consignment-stock-tag.spec.ts', title: 'manager receives a distinct batch, rejects duplicate input, and opens one immutable intake receipt on a phone' }),
  Object.freeze({ id: 'consignment-bin-movement-history', file: 'consignment-stock-tag.spec.ts', title: 'phone movement history paginates and finds only the exact tag or correction reference' }),
  Object.freeze({ id: 'consignment-drawer-exact-source-page', file: 'consignment-stock-tag.spec.ts', title: 'manager opens balanced closed drawer exact source and incomplete close on a phone' }),
  Object.freeze({ id: 'consignment-archive-close-picker', file: 'consignment-stock-tag.spec.ts', title: 'phone manager finds same-name archives by reference and verifies only the selected closes' }),
  Object.freeze({ id: 'consignment-clerk-return', file: 'consignment-return-exact-host.spec.ts', title: 'Consignment exact-host clerk sale, manager quarantine, independent custody and protected history' }),
  Object.freeze({ id: 'consignment-mapped-receipt', file: 'consignment-mapped-pos-exact-host.spec.ts', title: 'Consignment exact-host manager reviews a mapped register file, reloads its redacted receipt and blocks cashier creation' }),
  Object.freeze({ id: 'permit-project-site-search', file: 'industry-operations-component.spec.ts', title: '390px Permit desk finds an exact project by site without changing the current job' }),
  Object.freeze({ id: 'permit-proof-return', file: 'permit-inspection-proof-return-exact-host.spec.ts', title: 'signed Permit worker replaces returned exact inspection proof while authority history is preserved' }),
  Object.freeze({ id: 'pet-care-handoff', file: 'pet-care-correction-exact-host.spec.ts', title: 'Pet exact-host assigned worker completes care and independent manager corrects it without changing the shared report' }),
  Object.freeze({ id: 'pet-time-off-exact-draft', file: 'pet-service-workflows.spec.ts', title: 'Pet phone withholds a time-off draft returned for a different worker' }),
  Object.freeze({ id: 'pet-agenda-date-navigation', file: 'pet-service-workflows.spec.ts', title: 'Pet agenda filters same-name workers and next dates by exact assigned account on a phone' }),
  Object.freeze({ id: 'pet-agenda-seven-days', file: 'pet-service-workflows.spec.ts', title: 'Pet agenda shows seven selected calendar days without mixing workers on a phone' }),
  Object.freeze({ id: 'pet-cancellation-review', file: 'pet-service-workflows.spec.ts', title: 'Pet phone reviews and cancels only the exact booked visit without changing the weekly series' }),
  Object.freeze({ id: 'pet-first-visit', file: 'pet-service-workflows.spec.ts', title: 'Pet phone guides an empty shop from household to pet to the first visit without an automatic booking' }),
  Object.freeze({ id: 'pet-first-visit-household-choice', file: 'pet-service-workflows.spec.ts', title: 'Pet first-visit setup requires choosing among existing households and never auto-saves' }),
  Object.freeze({ id: 'pet-time-snapshot-exact-intent', file: 'pet-service-workflows.spec.ts', title: 'Pet phone withholds a time snapshot returned for a different review intent' }),
  Object.freeze({ id: 'pet-graduation-approval-receipt', file: 'pet-service-workflows.spec.ts', title: 'Pet phone withholds graduation success for a different measured visit until refresh' }),
  Object.freeze({ id: 'pet-package-credit-ledger-filter', file: 'pet-service-workflows.spec.ts', title: 'Pet phone finds released credits in one package without changing balances' }),
  Object.freeze({ id: 'pet-dispatch-booking-version', file: 'pet-dispatch-current-booking-exact-host.spec.ts', title: 'Pet exact-host manager closes a historical dispatch without overwriting a genuinely changed visit' }),
  Object.freeze({ id: 'pet-care-sealed-restart', file: 'pet-care-recovery-exact-host.spec.ts', title: 'Pet care exact-host reloads only three sealed choices and completes only after fresh signed confirmation' }),
  Object.freeze({ id: 'pet-booked-handoff-recovery', file: 'pet-booked-handoff-exact-host.spec.ts', title: 'Pet booked handoff exact-host recovers one committed acknowledgement after the reply is lost' }),
  Object.freeze({ id: 'consignment-private-portal', file: 'consignor-portal-exact-host.spec.ts', title: 'Consignment manager releases only one exact verified archive and current stock to a signed consignor viewer' }),
  Object.freeze({ id: 'permit-private-homeowner', file: 'permit-homeowner-schedule-exact-host.spec.ts', title: 'Signed homeowner request becomes an exact independently reviewed native draft only after accepted-estimate handoff' }),
  Object.freeze({ id: 'hoa-resident-arc-intake', file: 'hoa-resident-arc-intake-exact-host.spec.ts', title: 'Signed resident request: current-unit intake, exact manager forwarding and revocation without approval or duplicate writes' }),
  Object.freeze({ id: 'church-adult-interest', file: 'church-volunteer-interest-exact-host.spec.ts', title: 'Adult Church interest follows exact signed consent to a coordinator-linked roster review without granting work' }),
  Object.freeze({ id: 'pet-owner-practice-progress', file: 'pet-owner-practice-progress-exact-host.spec.ts', title: 'Pet household independently receives and acknowledges approved practice and witnessed progress by exact purpose' }),
  Object.freeze({ id: 'pet-owner-waiver', file: 'pet-owner-waiver-exact-host.spec.ts', title: 'Pet household reads only the exact separately granted multi-pet waiver without signature or clearance' }),
  Object.freeze({ id: 'pet-owner-new-visit-request', file: 'pet-new-visit-request-exact-host.spec.ts', title: 'Pet household new request is manually booked with an exact recoverable disposition without billing' }),
  Object.freeze({ id: 'pet-owner-report-follow-up', file: 'pet-owner-report-exact-host.spec.ts', title: 'Pet household receives and acknowledges only its released completed report through actual signed phone and desktop sessions' }),
  Object.freeze({ id: 'food-native-pos-cap', file: 'food-native-pos-cap-exact-host.spec.ts', title: 'FT-12 native POS limit blocks concurrent final-unit admissions and consumes paid stock' }),
]);

const regexEscape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const industryNativeProofGrep = industryNativeProofCases.map(({ title }) => regexEscape(title) + '$').join('|');

export function auditIndustryNativeProof(observed, cases = industryNativeProofCases) {
  const expected = new Set(cases.map(({ file, title }) => file + '\n' + title));
  const results = cases.map(({ id, file, title }) => {
    const matches = observed.filter((test) => test.file === file && test.title === title);
    return {
      id,
      result: matches.length === 0 ? 'missing'
        : matches.length > 1 ? 'duplicate'
        : matches[0].expectedStatus === 'passed' && matches[0].outcome === 'expected'
          && matches[0].statuses.length === 1 && matches[0].statuses[0] === 'passed' ? 'passed' : 'not-passed-once',
    };
  });
  const unexpected = observed.filter(({ file, title }) => !expected.has(file + '\n' + title)).length;
  return { expected: results.length, unexpected, results, passed: unexpected === 0 && results.every(({ result }) => result === 'passed') };
}

// Every real login shares the normal persisted 10-request budget in the worst
// case. Keep headroom, and never depend on synthetic forwarded client addresses.
export const industryNativeProofGroups = Object.freeze([
  Object.freeze({ id: 'coverage-stock', authentications: 8, ids: Object.freeze([
    'church', 'consignment', 'food-truck', 'church-volunteer-handoff', 'church-saved-location-schedule', 'consignment-clerk-return', 'consignment-current-holds', 'consignment-receiving-triage', 'consignment-checkout-exact-basket', 'consignment-checkout-release', 'consignment-bin-correction-readback', 'consignment-bin-movement-history', 'consignment-archive-close-picker', 'consignment-drawer-exact-source-page', 'consignment-pickup-attestation', 'consignment-pickup-verified-recovery', 'consignment-pickup-unverified-recovery', 'food-receipt-export-validation', 'shared-sign-in',
  ]) }),
  Object.freeze({ id: 'inspection-care-property', authentications: 8, ids: Object.freeze([
    'permit-warranty', 'pet', 'hoa', 'permit-project-site-search', 'permit-proof-return', 'pet-care-handoff', 'consignment-mapped-receipt', 'pet-dispatch-booking-version', 'pet-time-off-exact-draft', 'pet-agenda-date-navigation', 'pet-agenda-seven-days', 'pet-cancellation-review', 'pet-first-visit', 'pet-first-visit-household-choice', 'pet-time-snapshot-exact-intent', 'pet-graduation-approval-receipt', 'pet-package-credit-ledger-filter',
  ]) }),
  // The ordinary full-browser sequence consumes the shared persisted login
  // budget. These two-actor proofs share a separate disposable database;
  // they keep the same sign-in protection as every other group.
  Object.freeze({ id: 'sealed-visit-restart', authentications: 4, ids: Object.freeze([
    'pet-care-sealed-restart', 'pet-booked-handoff-recovery',
  ]) }),
  // New private workflows are qualified on exact isolated per-group tenants.
  Object.freeze({ id: 'private-customer-portals', authentications: 7, ids: Object.freeze(['consignment-private-portal', 'permit-private-homeowner']),
    pilots: Object.freeze([Object.freeze({ enabled: 'OPERATOROS_CONSIGNOR_PORTAL_ENABLED', tenant: 'OPERATOROS_CONSIGNOR_PORTAL_PILOT_TENANT_ID' }), Object.freeze({ enabled: 'OPERATOROS_PW_HOMEOWNER_PORTAL_ENABLED', tenant: 'OPERATOROS_PW_HOMEOWNER_PORTAL_PILOT_TENANT_ID' })]) }),
  Object.freeze({ id: 'private-resident-volunteer', authentications: 7, ids: Object.freeze(['hoa-resident-arc-intake', 'church-adult-interest']),
    pilots: Object.freeze([Object.freeze({ enabled: 'OPERATOROS_HOA_ARC_RESIDENT_INTAKE_ENABLED', tenant: 'OPERATOROS_HOA_ARC_RESIDENT_INTAKE_PILOT_TENANT_ID' }), Object.freeze({ enabled: 'OPERATOROS_CH_VOLUNTEER_INTEREST_ENABLED', tenant: 'OPERATOROS_CH_VOLUNTEER_INTEREST_PILOT_TENANT_ID' })]) }),
  Object.freeze({ id: 'private-pet-household', authentications: 7, ids: Object.freeze(['pet-owner-practice-progress', 'pet-owner-waiver']),
    pilots: Object.freeze([Object.freeze({ enabled: 'OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED', tenant: 'OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID' }), Object.freeze({ enabled: 'OPERATOROS_PET_OWNER_WAIVER_PORTAL_ENABLED', tenant: 'OPERATOROS_PET_OWNER_WAIVER_PILOT_TENANT_ID' })]) }),
  Object.freeze({ id: 'private-pet-new-visit', authentications: 3, ids: Object.freeze(['pet-owner-new-visit-request']),
    pilots: Object.freeze([Object.freeze({ enabled: 'OPERATOROS_PET_NEW_VISIT_ENABLED', tenant: 'OPERATOROS_PET_NEW_VISIT_PILOT_TENANT_ID' })]) }),
  // Native POS cap activation is deliberately enabled only in a fresh synthetic group.
  Object.freeze({ id: 'food-native-pos-cap', authentications: 3, ids: Object.freeze(['food-native-pos-cap']) }),
  Object.freeze({ id: 'private-pet-report-follow-up', authentications: 4, ids: Object.freeze(['pet-owner-report-follow-up']),
    pilots: Object.freeze([Object.freeze({ enabled: 'OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED', tenant: 'OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID' })]) }),
]);

export function nativeProofGroup(id) {
  const index = industryNativeProofGroups.findIndex((candidate) => candidate.id === id);
  if (index < 0) throw new Error('Unrecognized native proof group');
  const group = industryNativeProofGroups[index];
  const cases = industryNativeProofCases.filter((entry) => group.ids.includes(entry.id));
  return { ...group, ordinal: index + 1, cases, grep: cases.map(({title}) => regexEscape(title) + '$').join('|') };
}
