import { ArrowUpRight,Gamepad2 } from 'lucide-react';
import AppLogo from './AppLogo';
import { LUNCH_BREAK_PATH,SHADOW_DUCKS_ID,lunchBreakGames } from '../../../../packages/modules/lunch-break.js';

/** External free game discovery; never a tenant module, payment or SSO launch. */
export default function ShadowDucksDiscovery({surface='workspace'}:{surface?:string}){
  const game=lunchBreakGames().find(item=>item.id===SHADOW_DUCKS_ID);
  if(!game)return null;
  return (
    <a href={LUNCH_BREAK_PATH+'#'+game.id} data-testid={'shadow-ducks-discovery-'+surface}
      style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:12,padding:14,border:'1px solid #ffb07866',
        borderRadius:12,background:'#10142b',color:'#fff5dd',textDecoration:'none',minWidth:0,minHeight:64,boxSizing:'border-box'}}>
      {/* Actual project-owned promotional art, bundled locally; no external image request. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/app-brand/shadow-ducks-thumbnail.webp" alt="" loading="lazy" decoding="async"
        width={144} height={81} style={{flexShrink:0,width:144,maxWidth:'100%',height:'auto',borderRadius:8}}/>
      <AppLogo slug={game.id} name={game.name} size={38}/>
      <span style={{flex:'1 1 190px',minWidth:0}}>
        <small style={{display:'flex',alignItems:'center',gap:5,color:'#ffb078',fontWeight:750}}><Gamepad2 size={14} aria-hidden="true"/> LUNCH BREAK · GAME WEBSITE</small>
        <strong style={{display:'block',fontSize:17,marginTop:4,overflowWrap:'anywhere'}}>{game.name}</strong>
        <span style={{display:'block',fontSize:13,marginTop:4,color:'#d5d7e8'}}>A moonlit arcade hunt. Play from the free Lunch Break hub.</span>
      </span>
      <span style={{display:'inline-flex',alignItems:'center',gap:6,color:'#ffb078',fontWeight:700,fontSize:14}}>Open in Lunch Break <ArrowUpRight size={17} aria-hidden="true"/></span>
    </a>
  );
}
