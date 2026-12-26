import { expect, test, type APIRequestContext } from '@playwright/test';
import { Client } from 'pg';
import { readFile } from 'node:fs/promises';

const API = process.env.E2E_API_URL ?? 'http://127.0.0.1:5001';
const PASSWORD = 'OperatorOS-E2E-Only-94!';
const PUBLIC_AUTH_HEADERS = {
  host: 'auth.operatoros.net',
  'x-forwarded-host': 'auth.operatoros.net',
  'x-forwarded-proto': 'https',
};

type Identity = { userId: string; tenantId: string; email: string };

async function registerAndSeed(request: APIRequestContext, pg: Client): Promise<Identity> {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `tradeflowkit-crud-${suffix}@example.com`;
  const registration = await request.post(`${API}/v1/auth/register`, {
    headers: PUBLIC_AUTH_HEADERS,
    data: { email, password: PASSWORD, name: 'TradeFlowKit Core CRUD Gate' },
  });
  expect(registration.status(), `register: ${await registration.text()}`).toBe(202);

  const identity = await pg.query<{ user_id: string; tenant_id: string }>(
    `select id as user_id, current_tenant_id as tenant_id from users where email = $1 limit 1`,
    [email],
  );
  expect(identity.rows).toHaveLength(1);
  const { user_id: userId, tenant_id: tenantId } = identity.rows[0];
  const plan = await pg.query<{ id: string }>(`select id from subscription_plans where slug = 'elite' and is_active = true limit 1`);
  const module = await pg.query<{ id: string }>(`select id from modules where slug = 'tradeflowkit' limit 1`);
  expect(plan.rows).toHaveLength(1);
  expect(module.rows).toHaveLength(1);
  await pg.query(
    `insert into subscriptions
       (user_id, plan_id, status, current_period_start, current_period_end, tenant_id, scope_type)
     values ($1, $2, 'active', now(), now() + interval '30 days', $3, 'tenant')`,
    [userId, plan.rows[0].id, tenantId],
  );
  await pg.query(
    `insert into tenant_modules (tenant_id, module_id, status, source, allow_all_members)
     values ($1, $2, 'enabled', 'included', true)
     on conflict (tenant_id, module_id) do update set status = 'enabled', allow_all_members = true`,
    [tenantId, module.rows[0].id],
  );
  return { userId, tenantId, email };
}

async function cleanupIdentity(pg: Client, identity: Identity | null) {
  if (!identity) return;
  const { userId, tenantId } = identity;
  await pg.query('begin');
  try {
    await pg.query(`set local operatoros.tenant_hard_delete = 'on'`);
    await pg.query(
      `delete from directory_site_contacts
        where tenant_id = $1
           or contact_id in (select id from directory_contacts where tenant_id = $1)
           or site_id in (select id from directory_sites where tenant_id = $1)`,
      [tenantId],
    );
    await pg.query(
      `delete from directory_organization_contacts
        where tenant_id = $1
           or contact_id in (select id from directory_contacts where tenant_id = $1)
           or organization_id in (select id from directory_organizations where tenant_id = $1)`,
      [tenantId],
    );
    for (const table of [
      'tradeflowkit_task_dependencies',
      'tradeflowkit_comments',
      'tradeflowkit_tasks',
      'tradeflowkit_jobs',
      'tradeflowkit_customers',
      'tradeflowkit_lead_source_events',
      'tradeflowkit_lead_followups',
      'tradeflowkit_lead_capture_forms',
      'tradeflowkit_lead_settings',
      'tradeflowkit_leads',
      'tradeflowkit_saved_views',
      'tradeflowkit_settings',
      'tradeflowkit_sequences',
      'shared_delivery_attempts',
      'shared_outbox_messages',
      'directory_relationships',
      'directory_sites',
      'directory_addresses',
      'directory_contacts',
      'directory_organizations',
      'shared_idempotency_keys',
      'tenant_user_module_access',
      'tenant_modules',
      'tenant_users',
    ]) {
      await pg.query(`delete from ${table} where tenant_id = $1`, [tenantId]);
    }
    await pg.query(`delete from activity_feed where tenant_id = $1 or user_id = $2`, [tenantId, userId]);
    await pg.query('commit');
  } catch (error) {
    await pg.query('rollback').catch(() => undefined);
    throw error;
  }
  for (const [sql, params] of [
    [`delete from sso_handoff_tokens where user_id = $1`, [userId]],
    [`delete from subscriptions where user_id = $1`, [userId]],
    [`delete from admin_audit_logs where admin_id = $1 or target_user_id = $1`, [userId]],
    [`delete from tenants where id = $1`, [tenantId]],
    [`delete from users where id = $1`, [userId]],
  ] as Array<[string, string[]]>) {
    await pg.query(sql, params);
  }
}

test('TradeFlowKit customer to job to task CRUD persists across exact-host deep links and archives safely', async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.context().clearCookies();
  const pg = new Client({ connectionString: process.env.DATABASE_URL });
  await pg.connect();
  let identity: Identity | null = null;
  const suffix = Date.now().toString(36);
  const customerName = `Functional Parity Test Client ${suffix}`;
  const updatedCustomerName = `${customerName} Updated`;
  const jobTitle = `Functional parity project ${suffix}`;
  const updatedJobTitle = `${jobTitle} Updated`;
  const taskTitle = `Initial work step ${suffix}`;
  const updatedTaskTitle = `${taskTitle} Updated`;
  const leadName = `Messaging lead ${suffix}`;
  const leadEmail = `messaging-${suffix}@example.com`;
  const savedViewName = `Scheduled ${suffix}`;

  try {
    identity = await registerAndSeed(request, pg);
    await page.goto('https://tradeflowkit.operatoros.net/customers');
    await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
    await page.getByTestId('input-email').fill(identity.email);
    await page.getByTestId('input-password').fill(PASSWORD);
    await Promise.all([
      page.waitForURL('https://tradeflowkit.operatoros.net/customers', { timeout: 30_000 }),
      page.getByTestId('button-login').click(),
    ]);

    // Lead operations and the lead pipeline are separate authoritative workspaces.
    await page.goto('https://tradeflowkit.operatoros.net/settings');
    const leadOperations = page.getByTestId('tradeflowkit-lead-operations');
    await expect(leadOperations).toContainText('Public intake disabled');
    await page.getByTestId('tradeflowkit-lead-template').selectOption('hvac');
    await expect(page.getByTestId('tradeflowkit-lead-operations-status')).toContainText('Trade playbook applied');
    await page.getByTestId('tradeflowkit-adapter-generic-json').getByRole('button', { name: 'Check connection' }).click();
    await expect(page.getByTestId('tradeflowkit-lead-operations-status')).toContainText('connection check passed');
    await expect.poll(async () => {
      const result = await pg.query<{ count: string }>(
        `select count(*)::text as count from tradeflowkit_lead_source_events where tenant_id = $1 and adapter_key = 'generic-json' and status = 'validated'`,
        [identity.tenantId],
      );
      return Number(result.rows[0].count);
    }).toBe(1);

    await page.goto('https://tradeflowkit.operatoros.net/leads');
    const leadForm = page.getByTestId('tradeflowkit-lead-form');
    await leadForm.getByLabel('Name *').fill(leadName);
    await leadForm.getByLabel('Email').fill(leadEmail);
    await leadForm.getByLabel(/explicitly consented to SMS/i).check();
    await leadForm.getByRole('button', { name: 'Add lead' }).click();
    await expect(page.getByTestId('tradeflowkit-lead-list')).toContainText(leadName);
    const leadResult = await pg.query<{ id: string }>(
      `select id from tradeflowkit_leads where tenant_id = $1 and name = $2 and deleted_at is null`,
      [identity.tenantId, leadName],
    );
    expect(leadResult.rows).toHaveLength(1);
    await expect.poll(async () => {
      const result = await pg.query<{ count: string }>(
        `select count(*)::text as count from tradeflowkit_lead_followups where tenant_id = $1 and lead_id = $2`,
        [identity!.tenantId, leadResult.rows[0].id],
      );
      return Number(result.rows[0].count);
    }).toBe(3);
    const leadRow = page.getByTestId(`tradeflowkit-lead-${leadResult.rows[0].id}`);
    await leadRow.getByRole('button', { name: `Queue email to ${leadName}` }).click();
    await expect(page.getByTestId('tradeflowkit-lead-message-status')).toContainText(`Email is queued for ${leadName}`);
    await expect.poll(async () => {
      const result = await pg.query<{ count: string }>(
        `select count(*)::text as count from shared_outbox_messages where tenant_id = $1 and channel = 'email' and destination = $2`,
        [identity!.tenantId, leadEmail],
      );
      return Number(result.rows[0].count);
    }).toBe(1);

    await page.goto('https://tradeflowkit.operatoros.net/settings');
    await page.getByTestId('tradeflowkit-followup-lead-select').selectOption(leadResult.rows[0].id);
    const followupResult = await pg.query<{ id: string }>(
      `select id from tradeflowkit_lead_followups where tenant_id = $1 and lead_id = $2 and step_number = 1`,
      [identity.tenantId, leadResult.rows[0].id],
    );
    expect(followupResult.rows).toHaveLength(1);
    const followupRow = page.getByTestId(`tradeflowkit-followup-${followupResult.rows[0].id}`);
    await followupRow.getByRole('button', { name: 'Queue' }).click();
    await expect(page.getByTestId('tradeflowkit-lead-operations-status')).toContainText('Follow-up queued');
    await expect.poll(async () => {
      const result = await pg.query<{ count: string }>(
        `select count(*)::text as count from shared_outbox_messages
          where tenant_id = $1 and context_json->>'entityType' = 'lead_followup' and context_json->>'leadId' = $2`,
        [identity!.tenantId, leadResult.rows[0].id],
      );
      return Number(result.rows[0].count);
    }).toBe(1);

    await page.getByTestId('tradeflowkit-lead-test-email').click();
    await expect(page.getByTestId('tradeflowkit-lead-operations-status')).toContainText('Test email is queued to your signed-in email.');
    await expect.poll(async () => {
      const result = await pg.query<{ count: string }>(
        `select count(*)::text as count from shared_outbox_messages
          where tenant_id = $1 and destination = $2 and context_json->>'sourceRoute' = 'test-message'`,
        [identity!.tenantId, identity!.email],
      );
      return Number(result.rows[0].count);
    }).toBe(1);

    await page.goto('https://tradeflowkit.operatoros.net/customers');
    const customerCreate = page.getByTestId('tradeflowkit-customer-create');
    await customerCreate.getByPlaceholder('Customer name').fill(customerName);
    await customerCreate.getByPlaceholder('Email (optional)').fill(`dispatch-${suffix}@example.com`);
    await customerCreate.getByRole('button', { name: 'Add customer' }).click();
    await expect(page.getByTestId('tradeflowkit-customer-records')).toContainText(customerName);
    const customerResult = await pg.query<{ id: string }>(
      `select id from tradeflowkit_customers where tenant_id = $1 and name = $2 and deleted_at is null`,
      [identity.tenantId, customerName],
    );
    expect(customerResult.rows).toHaveLength(1);
    const customerId = customerResult.rows[0].id;

    await page.goto(`https://tradeflowkit.operatoros.net/customers/${customerId}`);
    const customerRow = page.getByTestId(`tradeflowkit-customer-${customerId}`);
    await expect(customerRow).toBeVisible();
    await customerRow.getByRole('button', { name: 'Edit' }).click();
    const customerEditor = page.getByTestId(`tradeflowkit-customer-editor-${customerId}`);
    await customerEditor.getByLabel('Customer name').fill(updatedCustomerName);
    await customerEditor.getByLabel('Customer email').fill(`service-${suffix}@example.com`);
    await customerEditor.getByLabel('Customer phone').fill('+15555550300');
    await customerEditor.getByLabel('Customer address').fill('300 Functional Way');
    await customerEditor.getByLabel('Customer notes').fill('Edited through exact-host browser flow.');
    await customerEditor.getByRole('button', { name: /^Save customer/ }).click();
    await expect(page.getByTestId(`tradeflowkit-customer-${customerId}`)).toContainText(updatedCustomerName);

    // Accounting export lives in the operations workspace, not the revenue record detail.
    await page.goto('https://tradeflowkit.operatoros.net/analytics');
    const quickBooksDownload = page.waitForEvent('download');
    await page.getByTestId('tradeflowkit-export-quickbooks-iif').click();
    const downloaded = await quickBooksDownload;
    expect(downloaded.suggestedFilename()).toBe('tradeflowkit-quickbooks-v1.iif');
    const downloadedPath = await downloaded.path();
    expect(downloadedPath).toBeTruthy();
    expect(await readFile(downloadedPath!, 'utf8')).toContain(`CUST\t${updatedCustomerName}`);

    await page.goto(`https://tradeflowkit.operatoros.net/customers/${customerId}`);
    await page.getByTestId(`tradeflowkit-customer-${customerId}`).getByRole('link', { name: 'New job', exact: true }).click();
    await expect(page).toHaveURL(`https://tradeflowkit.operatoros.net/jobs?customer=${customerId}`);
    const jobCreate = page.getByTestId('tradeflowkit-job-create');
    await expect(jobCreate.getByLabel('Job customer', { exact: true })).toHaveValue(customerId);
    await jobCreate.getByPlaceholder('Job title').fill(jobTitle);
    await jobCreate.getByRole('button', { name: 'Add job' }).click();
    await expect.poll(async () => {
      const result = await pg.query<{ count: string }>(
        `select count(*)::text as count from tradeflowkit_jobs where tenant_id = $1 and title = $2 and deleted_at is null`,
        [identity!.tenantId, jobTitle],
      );
      return Number(result.rows[0].count);
    }).toBe(1);
    const jobResult = await pg.query<{ id: string }>(
      `select id from tradeflowkit_jobs where tenant_id = $1 and title = $2 and deleted_at is null`,
      [identity.tenantId, jobTitle],
    );
    expect(jobResult.rows).toHaveLength(1);
    const jobId = jobResult.rows[0].id;

    await expect(jobCreate.getByRole('link', { name: 'Open job', exact: true })).toHaveAttribute('href', new RegExp(`/jobs/${jobId}$`));
    await jobCreate.getByRole('link', { name: 'Open job', exact: true }).click();
    await expect(page).toHaveURL(`https://tradeflowkit.operatoros.net/jobs/${jobId}`);
    const jobRecord = page.getByTestId(`tradeflowkit-job-${jobId}`);
    await expect(jobRecord).toBeVisible();
    await jobRecord.getByRole('button', { name: 'Edit' }).click();
    const jobEditor = page.getByTestId(`tradeflowkit-job-editor-${jobId}`);
    await jobEditor.getByLabel('Job title').fill(updatedJobTitle);
    await jobEditor.getByLabel('Status').selectOption('scheduled');
    await jobEditor.getByLabel('Priority').selectOption('high');
    await jobEditor.getByLabel('Description').fill('Edited project scope through the module UI.');
    await jobEditor.getByRole('button', { name: /^Save job/ }).click();
    await expect(page.getByTestId(`tradeflowkit-job-${jobId}`)).toContainText(updatedJobTitle);

    // Exact job detail is now isolated; bulk and saved views live in the global Jobs workspace.
    await page.getByRole('link', { name: 'Back to Jobs', exact: true }).click();
    await expect(page).toHaveURL('https://tradeflowkit.operatoros.net/jobs');
    await page.getByLabel(`Select ${updatedJobTitle} for batch status`).check();
    const jobBatch = page.getByTestId('tradeflowkit-job-bulk-actions');
    await jobBatch.getByLabel('Bulk job status').selectOption('scheduled');
    page.once('dialog', dialog => void dialog.accept());
    await jobBatch.getByRole('button', { name: 'Apply status' }).click();
    await expect.poll(async () => {
      const result = await pg.query<{ status: string; version: number }>(
        `select status, version from tradeflowkit_jobs where tenant_id = $1 and id = $2`,
        [identity!.tenantId, jobId],
      );
      return result.rows[0];
    }).toMatchObject({ status: 'scheduled', version: 3 });

    await page.getByLabel('Search jobs').fill(suffix);
    await page.getByLabel('Filter job status').selectOption('scheduled');
    await expect(page.getByTestId(`tradeflowkit-job-${jobId}`)).toBeVisible();
    await page.getByLabel('Saved view name').fill(savedViewName);
    await page.getByText('Share with team').click();
    await page.getByTestId('tradeflowkit-saved-views').getByRole('button', { name: 'Save view' }).click();
    await expect.poll(async () => {
      const result = await pg.query<{ id: string }>(
        `select id from tradeflowkit_saved_views
          where tenant_id = $1 and name = $2 and is_shared = true and archived_at is null`,
        [identity!.tenantId, savedViewName],
      );
      return result.rows[0]?.id ?? '';
    }).not.toBe('');
    await page.reload();
    await expect(page.getByTestId('tradeflowkit-saved-views')).toContainText(savedViewName);
    await page.getByLabel('Search jobs').fill('no-match');
    await page.getByLabel('Filter job status').selectOption('paid');
    await page.getByTestId('tradeflowkit-saved-views').getByRole('button', { name: savedViewName, exact: true }).click();
    await expect(page.getByLabel('Search jobs')).toHaveValue(suffix);
    await expect(page.getByLabel('Filter job status')).toHaveValue('scheduled');
    page.once('dialog', dialog => void dialog.accept());
    await page.getByLabel(`Delete saved view ${savedViewName}`).click();
    await expect(page.getByTestId('tradeflowkit-saved-views')).not.toContainText(savedViewName);
    await expect.poll(async () => {
      const result = await pg.query<{ archived: boolean }>(
        `select archived_at is not null as archived from tradeflowkit_saved_views where tenant_id = $1 and name = $2`,
        [identity!.tenantId, savedViewName],
      );
      return result.rows[0]?.archived ?? false;
    }).toBe(true);

    await page.goto(`https://tradeflowkit.operatoros.net/jobs/${jobId}`);
    await expect(page.getByTestId(`tradeflowkit-job-${jobId}`)).toBeVisible();
    await page.getByLabel('New task title').fill(taskTitle);
    await page.getByLabel('Task priority').selectOption('normal');
    await page.getByRole('button', { name: 'Add task' }).click();
    await expect(page.getByTestId('tradeflowkit-operations')).toContainText(taskTitle);
    const taskResult = await pg.query<{ id: string }>(
      `select id from tradeflowkit_tasks where tenant_id = $1 and job_id = $2 and title = $3 and deleted_at is null`,
      [identity.tenantId, jobId, taskTitle],
    );
    expect(taskResult.rows).toHaveLength(1);
    const taskId = taskResult.rows[0].id;

    await page.goto(`https://tradeflowkit.operatoros.net/tasks/${taskId}`);
    // The direct task route selects the exact task in the team queue; complete record editing lives on its parent job.
    const teamTaskRecord = page.getByTestId(`tradeflowkit-team-task-${taskId}`);
    await expect(teamTaskRecord).toBeVisible();
    await expect(teamTaskRecord).toHaveAttribute('aria-current', 'true');
    await expect(teamTaskRecord).toContainText(taskTitle);
    await page.goto(`https://tradeflowkit.operatoros.net/jobs/${jobId}`);
    const taskRecord = page.getByTestId(`tradeflowkit-task-${taskId}`);
    await expect(taskRecord).toBeVisible();
    await taskRecord.getByRole('button', { name: 'Edit' }).click();
    const taskEditor = page.getByTestId(`tradeflowkit-task-editor-${taskId}`);
    await taskEditor.getByLabel('Task title').fill(updatedTaskTitle);
    await taskEditor.getByLabel('Status').selectOption('in_progress');
    await taskEditor.getByLabel('Priority').selectOption('urgent');
    await taskEditor.getByLabel('Due date').fill('2030-01-15');
    await taskEditor.getByLabel('Description').fill('Edited task scope through the module UI.');
    await taskEditor.getByRole('button', { name: /^Save task/ }).click();
    await page.reload();
    await expect(page.getByTestId(`tradeflowkit-task-${taskId}`)).toContainText(updatedTaskTitle);

    const persisted = await pg.query<{
      customer_name: string; organization_name: string; job_title: string; job_status: string;
      task_title: string; task_status: string;
    }>(
      `select c.name as customer_name, o.name as organization_name,
              j.title as job_title, j.status as job_status,
              t.title as task_title, t.status as task_status
         from tradeflowkit_customers c
         join directory_organizations o on o.id = c.organization_id and o.tenant_id = c.tenant_id
         join tradeflowkit_jobs j on j.customer_id = c.id and j.tenant_id = c.tenant_id
         join tradeflowkit_tasks t on t.job_id = j.id and t.tenant_id = j.tenant_id
        where c.tenant_id = $1 and c.id = $2 and j.id = $3 and t.id = $4`,
      [identity.tenantId, customerId, jobId, taskId],
    );
    expect(persisted.rows[0]).toMatchObject({
      customer_name: updatedCustomerName,
      organization_name: updatedCustomerName,
      job_title: updatedJobTitle,
      job_status: 'scheduled',
      task_title: updatedTaskTitle,
      task_status: 'in_progress',
    });

    await page.goto('https://tradeflowkit.operatoros.net/');
    const globalSearch = page.getByTestId('tradeflowkit-global-search');
    await globalSearch.getByTestId('tradeflowkit-global-search-input').fill(suffix);
    await globalSearch.getByTestId('tradeflowkit-global-search-submit').click();
    const searchResults = globalSearch.getByTestId('tradeflowkit-global-search-results');
    await expect(searchResults).toContainText(updatedCustomerName);
    await expect(searchResults).toContainText(updatedJobTitle);
    await expect(searchResults).toContainText(updatedTaskTitle);
    await Promise.all([
      page.waitForURL(`https://tradeflowkit.operatoros.net/tasks/${taskId}`, { timeout: 30_000 }),
      globalSearch.getByTestId(`tradeflowkit-search-result-tasks-${taskId}`).click(),
    ]);
    await expect(teamTaskRecord).toContainText(updatedTaskTitle);
    await expect(teamTaskRecord).toHaveAttribute('aria-current', 'true');

    await Promise.all([
      page.waitForURL(/^https:\/\/app\.operatoros\.net\/(?:[?#].*)?$/, { timeout: 30_000 }),
      page.getByRole('link', { name: 'My Apps' }).first().click(),
    ]);
    await expect(page.getByTestId('page-my-apps')).toBeVisible();
    await page.goto(`https://tradeflowkit.operatoros.net/tasks/${taskId}`);
    await expect(teamTaskRecord).toContainText(updatedTaskTitle);
    await expect(teamTaskRecord).toHaveAttribute('aria-current', 'true');

    await page.goto(`https://tradeflowkit.operatoros.net/jobs/${jobId}`);
    page.once('dialog', dialog => void dialog.accept());
    await page.getByTestId(`tradeflowkit-task-${taskId}`).getByRole('button', { name: 'Archive' }).click();
    await expect(page.getByTestId(`tradeflowkit-task-${taskId}`)).toHaveCount(0);
    page.once('dialog', dialog => void dialog.accept());
    await page.getByTestId(`tradeflowkit-job-${jobId}`).getByRole('button', { name: 'Archive' }).click();
    await expect(page.getByTestId(`tradeflowkit-job-${jobId}`)).toHaveCount(0);
    await page.goto(`https://tradeflowkit.operatoros.net/customers/${customerId}`);
    page.once('dialog', dialog => void dialog.accept());
    await page.getByTestId(`tradeflowkit-customer-${customerId}`).getByRole('button', { name: 'Archive' }).click();
    await expect(page.getByTestId(`tradeflowkit-customer-${customerId}`)).toHaveCount(0);

    const archived = await pg.query<{ customer_deleted: boolean; organization_archived: boolean; job_deleted: boolean; task_deleted: boolean }>(
      `select c.deleted_at is not null as customer_deleted,
              o.archived_at is not null as organization_archived,
              j.deleted_at is not null as job_deleted,
              t.deleted_at is not null as task_deleted
         from tradeflowkit_customers c
         join directory_organizations o on o.id = c.organization_id and o.tenant_id = c.tenant_id
         join tradeflowkit_jobs j on j.customer_id = c.id and j.tenant_id = c.tenant_id
         join tradeflowkit_tasks t on t.job_id = j.id and t.tenant_id = j.tenant_id
        where c.tenant_id = $1 and c.id = $2 and j.id = $3 and t.id = $4`,
      [identity.tenantId, customerId, jobId, taskId],
    );
    expect(archived.rows[0]).toEqual({
      customer_deleted: true,
      organization_archived: false,
      job_deleted: true,
      task_deleted: true,
    });

    await page.goto('https://tradeflowkit.operatoros.net/trash');
    const archivedCustomer = page.getByTestId(`tradeflowkit-trash-customers-${customerId}`);
    const archivedJob = page.getByTestId(`tradeflowkit-trash-jobs-${jobId}`);
    await expect(archivedCustomer).toContainText(updatedCustomerName);
    await expect(archivedJob).toContainText(updatedJobTitle);
    await archivedCustomer.getByRole('button', { name: 'Restore' }).click();
    await expect(archivedCustomer).toHaveCount(0);
    await page.getByLabel(`Select archived job ${jobId}`).check();
    page.once('dialog', dialog => void dialog.accept());
    await page.getByTestId('tradeflowkit-jobs-bulk-restore').getByRole('button', { name: 'Restore selected' }).click();
    await expect(page.getByTestId(`tradeflowkit-trash-jobs-${jobId}`)).toHaveCount(0);
    await page.goto(`https://tradeflowkit.operatoros.net/jobs/${jobId}`);
    await expect(page.getByTestId(`tradeflowkit-job-${jobId}`)).toContainText(updatedJobTitle);
    await expect(page.getByTestId(`tradeflowkit-task-${taskId}`)).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const primaryControl = page.locator('a[href], button:not([disabled]), input:not([disabled])').filter({ visible: true }).first();
    await expect(primaryControl).toBeVisible();
    await primaryControl.focus();
    await expect(primaryControl).toBeFocused();
    const screenshotPath = test.info().outputPath('phase20-tradeflowkit-completed-1440px.png');
    await page.screenshot({ path: screenshotPath, fullPage: true });
    await test.info().attach('phase20-tradeflowkit-completed-1440px', {
      path: screenshotPath,
      contentType: 'image/png',
    });
  } finally {
    await cleanupIdentity(pg, identity);
    await pg.end();
  }
});
