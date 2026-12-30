import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

test('SnapProofOS UI mirrors ordinary-write and organization-admin server guards', () => {
  const primaryRoutes = read('apps/api/src/routes/snapproofos-routes.ts');
  const fieldRoutes = read('apps/api/src/routes/snapproofos-phase32-routes.ts');
  const shell = read('apps/web/src/components/module-shells/SnapProofShell.tsx');
  const legacy = read('apps/web/src/components/module-shells/SnapProofWorkspace.tsx');
  const field = read('apps/web/src/components/module-shells/SnapProofFieldWorkspace.tsx');

  for (const routes of [primaryRoutes, fieldRoutes]) {
    assert.match(routes, /const writeGuards = \[\.\.\.readGuards, requireTenantModuleWriteAccess\]/);
    assert.match(routes, /const adminGuards = \[\.\.\.writeGuards, requireTenantAdmin\]/);
  }

  assert.match(shell, /const canWriteModule = platformAdmin \|\| \(activeRole !== 'viewer' &&/);
  assert.match(shell, /const canManageModule = canWriteModule && \(platformAdmin \|\| activeRole === 'owner' \|\| activeRole === 'admin'\)/);
  assert.match(shell, /canWrite=\{canWriteModule\} canManage=\{canManageModule\}/);

  assert.match(legacy, /canWrite = false, canManage = false/);
  assert.match(legacy, /data-testid="snapproofos-read-only"/);
  assert.match(legacy, /<ReviewPanel[\s\S]{0,300}canManage=\{canManage\}/);
  assert.match(legacy, /<RetentionPanel[\s\S]{0,300}canManage=\{canManage\}/);
  assert.match(legacy, /canManage && <div[\s\S]{0,500}decideEvidence/);
  assert.match(legacy, /canWrite && \['captured', 'rejected'\][\s\S]{0,250}submitEvidence/);
  assert.match(legacy, /item\.attachmentId &&[\s\S]{0,220}> Download<\/button>[\s\S]{0,200}\{canWrite && <button[\s\S]{0,200}verifyIntegrity/);

  assert.match(field, /canWrite = false,[\s\S]{0,80}canManage = false/);
  assert.match(field, /data-testid="snapproofos-field-read-only"/);
  assert.match(field, /if \(!canWrite \|\| !navigator\.onLine\) return;/);
  assert.match(field, /disabled=\{!canWrite \|\| !online\}/);
  assert.match(field, /<Customers[\s\S]{0,200}canWrite=\{canWrite\} canManage=\{canManage\}/);
  assert.match(field, /canManage && <div[\s\S]{0,300}archiveCustomer/);
  assert.match(field, /canManage \? <Form onSubmit=\{submit\}>[\s\S]{0,1400}Save branding/);
  // The draft composer is now unmounted for viewers or a missing job; the
  // submit handler independently checks the same authority before native work.
  assert.match(field, /\{job&&canWrite&&<form aria-label="Compose a private field report" onSubmit=\{create\}/);
  assert.match(field, /const create = \(event:FormEvent<HTMLFormElement>\) => \{[\s\S]{0,220}if \(!canWrite \|\| !job \|\| saving \|\| draftLock\.current/);
  assert.match(field, /disabled=\{saving\|\|draftUnknown\|\|!!draftReceipt\|\|!draftTitle\.trim\(\)\}>Generate draft report/);
  assert.match(field, /if \(!canWrite\) return;[\s\S]{0,450}createReportExport/);
});

test('TechDeck keeps viewers read-only while contributors work and organization admins configure', () => {
  const shellRoutes = read('apps/api/src/routes/module-shell-routes.ts');
  const coreRoutes = read('apps/api/src/routes/techdeck-routes.ts');
  const literalRoutes = read('apps/api/src/routes/techdeck-literal-routes.ts');
  const shell = read('apps/web/src/components/module-shells/TechDeckShell.tsx');
  const tickets = read('apps/web/src/components/module-shells/TechDeckTicketQueue.tsx');
  const operations = read('apps/web/src/components/module-shells/TechDeckOperations.tsx');
  const literal = read('apps/web/src/components/module-shells/TechDeckLiteralConsole.tsx');

  assert.match(shellRoutes, /const techdeckWriteGuards = \[\.\.\.techdeckGuards, requireTenantModuleWriteAccess\]/);
  for (const routes of [coreRoutes, literalRoutes]) {
    assert.match(routes, /const writeGuards = \[\.\.\.readGuards, requireTenantModuleWriteAccess\]/);
    assert.match(routes, /const adminGuards = \[\.\.\.writeGuards, requireTenantAdmin\]/);
  }

  assert.match(shell, /const canWriteModule = platformAdmin \|\| \(activeRole !== 'viewer' &&/);
  assert.match(shell, /const canManageModule = canWriteModule && \(platformAdmin \|\| activeRole === 'owner' \|\| activeRole === 'admin'\)/);
  assert.match(shell, /canWriteTickets=\{canWriteModule\} canManageTickets=\{canManageModule\}/);
  assert.match(shell, /<TechDeckOperations[\s\S]{0,350}canWrite=\{canWriteModule\}[\s\S]{0,150}canApprove=\{canManageModule\}/);
  assert.match(shell, /<TechDeckLiteralConsole[\s\S]{0,350}canWrite=\{canWriteModule\}[\s\S]{0,150}canManage=\{canManageModule\}/);

  assert.match(tickets, /data-testid="techdeck-ticket-read-only"/);
  // Creation is still guarded independently. All three quick edits and
  // archive now call one exact tenant/revision mutation, instead of four
  // separate direct API calls. Verify every delegation and the common guard.
  assert.match(tickets, /\{canWriteTickets && <details ref=\{composeRef\} className="techdeck-ticket-compose">[^]*?<form className="techdeck-ticket-form" onSubmit=\{createTicket\}/);
  assert.match(tickets, /async function createTicket[\s\S]{0,240}if \(!canWriteTickets \|\| submitting \|\| !form\.title\.trim\(\) \|\| activeMutation\.current \|\| getActiveTenantId\(\)!==tenantKey\) return;/);
  function between(start: string, end: string) {
    const from = tickets.indexOf(start);
    const to = tickets.indexOf(end, from + start.length);
    assert.ok(from >= 0 && to > from, 'missing scoped ticket action: ' + start);
    return tickets.slice(from, to);
  }
  const exactMutation = between('async function exactMutation', 'async function updateStatus');
  assert.match(exactMutation, /if\(!canWriteTickets\|\|archive&&!canManageTickets\|\|activeMutation\.current\|\|resolutionBlocked\|\|ticket\.tenantId!==tenantKey\|\|getActiveTenantId\(\)!==tenantKey\)return;/);
  assert.match(exactMutation, /if\(!Number\.isInteger\(ticket\.version\)\|\|ticket\.version<1\)return;/);
  assert.match(exactMutation, /expectedVersion:ticket\.version/);
  assert.match(exactMutation, /headers:\{'X-Tenant-Id':tenantKey/);
  assert.match(exactMutation, /renderedScope\.current!==scope\|\|getActiveTenantId\(\)!==tenantKey/);
  const wrappers = [
    [between('async function updateStatus', 'async function updatePriority'), /await exactMutation\(ticket,\{status\}\)/],
    [between('async function updatePriority', 'async function updateAssignment'), /await exactMutation\(ticket,\{priority\}\)/],
    [between('async function updateAssignment', 'async function archiveTicket'), /await exactMutation\(ticket,\{assignedToUserId:ticket\.assignedToUserId===currentUserId\?null:currentUserId\}\)/],
    [between('async function archiveTicket', 'return (\n    <section id="techdeck-tickets"'), /await exactMutation\(ticket,\{\},true\)/],
  ] as const;
  for (const [wrapper, delegation] of wrappers) {
    assert.match(wrapper, delegation);
    assert.equal((wrapper.match(/await exactMutation\(/g) ?? []).length, 1);
    assert.doesNotMatch(wrapper, /\bfetch\(|moduleShellApi\.techdeck/);
  }
  assert.match(wrappers[3][0], /if\(!canManageTickets\|\|!window\.confirm/);
  assert.ok((tickets.match(/disabled=\{!canWriteTickets \|\| Boolean\(updatingId\)/g) ?? []).length >= 3);
  assert.match(tickets, /\{canManageTickets && \([\s\S]{0,250}techdeck-ticket-archive/);

  assert.match(operations, /data-testid="techdeck-operations-read-only"/);
  assert.match(operations, /async function action[\s\S]*?if \(!canWrite\) return;/);
  assert.match(operations, /canWrite && <form className="td-form td-item-form"/);
  assert.match(operations, /\['in_review', 'approved'\]\.includes\(row\.status\) \? canApprove/);

  assert.match(literal, /data-testid="techdeck-literal-read-only"/);
  assert.match(literal, /const act = async[\s\S]{0,180}if \(!canWrite\) return null;/);
  assert.match(literal, /canWrite && <form onSubmit=\{submit\('appointment'/);
  assert.match(literal, /canManage && <form onSubmit=\{submit\('recurrence'/);
  assert.match(literal, /canManage && <form onSubmit=\{submit\('webhook'/);
  assert.match(literal, /canWrite && <button type="button" className="tdl-wide"/);
});
