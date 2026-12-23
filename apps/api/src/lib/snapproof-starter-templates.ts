// Stable IDs are stored alongside the applied section snapshot. Keep them stable
// across edits; no boot-time seeds or schema changes are needed.
const makeStarter = (
  id: string,
  name: string,
  description: string,
  icon: string,
  type: string,
  steps: [string, string, string][],
) => ({
  id,
  name,
  description,
  icon,
  default_job_type: type,
  is_system: true,
  sections: steps.map(([key, label, guidance]) => ({ key, label, guidance })),
});

export const snapProofStarterTemplates = [
  makeStarter('builtin-sp-install-1', 'Installation handoff', 'Leave a clear record of what was installed and how it was tested.', 'wrench', 'installation', [
    ['before', 'Before the install', 'Take a wide photo of the work area and note any existing damage.'],
    ['installed', 'Installed equipment', 'Capture the installed equipment and note its model or serial number if needed for service.'],
    ['test', 'Test and handoff', 'Document the functional test and note what you showed the customer.'],
  ]),
  makeStarter('builtin-sp-turnover-1', 'Property turnover', 'Separate pre-existing damage from turnover work and open items.', 'house', 'property_turnover', [
    ['arrival', 'Room-by-room arrival', 'Take a wide photo from each doorway before cleaning or repairs; note the room name.'],
    ['exceptions', 'Damage and exceptions', 'Capture close-ups with room and location in the caption. Avoid personal documents and belongings.'],
    ['handoff', 'Turnover handoff', 'Retake the same wide views and list unfinished work. Do not photograph access codes.'],
  ]),
  makeStarter('builtin-sp-warranty-1', 'Warranty repair', 'Connect the reported fault, the repair, and the verification for a service review.', 'shield', 'warranty_repair', [
    ['fault', 'Reported fault', 'Record the symptom, affected part, and conditions in which you reproduced it.'],
    ['repair', 'What changed', 'Photograph the repaired area and note parts replaced and work performed.'],
    ['retest', 'Verification', 'Repeat the original check and record the result, including anything still unresolved.'],
  ]),
  makeStarter('builtin-sp-maintenance-1', 'Preventive maintenance', 'Show what was checked, what was serviced, and what needs follow-up.', 'clipboard', 'preventive_maintenance', [
    ['baseline', 'Starting condition', 'Identify the asset and document the observable starting condition or readings.'],
    ['service', 'Work performed', 'Record serviced points, consumables, and any checks you could not complete.'],
    ['follow-up', 'Final readings and follow-up', 'Record operating results and flag unresolved issues and recommended follow-up.'],
  ]),
  makeStarter('builtin-sp-final-inspection-1', 'Final inspection and punch list', 'Capture a clear handoff with open items and acceptance evidence.', 'clipboard', 'final_inspection', [
    ['overview', 'Completed scope', 'Capture wide views and note which areas were inspected and any areas not inspected.'],
    ['punch', 'Open punch items', 'Record each defect with its location, clear photo, responsible role and requested follow-up.'],
    ['closeout', 'Closeout evidence', 'Retake relevant views, record verification outcomes and identify any remaining exceptions.'],
  ]),
  makeStarter('builtin-sp-damage-assessment-1', 'Damage assessment', 'Document observable condition before cleanup or repair.', 'camera', 'damage_assessment', [
    ['context', 'Scene and context', 'Capture safe, wide views and record the location, time and observable condition.'],
    ['details', 'Damage details', 'Photograph affected areas with a reference for scale and describe visible damage without guessing its cause.'],
    ['next', 'Mitigation and next steps', 'Record work already performed and unresolved concerns; avoid sensitive personal material.'],
  ]),
  makeStarter('builtin-sp-delivery-condition-1', 'Delivery condition', 'Record packaging, delivered items and any exceptions before handoff.', 'camera', 'delivery_condition', [
    ['arrival', 'Packaging condition', 'Capture the packaging and visible seal condition on arrival; note any damaged packaging.'],
    ['items', 'Delivered items', 'Record the item condition, count and relevant identifiers without capturing private address labels unnecessarily.'],
    ['exceptions', 'Delivery exceptions', 'Note missing or damaged items, actions taken and acceptance status; retain original condition evidence.'],
  ]),
  makeStarter('builtin-sp-service-diagnostics-1', 'Service diagnostics', 'Connect the reported symptom, observations and final retest.', 'wrench', 'service_diagnostics', [
    ['symptom', 'Reported symptom', 'Record the reported issue and conditions, including any safety restrictions.'],
    ['checks', 'Diagnostic checks', 'Record observations, readings and checks actually completed without exposing passwords or personal data.'],
    ['result', 'Retest and handoff', 'Document the result, remaining issues and any follow-up needed.'],
  ]),
];

export function findSnapProofStarterTemplate(id: string) {
  return snapProofStarterTemplates.find((template) => template.id === id);
}
