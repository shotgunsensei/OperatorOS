'use client';

import { useRef, useState } from 'react';
import type {FoodRegisterReceipt} from '@/lib/auth';
import { foodReceiptPrintDocument,type ReceiptPaper } from '@/lib/food-receipt-print';
import { buttonStyles } from '@/lib/design-tokens';

export default function FoodTruckReceiptPrint({receipt}:{receipt:FoodRegisterReceipt}) {
  const preview=useRef<HTMLIFrameElement>(null);
  const [paper,setPaper]=useState<ReceiptPaper>(58);
  const [document,setDocument]=useState('');
  const [ready,setReady]=useState(false);
  const [error,setError]=useState('');
  return <section aria-label="Print paid receipt" style={{display:'grid',gap:8}}>
    <label>Receipt paper
      <select value={paper} onChange={event=>{setPaper(event.target.value==='80'?80:58);setDocument('');setReady(false);setError('');}}>
        <option value={58}>58 mm</option><option value={80}>80 mm</option>
      </select>
    </label>
    {!document&&<button type="button" style={{...buttonStyles.secondary,minHeight:46}} onClick={()=>{
      setError('');setReady(false);
      try{setDocument(foodReceiptPrintDocument(receipt,paper));}
      catch{setError('This paid receipt could not be verified for printing. Reload the original receipt or download it instead.');}
    }}>Preview paid receipt</button>}
    {document&&<>
      <iframe title="Original paid receipt preview" ref={preview} srcDoc={document} sandbox="allow-same-origin allow-modals"
        onLoad={()=>setReady(true)} style={{display:'block',width:'100%',height:270,border:'1px solid',background:'white'}}/>
      <p>In your print dialog, select {paper} mm roll paper and 100% scale. Turn off page headers and footers if offered.</p>
      <button type="button" style={{...buttonStyles.secondary,minHeight:46}} disabled={!ready} onClick={()=>{
        setError('');
        try{
          const target=preview.current?.contentWindow;
          if(!target)throw new Error('Receipt preview unavailable');
          target.print();
        }catch{setError('Could not open the print dialog. Download the original receipt or try another browser.');}
      }}>Print paid receipt</button>
      <button type="button" style={{...buttonStyles.secondary,minHeight:46}} onClick={()=>{setDocument('');setReady(false);setError('');}}>Close receipt preview</button>
    </>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
