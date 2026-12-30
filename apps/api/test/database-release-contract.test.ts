import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
process.env.SESSION_SECRET ||= 'database-release-contract-test-secret-32-plus';

test('database release plan is explicit, ordered, additive, and reusable by startup', async () => {
  const release = await import('../src/lib/database-release.js');
  assert.equal(release.DATABASE_RELEASE_CONTRACT.contractVersion, 1);
  assert.equal(release.DATABASE_RELEASE_CONTRACT.releaseVersion, 142);
  assert.equal(release.DATABASE_RELEASE_CONTRACT.releaseVersion, release.DATABASE_RELEASE_STEPS.length);
  assert.equal(release.DATABASE_RELEASE_CONTRACT.destructive, false);
  assert.equal(release.DATABASE_RELEASE_STEPS.length, 142);
  assert.equal(new Set(release.DATABASE_RELEASE_STEPS.map((step: { id: string }) => step.id)).size, 142);
  assert.equal(release.DATABASE_RELEASE_STEPS[0].id, 'base_tables');
  assert.equal(release.DATABASE_RELEASE_STEPS[58].id, 'core_suite_trial_tables');
  assert.equal(release.DATABASE_RELEASE_STEPS[59].id, 'forward_commerce_contract');
  assert.equal(release.DATABASE_RELEASE_STEPS[66].id, 'outcall_resource_tables');
  assert.equal(release.DATABASE_RELEASE_STEPS[67].id, 'tool_purchase_ledger');
  assert.equal(release.DATABASE_RELEASE_STEPS[68].id, 'native_v2_catalog');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[69], { id: 'food_register_tables', kind: 'ddl' });
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[70], { id: 'food_register_stations', kind: 'ddl' });
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[71], { id: 'food_register_menus', kind: 'ddl' });
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[72], { id: 'food_register_order_scope', kind: 'ddl' });
  assert.deepEqual(release.DATABASE_RELEASE_STEPS.slice(93), [
    { id: 'hoa_private_board_minutes', kind: 'ddl' },
    { id: 'food_register_stop_ledger', kind: 'ddl' },
    { id: 'hoa_private_vendor_closeout', kind: 'ddl' },
    { id: 'food_register_order_discounts', kind: 'ddl' },
    { id: 'hoa_private_architectural_review', kind: 'ddl' },
    { id: 'hoa_private_issue_cure', kind: 'ddl' },
    { id: 'hoa_private_board_followthrough', kind: 'ddl' },
    { id: 'food_register_cost_evidence', kind: 'ddl' },
    { id: 'hoa_private_policy_records', kind: 'ddl' },
    { id: 'food_private_catering', kind: 'ddl' },
    { id: 'food_private_pickup_capacity', kind: 'ddl' },
    { id: 'food_catering_readiness', kind: 'ddl' },
    { id: 'food_recipe_batch_yield', kind: 'ddl' },
    { id: 'food_pickup_reviewed_menu', kind: 'ddl' },
    { id: 'hoa_private_advisory_polls', kind: 'ddl' },
    { id: 'hoa_private_governance_budget', kind: 'ddl' },
    { id: 'food_pickup_capacity_allocations', kind: 'ddl' },
    { id: 'hoa_private_vendor_historical_references', kind: 'ddl' },
    { id: 'hoa_private_arc_condition_evidence', kind: 'ddl' },
    { id: 'food_kitchen_lane_expedite', kind: 'ddl' },
    { id: 'hoa_private_maintenance_handoffs', kind: 'ddl' },
    { id: 'food_stock_reorder_worksheets', kind: 'ddl' },
    { id: 'food_shift_discrepancy_reviews', kind: 'ddl' },
    { id: 'hoa_private_vendor_offer_events', kind: 'ddl' },
    { id: 'food_register_physical_count_observations', kind: 'ddl' },
    { id: 'hoa_private_preventive_exceptions', kind: 'ddl' },
    { id: 'food_safe_drop_receipts', kind: 'ddl' },
    { id: 'hoa_managed_unit_time_zones', kind: 'ddl' },
    { id: 'hoa_private_vendor_visit_holds', kind: 'ddl' },
    { id: 'hoa_private_vendor_visit_proposals', kind: 'ddl' },
    { id: 'hoa_private_receivable_source_attestations', kind: 'ddl' },
    { id: 'food_private_catering_prep_handoffs', kind: 'ddl' },
    { id: 'food_private_catering_line_cost_estimates', kind: 'ddl' },
    { id: 'food_private_closed_drawer_void_reviews', kind: 'ddl' },
    { id: 'food_private_catering_deposit_plan', kind: 'ddl' },
    { id: 'food_private_stop_stock_planning', kind: 'ddl' },
    { id: 'food_private_cash_refund_category_evidence', kind: 'ddl' },
    { id: 'hoa_private_verified_period_evidence_packets', kind: 'ddl' },
    { id: 'hoa_private_preventive_work_order_receipts', kind: 'ddl' },
    { id: 'hoa_private_operations_blockers', kind: 'ddl' },
    { id: 'hoa_private_vendor_visit_acknowledgments', kind: 'ddl' },
    { id: 'church_private_care_pilot', kind: 'ddl' },
    { id: 'church_giving_aggregate_ledger_pilot', kind: 'ddl' },
    { id: 'food_catering_witnessed_acceptance', kind: 'ddl' },
    { id: 'food_native_pos_stock_limits', kind: 'ddl' },
    { id: 'hoa_private_finance_ledger', kind: 'ddl' },
    { id: 'hoa_private_finance_setup', kind: 'ddl' },
    { id: 'hoa_private_evidence_custody', kind: 'ddl' },
    { id: 'hoa_private_governance_review', kind: 'ddl' },
  ]);
  for (const [version, digest] of [
    [93, '918671068b54c52aaf2d340e290b00e832cf949355537ef6cbe284a343245007'],
    [94, 'ecfb307eb474801699fdcd3b9d53b1f46a3311926cccc76b54d70b614c14817d'],
    [95, 'ca9994e49e7d79d6fdfed52794c190ef589d74e3b450df8b77b2c8399e0a40ee'],
    [96, 'afdeea5d348bf4cec2ccea929025664782772e8543d89d14c5289c558878795e'],
    [97, '0a9534d6dbefdaa5a0a130d37857dbd8b691fe6b9d103f7430303a67db933ec7'],
    [98, '31f4fdd175593cb541f1d61fd01cbf524fcc3fa70a4e544753caf69b3483ae31'],
    [99, '38522f4d2b87011b37e9967f32102c0ee11980f4a562c8cae9a333bda9de47e5'],
    [100, '278a7e195399d5b974cc7fb2d82ab6161500de9610560f7463651a928726618e'],
    [101, 'bf917f728083335602a0f8096ec9eac883160ef084b8bbdaac96eb19b7f3a3a5'],
    [102, '6b5e6818902bbad773ebb6432bd07cab1b4eeba7ba04a16110fdc4ce4dcf8fec'],
    [103, 'b56d1eab526fbfdb971d33dc20d233f67ad3bbd4ca14603e118c85632a4f1421'],
    [104, '6dbc63e81076ad02b37992953c79b7c14a17852a3e5357af6535e76f6844ce14'],
    [105, '7a73afd8c4615f2439de14829751313497721fc8a83ff78ceaf3271ed47a7a5c'],
    [106, 'c826d32fdf81d1fcb0abc5f005cabf079f2c272747e2a09d9963386e12a9b456'],
    [107, '7966a2804f71fc7dc770e04c331e7ed929d5cf780e017262a07555d3e6e0e635'],
    [108, '480f0626b98915aac973f838a0f3bf7a9458023506f3145be221c71342340004'],
    [109, 'b97d89fbac637f3166f63f6e8588371f48bae301088b98dc99a25e1522813d32'],
    [110, '3f95fb7a485d2c56cbb72396967f9b5eee6414336fbaf6cc10852d666cd567c5'],
    [111, '81dfdb70b49af56b715ede3cf4819239d9c1e507cb76c00662c23c688c0e53e4'],
    [112, 'a27c8c2d421db530b70ae69a82779893927a1e2b90acb2c958cd799868589bab'],
    [113, '55e98edfad865439c696d5c101cb572c2d2138b5a6a3fe3ae99433857a0710a7'],
    [114, 'f6ac0343e1052b005327ae2e18a0251da238f5271bf62990f7a3c53fecec26be'],
    [115, 'c61917767a2acaeb49ae2ecf51f71f2630e3f818a9e40971ea64d2307cdc004f'],
    [116, '93d3948d93a8bd7c112a4dd17fc721189bf514575044c70a4429f22fbe88c2b4'],
    [117, '2b9e1a8b00ffc2a2a8a3946375295c202682f021bfb18d8bca238fe85c101cba'],
    [118, '4599e5418e4bddef9e7053f7f2d57811fecd92330556bbabbc48ba7bba6873cf'],
    [119, 'b01c861ad4d8f3415251a27166b63d1f87a0d16d3b15d9aa089fc0346f53cd84'],
    [120, '2c9aeb7ae787b93c6a73a676ebd62c0e69e2bbdb7961712e0951603323d02ae0'],
    [121, '5aa8e8ffc072f72a3292059ee3ddd4c1cb4ba69812c29f24445d4d94d8145409'],
    [122, '3b709a4476f7cadd1ee72b072670291935ff9aaa3769770db189d875573fe60d'],
    [123, '0ba381476f810c1bf39c25f09c64be538b817f0f19d6c6f67b758a29c839bce2'],
    [124, '9b3f808914571d9d7551140a8465acffbeec01c258df913d8426f5bbfd10c98b'],
    [125, '3d977241bd61f4f52effcfbc87a57f7218d0a2e2f868e2ef5e72398326cfad18'],
    [126, '4885091991ae3738087e54b0087f0edec8945a4aeaa0ab8daaeb44021c12dae0'],
    [127, 'e1021c2c90ae2b75bd1a5bbdc9dec96087e14ae277c1c2b79366afc43aff68c3'],
    [128, '1120c093b9b3bd59aca489fec5caf07ba87bb9a90eb596be295818a82537c3a3'],
    [129, '7a5d333c03b3bdb2822887ec69bb929c958a26959a90bc7119d946e4995a673b'],
    [130, 'fb6e8d55cab74ad5c0b5def632af61329ead034b4b573b89e0d3ca376ea7378f'],
    [131, '73f69a0034e4e26a26d3f94bd7ebeb818252ce7089436cd2335e97eb1862b12e'],
    [132, '1042b3b000188752a6b2475e6c24f7413feb411059523aa3c163befb1f303c49'],
    [133, 'f94e08c2081c4eb2acc64524a2f804e0a020b7943acf1f46760d598607c6c333'],
    [134, '6f2a8f7d4be3b45a710ba1dc809dfe91834d8db79f639d323e4e85df636124fb'],
    [135, '70ef2530d3790087fef521be8a3f9d95b4285af85996b50dc4a953e989a95fab'],
    [136, 'c8f3443d9f0193dc59c6b3bc5fd221114266fc59634698e745d596ea81d72fd6'],
    [137, 'e349770417653f62e9031840f18aa4fdb1b7458b633d1b8078286ad2264e5dd3'],
    [138, '819c0bcafc4e50dfb4c2776e7e82b3e12a0cb320bc036a5f771860d25664f387'],
  ] as const) {
    assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0, version))).digest('hex'),
      digest, `v142 must preserve every ordered step of v${version}`);
  }
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[92], { id: 'food_register_sale_ingredient_usage', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,92))).digest('hex'),
    '9c6af65208f6d416777fbf75a4cfb2a503a69d41fb87f312e62e774292b4ea77', 'v93 preserves every v92 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[91], { id: 'hoa_private_assessment_review', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,91))).digest('hex'),
    'b8b69d5215be489a4b7c06d493de7f213ae8c22f9807dafd27961c31222401b8', 'v92 preserves every v91 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[90], { id: 'food_register_pickup_display', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,90))).digest('hex'),
    '0942a48bb97410c9ca417dc6e6d47df76839dbe0db507cdb340e62ecab45f794', 'v91 preserves every v90 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[89], { id: 'hoa_private_primary_ownership', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,89))).digest('hex'),
    '416ec65709307c80c275137ba61d1beccfbe0a0e0ddd3a72c25ad8daeaf7edd1', 'v90 preserves every v89 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[88], { id: 'food_register_manual_stock_and_recipes', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,88))).digest('hex'),
    'fe9ac4a4e51b9a9c0b557ee104ac034fce660589076ba148782bd5dd7139a328', 'v89 preserves every v88 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[87], { id: 'hoa_private_preventive_maintenance', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,87))).digest('hex'),
    'cc4f37b09016b6a48a2cf76689d4bdbb2e18b92c3d9aad88a359e5c000c405da', 'v88 preserves every v87 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[86], { id: 'hoa_private_vendor_work', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,86))).digest('hex'),
    'f068ce1304b036a63ed5b74c2550487fa7353dd33825cf93f1acd6c593d6c058', 'v87 preserves every v86 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[85], { id: 'food_register_cash_refunds', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,85))).digest('hex'),
    '26d4fa922a5f65fef65abf17190c1e62c4799f4fb06ac84775b428d5c471324e', 'v86 preserves every v85 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[84], { id: 'food_register_offline_kitchen_recovery', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,84))).digest('hex'),
    'e4bc330b96442c5bae6b70289cd69a55420b050ead3c24edba5172c45d377464', 'v85 preserves every v84 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[83], { id: 'hoa_private_case_followups', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,83))).digest('hex'),
    'f5d57a8b58837af491b5de7d6d5e76a7c926b787c75cbe5351604cca07db4025', 'v84 preserves every v83 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[82], { id: 'hoa_private_case_portal', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,82))).digest('hex'),
    '850f366cfd7729aa41f344e5de7ca5ae9077b896d157cf0a38327ac4faa47207', 'v83 preserves every v82 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[81], { id: 'food_register_offline_cash_batches', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,81))).digest('hex'),
    'a080c53330529b0419e47fa6554b220a502cb6ba0515cef13baef15180b2d581', 'v82 preserves every v81 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[80], { id: 'food_register_offline_grants', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,80))).digest('hex'),
    '3bf8d0072394ceb68ccb36b5e96002e1f4b6843f354c981a475858b65074cb5c', 'v81 preserves every v80 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[79], { id: 'food_register_availability', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,79))).digest('hex'),
    '541ab5d1236c43b27d0aa8c0a9bafab358de629e0fc53e301610b213dc97af11', 'v80 preserves every v79 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[78], { id: 'food_register_kitchen_actions', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,78))).digest('hex'),
    '4c97f6ad2a7b471fea052ea9bd0f069c34ee0ec0c90e7cb6509a3c0978ff665e', 'v79 preserves every v78 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[77], { id: 'food_register_kitchen_staff', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,77))).digest('hex'),
    'b82ab4860713530dadd780f42f1741eb105c36dc4f58d9707a1b23576a3d8f8e', 'v78 preserves every v77 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[76], { id: 'food_register_kitchen_tickets', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,76))).digest('hex'),
    'a52dbe080caf107f5c7dc35aa4fff31f5db8e3e7e5ced3ef88ee56e520dca93a', 'v77 preserves every v76 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[75], { id: 'food_register_movements', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,75))).digest('hex'),
    '030e77ad21a63e7707219cf48f2b0781d4c2be51ca5e450566b29aba0f1331d3', 'v76 preserves every v75 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[74], { id: 'food_register_voids', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,74))).digest('hex'),
    '95818ce111a1e928e2e14d6a219e8c7c3f06aa524af8f05476271107c164759e', 'v75 preserves every v74 step');
  assert.deepEqual(release.DATABASE_RELEASE_STEPS[73], { id: 'food_register_closes', kind: 'ddl' });
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,73))).digest('hex'),
    '6cef4ac2a24cd5b93d6a1a0e4bd1b8c2de04dc464aad511e789f78c8c4059874', 'v74 preserves every v73 step');
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,72))).digest('hex'),
    'dd77bbf8b7639de564ded333806dcab0d4c8cb28e8f329ae720c3242cf35abde', 'v73 preserves every v72 step');
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,71))).digest('hex'),
    '4716557070e00762563eb62311bdf3cb2eec437d53ba22f838602b6fa46f60dc', 'v72 preserves every v71 step');
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,70))).digest('hex'),
    '3993f53f0245e2a593fe86215c4b39450149abc9fc36dea95f6ec8a575aa1942', 'v71 preserves every v70 step');
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,69))).digest('hex'),
    'd6788df115ffa5ee303d706b2657143a2f8a3d8309f90ef2f4edf67f3011b20a', 'v70 preserves every v69 step');
  assert.match(read('apps/api/src/lib/database-release.ts'), /food_catering_witnessed_acceptance: ensureFoodCateringWitnessedAcceptance/);
  assert.match(read('apps/api/src/lib/database-release.ts'), /await verifyFoodCateringWitnessedAcceptance\(\)/);
  assert.match(read('apps/api/src/lib/database-release.ts'), /food_register_tables: ensureFoodRegisterTables/);
  assert.match(read('apps/api/src/lib/database-release.ts'), /await verifyFoodRegisterTables\(\)/);
  assert.match(read('apps/api/src/lib/database-release.ts'), /tool_purchase_ledger: ensureToolPurchaseTables/);
  assert.match(read('apps/api/src/lib/database-release.ts'), /await verifyToolPurchaseTables\(\)/);
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,66))).digest('hex'),
    'fb53873a03fc3cb82ee622fc8424e00731c9a4daf17b6ab0643484e1f3e70115','v67 preserves every v66 step');
  assert.equal(release.DATABASE_RELEASE_STEPS[64].id, 'techdeck_resolution_semantic_tables');
  assert.equal(createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0,65))).digest('hex'),
    'c4ff4ff41fa60de1a4fec86d75cc34e7d831218beffd5c6ed1e5618fb9a88965',
    'v66 must append to the immutable first 65 release steps');
  assert.equal(
    createHash('sha256').update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0, 63))).digest('hex'),
    '5b547e421d71452b9281dcd67b8c7d2566e265124715243505156c06a866529c',
    'v64 must append to the immutable first 63 release steps',
  );
  assert.equal(
    createHash('sha256')
      .update(JSON.stringify(release.DATABASE_RELEASE_STEPS.slice(0, 59)))
      .digest('hex'),
    '8538083fe1ebbeaa54f7d11031f30d57c03118089e597f5c5314e0a1c08af746',
    'v60 must append to, never reorder or mutate, the immutable first 59 release steps',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'core_suite_trial_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'callcommand_managed_number_provisioning'),
    'verified-email evaluation trials must be an additive release step after v58',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'callcommand_managed_number_provisioning')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'callcommand_commercial_runtime'),
    'CallCommand managed-number provisioning must be additive after the commercial runtime release',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'callcommand_commercial_runtime')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'auth_mfa_tables'),
    'CallCommand commercial runtime persistence must be an additive release step after v56',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'auth_mfa_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'tenant_invitation_consent'),
    'central account MFA persistence must be an additive release step after v55',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'tenant_invitation_consent')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'identity_onboarding_integrity'),
    'explicit invitation consent must be an additive release step after v54',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'identity_onboarding_integrity')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'tenant_messenger_tables'),
    'identity and invitation audit retention must be an additive release step after v53',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'tenant_messenger_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_reservation_contract'),
    'tenant messenger persistence must be an additive release step after v52',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_reservation_contract')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_settlement_contract'),
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_settlement_contract')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_checkout_contract'),
    'provider evidence and refund policy must be an additive release step after v50',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_checkout_contract')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_stripe_credit_catalog'),
    'canonical checkout snapshots must be an additive release step after v49',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_stripe_credit_catalog')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'cross_module_data_fabric_tables'),
    'TorqueShed durable Stripe mappings must be an additive release step after v48',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'cross_module_data_fabric_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_native_tables'),
    'cross-module data fabric persistence must be an additive release step after v47',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'callcommand_msp_automation_fabric_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'ninjamation_complete_product_tables'),
    'CallCommand MSP and Automation Fabric persistence must be an additive release step after v45',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'ninjamation_complete_product_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'callcommand_complete_product_tables'),
    'Ninjamation complete product persistence must be an additive release step after v44',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'callcommand_complete_product_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'ninja_launch_kit_complete_product_tables'),
    'CallCommand complete telephony persistence must be an additive release step after v43',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'studyforge_complete_product_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'snapproofos_complete_product_tables'),
    'StudyForge complete learning persistence must be an additive release step after v41',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'tradeflowkit_saved_views')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'free_account_app_backfill'),
    'saved views must be a new additive release step instead of changing the v29 TradeFlowKit initializer',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'tradeflowkit_lead_operations')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'tradeflowkit_saved_views'),
    'lead operations must be a new additive release step instead of changing the v30 saved-views initializer',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'tradeflowkit_public_operations')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'tradeflowkit_lead_operations'),
    'public intake and business payments must be a new additive release step instead of changing the v31 lead initializer',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'outcall_product_operations')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'tradeflowkit_public_operations'),
    'OutCall provider and privacy controls must be an additive release step after v32',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'techdeck_literal_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'outcall_product_operations'),
    'TechDeck literal restoration must remain a new additive release step after v34',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'pulsedesk_literal_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'techdeck_literal_tables'),
    'PulseDesk literal restoration must remain a new additive release step after v35',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'operatoros_messaging_compliance_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'pulsedesk_literal_tables'),
    'platform messaging consent evidence must be an additive release step after v36',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_web_api_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'operatoros_messaging_compliance_tables'),
    'TorqueShed Phase 28 web/API tables must be an additive release step after v37',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'ninja_pool_online_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_web_api_tables'),
    'Ninja Pool Hall online authority must be an additive release step after v38',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_native_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'callcommand_msp_automation_fabric_tables'),
    'TorqueShed Phase 29 native sessions must be an additive release step after v46',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'directory_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'tenant_tables'),
    'directory tables must follow tenant authority',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'directory_tables')
      < release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'module_tables'),
    'module tables and profiles must follow the shared directory',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'tradeflowkit_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'module_tables'),
    'TradeFlowKit tables must follow shared directory-backed module profiles',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'techdeck_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'tradeflowkit_tables'),
    'TechDeck tables must follow shared Directory and normalized TradeFlowKit tables',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'pulsedesk_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'techdeck_tables'),
    'PulseDesk tables must follow shared Directory and TechDeck boundary tables',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'pulsedesk_tables'),
    'TorqueShed tables must follow the completed core module foundations',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'faultlinelab_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'torqueshed_tables'),
    'FaultlineLab tables must follow TorqueShed and the completed core module foundations',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'shared_service_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'ninja_pool_hall_tables'),
    'shared services must follow tenant, directory, and active module tables',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'shared_platform_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'shared_service_tables'),
    'Phase 22 control-plane tables must extend the existing shared service foundation additively',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'ninja_pool_hall_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'faultlinelab_tables'),
    'Ninja Pool Hall tables must follow the previously accepted module foundations',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'brandforgeos_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'ninja_pool_hall_tables'),
    'BrandForgeOS tables must follow the previously accepted module foundations',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'snapproofos_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'shared_service_tables'),
    'SnapProofOS evidence tables must follow the shared private attachment service',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'studyforge_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'snapproofos_tables'),
    'StudyForge learning tables must follow shared attachments and the prior accepted modules',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'ninja_launch_kit_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'studyforge_tables'),
    'Ninja Launch Kit tables must follow shared services and prior accepted modules',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'callcommand_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'ninja_launch_kit_tables'),
    'CallCommand tables must follow the prior accepted module foundations',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'ninjamation_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'callcommand_tables'),
    'Ninjamation tables must follow the prior accepted module foundations',
  );
  assert.ok(
    release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'outcall_tables')
      > release.DATABASE_RELEASE_STEPS.findIndex((step: { id: string }) => step.id === 'ninjamation_tables'),
    'OutCall tables must follow shared services and the CallCommand boundary',
  );

  const api = read('apps/api/src/index.ts');
  const releaseSource = read('apps/api/src/lib/database-release.ts');
  const releaseLockSource = read('apps/api/src/lib/database-release-lock.ts');
  assert.match(api, /applyOperatorOSDatabaseRelease/);
  assert.match(api, /OPERATOROS_DATABASE_RELEASE_APPLIED/);
  assert.match(api, /OPERATOROS_DATABASE_RELEASE_VERIFIED/);
  assert.match(api, /OPERATOROS_DATABASE_RELEASE_APPLIED === '1' \|\| isProductionEnv\(\)/);
  assert.doesNotMatch(api, /await ensureBaseTables\(\)/);
  assert.match(releaseSource, /withDatabaseReleaseLock/);
  assert.match(releaseLockSource, /pg_advisory_lock/);
  assert.match(releaseSource, /to_regclass\('public\.sso_handoff_tokens'\)/);
  assert.match(releaseSource, /to_regclass\('public\.directory_organizations'\)/);
  assert.match(releaseSource, /to_regclass\('public\.shared_outbox_messages'\)/);
  assert.match(releaseSource, /to_regclass\('public\.shared_usage_events'\)/);
  assert.match(releaseSource, /to_regclass\('public\.shared_provider_configs'\)/);
  assert.match(releaseSource, /to_regclass\('public\.shared_webhook_deliveries'\)/);
  assert.match(releaseSource, /to_regclass\('public\.shared_exports'\)/);
  assert.match(releaseSource, /to_regclass\('public\.shared_api_tokens'\)/);
  assert.match(releaseSource, /to_regclass\('public\.shared_search_documents'\)/);
  assert.match(releaseSource, /to_regclass\('public\.outcall_call_requests'\)/);
  assert.match(releaseSource, /to_regclass\('public\.tradeflowkit_tasks'\)/);
  assert.match(releaseSource, /to_regclass\('public\.tradeflowkit_workflows'\)/);
  assert.match(releaseSource, /to_regclass\('public\.tradeflowkit_workflow_stages'\)/);
  assert.match(releaseSource, /to_regclass\('public\.tradeflowkit_payments'\)/);
  assert.match(releaseSource, /to_regclass\('public\.tradeflowkit_saved_views'\)/);
  assert.match(releaseSource, /to_regclass\('public\.tradeflowkit_lead_settings'\)/);
  assert.match(releaseSource, /to_regclass\('public\.tradeflowkit_lead_capture_forms'\)/);
  assert.match(releaseSource, /to_regclass\('public\.tradeflowkit_lead_followups'\)/);
  assert.match(releaseSource, /to_regclass\('public\.tradeflowkit_lead_source_events'\)/);
  assert.match(releaseSource, /to_regclass\('public\.tradeflowkit_public_intake_rate_limits'\)/);
  assert.match(releaseSource, /to_regclass\('public\.tradeflowkit_payment_provider_accounts'\)/);
  assert.match(releaseSource, /to_regclass\('public\.tradeflowkit_payment_oauth_states'\)/);
  assert.match(releaseSource, /to_regclass\('public\.techdeck_documents'\)/);
  assert.match(releaseSource, /to_regclass\('public\.techdeck_configuration_relationships'\)/);
  assert.match(releaseSource, /to_regclass\('public\.techdeck_portal_assignments'\)/);
  assert.match(releaseSource, /to_regclass\('public\.techdeck_license_products'\)/);
  assert.match(releaseSource, /to_regclass\('public\.techdeck_status_pages'\)/);
  assert.match(releaseSource, /to_regclass\('public\.techdeck_intake_requests'\)/);
  assert.match(releaseSource, /to_regclass\('public\.pulsedesk_ticket_messages'\)/);
  assert.match(releaseSource, /to_regclass\('public\.pulsedesk_sla_policies'\)/);
  assert.match(releaseSource, /to_regclass\('public\.pulsedesk_mail_connectors'\)/);
  assert.match(releaseSource, /to_regclass\('public\.torqueshed_vehicles'\)/);
  assert.match(releaseSource, /to_regclass\('public\.torqueshed_diagnostic_entries'\)/);
  assert.match(releaseSource, /to_regclass\('public\.torqueshed_assist_requests'\)/);
  assert.match(releaseSource, /to_regclass\('public\.torqueshed_token_ledger_entries'\)/);
  assert.match(releaseSource, /to_regclass\('public\.torqueshed_marketplace_listings'\)/);
  assert.match(releaseSource, /to_regclass\('public\.torqueshed_marketplace_messages'\)/);
  assert.match(releaseSource, /to_regclass\('public\.torqueshed_community_posts'\)/);
  assert.match(releaseSource, /to_regclass\('public\.torqueshed_community_comments'\)/);
  assert.match(releaseSource, /to_regclass\('public\.torqueshed_social_reports'\)/);
  assert.match(releaseSource, /to_regclass\('public\.torqueshed_social_moderation_actions'\)/);
  assert.match(releaseSource, /to_regclass\('public\.torqueshed_build_journal_entries'\)/);
  assert.match(releaseSource, /to_regclass\('public\.torqueshed_live_bay_messages'\)/);
  assert.match(releaseSource, /to_regclass\('public\.torqueshed_share_links'\)/);
  assert.match(releaseSource, /to_regclass\('public\.faultlinelab_challenges'\)/);
  assert.match(releaseSource, /to_regclass\('public\.faultlinelab_challenge_versions'\)/);
  assert.match(releaseSource, /to_regclass\('public\.faultlinelab_sessions'\)/);
  assert.match(releaseSource, /to_regclass\('public\.faultlinelab_session_actions'\)/);
  assert.match(releaseSource, /to_regclass\('public\.faultlinelab_submissions'\)/);
  assert.match(releaseSource, /to_regclass\('public\.ninja_pool_player_profiles'\)/);
  assert.match(releaseSource, /to_regclass\('public\.ninja_pool_match_sessions'\)/);
  assert.match(releaseSource, /to_regclass\('public\.ninja_pool_match_events'\)/);
  assert.match(releaseSource, /to_regclass\('public\.brandforge_brands'\)/);
  assert.match(releaseSource, /to_regclass\('public\.brandforge_campaigns'\)/);
  assert.match(releaseSource, /to_regclass\('public\.brandforge_generations'\)/);
  assert.match(releaseSource, /to_regclass\('public\.snapproof_cases'\)/);
  assert.match(releaseSource, /to_regclass\('public\.snapproof_evidence_items'\)/);
  assert.match(releaseSource, /to_regclass\('public\.snapproof_custody_events'\)/);
  assert.match(releaseSource, /to_regclass\('public\.snapproof_reports'\)/);
  assert.match(releaseSource, /to_regclass\('public\.studyforge_subjects'\)/);
  assert.match(releaseSource, /to_regclass\('public\.studyforge_sources'\)/);
  assert.match(releaseSource, /to_regclass\('public\.studyforge_decks'\)/);
  assert.match(releaseSource, /to_regclass\('public\.studyforge_card_progress'\)/);
  assert.match(releaseSource, /to_regclass\('public\.launchkit_launches'\)/);
  assert.match(releaseSource, /to_regclass\('public\.launchkit_tasks'\)/);
  assert.match(releaseSource, /to_regclass\('public\.launchkit_artifacts'\)/);
  assert.match(releaseSource, /to_regclass\('public\.launchkit_exports'\)/);
  assert.match(releaseSource, /to_regclass\('public\.ninjamation_scripts'\)/);
  assert.match(releaseSource, /to_regclass\('public\.ninjamation_script_versions'\)/);
  assert.match(releaseSource, /to_regclass\('public\.ninjamation_downloads'\)/);
  assert.match(releaseSource, /to_regclass\('public\.operatoros_token_purchase_intents'\)/);
  assert.match(releaseSource, /to_regclass\('public\.operatoros_sms_consent_records'\)/);
  assert.match(releaseSource, /to_regclass\('public\.operatoros_sms_consent_events'\)/);
  assert.match(releaseSource, /column_name = 'declined_at'/);
  assert.match(releaseSource, /conname = 'tenant_invites_single_decision_check'/);
  assert.match(releaseSource, /to_regclass\('public\.idx_tenant_invites_pending'\)/);
  assert.match(releaseSource, /to_regclass\('public\.email_verification_tokens'\)/);
  assert.match(releaseSource, /to_regclass\('public\.account_trials'\)/);
  assert.match(releaseSource, /table_name='email_verification_tokens' AND column_name='email_fingerprint'/);
  assert.equal(
    releaseSource.match(/conrelid=to_regclass\('public\.tenant_application_subscriptions'\)/g)?.length,
    3,
  );
  assert.doesNotMatch(
    releaseSource,
    /conrelid='public\.tenant_application_subscriptions'::regclass/,
  );
  const saasInit = read('apps/api/src/lib/saas-db-init.ts');
  assert.match(saasInit, /ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ/);
  assert.doesNotMatch(releaseSource, /sso_authorization_codes/);
});

test('data-fabric repair constraints converge to validated catalog objects', () => {
  const dataFabricInit = read('apps/api/src/lib/cross-module-data-fabric-db-init.ts');
  const releaseSource = read('apps/api/src/lib/database-release.ts');
  for (const routeKey of [
    'uq_shared_workflow_run_source_route',
    'uq_shared_workflow_run_destination_route',
    'uq_shared_domain_event_run_route',
  ]) {
    assert.match(
      dataFabricInit,
      new RegExp(`ADD CONSTRAINT ${routeKey}\\s+UNIQUE USING INDEX ${routeKey}`),
    );
    assert.match(
      releaseSource,
      new RegExp(`key_constraint\\.conname='${routeKey}'[\\s\\S]*?key_constraint\\.contype='u'[\\s\\S]*?key_constraint\\.convalidated`),
    );
  }
  assert.match(
    dataFabricInit,
    /ALTER TABLE shared_workflow_runs\s+VALIDATE CONSTRAINT shared_workflow_run_idempotency_scope_check/,
  );
  assert.match(
    dataFabricInit,
    /ALTER TABLE shared_domain_events\s+VALIDATE CONSTRAINT shared_domain_event_signature_envelope_check/,
  );
  assert.match(
    releaseSource,
    /conname='shared_workflow_run_idempotency_scope_check'[\s\S]*?constraint_row\.contype='c'\s+AND constraint_row\.convalidated/,
  );
  assert.match(
    releaseSource,
    /conname='shared_domain_event_signature_envelope_check'[\s\S]*?constraint_row\.contype='c'\s+AND constraint_row\.convalidated/,
  );
});

test('database release CLI separates read-only verification from explicit apply authority', () => {
  const cli = read('apps/api/src/scripts/database-release.ts');
  assert.match(cli, /--plan/);
  assert.match(cli, /--verify-current/);
  assert.match(cli, /--apply/);
  assert.match(cli, /OPERATOROS_DATABASE_RELEASE_MODE/);
  assert.match(cli, /Unknown database release option/);
  assert.doesNotMatch(cli, /process\.env\[[^\]]+\]\s*=\s*process\.argv/);
});

test('Autoscale runtime verifies the current release without holding apply authority', () => {
  const launcher = read('scripts/start-unified-runtime.mjs');
  const releaseGate = read('scripts/parity/run-release-gate.mjs');
  const browserGate = read('scripts/parity/run-browser-tests.mjs');
  const workflow = read('.github/workflows/release-gate.yml');
  const replit = read('.replit');
  const environmentContract = read('config/production-environment.contract.json');
  assert.match(launcher, /\['--verify-current'\]/);
  assert.doesNotMatch(launcher, /\['--apply'\]/);
  assert.match(launcher, /OPERATOROS_DATABASE_RELEASE_VERIFIED: '1'/);
  assert.doesNotMatch(releaseGate, /OPERATOROS_DATABASE_RELEASE_MODE:\s*'apply'/);
  assert.doesNotMatch(browserGate, /OPERATOROS_DATABASE_RELEASE_MODE:\s*'apply'/);
  assert.doesNotMatch(workflow, /^\s*OPERATOROS_DATABASE_RELEASE_MODE:\s*apply\s*$/m);
  assert.doesNotMatch(replit, /^OPERATOROS_DATABASE_RELEASE_MODE\s*=/m);
  assert.match(environmentContract, /"unset"[\s\S]*"OPERATOROS_DATABASE_RELEASE_MODE"/);
  assert.match(environmentContract, /"internalOnly"[\s\S]*"OPERATOROS_DATABASE_RELEASE_VERIFIED"/);
});
