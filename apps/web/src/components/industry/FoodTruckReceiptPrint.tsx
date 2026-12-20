'use client';

import { useRef, useState } from 'react';
import type {FoodRegisterReceipt} from '@/lib/auth';
import { foodReceiptPrintDocument,OriginalReceiptUnavailable,verifyOriginalReceipt,type ReceiptPaper } from '@/lib/food-receipt-print';
import { buttonStyles } from '@/lib/design-tokens';

const currency=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const usd=(cents:number)=>currency.format(cents/100);
function originalReceiptFile(receipt:FoodRegisterReceipt) {
  const {paidAt}=verifyOriginalReceipt(receipt);
  const lines=['Original receipt '+receipt.id,'Order '+receipt.orderId,'Paid '+paidAt.replace('T',' ').replace('Z',' UTC'),'',
    ...receipt.quote.lines.flatMap(line=>[
      line.quantity+' × '+line.name+(line.variantName?' · '+line.variantName:'')+'  '+usd(line.lineCents),
      ...(line.modifiers??[]).map(m=>'  '+m.name+' '+usd(m.cents)),
    ]),
    ...((receipt.quote.discountCents??0)>0?[(receipt.quote.compLineIndex===undefined?'Discount':'Item comp: '+(receipt.quote.lines[receipt.quote.compLineIndex]?.name??'one item'))+' −'+usd(receipt.quote.discountCents??0)]:[]),
    'Tax '+usd(receipt.quote.taxCents),'Tip '+usd(receipt.quote.tipCents),'Total '+usd(receipt.totalCents),
    ...receipt.tenders.map(t=>'Cash '+usd(t.receivedCents)+' | Applied '+usd(t.appliedCents)+' | Change '+usd(t.changeCents)),
  ];
  return new File([lines.join('\n')+'\n'],'receipt-'+receipt.id+'.txt',{type:'text/plain'});
}

function downloadOriginalReceipt(receipt:FoodRegisterReceipt) {
  const file=originalReceiptFile(receipt);
  const url=URL.createObjectURL(file);
  const link=document.createElement('a');
  try{
    link.href=url;link.download=file.name;
    document.body.append(link);link.click();
  }finally{
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1500);
  }
}

export default function FoodTruckReceiptPrint({receipt}:{receipt:FoodRegisterReceipt}) {
  const preview=useRef<HTMLIFrameElement>(null);
  const [paper,setPaper]=useState<ReceiptPaper>(58);
  const [document,setDocument]=useState('');
  const [ready,setReady]=useState(false);
  const [error,setError]=useState('');
  const [shareStatus,setShareStatus]=useState('');
  const [sharing,setSharing]=useState(false);
  const activeShare=useRef(false);
  async function shareOriginalReceipt() {
    if(activeShare.current)return;
    setError('');setShareStatus('');
    activeShare.current=true;setSharing(true);
    try{
      const files=[originalReceiptFile(receipt)];
      if(typeof navigator.share!=='function'||typeof navigator.canShare!=='function'||!navigator.canShare({files})){
        setError('This browser cannot share the receipt file directly. Use Download original receipt instead.');
        return;
      }
      await navigator.share({files});
      setShareStatus('The register cannot confirm delivery.');
    }catch(cause){
      if(cause instanceof OriginalReceiptUnavailable)setError(cause.message);
      else if(cause instanceof DOMException&&cause.name==='AbortError')setShareStatus('Share canceled or unavailable. No delivery was confirmed.');
      else setError('Could not share this receipt. Use Download original receipt instead.');
    }finally{
      activeShare.current=false;setSharing(false);
    }
  }
  return <section aria-label="Print paid receipt" style={{display:'grid',gap:8}}>
    <p>On a phone without a printer or print dialog, download the original as a text (.txt) file.</p>
    <button type="button" style={{...buttonStyles.secondary,minHeight:46}} onClick={()=>{
      setError('');
      setShareStatus('');
      try{downloadOriginalReceipt(receipt);}
      catch(cause){setError(cause instanceof OriginalReceiptUnavailable?cause.message:
        'This browser could not start the text download. Try again or use another browser.');}
    }}>Download original receipt</button>
    <button type="button" style={{...buttonStyles.secondary,minHeight:46}} disabled={sharing}
      onClick={()=>void shareOriginalReceipt()}>Share original receipt</button>
    {shareStatus&&<p role="status">{shareStatus}</p>}
    <label>Receipt paper
      <select value={paper} onChange={event=>{setPaper(event.target.value==='80'?80:58);setDocument('');setReady(false);setError('');}}>
        <option value={58}>58 mm</option><option value={80}>80 mm</option>
      </select>
    </label>
    {!document&&<button type="button" style={{...buttonStyles.secondary,minHeight:46}} onClick={()=>{
      setError('');setReady(false);
      try{setDocument(foodReceiptPrintDocument(receipt,paper));}
      catch(cause){setError(cause instanceof OriginalReceiptUnavailable?cause.message:'Could not open this paid receipt preview. Reload the original receipt.');}
    }}>Preview paid receipt</button>}
    {document&&<>
      <iframe title="Original paid receipt preview" ref={preview} srcDoc={document} sandbox="allow-same-origin allow-modals"
        onLoad={()=>setReady(true)} style={{display:'block',width:'100%',height:270,border:'1px solid',background:'white'}}/>
      <p>In your print dialog, select {paper} mm roll paper and 100% scale. Turn off page headers and footers if offered. The register cannot confirm paper was printed.</p>
      <button type="button" style={{...buttonStyles.secondary,minHeight:46}} disabled={!ready} onClick={()=>{
        setError('');
        try{
          const target=preview.current?.contentWindow;
          if(!target)throw new Error('Receipt preview unavailable');
          target.print();
        }catch{setError('Could not open the print dialog. Use Download original receipt for the text file.');}
      }}>Print paid receipt</button>
      <button type="button" style={{...buttonStyles.secondary,minHeight:46}} onClick={()=>{setDocument('');setReady(false);setError('');}}>Close receipt preview</button>
    </>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
