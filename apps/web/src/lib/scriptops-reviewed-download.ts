export function reviewedScriptIdentity(script:Record<string,unknown>|null|undefined){
  if(!script||script.status!=='approved'||script.syncState!=='active'||typeof script.id!=='string'||!script.id||
    typeof script.currentVersionNumber!=='number'||!Number.isSafeInteger(script.currentVersionNumber)||script.currentVersionNumber<1||
    typeof script.contentSha256!=='string'||!/^[a-f0-9]{64}$/i.test(script.contentSha256))return null;
  return {id:script.id,expectedVersion:script.currentVersionNumber,expectedSha256:script.contentSha256.toLowerCase()};
}
export async function verifyReviewedScriptBlob(blob:Blob,expectedSha256:string):Promise<boolean>{
  if(!globalThis.crypto?.subtle||!/^[a-f0-9]{64}$/i.test(expectedSha256))return false;
  const digest=await globalThis.crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('')===expectedSha256.toLowerCase();
}
