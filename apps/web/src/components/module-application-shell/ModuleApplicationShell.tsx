'use client';

import Link from 'next/link';
import * as Dialog from '@radix-ui/react-dialog';
import { getAppIdentity } from '@/lib/app-logos';
import ModulePageGuide from '@/components/module-shells/ModulePageGuide';
import ModuleWorkflowJourney from '@/components/module-shells/ModuleWorkflowJourney';
import { MODULE_WORKFLOW_JOURNEYS } from '@/lib/module-workflow-journey';
import { AlertTriangle, Ban, ChevronDown, CloudOff, Inbox, Menu, RefreshCcw, Search, X, type LucideIcon } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  canAccessModuleRoute,
  findActiveModuleRoute,
  isModuleRouteActive,
  normalizeModulePath,
  moduleThemeStyle,
  type ModuleRouteAccess,
  type ModuleRouteManifestGroup,
  type ModuleRouteManifestItem,
  type ModuleThemeTokens,
} from './contracts';
import styles from './ModuleApplicationShell.module.css';

export type ModuleShellState = 'ready' | 'loading' | 'empty' | 'error' | 'forbidden' | 'provider-disabled';

export interface ModuleShellClassNames {
  shell: string;
  workspace: string;
  sideRail: string;
  brand: string;
  contextChip: string;
  navGroup: string;
  navLabel: string;
  navLink: string;
  navLinkActive: string;
  railFooter: string;
  content: string;
  topbar: string;
  breadcrumbs: string;
  topActions: string;
  page: string;
  pageHeader: string;
  eyebrow: string;
  stateCard: string;
  mobileNav: string;
  mobileNavLink: string;
  mobileNavLinkActive: string;
}

export interface ModuleShellContextChip {
  label: string;
  value: string;
  title?: string;
  testId?: string;
}

export interface ModuleShellUtilityAction {
  label: string;
  href: string;
  icon: LucideIcon;
  testId?: string;
}

export interface ModuleApplicationShellProps<Capability extends string = string, Role extends string = string> {
  moduleId: string;
  helpModuleSlug?: string;
  moduleName: string;
  theme: ModuleThemeTokens;
  themeMode?: string;
  currentPath: string;
  navigation: readonly ModuleRouteManifestGroup<Capability, Role>[];
  access?: ModuleRouteAccess<Capability, Role>;
  brand: React.ReactNode;
  organization?: ModuleShellContextChip;
  accessContext?: ModuleShellContextChip;
  ecosystemHeader?: React.ReactNode;
  topActions?: React.ReactNode;
  breadcrumbContent?: React.ReactNode;
  utilityActions?: readonly ModuleShellUtilityAction[];
  page: {
    eyebrow: string;
    title: string;
    subtitle: string;
    actions?: React.ReactNode;
    detailLabel?: string;
  };
  state?: ModuleShellState;
  stateMessage?: string;
  onRetry?: () => void;
  children?: React.ReactNode;
  /** Primary workflow placed before supplemental art and help, in reading and focus order. */
  primaryContent?: React.ReactNode;
  classNames?: Partial<ModuleShellClassNames>;
  mobileNavigation?: 'drawer' | 'bottom';
  mobileItemIds?: readonly string[];
  collapsibleNavigation?: boolean;
  workflow?: React.ReactNode;
  testId?: string;
  contentId?: string;
  pageHeaderTestId?: string;
  dataAttributes?: Record<`data-${string}`, string>;
}

const defaultStateCopy: Record<Exclude<ModuleShellState, 'ready'>, { title: string; body: string }> = {
  loading: { title: 'Loading your workspace', body: 'Getting this section ready for you.' },
  empty: { title: 'Nothing here yet', body: 'Add your first item here, or choose another section to keep working.' },
  error: { title: 'This section could not load', body: 'Try again. The rest of the app is still available.' },
  forbidden: { title: 'You do not have access', body: 'Ask an organization owner or administrator if you need this section.' },
  'provider-disabled': { title: 'Connection needed', body: 'Connect the service required for this task, then try again. An organization owner or administrator may need to help.' },
};

const stateIcons = {
  loading: RefreshCcw,
  empty: Inbox,
  error: AlertTriangle,
  forbidden: Ban,
  'provider-disabled': CloudOff,
};

// Kept in module memory only: it distinguishes a client-side route transition
// from the first render without persisting navigation state outside the URL.
const lastRenderedRoutes = new Map<string, string>();

function classes(custom: Partial<ModuleShellClassNames> | undefined, key: keyof ModuleShellClassNames): string {
  return custom?.[key] || styles[key];
}

function ContextChip({ value }: { value: ModuleShellContextChip }) {
  return (
    <div className={styles.contextChip} data-testid={value.testId}>
      <span>{value.label}</span><strong title={value.title || value.value}>{value.value}</strong>
    </div>
  );
}

export default function ModuleApplicationShell<Capability extends string = string, Role extends string = string>(
  props: ModuleApplicationShellProps<Capability, Role>,
) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [filter, setFilter] = useState({ moduleId: props.moduleId, path: props.currentPath, value: '' });
  const filterInput = useRef<HTMLInputElement>(null);
  const contentHeading = useRef<HTMLElement>(null);
  const focusContentOnClose = useRef(false);
  const drawerIsOpen = useRef(false);
  drawerIsOpen.current = drawerOpen;
  const clearFilter = () => setFilter({ moduleId: props.moduleId, path: props.currentPath, value: '' });
  const changeDrawer = (open: boolean) => {
    focusContentOnClose.current = false;
    clearFilter();
    setDrawerOpen(open);
  };
  useEffect(() => {
    const query = window.matchMedia('(max-width: 760px)');
    const update = () => {
      // The mobile trigger disappears on desktop. A closing modal must not
      // restore focus to that hidden control after a breakpoint change.
      if (drawerIsOpen.current && !query.matches) focusContentOnClose.current = true;
      setIsMobile(query.matches);
      setDrawerOpen(false);
      setFilter(previous => ({ ...previous, value: '' }));
    };
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const access = props.access ?? {};
  const currentRoute = useMemo(
    () => findActiveModuleRoute(props.navigation, props.currentPath),
    [props.currentPath, props.navigation],
  );
  const routeForbidden = !!currentRoute && !canAccessModuleRoute(currentRoute, access);
  const effectiveState: ModuleShellState = routeForbidden ? 'forbidden' : (props.state ?? 'ready');
  const mobileMode = props.mobileNavigation ?? 'drawer';
  const moduleSlug = props.helpModuleSlug ?? props.moduleId;
  const collapsibleNavigation = props.collapsibleNavigation ?? Object.hasOwn(MODULE_WORKFLOW_JOURNEYS, moduleSlug);
  const useDrawer = mobileMode === 'drawer' || collapsibleNavigation;
  const allItems = useMemo(() => props.navigation.flatMap(group => group.items), [props.navigation]);
  const overviewRoute = allItems.find(item => item.status !== 'disabled' && canAccessModuleRoute(item, access));
  // Keep subordinate work surfaces free of masthead art, and don't mask missing/forbidden routes.
  const hero = effectiveState === 'ready' && !!currentRoute && currentRoute.id === overviewRoute?.id &&
    normalizeModulePath(props.currentPath) === normalizeModulePath(currentRoute.canonicalPath) &&
    moduleSlug !== 'torqueshed' ? getAppIdentity(moduleSlug)?.hero : undefined;
  const canFilter = allItems.length > 7;
  useEffect(() => {
    if (!canFilter) setFilter(previous => previous.value ? { ...previous, value: '' } : previous);
  }, [canFilter]);
  const filterValue = canFilter && filter.moduleId === props.moduleId && filter.path === props.currentPath ? filter.value : '';
  const filterTerms = filterValue.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const filtering = filterTerms.length > 0;
  const visibleGroups = props.navigation.map(group => ({
    ...group,
    items: filtering ? group.items.filter(item => {
      const text = `${group.label} ${item.label} ${item.mobileLabel ?? ''} ${item.breadcrumbLabel ?? ''}`.toLocaleLowerCase();
      return filterTerms.every(term => text.includes(term));
    }) : group.items,
  })).filter(group => group.items.length > 0);
  const matchingCount = visibleGroups.reduce((count, group) => count + group.items.length, 0);
  const mobileItems = props.mobileItemIds?.length
    ? allItems.filter(item => props.mobileItemIds?.includes(item.id))
    : allItems.slice(0, 5);

  useEffect(() => {
    setDrawerOpen(false);
    setFilter({ moduleId: props.moduleId, path: props.currentPath, value: '' });
    const previousPath = lastRenderedRoutes.get(props.moduleId);
    lastRenderedRoutes.set(props.moduleId, props.currentPath);
    if (previousPath && previousPath !== props.currentPath) {
      if (drawerIsOpen.current) focusContentOnClose.current = true;
      else contentHeading.current?.focus({ preventScroll: true });
    }
  }, [props.contentId, props.currentPath, props.moduleId]);


  const navigationItem = (item: ModuleRouteManifestItem<Capability, Role>, mobile = false) => {
    const active = isModuleRouteActive(item, props.currentPath);
    const permitted = canAccessModuleRoute(item, access);
    const unavailable = !permitted || item.status === 'disabled';
    const baseClass = mobile
      ? (props.classNames?.mobileNavLink ?? styles.navLink)
      : classes(props.classNames, 'navLink');
    const activeClass = mobile
      ? (props.classNames?.mobileNavLinkActive ?? styles.navLinkActive)
      : classes(props.classNames, 'navLinkActive');
    const content = (
      <>
        <item.icon size={mobile ? 19 : 17} aria-hidden="true" />
        <span>{mobile ? (item.mobileLabel || item.label) : item.label}</span>
        {(item.badge || item.status === 'attention') && <span className={styles.navBadge}>{item.badge || '!'}</span>}
      </>
    );
    if (unavailable) {
      return (
        <span
          key={item.id}
          className={`${baseClass} ${active ? activeClass : ''}`}
          aria-current={active ? 'page' : undefined}
          aria-disabled="true"
          title={!permitted ? 'Ask an organization owner or administrator for access.' : 'This section is not available yet.'}
          data-route-capability={item.requiredCapability || undefined}
          data-testid={`${props.moduleId}-${mobile ? 'mobile' : 'sidebar'}-${item.id}`}
        >
          {content}
        </span>
      );
    }
    return (
      <Link
        key={item.id}
        href={item.canonicalPath}
        className={`${baseClass} ${active ? activeClass : ''}`}
        aria-current={active ? 'page' : undefined}
        data-route-capability={item.requiredCapability || undefined}
        data-testid={`${props.moduleId}-${mobile ? 'mobile' : 'sidebar'}-${item.id}`}
        onClick={event => {
          // Modified clicks keep native new-tab/window behavior. A new route
          // closes only when currentPath changes, so interrupted navigation
          // never dismisses the menu prematurely.
          if (drawerOpen && normalizeModulePath(item.canonicalPath) === normalizeModulePath(props.currentPath) && !event.defaultPrevented
            && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
            focusContentOnClose.current = true;
            clearFilter();
            setDrawerOpen(false);
          }
        }}
      >
        {content}
      </Link>
    );
  };

  // A dialog role is valid on a generic container, not an aside landmark.
  const Rail = isMobile && useDrawer ? 'div' : 'aside';
  const sidebar = (
        <Rail
          className={`${classes(props.classNames, 'sideRail')} ${isMobile && useDrawer ? styles.sideRail : ''} ${drawerOpen && useDrawer ? styles.sideRailOpen : ''}`}
          data-testid={`${props.moduleId}-module-sidebar`}
          id={`${props.moduleId}-route-navigation`}
          style={moduleThemeStyle(props.theme)}
        >
          {isMobile && useDrawer && <>
            <Dialog.Title className="ops-visually-hidden">{props.moduleName} navigation</Dialog.Title>
            <Dialog.Close className={styles.utilityLink}>Close menu <X size={18} aria-hidden="true" /></Dialog.Close>
          </>}
          {props.brand}
          {props.organization && (props.classNames?.contextChip
            ? <div className={classes(props.classNames, 'contextChip')} data-testid={props.organization.testId}><span>{props.organization.label}</span><strong title={props.organization.title || props.organization.value}>{props.organization.value}</strong></div>
            : <ContextChip value={props.organization} />)}
          {canFilter && <div className={styles.navFilter} role="search" aria-label={`${props.moduleName} sections`}>
            <label htmlFor={`${props.moduleId}-section-filter`}>Find a section</label>
            <div className={styles.navFilterField}>
              <Search size={16} aria-hidden="true" />
              <input
                ref={filterInput}
                id={`${props.moduleId}-section-filter`}
                type="search"
                placeholder="Filter sections"
                autoComplete="off"
                spellCheck={false}
                value={filterValue}
                aria-describedby={`${props.moduleId}-section-filter-status`}
                onChange={event => setFilter({ moduleId: props.moduleId, path: props.currentPath, value: event.target.value })}
                onKeyDown={event => {
                  if (event.key === 'Escape' && filterValue && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    event.stopPropagation();
                    clearFilter();
                  }
                }}
              />
              {filterValue && <button type="button" aria-label="Clear section filter" onClick={() => { clearFilter(); filterInput.current?.focus(); }}><X size={16} aria-hidden="true" /></button>}
            </div>
            <p id={`${props.moduleId}-section-filter-status`} role="status" aria-live="polite" aria-atomic="true">
              {filtering ? `${matchingCount} ${matchingCount === 1 ? 'section matches' : 'sections match'}.` : `${allItems.length} sections`}
            </p>
          </div>}
          {filtering && matchingCount === 0 && <p className={styles.navEmpty}>Try a section name or clear the filter to browse all sections.</p>}
          {visibleGroups.map((group, index) => collapsibleNavigation && index > 0 && !filtering ? (
            <details className={styles.navDisclosure} key={`${group.id}:${props.currentPath}`} open={group.items.some(item => isModuleRouteActive(item, props.currentPath)) || undefined}>
              <summary><span>{group.label}</span><ChevronDown size={15} aria-hidden="true" /></summary>
              <nav className={classes(props.classNames, 'navGroup')} aria-label={`${props.moduleName} ${group.label.toLowerCase()} navigation`}>
                {group.items.map(item => navigationItem(item))}
              </nav>
            </details>
          ) : (
            <nav key={group.id} className={classes(props.classNames, 'navGroup')} aria-label={`${props.moduleName} ${group.label.toLowerCase()} navigation`}>
              <span className={classes(props.classNames, 'navLabel')}>{group.label}</span>
              {group.items.map(item => navigationItem(item))}
            </nav>
          ))}
          {props.accessContext && (
            <div className={classes(props.classNames, 'railFooter')}>
              {props.classNames?.contextChip
                ? <div className={classes(props.classNames, 'contextChip')} data-testid={props.accessContext.testId}><span>{props.accessContext.label}</span><strong>{props.accessContext.value}</strong></div>
                : <ContextChip value={props.accessContext} />}
            </div>
          )}
        </Rail>
  );

  const stateContent = effectiveState === 'ready' ? null : defaultStateCopy[effectiveState];
  const StateIcon = effectiveState === 'ready' ? null : stateIcons[effectiveState];

  return (
    <Dialog.Root open={drawerOpen} onOpenChange={changeDrawer}>
    <main
      className={`${classes(props.classNames, 'shell')} ${collapsibleNavigation ? styles.coreSuite : ''}`}
      style={moduleThemeStyle(props.theme)}
      data-module-theme={props.theme.id}
      data-theme={props.themeMode}
      data-testid={props.testId || `${props.moduleId}-module-shell`}
      {...props.dataAttributes}
    >
      <a className="ops-skip-link" href={`#${props.contentId || `${props.moduleId}-route-content`}`}>Skip to {props.moduleName} content</a>
      {props.ecosystemHeader}
      <div className={classes(props.classNames, 'workspace')}>

        {isMobile && useDrawer ? (
          <Dialog.Portal>
            <Dialog.Overlay className={styles.overlay} />
            <div className={classes(props.classNames, 'shell')} data-theme={props.themeMode} style={{ ...moduleThemeStyle(props.theme), display: 'contents' }}>
            <Dialog.Content asChild aria-describedby={undefined}
              onEscapeKeyDown={event => {
                if (event.isComposing) {
                  event.preventDefault();
                  return;
                }
                if (filterValue) {
                  event.preventDefault();
                  clearFilter();
                  filterInput.current?.focus();
                }
              }}
              onCloseAutoFocus={event => {
                if (focusContentOnClose.current) {
                  event.preventDefault();
                  focusContentOnClose.current = false;
                  contentHeading.current?.focus({ preventScroll: true });
                }
              }}
            >{sidebar}</Dialog.Content>
            </div>
          </Dialog.Portal>
        ) : sidebar}

        <div className={classes(props.classNames, 'content')}>
          <div className={classes(props.classNames, 'topbar')}>
            {useDrawer && (<Dialog.Trigger asChild>
              <button
                type="button"
                className={styles.drawerButton}
                aria-label={drawerOpen ? `Close ${props.moduleName} navigation` : `Open ${props.moduleName} navigation`}
                aria-controls={`${props.moduleId}-route-navigation`}
                aria-expanded={drawerOpen}

              >
                {drawerOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
              </button></Dialog.Trigger>
            )}
            <nav className={classes(props.classNames, 'breadcrumbs')} aria-label={`${props.moduleName} breadcrumb`}>
              {props.breadcrumbContent ?? (
                <><span>{props.moduleName}</span><span aria-hidden="true">/</span>
                  <strong aria-current="page">{props.page.detailLabel || currentRoute?.breadcrumbLabel || currentRoute?.label || props.page.title}</strong></>
              )}
            </nav>
            <div className={classes(props.classNames, 'topActions')}>
              {props.utilityActions?.map(action => (
                <Link key={action.label} href={action.href} className={styles.utilityLink} aria-label={action.label} data-testid={action.testId}>
                  <action.icon size={17} aria-hidden="true" /><span className="module-utility-label">{action.label}</span>
                </Link>
              ))}
              {props.topActions}
            </div>
          </div>

          <section className={classes(props.classNames, 'page')}>
            <header ref={contentHeading} id={props.contentId || `${props.moduleId}-route-content`} className={classes(props.classNames, 'pageHeader')} tabIndex={-1} data-testid={props.pageHeaderTestId}>
              <div>
                <div className={classes(props.classNames, 'eyebrow')}>{props.page.eyebrow}</div>
                <h1>{props.page.title}</h1>
                <p>{props.page.subtitle}</p>
              </div>
              {props.page.actions}
            </header>
            {effectiveState === 'ready' && props.primaryContent}
            {hero && <div className={styles.brandHero}><img src={hero} alt="" width={768} height={432} loading="lazy" decoding="async" /></div>}
            {effectiveState === 'ready' && <ModulePageGuide moduleSlug={props.helpModuleSlug ?? props.moduleId} routePath={props.currentPath} />}
            {effectiveState === 'ready' && (props.workflow ?? <ModuleWorkflowJourney moduleSlug={moduleSlug} path={props.currentPath} routes={allItems.filter(item => item.status !== 'disabled' && canAccessModuleRoute(item, access))} />)}
            {stateContent && StateIcon ? (
              <section className={classes(props.classNames, 'stateCard')} data-module-state={effectiveState} aria-busy={effectiveState === 'loading' || undefined} role={effectiveState === 'error' || effectiveState === 'forbidden' ? 'alert' : 'status'}>
                <div>
                  <StateIcon size={22} aria-hidden="true" />
                  <h2>{stateContent.title}</h2>
                  <p>{props.stateMessage || stateContent.body}</p>
                  {effectiveState === 'error' && props.onRetry && <button type="button" onClick={props.onRetry}>Retry</button>}
                </div>
              </section>
            ) : props.children}
          </section>
        </div>
      </div>

      {mobileMode === 'bottom' && (
        <nav className={classes(props.classNames, 'mobileNav')} aria-label={`${props.moduleName} mobile navigation`} data-testid={`${props.moduleId}-mobile-nav`}>
          {mobileItems.map(item => navigationItem(item, true))}
        </nav>
      )}
    </main>
    </Dialog.Root>
  );
}
