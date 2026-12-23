type Response='accept'|'decline';
type Receipt={receiptId:string;response:Response};

/** Once the exact write is confirmed, a later GET failure is a read-only recovery. */
export async function confirmThenRefreshVolunteerResponse(
  expected:Response,write:()=>Promise<unknown>,confirmed:(receipt:Receipt)=>void,refresh:()=>Promise<void>,
):Promise<{scheduleRefreshed:boolean}> {
  const value=await write();
  if(!value||typeof value!=='object'||!('receiptId' in value)||typeof value.receiptId!=='string'||!value.receiptId.trim()||
    !('response' in value)||value.response!==expected)throw new Error('Could not verify the saved response.');
  confirmed({receiptId:value.receiptId,response:expected});
  try{await refresh();return {scheduleRefreshed:true};}
  catch{return {scheduleRefreshed:false};}
}
