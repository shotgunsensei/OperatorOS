// Public bytes contain no customer data. This view exposes synthetic cash
// controls only after an authorized disposable enrollment has been verified.
import { beginOfflineRegisterHandoff, inspectOfflineSelection, prepareStagedOfflineRegister,
  quoteOfflineRegisterSale, readOfflineRegisterDesk, recordReceivedOfflineCash,
  releaseSettledOfflineSelection, replaceOfflineRegisterDraft, syncOfflineRegister, verifyOfflineRegisterShell } from './food-offline-session.js';
import { offlineRegisterLauncherPath, readStagedOfflineSetup } from './food-offline-workspace.js';

type Choice=Awaited<ReturnType<typeof readOfflineRegisterDesk>>['menu'];
type Draft=Awaited<ReturnType<typeof readOfflineRegisterDesk>>['draft'];
type Scope=NonNullable<Awaited<ReturnType<typeof inspectOfflineSelection>>>;
const money=(value:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value/100);
const element=<T extends keyof HTMLElementTagNameMap>(tag:T,text?:string)=>{
  const node=document.createElement(tag); if(text)node.textContent=text; return node;
};
const option=(value:string,label:string)=>new Option(label,value);
function label<T extends HTMLElement>(text:string, control:T) {
  const node=element('label',text);
  node.append(control);
  return node;
}

function mount(root:HTMLElement) {
  const panel=element('div'),announce=element('p');
  announce.setAttribute('role','alert');
  root.append(announce,panel);
  let busy=false;
  const execute=(task:()=>Promise<void>)=>{
    if(busy)return;
    busy=true;announce.textContent='';panel.setAttribute('aria-busy','true');
    const existing=[...panel.querySelectorAll<HTMLButtonElement>('button')].filter(button=>!button.disabled);
    existing.forEach(button=>{button.disabled=true;});
    void task().catch(()=>{
      announce.textContent='Could not confirm the last action. Do not collect again until the drawer record is checked.';
    }).finally(()=>{
      existing.forEach(button=>{if(button.isConnected)button.disabled=false;});
      busy=false;panel.removeAttribute('aria-busy');
    });
  };
  function act(title:string,task:()=>Promise<void>) {
    const button=element('button',title);button.type='button';
    button.addEventListener('click',()=>execute(task));
    return button;
  }

  async function redraw() {
    panel.replaceChildren();
    const current=await inspectOfflineSelection();
    if(!current){
      try{readStagedOfflineSetup();}catch{return;}
      panel.append(element('p','Disposable pilot only. Use test cash, not customer payments.'),
        act('Prepare test drawer',async()=>{await prepareStagedOfflineRegister();await redraw();}));
      return;
    }
    panel.append(element('p','Disposable pilot only. Not sent to kitchen.'));
    if(current.state==='linking'){
      panel.append(element('p','The original drawer request is still pending. Do not collect cash.'),
        act('Retry original drawer setup',async()=>{await prepareStagedOfflineRegister();await redraw();}));
      return;
    }
    const snapshot=await readOfflineRegisterDesk(current);
    const {state,orderIds}=snapshot.journal;
    const {sale,receipt}=snapshot.recovery;
    if(state==='handoff_pending'&&sale){
      panel.append(element('p','Cash may already have changed hands. Do not collect it again.'),
        element('p','Original total '+money(sale.expectedTotalCents)+' · tender '+money(sale.receivedCents)+' · change '+money(sale.receivedCents-sale.expectedTotalCents)),
        act('Confirm original test cash was received',async()=>{await recordReceivedOfflineCash(current,sale);await redraw();}));
      return;
    }
    if(state==='settled'&&receipt){
      panel.append(element('p','Test cash synced. Routed tickets still need review in Kitchen before prep.'));
      const receipts=element('ul');
      for(const entry of receipt.sales)receipts.append(element('li','Receipt '+entry.receiptId+' · '+money(entry.appliedCents)+' · change '+money(entry.changeCents)));
      panel.append(receipts,act('Done with this test drawer',async()=>{await releaseSettledOfflineSelection(current);await redraw();}));
      return;
    }
    if(state!=='active'&&state!=='sealed')return;
    panel.append(element('p',orderIds.length?'Saved on this device: '+orderIds.length+' · Not sent to kitchen.':'No test sales are saved.'));
    if(state==='active'&&await verifyOfflineRegisterShell())renderEntry(current,snapshot.menu,snapshot.draft);
    if(state==='sealed')
      panel.append(element('p','This batch is sealed. Do not collect more cash for this drawer. Retry the original sync to confirm its outcome.'));
    const sync=act(state==='sealed'?'Retry original test cash sync':orderIds.length?'Sync test cash now':'Finish empty test drawer',async()=>{
      try{await syncOfflineRegister(current,orderIds);}
      finally{await redraw();}
    });
    if(state==='active'&&snapshot.draft.lines.length){sync.disabled=true;panel.append(element('p','Finish or explicitly discard the unsent test cart before syncing. No cash has been recorded for this draft.'));}
    panel.append(sync);
  }

  function renderEntry(current:Scope,menu:Choice,draft:Draft) {
    const form=element('form'),items=element('select'),variants=element('select'),choices=element('fieldset');
    const cash=element('input'),quantity=element('input'),total=element('output');
    let cartRevision=0;
    form.addEventListener('input',event=>{
      if(event.target!==cash){cartRevision++;total.textContent='';}
    });
    const available=menu.definition.items.filter(item=>!menu.soldOutItemIds.includes(item.id));
    items.append(option('','Choose an item'));
    for(const item of available)items.append(option(item.id,item.name));
    quantity.type='number';quantity.min='1';quantity.max='100';quantity.value='1';
    cash.inputMode='decimal';cash.placeholder='0.00';
    function showOptions(){
      const item=available.find(candidate=>candidate.id===items.value);
      variants.replaceChildren();choices.replaceChildren(element('legend','Options'));
      if(!item)return;
      for(const variant of item.variants)variants.append(option(variant.id,variant.name));
      for(const group of item.modifierGroups){
        choices.append(element('p',group.name+' · choose '+group.minimum+' to '+group.maximum));
        for(const choice of group.options){
          const check=element('input');check.type='checkbox';check.value=choice.id;
          choices.append(label(choice.name,check));
        }
      }
      total.textContent='';
    }
    items.addEventListener('change',showOptions);
    const line=()=>({itemId:items.value,variantId:variants.value,quantity:Number(quantity.value),modifierIds:[...choices.querySelectorAll<HTMLInputElement>('input:checked')].map(input=>input.value)});
    function selection(){
      if(draft.lines.length){if(items.value)throw Error('ADD_CURRENT_LINE_FIRST');return {tipCents:0,lines:draft.lines};}
      return {tipCents:0,lines:[line()]};
    }
    const basket=element('section');basket.setAttribute('aria-label','Unsent test cart');
    basket.append(element('h3','Unsent test cart'),element('p',draft.lines.length?draft.lines.length+' saved test lines. No cash recorded.':'Add configured lines to keep a multi-item test cart on this device.'));
    for(const [i,l] of draft.lines.entries()){
      const item=available.find(x=>x.id===l.itemId),variant=item?.variants.find(v=>v.id===l.variantId);
      if(!item||!variant)throw Error('DRAFT_UNAVAILABLE');
      const names=item.modifierGroups.flatMap(g=>g.options.filter(o=>l.modifierIds.includes(o.id)).map(o=>o.name));
      basket.append(element('p',l.quantity+' × '+item.name+' / '+variant.name+(names.length?' / '+names.join(', '):'')),
        act('Remove saved test line '+(i+1),async()=>{await replaceOfflineRegisterDraft(current,draft.revision,draft.lines.filter((_,n)=>n!==i));await redraw();}));
    }
    if(draft.lines.length)basket.append(act('Discard unsent test cart',async()=>{await replaceOfflineRegisterDraft(current,draft.revision,[]);await redraw();}));
    const addLine=act('Add configured item to test cart',async()=>{
      if(!items.value||draft.lines.length>=50){announce.textContent='Choose a configured item and keep at most 50 lines. Do not collect cash.';return;}
      const adding=line();await replaceOfflineRegisterDraft(current,draft.revision,[...draft.lines,adding]);await redraw();
    });
    form.append(basket,label('Menu item',items),label('Size',variants),label('Quantity',quantity),choices,addLine,
      act('Quote test sale',async()=>{
        if(draft.lines.length&&items.value){announce.textContent='Add the current selection to the test cart or clear it before quoting. No cash recorded.';return;}
        const revision=cartRevision;
        const quote=await quoteOfflineRegisterSale(current,selection());
        if(revision===cartRevision)total.textContent='Total '+money(quote.totalCents);
      }),
      total,label('Test cash tendered (USD)',cash),act('Prepare to collect test cash',async()=>{
        const tender=cash.value.trim();
        const amount=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(tender);
        if(!amount){announce.textContent='Enter test cash in dollars, for example 3.00. Do not collect yet.';return;}
        if(draft.lines.length&&items.value){announce.textContent='Add the current selection to the test cart or clear it before collecting. No cash recorded.';return;}
        const revision=cartRevision;
        const cart=selection();
        const quote=await quoteOfflineRegisterSale(current,cart);
        if(revision!==cartRevision||tender!==cash.value.trim()){
          announce.textContent='The order or tender changed. Check it before collecting test cash.';
          return;
        }
        total.textContent='Total '+money(quote.totalCents);
        const receivedCents=Number(amount[1])*100+Number((amount[2]??'').padEnd(2,'0'));
        if(receivedCents<quote.totalCents){
          announce.textContent='Test cash is '+money(quote.totalCents-receivedCents)+' short of the '+money(quote.totalCents)+' total. Do not collect yet.';
          return;
        }
        const sale={...cart,orderId:crypto.randomUUID(),expectedTotalCents:quote.totalCents,receivedCents};
        if(await beginOfflineRegisterHandoff(current,sale,draft.revision)!=='collect')throw new Error('HANDOFF_PENDING');
        // The only moment we instruct a test collection, after strict durable write.
        panel.replaceChildren(element('p','Collect test cash '+money(sale.receivedCents)+' and give '+money(sale.receivedCents-sale.expectedTotalCents)+' change.'),
          act('Confirm test cash received',async()=>{try {await recordReceivedOfflineCash(current,sale);} finally {await redraw();}}));
      }));
    form.addEventListener('submit',event=>event.preventDefault());
    panel.append(form);
  }
  void redraw().catch(()=>{announce.textContent='Offline drawer unavailable. Do not collect cash.';});
}

if(location.href==='https://app.operatoros.net'+offlineRegisterLauncherPath){
  const root=document.querySelector<HTMLElement>('#offline-pilot');
  if(root)mount(root);
}
