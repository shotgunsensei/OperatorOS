// Fixed provider-signed ingress only; this is not a browser authentication exemption
// for the CallCommand API namespace. Keep the registered provider URLs unchanged.
export const CALLCOMMAND_PROVIDER_CALLBACK_HOST = 'callcommand-ai.operatoros.net';
export const CALLCOMMAND_PROVIDER_CALLBACK_PATHS = Object.freeze([
  '/v1/modules/callcommand-ai/twilio/voice/incoming',
  '/v1/modules/callcommand-ai/twilio/voice/status',
  '/v1/modules/callcommand-ai/twilio/voice/consent',
  '/v1/modules/callcommand-ai/twilio/voice/gather',
  '/v1/modules/callcommand-ai/twilio/voice/recording',
  '/v1/modules/callcommand-ai/twilio/voice/refer',
  '/v1/modules/callcommand-ai/twilio/voice/transfer-result',
  '/v1/modules/callcommand-ai/webhooks/twilio/voice/inbound',
  '/v1/modules/callcommand-ai/webhooks/twilio/voice/support-link',
  '/v1/modules/callcommand-ai/webhooks/twilio/voice/intent',
  '/v1/modules/callcommand-ai/webhooks/twilio/voice/unrecognized',
  '/v1/modules/callcommand-ai/webhooks/twilio/incoming',
  '/v1/modules/callcommand-ai/webhooks/twilio/intake',
  '/v1/modules/callcommand-ai/webhooks/twilio/status',
  '/v1/modules/callcommand-ai/webhooks/twilio/recording',
  '/v1/modules/callcommand-ai/webhooks/twilio/messaging',
]);

// Same first-forwarded-host convention as the central module resolver. Keep
// matching exact (optional default TLS port only); no wildcard or host capture.
export const CALLCOMMAND_PROVIDER_HOST_PATTERN = CALLCOMMAND_PROVIDER_CALLBACK_HOST
  .replace(/[a-z]/g, letter => `[${letter}${letter.toUpperCase()}]`).replace(/\./g, '\\.') + '(?::443)?';
export const CALLCOMMAND_PROVIDER_FORWARDED_HOST_PATTERN = `${CALLCOMMAND_PROVIDER_HOST_PATTERN}(?:\\s*,.*)?`;
export function isCallCommandProviderCallback(host, pathname) {
  return typeof host === 'string' && new RegExp(`^${CALLCOMMAND_PROVIDER_HOST_PATTERN}$`).test(host.trim())
    && CALLCOMMAND_PROVIDER_CALLBACK_PATHS.includes(pathname);
}
