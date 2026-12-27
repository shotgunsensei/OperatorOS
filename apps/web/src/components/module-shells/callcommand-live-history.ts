export function isLiveProviderCall(call:Record<string,unknown>|null|undefined){
 return call?.provider==='twilio'&&(call.direction==='inbound'||call.direction==='outbound')&&typeof call.providerCallSid==='string'&&Boolean(call.providerCallSid.trim());
}
