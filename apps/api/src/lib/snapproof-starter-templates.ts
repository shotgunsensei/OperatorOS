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
];

export function findSnapProofStarterTemplate(id: string) {
  return snapProofStarterTemplates.find((template) => template.id === id);
}
