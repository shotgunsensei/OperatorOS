import type {CSSProperties} from 'react';
import type {TorqueAssistStatus} from '@/lib/auth';
import {semantic,space} from '@/lib/design-tokens';

export default function TorqueShedCreditReadinessNotice({readiness,finished,platformAdmin,buttonStyle}:{
  readiness?:TorqueAssistStatus['purchaseReadiness'];finished:boolean;platformAdmin:boolean;buttonStyle:CSSProperties;
}){
  if(readiness?.ready)return null;
  return <div style={{color:semantic.accentDanger,marginTop:space.md}} data-testid="torque-credit-purchase-readiness">
    <strong>{readiness?.userMessage ?? (finished ? 'Credit pricing and checkout are unavailable. Nothing will be charged.' : 'Credit purchase readiness is being checked. Nothing will be charged.')}</strong>
    {platformAdmin ? <div style={{color:semantic.textMuted}}>
      {readiness?.administratorAction && <p>{readiness.administratorAction}</p>}
      <a href="https://app.operatoros.net/app/platform/credit-catalog" style={{...buttonStyle,display:'inline-flex',alignItems:'center',minHeight:44,textDecoration:'none'}}>Open platform credit checkout setup</a>
    </div> : <p style={{color:semantic.textMuted}}>Ask your OperatorOS platform administrator to review checkout setup, then refresh credits and pricing.</p>}
    {readiness?.code && <details style={{color:semantic.textMuted,marginTop:6}}><summary>Technical details</summary><code>{readiness.code}</code></details>}
  </div>;
}
