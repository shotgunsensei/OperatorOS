import type { BrowserContext, Route } from '@playwright/test';

type LosePost=(route:Route,headers:Record<string,string>)=>Promise<void>;

/** Single context interceptor: keep routing patterns fixed while requests are in
 * flight. Arm one exact POST in memory; GETs and unrelated requests must neither
 * consume the arm nor escape the origin/forwarded-address policy. */
export async function churchInterestRouteHarness(context:BrowserContext,permitted:ReadonlySet<string>,forwardedFor:string) {
  const pending=new Map<string,LosePost>();
  await context.route('**/*',async route=>{
    const req=route.request();
    const url=req.url();
    if(!permitted.has(new URL(url).origin))return route.abort();
    const lose=req.method()==='POST'?pending.get(url):undefined;
    if(!lose)return route.continue({headers:{...req.headers(),'x-forwarded-for':forwardedFor}});
    // Consume before the first await so concurrent matching POSTs cannot both
    // take the deliberate response-loss path. Keep the signed request headers.
    pending.delete(url);
    return lose(route,{...await req.allHeaders(),'x-forwarded-for':forwardedFor});
  });
  return {
    armPost(url:string,lose:LosePost){
      if(!permitted.has(new URL(url).origin)||pending.has(url))
        throw new Error('Invalid or already armed Church interest POST route.');
      pending.set(url,lose);
    },
  };
}
