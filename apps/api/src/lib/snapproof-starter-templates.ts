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
  makeStarter('builtin-sp-hvac-service-1', 'HVAC service and verification', 'Show the unit condition, service performed and final operating observations.', 'wrench', 'hvac_service', [
    ['baseline', 'Unit and initial condition', 'Identify the unit and capture the visible condition, reported symptom and authorized starting readings.'],
    ['service', 'Service record', 'Record work actually completed by qualified personnel and any replaced consumables, without photographing customer information.'],
    ['verification', 'Operating verification', 'Record the final observed readings, remaining concerns and next service actions; do not claim a safety certification from photos alone.'],
  ]),
  makeStarter('builtin-sp-plumbing-leak-1', 'Plumbing leak investigation', 'Show the affected areas, intervention and observed result.', 'camera', 'plumbing_leak', [
    ['condition', 'Arrival and affected area', 'Record the reported leak location, visible water damage and any areas not safely accessible.'],
    ['work', 'Repair documentation', 'Capture the affected fixture or pipe, work actually authorized and materials replaced. Avoid photographing private belongings.'],
    ['verification', 'Leak recheck', 'Record the authorized recheck result and any remaining damp areas or required follow-up. Distinguish observed evidence from suspected cause.'],
  ]),
  makeStarter('builtin-sp-electrical-service-1', 'Electrical service handoff', 'Document an authorized electrical service visit without implying an inspection or certification.', 'shield', 'electrical_service', [
    ['scope', 'Scope and safe access', 'Record reported concern, asset identification and restrictions. Capture only from a safe position; do not open energized equipment for a photo.'],
    ['work', 'Completed service', 'Record the qualified technician’s documented work, components and relevant approved observations. Avoid exposing private facility details.'],
    ['result', 'Verification and exceptions', 'Record the authorized technician’s actual verification result, uninspected areas and unresolved issues; keep formal inspection approval separate.'],
  ]),
  makeStarter('builtin-sp-roof-exterior-1', 'Roof and exterior condition', 'Capture exterior condition from safe viewing locations and identify areas for further review.', 'house', 'roof_exterior_condition', [
    ['context', 'Property and viewpoints', 'Record exterior location, weather and safe ground-level viewpoints. Do not climb a roof or enter an unsafe area solely to collect evidence.'],
    ['findings', 'Observed exterior findings', 'Photograph visible gutters, flashing or exterior damage from an authorized safe position. Note precise locations and areas not inspected.'],
    ['handoff', 'Follow-up and limitations', 'Document reported versus observed findings and refer any inaccessible or unresolved condition to an appropriately qualified inspector.'],
  ]),
  makeStarter('builtin-sp-network-closet-1', 'Network closet audit', 'Give the next IT technician a reliable visual inventory and remediation handoff.', 'clipboard', 'network_closet_audit', [
    ['baseline', 'Rack and power inventory', 'Capture the rack layout, identified equipment and visible power or environmental concerns. Avoid patient information or unrelated personal details.'],
    ['layout', 'Cable and port evidence', 'Record authorized port labels, patching and visible cable management; never include passwords, credentials, access codes or confidential network diagrams in shareable evidence.'],
    ['handoff', 'Changes and next technician', 'Record verified changes, observable service status, unresolved findings and follow-up ownership; do not claim connectivity that was not tested.'],
  ]),
  makeStarter('builtin-sp-endpoint-handoff-1', 'IT endpoint handoff', 'Record a workstation setup or replacement and the user-ready checks.', 'clipboard', 'it_endpoint_handoff', [
    ['inventory', 'Device and peripherals', 'Record approved asset ID, model, physical condition and required peripherals. Keep personal identifiers and screen content out of photos.'],
    ['setup', 'Configuration completed', 'Document completed onboarding tasks, approved software and verified connectivity without recording passwords, tokens or sensitive configuration values.'],
    ['validation', 'User-ready verification', 'Record checks actually performed, open issues and handoff ownership. Record acceptance only when confirmed by the authorized recipient.'],
  ]),
  makeStarter('builtin-sp-vehicle-walkaround-1', 'Vehicle service walkaround', 'Separate pre-service condition from completed repairs and outstanding concerns.', 'camera', 'vehicle_service_walkaround', [
    ['arrival', 'Pre-service walkaround', 'Capture exterior views and the relevant affected area before work, with asset ID only where authorized. Avoid capturing other people or private information.'],
    ['work', 'Service and parts', 'Record the authorized service work and relevant replaced parts. Document visible findings before and after, without implying mechanical safety from images alone.'],
    ['handoff', 'Final condition', 'Retake comparable views, note verification actually performed and list outstanding issues before returning the vehicle.'],
  ]),
  makeStarter('builtin-sp-site-cleaning-1', 'Commercial cleaning verification', 'Make completed cleaning scope, exceptions and handoff clear to the customer.', 'camera', 'commercial_cleaning_verification', [
    ['before', 'Starting areas', 'Capture agreed room or zone views before work, noting existing issues while keeping people, documents and sensitive screens out of the frame.'],
    ['service', 'Completed cleaning scope', 'Document serviced areas and remaining exceptions using comparable viewpoints. Record only tasks actually completed.'],
    ['handoff', 'After photos and acceptance', 'Capture final condition, any access-limited areas and outstanding tasks. Record customer acceptance only when the authorized recipient confirms it.'],
  ]),
  makeStarter('builtin-sp-it-change-acceptance-1', 'IT change acceptance', 'A controlled before/after record for approved infrastructure changes and rollback decisions.', 'shield', 'it_change_acceptance', [
    ['change-scope', 'Approved scope and baseline', 'Record the internal change reference, affected asset labels, approved maintenance window, pre-change checks and rollback reference. Do not capture credentials, private addresses, patient data or confidential configurations.'],
    ['executed', 'Change performed', 'Record the actual completed steps and any deviation or aborted step. Capture only sanitized, authorized status evidence; do not include raw console secrets or private user content.'],
    ['acceptance', 'Verification and handoff', 'Record the checks run, observed results, unresolved checks and rollback or follow-up owner. Record approval only if separately confirmed by the authorized reviewer; this is not automatic acceptance.'],
  ]),
  makeStarter('builtin-sp-food-shift-close-1', 'Food truck shift close evidence', 'Capture the service stop handoff, remaining stock exceptions, cleanup and readiness for the next shift.', 'clipboard', 'food_truck_shift_close', [
    ['stop', 'Stop and service handoff', 'Record the stop reference, operating date and actual service end. Capture the cleared order pickup area and outstanding kitchen tickets using anonymized references; do not capture customer names or payment screens.'],
    ['stock', 'Stock and cleanup exceptions', 'Document physically observed remaining stock and visible waste or restock needs. Record the actual cleaning actions and any areas still outstanding; keep financial reconciliation and food safety certification separate.'],
    ['handoff', 'Closeout and next shift', 'Capture the secured work area and equipment condition, then list unresolved items and the responsible role. The native register close and inventory records remain the authoritative totals.'],
  ]),
  makeStarter('builtin-sp-property-vendor-proof-1', 'Property vendor work verification', 'Record exact maintenance scope and evidence for manager review rather than accepting an invoice or closing a work order.', 'house', 'property_vendor_work_verification', [
    ['scope', 'Assigned scope and baseline', 'Record the work order reference, approved area and observable starting condition from authorized positions. Do not include resident names, access codes, family photographs or unrelated interiors.'],
    ['work', 'Vendor work and variations', 'Capture comparable views of actual completed work, approved replacement materials and deviations from the assigned scope. Record access-limited items separately.'],
    ['review', 'Manager readiness and exceptions', 'Retake the relevant views, record verification actually performed and list open items. The authorized manager must separately accept or return the work; this guide does not approve payment or close the work order.'],
  ]),
  makeStarter('builtin-sp-permit-readiness-1', 'Permit inspection readiness', 'Prepare an internal site evidence packet for the actual inspector without implying government approval.', 'shield', 'permit_inspection_readiness', [
    ['scope', 'Inspection scope and reference', 'Record the approved permit or work reference, inspection type, authorized inspection area and known access restrictions. Avoid confidential documents or personal details.'],
    ['evidence', 'Required evidence preparation', 'Capture accessible observable work and the requested evidence items from a safe position. Record each item as present, missing or not inspected; do not perform hazardous checks solely for documentation.'],
    ['exceptions', 'Readiness review and open items', 'List missing evidence, unresolved defects and follow-up responsibility. Distinguish internal readiness from a written decision by the authority having jurisdiction; this guide is not a permit or approval.'],
  ]),
  makeStarter('builtin-sp-consignment-condition-1', 'Consignment intake condition', 'Connect an item’s intake identifier, condition and storage handoff without capturing personal or payment records.', 'camera', 'consignment_intake_condition', [
    ['identity', 'Item and intake reference', 'Capture the item as received with the internal item or lot reference and only authorized identifying labels. Avoid personal documents, customer identities and unrelated background belongings.'],
    ['condition', 'Condition and included parts', 'Capture front, back and relevant detail views, with a scale reference where useful. Note observable wear, defects, missing parts and accessories; avoid unsupported authenticity or valuation claims.'],
    ['handoff', 'Intake staging and exceptions', 'Record the actual storage or display location reference and unresolved condition questions for the intake reviewer. Keep consignor terms, pricing, payouts and acceptance in the authorized native workflow.'],
  ]),
  makeStarter('builtin-sp-pet-nonclinical-visit-1', 'Pet service nonclinical visit', 'Record authorized nonclinical service observations and handoff without implying health assessment or owner approval.', 'clipboard', 'pet_nonclinical_visit', [
    ['arrival', 'Authorized service context', 'Record the internal service visit reference and actual arrival time. If authorized, capture only relevant nonidentifying service equipment or work area; no people, home addresses, security codes or private household contents.'],
    ['service', 'Observed nonclinical tasks', 'Record the actual agreed tasks, such as walking, water refresh or training practice, and any task not performed. Do not infer medical conditions, treatment outcomes or completed care from a photo alone.'],
    ['handoff', 'Completion and internal follow-up', 'Record actual completion time, observed exceptions and next staff action. Keep private notes internal and use the separate authorized owner-report approval workflow; this guide does not release evidence to a household.'],
  ]),
  makeStarter('builtin-sp-church-resource-return-1', 'Facility resource checkout and return', 'Document equipment condition and room reset across an authorized church or community event.', 'clipboard', 'community_resource_return', [
    ['checkout', 'Resource and room at checkout', 'Record the internal reservation and resource reference, actual checkout time, visible equipment condition and agreed reset requirements. Avoid photographing attendees, children or private schedules.'],
    ['return', 'Return condition and reset', 'Retake comparable equipment and room views after the event. Record actual returned items, missing items, damage observations and any reset tasks not completed.'],
    ['review', 'Follow-up and manager review', 'List unresolved items and the responsible role. Record independent acceptance only when separately confirmed; this guide does not settle liability, approve charges or close a native reservation.'],
  ]),
];

export function findSnapProofStarterTemplate(id: string) {
  return snapProofStarterTemplates.find((template) => template.id === id);
}
