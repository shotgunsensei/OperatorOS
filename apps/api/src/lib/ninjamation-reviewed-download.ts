export function reviewedDownloadCheck(input:Record<string,unknown>,currentVersion:number,currentSha256:string):'legacy'|'exact'|'invalid'|'stale'{
  const {expectedVersion,expectedSha256}=input;
  if(!Object.hasOwn(input,'expectedVersion')&&!Object.hasOwn(input,'expectedSha256'))return 'legacy';
  if(typeof expectedVersion!=='number'||!Number.isSafeInteger(expectedVersion)||expectedVersion<1||
    typeof expectedSha256!=='string'||!/^[a-f0-9]{64}$/i.test(expectedSha256))return 'invalid';
  return expectedVersion===currentVersion&&expectedSha256.toLowerCase()===currentSha256.toLowerCase()?'exact':'stale';
}
