import type {CSSProperties} from 'react';
import {cardStyle,semantic} from '@/lib/design-tokens';

export type PetHouseholdAppointment={pet:string;date:string;localTime:string;status:string};
const statusLabel:Record<string,string>={booked:'Scheduled',arrived:'Checked in',completed:'Completed',
  cancelled:'Cancelled',no_show:'Did not attend'};
const style={
  wrapper:{padding:'clamp(12px, 3vw, 20px)',maxWidth:720,marginInline:'auto',minWidth:0},
  cards:{display:'grid',gap:10,listStyle:'none',padding:0},
  card:{...cardStyle,padding:'clamp(10px, 3vw, 16px)',display:'grid',gap:6,minWidth:0,overflowWrap:'anywhere'},
  quiet:{color:semantic.textMuted},
} satisfies Record<string,CSSProperties>;

// Staged only. No route, account bootstrap, URL navigation or API client.
export function PetHouseholdProjection({appointments}:{appointments:PetHouseholdAppointment[]}){
  return <section aria-label="My pet appointments" style={style.wrapper}>
    <h1>My pet appointments</h1>
    <p style={style.quiet}>Appointments for this household. Times are shown in the business’s local time.</p>
    {appointments.length===0?<p>No appointments are listed.</p>:<ul style={style.cards}>
      {appointments.map((visit,index)=><li key={index} style={style.card}>
        <strong>{visit.pet}</strong>
        <time dateTime={visit.date+'T'+visit.localTime}>{visit.date} at {visit.localTime}</time>
        <span>{statusLabel[visit.status]??'Status unavailable'}</span>
      </li>)}
    </ul>}
  </section>;
}
