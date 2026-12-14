// Synthetic harness only. Not loaded by normal web or API startup.
const target=Object.freeze(window.permitFileFixture);
const stage=document.querySelector('#stage');
const input=document.querySelector('#proof-file');
const upload=document.querySelector('#upload');
const reload=document.querySelector('#reload');
const retry=document.querySelector('#retry');
const status=document.querySelector('#status');
const receipt=document.querySelector('#receipt');
const download=document.querySelector('#download');
let pending,busy=false;
const allowed=new Set(['image/png','image/jpeg','application/pdf']);
const path=target.path;
stage.hidden=!target.assigned;
function show(result){
  if(typeof result?.id!=='string'||!/^[a-f0-9-]{36}$/.test(result.id)||!allowed.has(result?.mime)||
    !Number.isSafeInteger(result.size)||result.size<1||result.size>256*1024||!['pending','withheld','clean'].includes(result.status))
    throw new Error('The exact private receipt could not be verified.');
  receipt.textContent='Receipt '+result.id+' · '+result.mime+' · '+result.size+' bytes';
  status.textContent=result.status==='pending'?'Scan pending. File withheld.':
    result.status==='withheld'?'File withheld. A clean scan is not available.':'A clean scan is recorded.';
  if(result.status==='clean'){
    download.href=path+'/'+encodeURIComponent(result.id)+'?version='+target.version;
    download.hidden=false;
  }
}
async function json(url,init){
  const r=await fetch(url,{...init,credentials:'same-origin',cache:'no-store',redirect:'error'});
  if(!r.ok)throw Object.assign(new Error('The exact private receipt is unavailable.'),{status:r.status});
  return r.json();
}
async function run(action){
  if(busy)return;
  busy=true;reload.disabled=true;upload.disabled=true;retry.disabled=true;
  receipt.textContent='';status.textContent='Checking private evidence…';download.hidden=true;download.removeAttribute('href');
  try{await action();}catch(e){status.textContent=e instanceof Error?e.message:'The exact private receipt is unavailable.';}
  finally{busy=false;reload.disabled=Boolean(pending);upload.disabled=Boolean(pending);retry.disabled=false;retry.hidden=!pending;}
}
async function read(){
  show(await json(path+'/receipt?version='+target.version));
}
async function send(){
  try{await json(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(pending)});}
  catch(e){
    if([400,401,403,404,409,503].includes(e.status))pending=undefined;
    if(pending)throw new Error('Upload unconfirmed. Retry the same private upload.');
    throw e;
  }
  pending=undefined;await read();
}
stage.addEventListener('submit',e=>{
  e.preventDefault();
  if(!target.assigned||busy||pending)return;
  const file=input.files?.[0];
  void run(async()=>{
    if(!file||!allowed.has(file.type)||file.size<1||file.size>256*1024)throw new Error('Select a PNG, JPEG, or PDF no larger than 256 KiB.');
    const bytes=new Uint8Array(await file.arrayBuffer());
    let text='';
    for(let i=0;i<bytes.length;i+=32768)text+=String.fromCharCode(...bytes.subarray(i,i+32768));
    pending={expectedVersion:target.version,evidenceId:target.evidenceId,evidenceVersion:target.evidenceVersion,
      requestId:crypto.randomUUID(),mime:file.type,contentBase64:btoa(text)};
    input.value='';
    await send();
  });
});
retry.addEventListener('click',()=>{if(pending)void run(send);});
reload.addEventListener('click',()=>{if(!pending)void run(read);});
