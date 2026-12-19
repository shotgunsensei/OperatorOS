'use client';

import {useState} from 'react';
import {buttonStyles,cardStyle,semantic,space} from '@/lib/design-tokens';
import {appointmentReminderPreview,type SampleBusinessAppointment} from './outcall-business-reminder-preview';

const sample:SampleBusinessAppointment={
 sample:true,source:'pet-service-manager',reference:'demo-appointment-01',revision:1,state:'booked',
 startsAt:'2027-01-08T15:00:00.000Z',channel:'sms',contactLabel:'Demo contact ••42',permission:'allowed',
};
const action={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};

export function OutCallBusinessReminderPreview(){
 const [current,setCurrent]=useState(sample);
 const [reviewed,setReviewed]=useState<SampleBusinessAppointment|null>(null);
 const result=reviewed?appointmentReminderPreview(reviewed,current):null;
 return <details style={{...cardStyle,marginBlock:space.lg,minWidth:0,overflowWrap:'anywhere'}}>
  <summary style={{minHeight:44,alignContent:'center'}}>Explore a business appointment reminder</summary>
  <section aria-label="Fictional business appointment reminder" style={{display:'grid',gap:space.sm}}>
   <strong>Fictional example · no sending or saving</strong>
   <p style={{margin:0,color:semantic.textMuted}}>See how a future business reminder could use an exact Pet Service Manager appointment. This uses sample data only, reads no live appointments, and is separate from verified-self callbacks.</p>
   <p style={{margin:0}}>Sample: Grooming appointment · {current.startsAt.slice(0,10)} at {current.startsAt.slice(11,16)} UTC · Revision {current.revision}</p>
   <div style={{display:'flex',flexWrap:'wrap',gap:space.sm}}>
    <button type="button" style={action} disabled={current.permission!=='allowed'} onClick={()=>setReviewed(current)}>
     {result?.state==='stale'?'Review changed sample appointment':'Preview sample reminder'}
    </button>
    <button type="button" style={action} disabled={current.revision>1} onClick={()=>setCurrent(previous=>({
     ...previous,revision:2,startsAt:'2027-01-08T16:30:00.000Z',
    }))}>Simulate appointment moving</button>
    <button type="button" style={action} disabled={current.permission==='denied'} onClick={()=>setCurrent(previous=>({...previous,permission:'denied'}))}>
     Simulate SMS permission removed
    </button>
    <button type="button" style={action} onClick={()=>{setCurrent(sample);setReviewed(null);}}>Reset sample</button>
   </div>
   {current.permission==='denied'?<p role="status" style={{margin:0}}>Preview withheld: this sample no longer has SMS permission.</p>:
    result?.state==='stale'?<p role="status" style={{margin:0}}>Preview withheld: the sample appointment changed. Review its current revision.</p>:
    result?.state==='preview'?<div role="status" aria-label="Sample reminder wording" style={{...cardStyle,padding:space.sm}}>
     <p>{result.source} · {result.reference} · Revision {result.revision}</p>
     <p>{result.channel} · {result.contactLabel} · Sample permission recorded</p>
     <blockquote style={{margin:0}}>{result.wording}</blockquote>
    </div>:null}
  </section>
 </details>;
}
