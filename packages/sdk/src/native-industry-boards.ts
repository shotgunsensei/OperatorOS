export const INDUSTRY_BOARDS = {
  'permit-warranty': {
    name: 'Permit & Warranty', summary: 'Track permits, inspections, and warranty follow-ups by job.',
    record: 'job checkpoint', kind: 'job_checkpoint', states: ['open', 'scheduled', 'pending', 'complete'],
    field1: 'Job or property reference', field2: 'Permit, inspection, or warranty detail',
  },
  'food-truck-ops': {
    name: 'Food Truck Ops', summary: 'Plan service stops and track readiness, service, and closeout.',
    record: 'service stop', kind: 'service_stop', states: ['planned', 'prepping', 'serving', 'closed'],
    field1: 'Event or location', field2: 'Prep and inventory handoff',
  },
  'hoa-property-management': {
    name: 'HOA & Small Property', summary: 'Log property issues and track them from intake through closeout.',
    record: 'maintenance request', kind: 'maintenance_request', states: ['reported', 'assigned', 'scheduled', 'resolved'],
    field1: 'Property or unit reference', field2: 'Issue or vendor handoff',
  },
  'pet-service-manager': {
    name: 'Pet Service Manager', summary: 'Organize appointments and keep service handoffs with each visit.',
    record: 'pet appointment', kind: 'pet_appointment', states: ['requested', 'booked', 'in_service', 'completed', 'cancelled'],
    field1: 'Pet or booking reference', field2: 'Service and care handoff',
  },
} as const;
export type IndustryBoardSlug = keyof typeof INDUSTRY_BOARDS;
