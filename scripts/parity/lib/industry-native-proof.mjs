// A small cross-industry acceptance slice, not the complete feature ledger.
export const industryNativeProofCases = Object.freeze([
  Object.freeze({ id: 'church', file: 'church-staffing-closeout.spec.ts', title: 'Phone manager seals service staffing evidence without treating missing arrival as no-show' }),
  Object.freeze({ id: 'consignment', file: 'consignment-stock-tag.spec.ts', title: 'manager sees archived payable cents, opens signed source lines, and never displays mismatched evidence' }),
  Object.freeze({ id: 'food-truck', file: 'food-stop-stock-desk-component.spec.ts', title: '390px current count review and exact assigned-ticket claim/release use the displayed evidence' }),
  Object.freeze({ id: 'permit-warranty', file: 'permit-inspection-windows.spec.ts', title: 'inspection manager compares two internal UTC alternatives and editing clears the result' }),
  Object.freeze({ id: 'pet', file: 'pet-service-workflows.spec.ts', title: 'Pet independent manager opens a completed care handoff and assigned worker acknowledges it on a phone' }),
  Object.freeze({ id: 'hoa', file: 'property-bank-reference-preview.spec.ts', title: '390px checks sanitized references in one private selected assessment and clears input' }),
  Object.freeze({ id: 'shared-sign-in', file: 'six-industry-launchpad-exact-host.spec.ts', title: 'Exact-host desktop Launchpad opens the six industry desks through one OperatorOS sign-in' }),
]);

const regexEscape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const industryNativeProofGrep = industryNativeProofCases.map(({ title }) => regexEscape(title) + '$').join('|');

export function auditIndustryNativeProof(observed) {
  const expected = new Set(industryNativeProofCases.map(({ file, title }) => file + '\n' + title));
  const results = industryNativeProofCases.map(({ id, file, title }) => {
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
