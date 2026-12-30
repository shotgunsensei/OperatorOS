'use client';

import React, { useEffect, useState } from 'react';
import { UserPlus, Trash2, Mail, ShieldAlert, ChevronDown, ChevronRight, Boxes, Send, Link as LinkIcon, UsersRound, Building2, RefreshCw } from 'lucide-react';
import { colors } from '@/lib/design-tokens';
import { tenantApi, meApi } from '@/lib/auth';
import AppLogo from '@/components/AppLogo';
import styles from './TenantWorkdesk.module.css';

interface Member {
  membershipId: string;
  userId: string;
  email: string;
  name: string;
  role: 'owner' | 'admin' | 'member';
  status: string;
}
interface Invite {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
}
interface AccessRow {
  moduleId: string;
  moduleSlug: string | null;
  moduleName: string | null;
  tenantModuleStatus: string;
  allowAllMembers: boolean;
  accessLevel: 'none' | 'user' | 'manager';
}

const ACCESS_LEVELS: AccessRow['accessLevel'][] = ['none', 'user', 'manager'];

export default function TenantUsersPage() {
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [organization,setOrganization]=useState<string>('');
  const [loading,setLoading]=useState(true);
  const [tenantReadFailed,setTenantReadFailed]=useState(false);
  const [membersFailed,setMembersFailed]=useState(false);
  const [invitesFailed,setInvitesFailed]=useState(false);
  const [accessFailed,setAccessFailed]=useState<Record<string,boolean>>({});
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'owner' | 'admin' | 'member'>('member');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [status, setStatus] = useState<{ kind: 'ok' | 'warn'; message: string } | null>(null);
  // userId of the currently expanded module-access matrix (only one open at a
  // time to keep the row count manageable on narrow screens).
  const [expanded, setExpanded] = useState<string | null>(null);
  const [accessByUser, setAccessByUser] = useState<Record<string, AccessRow[]>>({});
  const [accessLoading, setAccessLoading] = useState<string | null>(null);

  const reload = async (id:string) => {
    setLoading(true);
    const [u,i]=await Promise.allSettled([tenantApi.listUsers(id),tenantApi.listInvites(id)]);
    const membersOk=u.status==='fulfilled'&&Array.isArray(u.value.users),invitesOk=i.status==='fulfilled'&&Array.isArray(i.value.invites);
    setMembers(membersOk&&u.status==='fulfilled'?u.value.users:[]);setMembersFailed(!membersOk);
    setInvites(invitesOk&&i.status==='fulfilled'?i.value.invites:[]);setInvitesFailed(!invitesOk);
    setLoading(false);
  };

  useEffect(()=>{let alive=true;
    void (async()=>{try{const me=await meApi.tenants();const current=me.current??me.tenants?.[0]?.id??null;if(!alive)return;
      setTenantId(current);setOrganization(me.tenants?.find((row:{id:string;name?:string})=>row.id===current)?.name??'');
      if(current)await reload(current);else setLoading(false);
    }catch{if(alive){setTenantReadFailed(true);setLoading(false);}}})();
    return()=>{alive=false;};
  },[]);

  function focusPanel(id:string){const section=document.getElementById(id);section?.focus({preventScroll:true});section?.scrollIntoView({block:'start',behavior:'auto'});}
  const submitInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenantId) return;
    setErr(null);
    setStatus(null);
    setBusy(true);
    try {
      const res = await tenantApi.createInvite(tenantId, email.trim(), role) as
        { invite?: unknown; emailDelivery?: { ok: boolean; provider: string } };
      const delivery = res?.emailDelivery;
      if (!delivery) {
        setStatus({ kind: 'ok', message: 'Invite created.' });
      } else if (delivery.ok && delivery.provider === 'resend') {
        setStatus({ kind: 'ok', message: 'Invite created and email sent.' });
      } else if (delivery.ok && delivery.provider === 'test') {
        setStatus({ kind: 'warn', message: 'Email delivery is not active here. Use Copy link to share this invite securely.' });
      } else {
        setStatus({ kind: 'warn', message: 'The invitation was created, but the email could not be sent. Use Copy link to share it securely.' });
      }
      setEmail('');
      await reload(tenantId);
    } catch (e: unknown) {
      setErr('We could not create the invitation. No team access was added. Check the email address and try again.');
    } finally {
      setBusy(false);
    }
  };

  const changeRole = async (userId: string, next: Member['role']) => {
    if (!tenantId) return;
    try {
      await tenantApi.updateUser(tenantId, userId, next);
      await reload(tenantId);
    } catch (e: any) {
      window.alert('We could not change this role. Existing access is unchanged. Refresh and try again.');
    }
  };

  const removeMember = async (userId: string) => {
    if (!tenantId) return;
    if (!confirm('Remove this member from the organization?')) return;
    try {
      await tenantApi.removeUser(tenantId, userId);
      await reload(tenantId);
    } catch (e: any) {
      window.alert('We could not remove this team member. Their existing access is unchanged. Refresh and try again.');
    }
  };

  const revokeInvite = async (inviteId: string) => {
    if (!tenantId) return;
    try {
      await tenantApi.revokeInvite(tenantId, inviteId);
      await reload(tenantId);
    } catch {}
  };

  const [resendingId, setResendingId] = useState<string | null>(null);
  const [resendMsg, setResendMsg] = useState<{ id: string; text: string; ok: boolean } | null>(null);
  // Task #66: copy-link fallback for invite delivery.
  const [copyingId, setCopyingId] = useState<string | null>(null);
  const copyInviteLink = async (inviteId: string) => {
    if (!tenantId) return;
    setCopyingId(inviteId);
    setResendMsg(null);
    try {
      const r = await tenantApi.getInviteLink(tenantId, inviteId);
      const url: string = r?.acceptUrl ?? '';
      if (!url) throw new Error('No acceptUrl returned');
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        // Best-effort fallback for environments without the async clipboard API.
        const ta = document.createElement('textarea');
        ta.value = url; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); } finally { document.body.removeChild(ta); }
      }
      setResendMsg({ id: inviteId, ok: true, text: 'Invite link copied to clipboard.' });
    } catch (e: any) {
      setResendMsg({ id: inviteId, ok: false, text: 'We could not copy the invitation link. Try again in a moment.' });
    } finally {
      setCopyingId(null);
    }
  };
  const resendInvite = async (inviteId: string) => {
    if (!tenantId) return;
    setResendingId(inviteId);
    setResendMsg(null);
    try {
      const r = await tenantApi.resendInvite(tenantId, inviteId);
      setResendMsg({ id: inviteId, ok: true, text: 'Invitation email sent.' });
    } catch (e: any) {
      setResendMsg({ id: inviteId, ok: false, text: 'We could not resend the invitation email. The existing invitation link still works.' });
    } finally {
      setResendingId(null);
    }
  };

  const toggleExpand = async (userId: string) => {
    if (!tenantId) return;
    if (expanded === userId) { setExpanded(null); return; }
    setExpanded(userId);
    if (!accessByUser[userId]||accessFailed[userId]) {
      setAccessLoading(userId);setAccessFailed(prev=>({...prev,[userId]:false}));
      try {
        const r = await tenantApi.getUserModuleAccess(tenantId, userId);
        if(!Array.isArray(r.grid))throw Error('Tool access unavailable');
        setAccessByUser(prev => ({ ...prev, [userId]: r.grid }));
      } catch {
        setAccessFailed(prev=>({...prev,[userId]:true}));
        setAccessByUser(prev=>{const next={...prev};delete next[userId];return next;});
      } finally {
        setAccessLoading(null);
      }
    }
  };

  const setAccess = async (userId: string, slug: string, level: AccessRow['accessLevel']) => {
    if (!tenantId) return;
    try {
      await tenantApi.setUserModuleAccess(tenantId, userId, slug, level);
      const r = await tenantApi.getUserModuleAccess(tenantId, userId);
      if(!Array.isArray(r.grid))throw Error('Tool access unavailable');
      setAccessByUser(prev => ({ ...prev, [userId]: r.grid }));
      setAccessFailed(prev=>({...prev,[userId]:false}));
    } catch (e: any) {
      setAccessFailed(prev=>({...prev,[userId]:true}));
      setAccessByUser(prev=>{const next={...prev};delete next[userId];return next;});
      window.alert('We could not confirm the current tool access. Close and reopen the access panel before trying again.');
    }
  };

  return (
    <div className={styles.workdesk} data-testid="page-tenant-users">
      <header className={styles.hero}><div className={styles.heroCopy}><div className={styles.brandLine}><AppLogo slug="operatoros" name="OperatorOS" size={42}/><span>Organization administration</span></div><h1>Team members</h1><p>Invite people, review exact membership responsibility and manage each person's existing tool access.</p><span className={styles.organization}><Building2 size={15} aria-hidden="true"/>{organization|| (loading?'Checking organization…':'Organization not confirmed')}</span></div><img src="/app-brand/operatoros-thumbnail.webp" alt="" width={384} height={216} className={styles.heroArt}/></header>
      <section aria-label="Loaded membership and invitation counts" className={styles.metrics}>
        <article><UsersRound size={19} aria-hidden="true"/><span>Team records returned</span><strong>{loading?'Checking…':tenantReadFailed||membersFailed||!tenantId?'Unavailable':members.length}</strong></article>
        <article><Mail size={19} aria-hidden="true"/><span>Pending invitations returned</span><strong>{loading?'Checking…':tenantReadFailed||invitesFailed||!tenantId?'Unavailable':invites.length}</strong></article>
      </section>
      <nav aria-label="Team administration panels" className={styles.nav}><button type="button" onClick={()=>focusPanel('team-invite-panel')}><UserPlus size={16} aria-hidden="true"/> Invite</button><button type="button" onClick={()=>focusPanel('team-current-panel')}><UsersRound size={16} aria-hidden="true"/> Current team</button><button type="button" onClick={()=>focusPanel('team-pending-panel')}><Mail size={16} aria-hidden="true"/> Pending invites</button>{tenantId&&<button type="button" disabled={loading||busy} onClick={()=>void reload(tenantId)}><RefreshCw size={16} aria-hidden="true"/> Refresh records</button>}</nav>
      {(tenantReadFailed||!tenantId&&!loading)&&<p className={styles.warning} role="alert">The current organization is not available. Return to your authorized organization and reopen this desk.</p>}
      {/* Invite form */}
      <section id="team-invite-panel" tabIndex={-1} className={styles.panel} aria-labelledby="team-invite-heading">
        <h2 id="team-invite-heading" style={{ fontSize: 16, fontWeight: 600, margin: '0 0 12px', color: '#fff', display: 'flex', alignItems: 'center', gap: 8 }}>
          <UserPlus size={16} color={colors.accent} /> Invite a member
        </h2>
        <p className={styles.hint}>Choose an email and responsibility. Sending an invitation does not by itself create an active team membership.</p><form onSubmit={submitInvite} className={styles.inviteForm}>
          <label className="ops-visually-hidden" htmlFor="team-invite-email">Email address</label>
          <input
            id="team-invite-email"
            data-testid="input-invite-email"
            type="email"
            required
            placeholder="someone@example.com"
            value={email}
            onChange={e => setEmail(e.target.value)}
            style={{
              flex: '1 1 240px', minHeight: 44, padding: '8px 12px', borderRadius: 6,
              border: `1px solid ${colors.border}`, background: colors.bg,
              color: colors.text, fontSize: 13,
            }}
          />
          <select
            aria-label="Responsibility level"
            data-testid="select-invite-role"
            value={role}
            onChange={e => setRole(e.target.value as any)}
            style={{
              minHeight: 44, padding: '8px 12px', borderRadius: 6,
              border: `1px solid ${colors.border}`, background: colors.bg,
              color: colors.text, fontSize: 13,
            }}
          >
            <option value="member">Team member</option>
            <option value="admin">Administrator</option>
            <option value="owner">Owner</option>
          </select>
          <button
            data-testid="button-send-invite"
            type="submit"
            disabled={busy||!tenantId||loading}
            style={{
              minHeight: 44, padding: '8px 16px', borderRadius: 6, border: 'none',
              background: colors.accent, color: '#fff', cursor: busy ? 'wait' : 'pointer',
              fontSize: 13, fontWeight: 600,
            }}
          >Send invite</button>
        </form>
        {err && (
          <div data-testid="text-invite-error" style={{ color: colors.accentRed, fontSize: 12, marginTop: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
            <ShieldAlert size={12} /> {err}
          </div>
        )}
        {status && (
          <div data-testid={`text-invite-status-${status.kind}`}
               style={{
                 color: status.kind === 'ok' ? colors.accentGreen : colors.accentYellow,
                 fontSize: 12, marginTop: 8,
               }}>
            {status.message}
          </div>
        )}
      </section>

      {/* Members */}
      <section id="team-current-panel" tabIndex={-1} className={styles.panel} aria-labelledby="team-current-heading">
          <h2 id="team-current-heading">Current team</h2><p className={styles.hint}>Open a member’s tool access to review their exact assignments separately from their organization role.</p>
        <div style={{ background: colors.bgSecondary, border: `1px solid ${colors.border}`, borderRadius: 12, overflow: 'hidden' }}>
          {loading?<p role="status" className={styles.hint}>Loading team records…</p>:membersFailed||tenantReadFailed||!tenantId?<p role="alert" className={styles.warning}>Team records unavailable. Refresh before reviewing membership.</p>:members.length === 0 ? (
            <div style={{ padding: 16, color: colors.textMuted, fontSize: 13 }} data-testid="members-empty">No members yet.</div>
          ) : members.map(m => {
            const isOpen = expanded === m.userId;
            const grid = accessByUser[m.userId];
            return (
              <div key={m.userId} style={{ borderTop: `1px solid ${colors.border}` }}>
                <div
                  data-testid={`row-member-${m.userId}`}
                  className={styles.memberRow}
                >
                  <button
                    data-testid={`button-expand-access-${m.userId}`}
                    onClick={() => toggleExpand(m.userId)}
                    title="Show tool access"
                    aria-label={`${isOpen ? 'Hide' : 'Show'} tool access for ${m.name || m.email}`} aria-expanded={isOpen}
                    style={{
                      background: 'none', border: 'none', cursor: 'pointer',
                      color: isOpen ? colors.accent : colors.textMuted, padding: 7,minWidth:44,minHeight:44,justifyContent:'center',
                      display: 'flex', alignItems: 'center',
                    }}
                  >
                    {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                  <div className={styles.person}><strong>{m.name||m.email}</strong><small>{m.email}</small><span className={styles.badge} data-tone={m.status==='active'?'good':'neutral'}>Account: {m.status||'Unconfirmed'}</span></div>
                  <select
                    data-testid={`select-role-${m.userId}`} aria-label={`Responsibility level for ${m.name||m.email}`}
                    value={m.role}
                    onChange={e => changeRole(m.userId, e.target.value as any)}
                    style={{
                      padding: '6px 10px', borderRadius: 6,minHeight:44, minWidth:0,
                      border: `1px solid ${colors.border}`, background: colors.bg,
                      color: colors.text, fontSize: 12,
                    }}
                  >
                    <option value="member">Team member</option>
                    <option value="admin">Administrator</option>
                    <option value="owner">Owner</option>
                  </select>
                  <button
                    data-testid={`button-remove-${m.userId}`}
                    onClick={() => removeMember(m.userId)}
                    aria-label={`Remove ${m.name || m.email} from this organization`}
                    style={{
                      padding: 6,minHeight:44,minWidth:44,justifyContent:'center',borderRadius: 6, border: `1px solid ${colors.border}`,
                      background: 'transparent', color: colors.accentRed, cursor: 'pointer',
                      display: 'flex', alignItems: 'center',
                    }}
                  ><Trash2 size={14} /></button>
                </div>

                {isOpen && (
                  <div
                    data-testid={`access-matrix-${m.userId}`}
                    className={styles.accessMatrix}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: colors.textMuted, fontSize: 12, margin: '4px 0 8px' }}>
                      <Boxes size={12} /> Tool access
                    </div>
                    {accessLoading === m.userId && !grid ? (
                      <div style={{ color: colors.textMuted, fontSize: 12 }}>Loading\u2026</div>
                    ) : accessFailed[m.userId]?<p role="alert" className={styles.warning}>Tool access unavailable. Close and reopen this member before trying again.</p>: !grid || grid.length === 0 ? (
                      <div style={{ color: colors.textMuted, fontSize: 12 }} data-testid={`access-empty-${m.userId}`}>
                        No tools are enabled for this organization.
                      </div>
                    ) : (
                      <div style={{ display: 'grid', gap: 6 }}>
                        {grid.map(g => (
                          <div
                            key={g.moduleId}
                            data-testid={`access-row-${m.userId}-${g.moduleSlug}`}
                            className={styles.toolRow}
                          >
                            <AppLogo slug={g.moduleSlug??g.moduleId} name={g.moduleName??g.moduleSlug??'Tool'} size={34}/><div className={styles.person}><strong>{g.moduleName??g.moduleSlug??g.moduleId}</strong><small>Organization tool: {g.tenantModuleStatus||'Unconfirmed'}</small>
                              {g.allowAllMembers && (
                                <span style={{ marginLeft: 8, fontSize: 10, color: colors.accent }}>
                                  available to everyone
                                </span>
                              )}
                            </div>
                            <select
                              data-testid={`select-access-${m.userId}-${g.moduleSlug}`}
                              aria-label={`${g.moduleName ?? 'Tool'} access for ${m.name || m.email}`}
                              value={g.accessLevel}
                              onChange={e => g.moduleSlug && setAccess(m.userId, g.moduleSlug, e.target.value as AccessRow['accessLevel'])}
                              disabled={!g.moduleSlug}
                              style={{
                                padding: '4px 8px',minHeight:44,minWidth:0,borderRadius: 6,
                                border: `1px solid ${colors.border}`,
                                background: colors.bg, color: colors.text, fontSize: 11,
                              }}
                            >
                              {ACCESS_LEVELS.map(lvl => (
                                <option key={lvl} value={lvl}>{lvl === 'none' ? 'No access' : lvl === 'user' ? 'Use tool' : 'Manage tool'}</option>
                              ))}
                            </select>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Pending invites */}
      <section id="team-pending-panel" tabIndex={-1} className={styles.panel} aria-labelledby="team-pending-heading">
        <h2 id="team-pending-heading">Pending invites</h2><p className={styles.hint}>Review the recorded invitations, role and expiry. Copy links only for the intended recipient.</p>
        <div style={{ background: colors.bgSecondary, border: `1px solid ${colors.border}`, borderRadius: 12, overflow: 'hidden' }}>
          {loading?<p role="status" className={styles.hint}>Loading invitations…</p>:invitesFailed||tenantReadFailed||!tenantId?<p role="alert" className={styles.warning}>Invitation records unavailable. Refresh before reviewing.</p>:invites.length === 0 ? (
            <div style={{ padding: 16, color: colors.textMuted, fontSize: 13 }} data-testid="invites-empty">
              No pending invites.
            </div>
          ) : invites.map(i => (
            <div
              key={i.id}
              data-testid={`row-invite-${i.id}`}
              className={styles.inviteRow}
            >
              <Mail size={14} color={colors.textMuted} />
              <div className={styles.person}><strong>{i.email}</strong><small>Expires {i.expiresAt&&Number.isFinite(Date.parse(i.expiresAt))?new Date(i.expiresAt).toLocaleString():'not confirmed'}</small></div>
              <span style={{
                fontSize: 11, padding: '2px 8px', borderRadius: 999,
                border: `1px solid ${colors.border}`, color: colors.textMuted,
              }}>{i.role}</span>
              {resendMsg && resendMsg.id === i.id && (
                <span
                  data-testid={`text-resend-status-${i.id}`}
                  style={{
                    fontSize: 11,
                    color: resendMsg.ok ? colors.accent : colors.accentRed,
                  }}
                >{resendMsg.text}</span>
              )}
              <button
                data-testid={`button-copy-link-${i.id}`}
                onClick={() => copyInviteLink(i.id)}
                disabled={copyingId === i.id}
                title="Copy invite link to clipboard"
                style={{
                  padding: '4px 10px',minHeight:44,borderRadius: 6, border: `1px solid ${colors.border}`,
                  background: 'transparent', color: colors.text,
                  cursor: copyingId === i.id ? 'wait' : 'pointer', fontSize: 12,
                  display: 'inline-flex', alignItems: 'center', gap: 4,
                }}
              >
                <LinkIcon size={12} />
                {copyingId === i.id ? 'Copying…' : 'Copy link'}
              </button>
              <button
                data-testid={`button-resend-${i.id}`}
                onClick={() => resendInvite(i.id)}
                disabled={resendingId === i.id}
                title="Resend invite email"
                style={{
                  padding: '4px 10px',minHeight:44,borderRadius: 6, border: `1px solid ${colors.border}`,
                  background: 'transparent', color: colors.accent,
                  cursor: resendingId === i.id ? 'wait' : 'pointer', fontSize: 12,
                  display: 'inline-flex', alignItems: 'center', gap: 4,
                }}
              >
                <Send size={12} />
                {resendingId === i.id ? 'Sending…' : 'Resend'}
              </button>
              <button
                data-testid={`button-revoke-${i.id}`}
                onClick={() => revokeInvite(i.id)}
                style={{
                  padding: '4px 8px',minHeight:44,minWidth:0,borderRadius: 6, border: `1px solid ${colors.border}`,
                  background: 'transparent', color: colors.accentRed, cursor: 'pointer', fontSize: 12,
                }}
              >Revoke</button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
