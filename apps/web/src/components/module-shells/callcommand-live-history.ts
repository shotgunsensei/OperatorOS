export function isLiveInboundCall(call:Record<string,unknown>|null|undefined){
 return call?.provider==='twilio'&&call.direction==='inbound'&&typeof call.providerCallSid==='string'&&Boolean(call.providerCallSid.trim());
}
