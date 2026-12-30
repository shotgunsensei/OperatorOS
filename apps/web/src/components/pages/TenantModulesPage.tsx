'use client';

import {useEffect,useState} from 'react';
import { Boxes, Building2, UsersRound } from 'lucide-react';
import AppLogo from '@/components/AppLogo';
import CatalogAppArtwork from '@/components/CatalogAppArtwork';
import {getAppIdentity} from '@/lib/app-logos';
import styles from './TenantWorkdesk.module.css';
import { tenantApi, meApi } from '@/lib/auth';
import { EmptyState, ErrorState, LoadingState } from '../ExperiencePrimitives';

interface TenantModule {
  tenantModuleId: string;
  moduleId: string;
  moduleSlug: string | null;
  moduleName: string | null;
  category: string | null;
  status: string;
  source: string;
  allowAllMembers: boolean;
}

export default function TenantModulesPage() {
  const [items, setItems] = useState<TenantModule[]>([]);
  const [loading, setLoading] = useState(true);
  const [tenantId,setTenantId]=useState<string|null>(null);
  const [organization,setOrganization]=useState('');
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const me = await meApi.tenants();
        const current = me.current ?? me.tenants?.[0]?.id ?? null;
        if (!current) return;
        if (alive){setTenantId(current);setOrganization(me.tenants?.find((row:{id:string;name?:string})=>row.id===current)?.name??'');}
        const data = await tenantApi.listModules(current);
        if(!Array.isArray(data.modules))throw Error('Tool access unavailable');
        if(alive)setItems(data.modules);
      } catch {
        if (alive) { setItems([]); setLoadError(true); }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const stateLabel=(s:string)=>s==='enabled'?'Enabled':s==='purchased'?'Purchased':s==='trial'?'Trial':s==='beta'?'Beta':s==='disabled'?'Disabled':s?s.replaceAll('_',' '):'Not confirmed';
  return <div className={styles.workdesk} data-testid="page-tenant-modules">
    <header className={styles.hero}><div className={styles.heroCopy}><div className={styles.brandLine}><AppLogo slug="operatoros" name="OperatorOS" size={42}/><span>Organization administration</span></div><h1>Tool access</h1><p>Review recorded tools and organization-wide access settings. Manage individual members' access under Team members.</p><span className={styles.organization}><Building2 size={15} aria-hidden="true"/>{organization||(loading?'Checking organization…':'Organization not confirmed')}</span></div><img src="/app-brand/operatoros-thumbnail.webp" alt="" width={384} height={216} className={styles.heroArt}/></header>
    <section className={styles.metrics} aria-label="Loaded organization tool counts"><article><Boxes size={19} aria-hidden="true"/><span>Tool records returned</span><strong>{loading?'Checking…':loadError||!tenantId?'Unavailable':items.length}</strong></article><article><UsersRound size={19} aria-hidden="true"/><span>Organization-wide access settings</span><strong>{loading?'Checking…':loadError||!tenantId?'Unavailable':items.filter(m=>m.allowAllMembers).length}</strong></article></section>
    {loading?<div data-testid="modules-loading"><LoadingState label="Loading organization tools…"/></div>:loadError||!tenantId?<ErrorState title="Tool access is unavailable" description="Your organization’s access has not changed. Refresh the page and try again."/>:items.length===0?<div data-testid="modules-empty"><EmptyState title="No organization-wide tools yet" description="Browse available tools to see pricing and the next step."/></div>:<section className={styles.panel} aria-label="Recorded organization tools"><h2>Recorded organization tools</h2><p className={styles.hint}>The displayed status and access setting come from this organization’s tool records. They do not replace individual authorization or runtime availability.</p><div className={styles.moduleGrid}>
      {items.map(m=>{const slug=m.moduleSlug??m.moduleId,name=m.moduleName??m.moduleSlug??'Tool';const identity=getAppIdentity(slug);return <article key={m.tenantModuleId} data-testid={`row-module-${slug}`} className={styles.moduleCard} style={identity?{borderColor:identity.stroke}:undefined}>
        <CatalogAppArtwork slug={slug}/><div className={styles.moduleInfo}><AppLogo name={name} slug={slug} size={42}/><div className={styles.person}><strong>{name}</strong><small>{(m.category??'Business tool').replace(/[_-]/g,' ')}</small></div></div>
        <div className={styles.moduleTags}><span className={styles.badge} data-tone={['enabled','purchased','beta'].includes(m.status)?'good':'neutral'}>Recorded status: {stateLabel(m.status)}</span><span className={styles.badge}>{m.allowAllMembers?'Organization-wide setting':'Individual assignment setting'}</span></div>
        <p>{m.allowAllMembers?'Configured for all team members, subject to current tool and account access.':'Review each member’s exact tool assignment separately.'}</p>
      </article>;})}
    </div></section>}
  </div>;
}
