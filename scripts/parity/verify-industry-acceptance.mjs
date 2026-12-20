import { readFileSync } from 'node:fs';
import { auditIndustryAcceptanceLedger, compareIndustryAcceptanceLedgers } from './lib/industry-acceptance-ledger.mjs';

const source = readFileSync(new URL('../../docs/INDUSTRY_COMPETITOR_ACCEPTANCE.md', import.meta.url), 'utf8');
const {evidenceById: _evidence, ...result} = auditIndustryAcceptanceLedger(source);
const args=process.argv.slice(2);
if(args.length){
  if(args.length!==2||args[0]!=='--compare-file'||!args[1])throw new Error('Usage: verify-industry-acceptance.mjs [--compare-file <reviewed-baseline-markdown>]');
  result.baselineComparison=compareIndustryAcceptanceLedgers(readFileSync(args[1],'utf8'),source);
}
process.stdout.write(JSON.stringify(result, null, 2) + '\n');
if(result.errors.length||(result.baselineComparison?.errors.length??0))process.exitCode=1;
