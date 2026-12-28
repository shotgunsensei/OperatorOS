import type {BrowserContext, Route} from '@playwright/test';

type LoseWrite=(route:Route,headers:Record<string,string>)=>Promise<void>;
type Arm={method:'PUT'|'POST';match:(url:string)=>boolean;lose:LoseWrite};

/** Keep one fixed context interceptor for the complete native proof. Changing
 * page-level one-shot routes while background reads/reloads are in flight can
 * contend with the context interceptor. Only the intended write consumes an
 * arm; all other permitted traffic retains the exact origin/address policy. */
export async function hoaResidentRouteHarness(context:BrowserContext,permitted:ReadonlySet<string>,forwardedFor:string){
 let pending:Arm|undefined;
 await context.route('**/*',async route=>{
  const req=route.request(),url=req.url();
  if(!permitted.has(new URL(url).origin))return route.abort();
  const armed=pending;
  if(!armed||req.method()!==armed.method||!armed.match(url))return route.continue({headers:{...req.headers(),'x-forwarded-for':forwardedFor}});
  // Consume before awaiting headers or forwarding the actual signed mutation.
  pending=undefined;
  return armed.lose(route,{...await req.allHeaders(),'x-forwarded-for':forwardedFor});
 });
 return {arm(method:Arm['method'],url:string|RegExp,lose:LoseWrite){
  if(pending)throw Error('Previous HOA response-loss arm has not been consumed');
  if(typeof url==='string'&&!permitted.has(new URL(url).origin))throw Error('Invalid HOA response-loss origin');
  pending={method,match:typeof url==='string'?candidate=>candidate===url:candidate=>url.test(candidate),lose};
 }};
}
