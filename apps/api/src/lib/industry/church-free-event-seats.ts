/** The original single-seat registration has no seatCount field. New household
 * registrations store a fixed anonymous party size; one named lead may be observed
 * and every companion remains unobserved. Corrupt values must never undercount. */
export function churchRegistrationSeatCount(data:Record<string,unknown>):number {
 const n=data.seatCount===undefined?1:data.seatCount;
 if(typeof n!=='number'||!Number.isSafeInteger(n)||n<1||n>6)throw Error('Invalid recorded event seat count.');
 return n;
}
