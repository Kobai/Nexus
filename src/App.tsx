import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useProjectStore } from './store/projectStore';
import { useSessionStore } from './store/sessionStore';
import { useTabStore } from './store/tabStore';
import { useTerminalStore } from './store/terminalStore';
import { useAttentionStore } from './store/attentionStore';
import { useActivityStore } from './store/activityStore';
import './store/themeStore';
import { base64ToBytes } from './utils/base64';
import { feedApprovalPromptDetector, clearApprovalPromptDetector } from './utils/approvalPromptDetector';
import { Sidebar } from './components/Sidebar';
import { MainWindow } from './components/MainWindow';
import { RightSidebar } from './components/RightSidebar';
import { Toaster } from './components/Toaster';
import { CommandPalette } from './components/CommandPalette';
import { AppData } from './types';

export default function App() {
  const { setProjects } = useProjectStore();
  const { setSessions, setActiveSession } = useSessionStore();
  const { setTabs } = useTabStore();
  const terminalStore = useTerminalStore();

  useEffect(() => {
    // Hydrate on mount
    invoke<AppData>('get_all_data').then((data) => {
      setProjects(data.projects);
      setSessions(data.sessions);
      setTabs(data.tabs);

      // Default active session: first session of first project
      if (data.projects.length > 0) {
        const firstProjectSessions = data.sessions.filter(
          (s) => s.project_id === data.projects[0].id,
        );
        if (firstProjectSessions.length > 0) {
          setActiveSession(firstProjectSessions[0].id);
        }
      }

      // Re-spawn PTYs for tabs that persisted across restart
      if (data.tabs.length > 0) {
        invoke('restore_ptys').catch(() => {});
      }
    });

    // Global PTY event listeners
    let unlistenOutput: (() => void) | undefined;
    let unlistenExit: (() => void) | undefined;

    listen<{ tab_id: string; data: string }>('pty-output', ({ payload }) => {
      const bytes = base64ToBytes(payload.data);
      terminalStore.write(payload.tab_id, bytes);
      useActivityStore.getState().noteOutput(payload.tab_id);

      // Flag the tab for attention only when Claude Code's own approval
      // prompt text shows up — not on generic terminal bells, which get
      // rung by all sorts of unrelated things (dev server output, shell
      // completion, background jobs...).
      if (feedApprovalPromptDetector(payload.tab_id, bytes)) {
        const { getSessionIdForTab, activeTabId } = useTabStore.getState();
        const sessionId = getSessionIdForTab(payload.tab_id);
        const isVisible =
          sessionId !== undefined &&
          sessionId === useSessionStore.getState().activeSessionId &&
          activeTabId[sessionId] === payload.tab_id;

        const { markAttention, clearAttention } = useAttentionStore.getState();
        if (isVisible) clearAttention(payload.tab_id);
        else markAttention(payload.tab_id);
      }
    }).then((f) => { unlistenOutput = f; });

    listen<{ tab_id: string }>('pty-exit', ({ payload }) => {
      const { unregisterTerminal } = useTerminalStore.getState();
      const { removeTab, getSessionIdForTab, tabs } = useTabStore.getState();
      const { removeSession } = useSessionStore.getState();

      const sessionId = getSessionIdForTab(payload.tab_id);
      unregisterTerminal(payload.tab_id);
      clearApprovalPromptDetector(payload.tab_id);
      useActivityStore.getState().forget(payload.tab_id);

      invoke('close_tab', { tabId: payload.tab_id }).catch(() => {});
      removeTab(payload.tab_id);

      // Check if this was the last tab in the session
      if (sessionId) {
        const remainingTabs = (tabs[sessionId] || []).filter(
          (t) => t.id !== payload.tab_id,
        );
        if (remainingTabs.length === 0) {
          invoke('stop_session', { id: sessionId }).catch(() => {});
          removeSession(sessionId);
        }
      }
    }).then((f) => { unlistenExit = f; });

    return () => {
      unlistenOutput?.();
      unlistenExit?.();
    };
  }, []);

  return (
    <div data-tauri-drag-region
      className="flex h-screen w-screen gap-2 px-2 pb-2 pt-[34px] overflow-hidden bg-cafe-canvas">
      <Sidebar />
      <MainWindow />
      <RightSidebar />
      <CommandPalette />
      <Toaster />
    </div>
  );
}
