import { readFileSync } from 'node:fs';
import { auditIndustryAcceptanceLedger } from './lib/industry-acceptance-ledger.mjs';

const source = readFileSync(new URL('../../docs/INDUSTRY_COMPETITOR_ACCEPTANCE.md', import.meta.url), 'utf8');
const result = auditIndustryAcceptanceLedger(source);
process.stdout.write(JSON.stringify(result, null, 2) + '\n');
if (result.errors.length > 0) process.exitCode = 1;
