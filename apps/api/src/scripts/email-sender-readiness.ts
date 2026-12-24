import { checkTransactionalSender, formatTransactionalSender } from '../lib/email-sender-readiness.js';
import { isOperatorOSDeterministicProviderTestEnvironment } from '../lib/shared-service-safety.js';

// Platform shell only, never a tenant route, boot hook, or recurring check.
async function main():Promise<number>{
  const args=process.argv.slice(2);
  if(args.length!==1||args[0]!=='--check-provider'){
    console.error('Usage: node --import tsx apps/api/src/scripts/email-sender-readiness.ts --check-provider');
    return 2;
  }
  if(process.env.CI==='true'||isOperatorOSDeterministicProviderTestEnvironment()){
    console.error('Provider reads are disabled in test and CI environments.');
    return 2;
  }
  try{
    const report=await checkTransactionalSender(process.env,globalThis.fetch);
    console.log(formatTransactionalSender(report));
    return report.status==='domain_verified_sending_enabled' && report.clickTracking==='disabled'?0:1;
  }catch{
    console.error('Sender inspection could not be confirmed. No provider readiness claimed.');
    return 1;
  }
}
main().then(result=>{process.exitCode=result;});
