import { resolvePlatformTelephonyDiagnosticInputs } from '../lib/telephony.js';
import { checkPlatformTwilioProviderSetup, formatPlatformTwilioProviderSetup } from '../lib/twilio-provider-readiness.js';
import { isOperatorOSProductionArtifactTestEnvironment } from '../lib/shared-service-safety.js';

// Deliberately no default action, no mutation option, no tenant API. Shell
// access to platform secrets is the authority boundary; do not expose this
// command to customers or run it from a normal boot/CI health path.
async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0] !== '--check-provider') {
    console.error('Usage: node --import tsx apps/api/src/scripts/twilio-provider-readiness.ts --check-provider');
    return 2;
  }
  if (process.env.NODE_ENV === 'test' || process.env.APP_ENV === 'test' || process.env.CI === 'true'
    || isOperatorOSProductionArtifactTestEnvironment()) {
    console.error('Provider reads are disabled in test and CI environments.');
    return 2;
  }
  try {
    const report = await checkPlatformTwilioProviderSetup(await resolvePlatformTelephonyDiagnosticInputs(), globalThis.fetch);
    console.log(formatPlatformTwilioProviderSetup(report));
    // Even successful provider reads cannot cover an absent signing token.
    return report.providerReadChecksPassed && report.callcommand.signingTokenConfigured
      && report.outcall.signingTokenConfigured ? 0 : 1;
  } catch {
    // Never print Error details, response payloads, SIDs or environment values.
    console.error('Platform provider check could not be confirmed. No readiness claimed.');
    return 1;
  }
}

main().then(result => { process.exitCode = result; });
