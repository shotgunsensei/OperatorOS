import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { and, eq, or, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { accountTrials, modules, planModules, subscriptionPlans, subscriptions, tenantModules, tenantUsers, tenants, users } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

process.env.OPERATOROS_SELF_SERVICE_TRIALS_ENABLED = '1';
process.env.OPERATOROS_TRIAL_IDENTITY_HMAC_SECRET = 'core-suite-trial-test-hmac-secret-32-plus';
process.env.APP_ENV = 'test';
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET ||= 'platform-trial-test-session-secret-32-plus';

let app: any;
const identities: string[] = [];
const subjects: string[] = [];
const moduleRows: Array<Awaited<ReturnType<typeof createTestModule>>> = [];
let mappingId: string | null = null;
const slugs = ['tradeflowkit','techdeck','pulsedesk','snapproofos','church-ops','consignment','permit-warranty','food-truck-ops','hoa-property-management','pet-service-manager','officeexit'];
before(async () => {
  await ensureSchemaReady();
  for (const slug of slugs) moduleRows.push(await createTestModule(slug));
  const Fastify = (await import('fastify')).default;
  const cookie = (await import('@fastify/cookie')).default;
  const { registerAuthRoutes } = await import('../src/routes/auth-routes.js');
  const { registerTenantRoutes } = await import('../src/routes/tenant-routes.js');
  const { registerCoreSuiteTrialRoutes } = await import('../src/routes/core-suite-trial-routes.js');
  app = Fastify();
  await app.register(cookie);
  await registerAuthRoutes(app);
  await registerTenantRoutes(app);
  await registerCoreSuiteTrialRoutes(app);
  await app.ready();
});
after(async () => {
  if (app) await app.close();
  if (mappingId) await db.delete(planModules).where(eq(planModules.id, mappingId));
  for (const userId of subjects) {
    await db.delete(subscriptions).where(eq(subscriptions.userId, userId));
    await db.delete(accountTrials).where(eq(accountTrials.subjectUserId, userId));
    await cleanupUser(userId);
  }
  for (const fingerprint of identities) await db.delete(accountTrials).where(eq(accountTrials.identityFingerprint, fingerprint));
  for (const module of moduleRows.reverse()) await cleanupModule(module.id);
});

async function signup(email: string) {
  const response = await app.inject({ method:'POST', url:'/v1/auth/register',
    payload:{ email, password:'trial-fixture-password', name:'Trial Fixture' } });
  assert.equal(response.statusCode, 202, response.body);
  assert.deepEqual(response.json(), { ok:true });
  const [user] = await db.select().from(users).where(eq(users.email,email)).limit(1);
  assert.ok(user?.currentTenantId);
  if (!subjects.includes(user.id)) subjects.push(user.id);
  return { ...user, currentTenantId:user.currentTenantId! };
}
async function session(userId:string) {
  const [u] = await db.select().from(users).where(eq(users.id,userId)).limit(1);
  const { signToken } = await import('../src/lib/auth.js');
  return `operatoros_session=${signToken({ userId:u.id, email:u.email, role:u.role, tokenVersion:u.tokenVersion, sessionType:'platform' })}`;
}
async function ownerMembership(userId:string, tenantId:string) {
  const res = await app.inject({ method:'GET', url:'/v1/me/tenants', headers:{cookie:await session(userId)} });
  assert.equal(res.statusCode, 200, res.body);
  assert.match(String(res.headers['cache-control']), /no-store/);
  return res.json().tenants.find((t:any)=>t.id===tenantId);
}
async function ownerSummary(userId:string, tenantId:string) {
  return (await ownerMembership(userId,tenantId))?.trial;
}

test('new public signup auto-reserves, verification activates full 720-hour managed platform trial once, expiry and commercial suppression preserve paid and historical authority', async () => {
  const { PLATFORM_TRIAL_OFFER_CODE, PLATFORM_TRIAL_DURATION_HOURS, CORE_SUITE_TRIAL_OFFER_CODE,
    coreSuiteTrialIdentityFingerprint, getCoreSuiteTrialStatus, getTrialConversionSummary,
    resolveCoreSuiteTrialAccess, startCoreSuiteTrial, retainChangedTrialIdentity } = await import('../src/lib/core-suite-trial.js');
  const { confirmEmailVerificationToken, issueEmailVerificationToken } = await import('../src/lib/email-verification.js');
  const { resolveTenantModuleAccess } = await import('../src/lib/tenant-entitlements.js');
  const { checkResourceLimit, getUserPlanConfig, withNativeTrialPlanAccess } = await import('../src/lib/plans.js');
  const secret=process.env.OPERATOROS_TRIAL_IDENTITY_HMAC_SECRET!;
  const email=`trial-${randomUUID()}@test.local`;
  const user=await signup(email);
  const tenantId=user.currentTenantId;
  identities.push(coreSuiteTrialIdentityFingerprint(email,secret));
  const [reserved]=await db.select().from(accountTrials).where(eq(accountTrials.subjectUserId,user.id));
  assert.equal(reserved.offerCode,PLATFORM_TRIAL_OFFER_CODE);
  assert.equal(reserved.metadata?.enrollment,'pending_verification');
  assert.notEqual(reserved.identityFingerprint,identities[0]);
  assert.equal((await getCoreSuiteTrialStatus(user.id)).state,'verification_required');
  assert.equal(await getTrialConversionSummary(user.id,tenantId),null);
  const pendingMembership=await ownerMembership(user.id,tenantId);
  assert.equal(pendingMembership?.trial,null);
  assert.equal(pendingMembership?.trialVerificationRequired,true);
  assert.deepEqual(await resolveCoreSuiteTrialAccess(user.id,tenantId,'techdeck'),{granted:false,expiresAt:null});
  await assert.rejects(()=>startCoreSuiteTrial(user.id), (e:any)=>e.code==='EMAIL_VERIFICATION_REQUIRED');

  // Registration retry does not reset the reservation.
  const retry=await signup(email); assert.equal(retry.id,user.id);
  assert.equal((await db.select().from(accountTrials).where(eq(accountTrials.subjectUserId,user.id))).length,1);
  const verified=await issueEmailVerificationToken(user.id,'127.0.0.1');
  const confirmation=await app.inject({method:'POST',url:'/v1/auth/email-verification/confirm',payload:{token:verified.token}});
  assert.equal(confirmation.statusCode,200,confirmation.body);
  assert.deepEqual(confirmation.json().platformTrial,{durationDays:30});
  assert.equal(await confirmEmailVerificationToken(verified.token),null);
  const started=await getCoreSuiteTrialStatus(user.id);
  assert.equal(started.state,'active'); assert.equal(started.showConversion,true);
  assert.equal(started.personalTenantId,tenantId);
  assert.equal(started.durationDays,30);
  assert.equal((Date.parse(started.endsAt!)-Date.parse(started.startedAt!))/3_600_000,PLATFORM_TRIAL_DURATION_HOURS);
  const startedAgain=await startCoreSuiteTrial(user.id);
  assert.equal(startedAgain.created,false); assert.equal(startedAgain.trial.endsAt,started.endsAt);
  const proofAgain=await issueEmailVerificationToken(user.id,'127.0.0.1');
  const confirmedAgain=await confirmEmailVerificationToken(proofAgain.token);
  assert.equal(confirmedAgain?.trialActivated,false);
  assert.equal((await getCoreSuiteTrialStatus(user.id)).endsAt,started.endsAt);
  assert.deepEqual(await ownerSummary(user.id,tenantId),{status:'active',startedAt:started.startedAt,endsAt:started.endsAt,durationDays:30});
  assert.equal((await ownerMembership(user.id,tenantId))?.trialVerificationRequired,undefined);

  for(const slug of slugs.filter(s=>s!=='officeexit')){
    const access=await resolveTenantModuleAccess(user.id,tenantId,slug);
    assert.equal(access.hasAccess,true,slug);
    assert.equal(access.source,'trial',slug);
    assert.equal(access.accessLevel,'manager',slug);
    assert.equal(access.expiresAt?.toISOString(),started.endsAt,slug);
  }
  assert.equal((await resolveTenantModuleAccess(user.id,tenantId,'officeexit')).hasAccess,false);
  const freeConfig=(await getUserPlanConfig(user.id,tenantId)).config;
  const trialConfig=await withNativeTrialPlanAccess(freeConfig,user.id,tenantId);
  assert.equal(trialConfig.slug,freeConfig.slug,'no fictitious paid assignment');
  assert.equal(trialConfig.limits.maxAiActionsPerMonth,freeConfig.limits.maxAiActionsPerMonth);
  assert.equal(trialConfig.limits.maxTeamMembers,freeConfig.limits.maxTeamMembers);
  assert.equal((await checkResourceLimit(user.id,tenantId,'maxWorkspaces')).limit,9999);

  const [other]=await db.insert(tenants).values({name:'Isolation',slug:`trial-isolation-${user.id}`,type:'company',ownerUserId:user.id}).returning();
  await db.insert(tenantUsers).values({tenantId:other.id,userId:user.id,role:'owner'});
  assert.equal(await getTrialConversionSummary(user.id,other.id),null);
  assert.equal((await resolveTenantModuleAccess(user.id,other.id,'techdeck')).hasAccess,false);
  assert.equal((await getCoreSuiteTrialStatus(user.id,other.id)).showConversion,false);
  const existing=await createTestUser(); subjects.push(existing.id);
  await db.update(users).set({emailVerifiedAt:new Date()}).where(eq(users.id,existing.id));
  assert.equal(await getTrialConversionSummary(existing.id,existing.currentTenantId),null);
  await assert.rejects(()=>startCoreSuiteTrial(existing.id), (e:any)=>e.code==='TRIAL_UNAVAILABLE');
  await db.insert(tenantUsers).values({tenantId,userId:existing.id,role:'member'});
  assert.equal(await getTrialConversionSummary(existing.id,tenantId),null);
  assert.equal((await resolveTenantModuleAccess(existing.id,tenantId,'techdeck')).hasAccess,false);

  // Global disable and explicit member denial still override the trial.
  const techDeck=moduleRows.find(m=>m.slug==='techdeck')!;
  await db.update(modules).set({status:'disabled'}).where(eq(modules.id,techDeck.id));
  assert.equal((await resolveTenantModuleAccess(user.id,tenantId,'techdeck')).hasAccess,false);
  await db.update(modules).set({status:'live'}).where(eq(modules.id,techDeck.id));

  await db.update(accountTrials).set({startedAt:sql`NOW() - INTERVAL '31 days'`,endsAt:sql`NOW() - INTERVAL '1 day'`}).where(eq(accountTrials.id,reserved.id));
  assert.equal((await getCoreSuiteTrialStatus(user.id)).state,'expired');
  assert.equal((await ownerSummary(user.id,tenantId)).status,'expired');
  assert.equal((await resolveTenantModuleAccess(user.id,tenantId,'techdeck')).hasAccess,false);
  assert.equal((await checkResourceLimit(user.id,tenantId,'maxWorkspaces')).limit,freeConfig.limits.maxWorkspaces);
  await assert.rejects(()=>startCoreSuiteTrial(user.id),(e:any)=>e.code==='TRIAL_ALREADY_USED');

  // A paid exact tenant hides promotion without modifying either plan or record.
  const [paid]=await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.slug,'pro')).limit(1);
  assert.ok(paid);
  const [mapping]=await db.insert(planModules).values({planId:paid.id,moduleId:techDeck.id}).returning(); mappingId=mapping.id;
  await db.insert(subscriptions).values({userId:user.id,tenantId,planId:paid.id,scopeType:'tenant',status:'active',
    currentPeriodEnd:new Date(Date.now()+30*24*60*60*1000)});
  await db.execute(sql`UPDATE subscriptions SET legacy_access_grandfathered_at=clock_timestamp() WHERE user_id=${user.id} AND tenant_id=${tenantId}`);
  assert.equal(await ownerSummary(user.id,tenantId),null);
  assert.equal((await ownerMembership(user.id,tenantId))?.trialVerificationRequired,undefined);
  assert.equal((await getCoreSuiteTrialStatus(user.id)).showConversion,false);
  assert.equal((await resolveTenantModuleAccess(user.id,tenantId,'techdeck')).source,'plan');
  // A durable manual V2 historical conversion cannot revive trial nudges,
  // even when no current paid entitlement is granted.
  await db.update(subscriptions).set({ scopeType:'operatoros-v2', status:'canceled' })
    .where(and(eq(subscriptions.userId,user.id),eq(subscriptions.tenantId,tenantId)));
  assert.equal(await ownerSummary(user.id,tenantId),null);
  assert.equal((await getCoreSuiteTrialStatus(user.id)).showConversion,false);

  // A verified changed email does not create a second identity eligibility.
  const changedEmail=`changed-${email}`;
  identities.push(coreSuiteTrialIdentityFingerprint(changedEmail,secret));
  await db.transaction(async tx=>retainChangedTrialIdentity(tx,user.id,changedEmail));
  await db.update(users).set({email:changedEmail,emailVerifiedAt:new Date()}).where(eq(users.id,user.id));
  const reused=await signup(email);
  const reusedProof=await issueEmailVerificationToken(reused.id,'127.0.0.1');
  assert.equal((await confirmEmailVerificationToken(reusedProof.token))?.trialActivated,false);
  assert.equal((await getCoreSuiteTrialStatus(reused.id)).state,'already_used');
  assert.equal(await getTrialConversionSummary(reused.id,reused.currentTenantId),null);
  const ledger=await db.select().from(accountTrials).where(eq(accountTrials.id,reserved.id));
  assert.equal(ledger.length,1);
  assert.equal(ledger[0].offerCode,PLATFORM_TRIAL_OFFER_CODE);

  // Existing historical policy remains limited, never upgraded or started anew.
  const historical=await createTestUser(); subjects.push(historical.id);
  await db.update(users).set({emailVerifiedAt:new Date()}).where(eq(users.id,historical.id));
  const historicalFingerprint=coreSuiteTrialIdentityFingerprint(historical.email,secret);
  identities.push(historicalFingerprint);
  await db.insert(accountTrials).values({subjectUserId:historical.id,trialTenantId:historical.currentTenantId,
    identityFingerprint:historicalFingerprint,offerCode:CORE_SUITE_TRIAL_OFFER_CODE,policyVersion:1,status:'active',
    startedAt:sql`NOW()`,endsAt:sql`NOW()+INTERVAL '7 days'`});
  assert.equal((await getCoreSuiteTrialStatus(historical.id)).durationDays,7);
  assert.equal((await resolveTenantModuleAccess(historical.id,historical.currentTenantId,'techdeck')).source,'trial');
  assert.equal((await resolveTenantModuleAccess(historical.id,historical.currentTenantId,'snapproofos')).hasAccess,false);
});
