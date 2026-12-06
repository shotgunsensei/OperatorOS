'use client';

import { useSyncExternalStore } from 'react';

type WorkspaceLayout = 'desktop' | 'standard';
const key = 'operatoros.workspaceLayout';
const signal = 'operatoros:workspace-layout-changed';
let sessionChoice: WorkspaceLayout | undefined;

function listen(notify: () => void) {
  window.addEventListener(signal, notify);
  window.addEventListener('storage', notify);
  return () => {
    window.removeEventListener(signal, notify);
    window.removeEventListener('storage', notify);
  };
}

function read(): WorkspaceLayout {
  if (sessionChoice) return sessionChoice;
  try { return window.localStorage.getItem(key) === 'standard' ? 'standard' : 'desktop'; }
  catch { return sessionChoice ?? 'desktop'; }
}

export function useWorkspaceLayout() {
  return useSyncExternalStore(listen, read, (): WorkspaceLayout => 'desktop');
}

export function setWorkspaceLayout(layout: WorkspaceLayout) {
  sessionChoice = undefined;
  try { window.localStorage.setItem(key, layout); } catch { sessionChoice = layout; }
  window.dispatchEvent(new Event(signal));
}
