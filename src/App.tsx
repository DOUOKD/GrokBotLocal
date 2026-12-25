import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import type { Bot, EffortTier, EngineStatus, GitDiffInfo, Message, Panel, Routine, Settings, Task, UpdateState } from './types';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { Chat } from './components/Chat';
import type { WbTab } from './components/WorkbenchModal';
import {
  FluidDrawer,
  FluidModal,
  FluidPresence,
  installGlobalButtonRipple,
  triggerThemeViewTransition
} from './components/NotionMotion';
import { SilentDialogHost, silentConfirm } from './components/SilentDialog';
import { BentoToastHost, BentoTooltipHost, emitToast } from './components/BentoOverlayHost';

const DetailsPanel = lazy(() => import('./components/Panels').then((m) => ({ default: m.DetailsPanel })));
const LibraryPanel = lazy(() => import('./components/Panels').then((m) => ({ default: m.LibraryPanel })));
const UsagePanel = lazy(() => import('./components/Panels').then((m) => ({ default: m.UsagePanel })));
const ComputerPanel = lazy(() => import('./components/Panels').then((m) => ({ default: m.ComputerPanel })));
const AgentDiscoveryModal = lazy(() => import('./components/Modals').then((m) => ({ default: m.AgentDiscoveryModal })));
const CommandPaletteModal = lazy(() => import('./components/Modals').then((m) => ({ default: m.CommandPaletteModal })));
const GroupModal = lazy(() => import('./components/Modals').then((m) => ({ default: m.GroupModal })));
const NewBotModal = lazy(() => import('./components/Modals').then((m) => ({ default: m.NewBotModal })));
const RoutineModal = lazy(() => import('./components/Modals').then((m) => ({ default: m.RoutineModal })));
const SettingsModal = lazy(() => import('./components/Modals').then((m) => ({ default: m.SettingsModal })));
const TutorialModal = lazy(() => import('./components/Modals').then((m) => ({ default: m.TutorialModal })));
const GatewayModal = lazy(() => import('./components/GatewayModal').then((m) => ({ default: m.GatewayModal })));
const WorkbenchModal = lazy(() => import('./components/WorkbenchModal').then((m) => ({ default: m.WorkbenchModal })));
const LocalModelsModal = lazy(() => import('./components/LocalModelsModal').then((m) => ({ default: m.LocalModelsModal })));
import type { LmTab } from './components/LocalModelsModal';

export interface BotDraft {
  text: string;
  attachments: string[];
}

export default function App() {
  const [bots, setBots] = useState<Bot[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, Message[]>>({});
  const [tasks, setTasks] = useState<Task[]>([]);
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [engines, setEngines] = useState<EngineStatus | null>(null);
  const [dataDir, setDataDir] = useState('');
  const [drafts, setDrafts] = useState<Record<string, BotDraft>>({});
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [panel, setPanel] = useState<Panel>(() => {
    const p = new URLSearchParams(window.location.search).get('panel');
    if (p === 'none') return null;
    if (p === 'details' || p === 'library' || p === 'usage' || p === 'computer') return p as Panel;
    try {
      const saved = window.localStorage.getItem('grokbot:lastPanel');
      if (saved === 'details' || saved === 'library' || saved === 'usage' || saved === 'computer') return saved as Panel;
    } catch (e) {}
    return null;
  });
  const [settingsOpen, setSettingsOpen] = useState(
    () => new URLSearchParams(window.location.search).get('settings') === '1'
  );
  const [settingsTab, setSettingsTab] = useState<'general' | 'engine' | 'providers' | 'voice' | 'about'>(() => {
    const t = new URLSearchParams(window.location.search).get('settingsTab');
    return t === 'engine' || t === 'providers' || t === 'voice' || t === 'about' ? t : 'general';
  });
  const openSettingsTab = (tab: 'general' | 'engine' | 'providers' | 'voice' | 'about' = 'general') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };
  const [newBotOpen, setNewBotOpen] = useState(false);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [gatewayOpen, setGatewayOpen] = useState(false);
  const [workbenchOpen, setWorkbenchOpen] = useState(() => {
    const q = new URLSearchParams(window.location.search).get('workbench');
    return Boolean(q);
  });
  const workbenchInitialTab = useMemo<WbTab | undefined>(() => {
    const q = new URLSearchParams(window.location.search).get('workbench');
    return q === 'overview' || q === 'orbit' || q === 'probe' || q === 'stats' || q === 'upgrade' ? (q as WbTab) : undefined;
  }, []);
  const [localModelsOpen, setLocalModelsOpen] = useState(() => {
    const q = new URLSearchParams(window.location.search).get('localmodels');
    return Boolean(q);
  });
  const localModelsInitialTab = useMemo<LmTab | undefined>(() => {
    const q = new URLSearchParams(window.location.search).get('localmodels');
    return q === 'assets' || q === 'pull' || q === 'tune' ? (q as LmTab) : undefined;
  }, []);
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('grokbot:sidebarCollapsed') === '1';
    } catch {
      return false;
    }
  });
  const [groupModal, setGroupModal] = useState<{ open: boolean; group: Bot | null }>({
    open: false,
    group: null
  });
  const [routineModal, setRoutineModal] = useState<{ open: boolean; routine: Routine | null }>({
    open: false,
    routine: null
  });
  const [errorToast, setErrorToast] = useState<string | null>(null);
  const [updateState, setUpdateState] = useState<UpdateState | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const toastTimerRef = useRef<number | null>(null);

  const showError = (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err || '操作失败');
    setErrorToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setErrorToast(null), 4500);
  };

  const runSafe = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (err) {
      showError(err);
      return undefined;
    }
  };

  const activeBot = bots.find((b) => b.id === activeId) || null;
  const activeThreadId = activeBot?.activeThreadId || activeBot?.id || null;
  const activeIdRef = useRef<string | null>(null);
  const activeThreadIdRef = useRef<string | null>(null);
  const unreadSeenRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    activeIdRef.current = activeId;
    if (activeId) {
      setUnread((prev) => (prev[activeId] ? { ...prev, [activeId]: 0 } : prev));
      try {
        window.localStorage.setItem('grokbot:lastActiveId', activeId);
      } catch (e) {}
    }
  }, [activeId]);

  useEffect(() => {
    activeThreadIdRef.current = activeThreadId;
  }, [activeThreadId]);

  useEffect(() => {
    try {
      if (panel) window.localStorage.setItem('grokbot:lastPanel', panel);
      else window.localStorage.removeItem('grokbot:lastPanel');
    } catch (e) {}
  }, [panel]);

  useEffect(() => {
    (async () => {
      try {
        const [bs, ts, rs, st, en, dd] = await Promise.all([
          api.bots.list(),
          api.tasks.list(),
          api.routines.list(),
          api.settings.get(),
          api.engines.status(),
          api.app.dataDir()
        ]);
        api.update?.state?.().then((u: UpdateState) => u && setUpdateState(u)).catch(() => {});
        setBots(bs);
        setTasks(ts);
        setRoutines(rs);
        setSettings(st);
        setEngines(en);
        setDataDir(dd);
        if (st && st.tutorialCompleted === false && !new URLSearchParams(window.location.search).get('screenshot') && !new URLSearchParams(window.location.search).get('workbench') && !new URLSearchParams(window.location.search).get('settings')) {
          setTutorialOpen(true);
        }
        const sorted = [...bs].sort((a: Bot, b: Bot) => Number(!!b.pinned) - Number(!!a.pinned));
        const first = sorted.find((b: Bot) => !b.hidden) || sorted[0];
        const wanted = new URLSearchParams(window.location.search).get('active');
        let savedId = '';
        try {
          savedId = window.localStorage.getItem('grokbot:lastActiveId') || '';
        } catch (e) {}
        const selected =
          (wanted && bs.find((b: Bot) => b.name === wanted)) ||
          (savedId && bs.find((b: Bot) => b.id === savedId && !b.hidden)) ||
          bs.find((b: Bot) => b.kind !== 'group' && b.engine === 'claude' && !b.hidden) ||
          first;
        if (selected) setActiveId(selected.id);
      } catch (err) {
        showError(err);
      }
    })();
  }, []);

  useEffect(() => {
    if (!activeId || !activeThreadId || messages[activeThreadId]) return;
    api.messages
      .list(activeId, activeThreadId)
      .then((list: Message[]) => {
        setMessages((m) => ({ ...m, [activeThreadId]: list }));
      })
      .catch(showError);
  }, [activeId, activeThreadId, messages]);

  useEffect(() => {
    const off = api.onEvent((e: any) => {
      if (e.type === 'message:new' || e.type === 'message:update') {
        const bucketId = e.threadId || e.message?.threadId || e.botId;
        setMessages((prev) => {
          const list = prev[bucketId] ? [...prev[bucketId]] : [];
          const idx = list.findIndex((x) => x.id === e.message.id);
          if (idx >= 0) list[idx] = e.message;
          else list.push(e.message);
          return { ...prev, [bucketId]: list };
        });
        const m: Message | undefined = e.message;
        if (
          m &&
          m.role === 'bot' &&
          e.botId !== activeIdRef.current &&
          (m.kind === 'approval' || m.status === 'done' || m.status === 'error') &&
          !unreadSeenRef.current.has(`${m.id}:${m.status}`)
        ) {
          unreadSeenRef.current.add(`${m.id}:${m.status}`);
          setUnread((prev) => ({ ...prev, [e.botId]: (prev[e.botId] || 0) + 1 }));
        }
      } else if (e.type === 'task:update') {
        setTasks((prev) => {
          const idx = prev.findIndex((t) => t.id === e.task.id);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = e.task;
            return next;
          }
          return [e.task, ...prev];
        });
      } else if (e.type === 'messages:replace') {
        const bucketId = e.threadId || e.botId;
        setMessages((prev) => ({ ...prev, [bucketId]: e.messages || [] }));
      } else if (e.type === 'bot:update') {
        setBots((prev) => prev.map((b) => (b.id === e.bot.id ? e.bot : b)));
      } else if (e.type === 'update:state' && e.update) {
        setUpdateState(e.update);
        if (e.update.phase === 'available' || e.update.phase === 'downloaded') setUpdateDismissed(false);
      }
    });
    return off;
  }, []);

  const urlTheme = useMemo(
    () => new URLSearchParams(window.location.search).get('theme') as Settings['theme'] | null,
    []
  );
  const rawTheme = urlTheme || settings?.theme || 'bento';
  useEffect(() => {
    const apply = () => {
      const sysDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      let resolved: 'bento' | 'soot' | 'ivory' | 'ios' | 'ios-dark' = 'bento';
      if (rawTheme === 'bento' || rawTheme === 'light' || (rawTheme as string) === 'notion') resolved = 'bento';
      else if (rawTheme === 'soot' || rawTheme === 'dark') resolved = 'soot';
      else if (rawTheme === 'ivory') resolved = 'ivory';
      else if (rawTheme === 'ios') resolved = 'ios';
      else if (rawTheme === 'ios-dark') resolved = 'ios-dark';
      else resolved = sysDark ? 'soot' : 'bento';

      const dark = resolved === 'soot' || resolved === 'ios-dark';
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      document.documentElement.dataset.palette = resolved;
      document.documentElement.dataset.platform = api?.platform || 'win32';
      api?.window?.setTitleBarTheme?.(dark)?.catch?.(() => {});
    };
    apply();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [rawTheme]);

  useEffect(() => installGlobalButtonRipple(), []);

  // Pre-warm lazy modal/drawer chunks during idle so first click opens at native Hz with zero Suspense flash
  useEffect(() => {
    const id = window.setTimeout(() => {
      import('./components/Panels').catch(() => {});
      import('./components/Modals').catch(() => {});
      import('./components/GatewayModal').catch(() => {});
      import('./components/WorkbenchModal').catch(() => {});
    }, 1100);
    return () => window.clearTimeout(id);
  }, []);

  const visibleBots = useMemo(
    () => bots.filter((b) => !b.hidden).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned)),
    [bots]
  );

  const [navDir, setNavDir] = useState<1 | -1>(1);
  const selectBot = (id: string) => {
    if (id && id !== activeId) {
      const oldIdx = visibleBots.findIndex((b) => b.id === activeId);
      const newIdx = visibleBots.findIndex((b) => b.id === id);
      if (oldIdx >= 0 && newIdx >= 0) {
        setNavDir(newIdx >= oldIdx ? 1 : -1);
      }
    }
    setActiveId(id);
  };

  const toggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('grokbot:sidebarCollapsed', next ? '1' : '0');
      } catch {}
      return next;
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        setGroupModal({ open: true, group: null });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebar();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === '/' || e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        setCmdOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setNewBotOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (visibleBots[idx]) {
          e.preventDefault();
          setActiveId(visibleBots[idx].id);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visibleBots]);

  const botMessages = useMemo(
    () => (activeThreadId ? messages[activeThreadId] || [] : []),
    [messages, activeThreadId]
  );
  const botTasks = useMemo(() => {
    if (!activeId) return [];
    const ownIds = new Set(tasks.filter((t) => t.botId === activeId).map((t) => t.id));
    return tasks.filter(
      (t) => t.botId === activeId || t.hostBotId === activeId || (t.parentId && ownIds.has(t.parentId))
    );
  }, [tasks, activeId]);
  const threadTasks = useMemo(() => {
    if (!activeId || !activeThreadId) return botTasks;
    return botTasks.filter(
      (t) => t.threadId === activeThreadId || (!t.threadId && activeThreadId === activeId)
    );
  }, [botTasks, activeId, activeThreadId]);
  const botRoutines = useMemo(
    () => (activeId ? routines.filter((r) => r.botId === activeId) : []),
    [routines, activeId]
  );
  const currentTask = useMemo(() => {
    return (
      threadTasks.find((t) => t.status === 'running') ||
      threadTasks.find((t) => t.status === 'needs_approval') ||
      threadTasks[0]
    );
  }, [threadTasks]);
  const sidebarDrafts = useMemo(() => {
    const out: Record<string, BotDraft> = {};
    for (const b of bots) {
      const tid = b.activeThreadId || b.id;
      const d = drafts[tid] || drafts[b.id];
      if (d) out[b.id] = d;
    }
    return out;
  }, [bots, drafts]);

  const refreshRoutines = async () => setRoutines(await api.routines.list());

  const createBot = async (data: Partial<Bot>) => {
    const bot = await api.bots.create(data);
    setBots((prev) => [bot, ...prev]);
    setMessages((prev) => ({ ...prev, [bot.id]: [] }));
    setActiveId(bot.id);
    setNewBotOpen(false);
  };

  const saveGroup = async (data: Partial<Bot>) => {
    if (groupModal.group) {
      const updated = await api.bots.update(groupModal.group.id, data);
      setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    } else {
      const grp = await api.bots.createGroup(data);
      setBots((prev) => [grp, ...prev]);
      setMessages((prev) => ({ ...prev, [grp.id]: [] }));
      setActiveId(grp.id);
    }
    setGroupModal({ open: false, group: null });
  };

  const updateBot = async (id: string, patch: Partial<Bot>) => {
    const bot = await api.bots.update(id, patch);
    setBots((prev) => prev.map((b) => (b.id === id ? bot : b)));
  };

  const updateBotModel = async (payload: {
    botId: string;
    threadId?: string | null;
    scope?: 'bot' | 'thread' | 'group';
    model?: string | null;
    effort?: EffortTier;
    memberId?: string | null;
    syncToGlobal?: boolean;
  }) => {
    const res = await api.bots.updateModel(payload);
    if (res?.bot || res?.syncedBot) {
      setBots((prev) =>
        prev.map((b) => {
          if (res.bot && b.id === res.bot.id) return res.bot;
          if (res.syncedBot && b.id === res.syncedBot.id) return res.syncedBot;
          return b;
        })
      );
    }
  };

  const applyGroupPreset = async (payload: {
    botId: string;
    threadId?: string | null;
    scope?: 'group' | 'thread';
    mode: 'default' | 'speed' | 'balanced' | 'deep';
  }) => {
    const res = await api.bots.applyGroupPreset(payload);
    if (res?.bot) {
      setBots((prev) => prev.map((b) => (b.id === res.bot.id ? res.bot : b)));
    }
  };

  const resetBotSession = async (id: string, threadId?: string | null) => {
    const bot = await api.bots.resetSession(id, threadId || undefined);
    setBots((prev) => prev.map((b) => (b.id === id ? bot : b)));
  };

  const createThread = async (
    botId: string,
    opts?: { title?: string; workdir?: string | null; switchTo?: boolean }
  ) => {
    const res = await api.bots.createThread(botId, opts);
    if (res?.bot) {
      setBots((prev) => prev.map((b) => (b.id === botId ? res.bot : b)));
      if (res.thread?.id) {
        setMessages((prev) => ({ ...prev, [res.thread.id]: prev[res.thread.id] || [] }));
      }
    }
    return res;
  };

  const selectThread = async (botId: string, threadId: string) => {
    const res = await api.bots.selectThread(botId, threadId);
    if (res?.bot) {
      setBots((prev) => prev.map((b) => (b.id === botId ? res.bot : b)));
    }
  };

  const renameThread = async (botId: string, threadId: string, title: string) => {
    const res = await api.bots.renameThread(botId, threadId, title);
    if (res?.bot) {
      setBots((prev) => prev.map((b) => (b.id === botId ? res.bot : b)));
    }
  };

  const removeThread = async (botId: string, threadId: string) => {
    const res = await api.bots.removeThread(botId, threadId);
    if (res?.bot) {
      setBots((prev) => prev.map((b) => (b.id === botId ? res.bot : b)));
      setMessages((prev) => {
        const next = { ...prev };
        delete next[threadId];
        return next;
      });
    }
  };

  const deleteBot = async (id: string) => {
    await api.bots.remove(id);
    const next = bots.filter((b) => b.id !== id);
    setBots(next);
    if (activeId === id) setActiveId(next.find((b) => !b.hidden)?.id || null);
  };

  const saveRoutine = async (data: Partial<Routine>) => {
    if (routineModal.routine) await api.routines.update(routineModal.routine.id, data);
    else await api.routines.create(data);
    await refreshRoutines();
    setRoutineModal({ open: false, routine: null });
  };

  const updateAutonomyMode = async (mode: 'plan' | 'safe' | 'auto') => {
    const next = await api.settings.update({ autonomyMode: mode });
    setSettings(next);
  };

  const updateGlobalWorkdir = async (dir: string) => {
    const next = await api.settings.update({ globalWorkdir: dir });
    setSettings(next);
  };

  const handleRollbackDiff = async (botId: string, messageId: string, diff: GitDiffInfo, threadId?: string | null) => {
    const bucketId = threadId || botId;
    await api.git.rollback({ botId, threadId: bucketId, messageId, cwd: diff.cwd, checkpoint: diff.checkpoint });
    setMessages((prev) => ({
      ...prev,
      [bucketId]: (prev[bucketId] || []).map((m) =>
        m.id === messageId && m.gitDiff ? { ...m, gitDiff: { ...m.gitDiff, rolledBack: true } } : m
      )
    }));
  };

  const saveSettings = async (patch: Partial<Settings>) => {
    const isThemeOnly = Object.keys(patch).length === 1 && patch.theme !== undefined;
    const next = await api.settings.update(patch);
    setSettings(next);
    if (!isThemeOnly) {
      setSettingsOpen(false);
      emitToast('设置已保存并生效', 'ok');
    }
    api.engines.status().then(setEngines);
  };

  const changeThemeSmooth = (nextTheme: Settings['theme'], point?: { x: number; y: number }) => {
    triggerThemeViewTransition(() => {
      setSettings((prev) => (prev ? { ...prev, theme: nextTheme } : prev));
    }, point);
    runSafe(() => api.settings.update({ theme: nextTheme }).then(setSettings));
  };

  const fallbackToEngine = async (engine: Bot['engine'], promptText: string) => {
    const target =
      bots.find((b) => b.kind !== 'group' && b.engine === engine && !b.hidden) ||
      bots.find((b) => b.kind !== 'group' && b.engine === engine);
    if (!target) return;
    setActiveId(target.id);
    if (promptText && promptText.trim()) {
      await api.messages.send(target.id, promptText.trim());
    }
  };

  if (!settings) {
    return (
      <div className="boot">
        <div className="boot-blob" />
        <h1>GrokBot Local</h1>
        <p>正在载入本地数据…</p>
      </div>
    );
  }

  return (
    <div className="app">
      <TopBar
        engines={engines}
        tasks={tasks}
        theme={rawTheme}
        panel={panel}
        hasActiveBot={Boolean(activeBot)}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={toggleSidebar}
        onThemeChange={changeThemeSmooth}
        onPanelChange={setPanel}
        onOpenCommandPalette={() => setCmdOpen(true)}
        onOpenWorkbench={() => setWorkbenchOpen(true)}
        onOpenLocalModels={() => setLocalModelsOpen(true)}
        onOpenGateway={() => setGatewayOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />
      <div className="app-body">
      <Sidebar
        bots={bots}
        activeId={activeId}
        tasks={tasks}
        engines={engines}
        unread={unread}
        drafts={sidebarDrafts}
        collapsed={sidebarCollapsed}
        theme={rawTheme}
        onThemeChange={(next) => changeThemeSmooth(next)}
        onSelect={selectBot}
        onNew={() => setNewBotOpen(true)}
        onNewGroup={() => setGroupModal({ open: true, group: null })}
        onManageGroup={(group) => setGroupModal({ open: true, group })}
        onUpdate={updateBot}
        onDelete={deleteBot}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenCommandPalette={() => setCmdOpen(true)}
        onOpenDiscovery={() => setDiscoverOpen(true)}
        onOpenGateway={() => setGatewayOpen(true)}
        onOpenWorkbench={() => setWorkbenchOpen(true)}
        onOpenLocalModels={() => setLocalModelsOpen(true)}
      />

      {activeBot ? (
        <Chat
          bot={activeBot}
          activeThreadId={activeThreadId || activeBot.id}
          allBots={bots}
          navDirection={navDir}
          allTasks={tasks}
          engines={engines}
          customEngines={settings?.customEngines || []}
          messages={botMessages}
          task={currentTask}
          panel={panel}
          draft={drafts[activeThreadId || activeBot.id]}
          onDraftChange={(next) =>
            setDrafts((prev) => ({ ...prev, [activeThreadId || activeBot.id]: next }))
          }
          onPanel={setPanel}
          onSend={(text, replyTo) =>
            runSafe(() => api.messages.send(activeBot.id, text, replyTo, activeThreadId))
          }
          onManageGroup={() => setGroupModal({ open: true, group: activeBot })}
          onStopAll={() => runSafe(() => api.tasks.cancelBot(activeBot.id, activeThreadId))}
          autonomyMode={settings.autonomyMode || 'safe'}
          onAutonomyChange={(mode) => runSafe(() => updateAutonomyMode(mode))}
          onEditAndResend={(messageId, newText) =>
            runSafe(() => api.messages.editAndResend(activeBot.id, messageId, newText, activeThreadId))
          }
          onCompact={() => runSafe(() => api.messages.compact(activeBot.id, activeThreadId))}
          onSaveMemory={(text) =>
            runSafe(async () => {
              const updated = await api.memory.add(activeBot.id, 'fact', text, {
                scope: 'project',
                workdir: activeBot.workdir || null,
                threadId: activeThreadId
              });
              setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
            })
          }
          onRollbackDiff={(messageId, diff) =>
            runSafe(() => handleRollbackDiff(activeBot.id, messageId, diff, activeThreadId))
          }
          onFallbackToEngine={(engine, promptText) => runSafe(() => fallbackToEngine(engine, promptText))}
          onSelectBot={(id) => setActiveId(id)}
          onStartRoundtable={(input) =>
            runSafe(() =>
              api.roundtable.start({
                botId: activeBot.id,
                threadId: activeThreadId,
                question: input.question,
                participantIds: input.participantIds,
                rounds: input.rounds,
                mode: input.mode
              })
            )
          }
          onAddRound={(messageId, focus) =>
            runSafe(() =>
              api.roundtable.addRound({
                botId: activeBot.id,
                threadId: activeThreadId,
                messageId,
                focus
              })
            )
          }
          onAdoptRoundtable={(messageId, targetName, round) =>
            runSafe(() =>
              api.roundtable.adopt({
                botId: activeBot.id,
                threadId: activeThreadId,
                messageId,
                targetName,
                round
              })
            )
          }
          onRetry={(messageId) => runSafe(() => api.messages.retry(activeBot.id, messageId, activeThreadId))}
          onResetSession={() => runSafe(() => resetBotSession(activeBot.id, activeThreadId))}
          onCreateThread={(opts) => runSafe(() => createThread(activeBot.id, opts))}
          onSelectThread={(tid) => runSafe(() => selectThread(activeBot.id, tid))}
          onRenameThread={(tid, title) => runSafe(() => renameThread(activeBot.id, tid, title))}
          onRemoveThread={(tid) => runSafe(() => removeThread(activeBot.id, tid))}
          onStop={(taskId) => runSafe(() => api.tasks.cancel(taskId))}
          onApprove={(taskId) => runSafe(() => api.tasks.approve(taskId))}
          onReject={(taskId) => runSafe(() => api.tasks.reject(taskId))}
          onAnswer={(messageId, label) =>
            runSafe(() => api.messages.answerChoice(activeBot.id, messageId, label, activeThreadId))
          }
          onUpdateBot={(patch) => runSafe(() => updateBot(activeBot.id, patch))}
          onUpdateBotModel={(payload) => runSafe(() => updateBotModel(payload))}
          onApplyGroupPreset={(payload) => runSafe(() => applyGroupPreset(payload))}
          onOpenSettings={() => openSettingsTab('general')}
          onOpenVoiceSettings={() => openSettingsTab('voice')}
          onOpenWorkbench={() => setWorkbenchOpen(true)}
          onOpenLocalModels={() => setLocalModelsOpen(true)}
          onOpenCommandPalette={() => setCmdOpen(true)}
        />
      ) : (
        <section className="main">
          <div className="empty">
            <h2>还没有 Bot</h2>
            <p>点左上角「新建 Bot」开始。</p>
          </div>
        </section>
      )}

      <FluidDrawer
        open={Boolean(panel && activeBot)}
        activeKey={panel}
        tabOrder={['details', 'library', 'usage', 'computer']}
        onClose={() => setPanel(null)}
      >
      <Suspense fallback={null}>
      {panel === 'details' && activeBot ? (
        <DetailsPanel
          bot={activeBot}
          allBots={bots}
          customEngines={settings?.customEngines || []}
          activeThreadId={activeThreadId || activeBot.id}
          routines={botRoutines}
          tasks={botTasks}
          onClose={() => setPanel(null)}
          onUpdate={(patch) => updateBot(activeBot.id, patch)}
          onUpdateBot={(botId, patch) => updateBot(botId, patch)}
          onSelectBot={selectBot}
          onOpenSettings={() => setSettingsOpen(true)}
          onUpdateModel={(payload) => runSafe(() => updateBotModel(payload))}
          onApplyPreset={(payload) => runSafe(() => applyGroupPreset(payload))}
          onResetSession={() => resetBotSession(activeBot.id, activeThreadId)}
          onNewRoutine={() => setRoutineModal({ open: true, routine: null })}
          onEditRoutine={(r) => setRoutineModal({ open: true, routine: r })}
          onRunRoutine={(r) => api.routines.runNow(r.id)}
          onDeleteRoutine={async (r) => {
            const ok = await silentConfirm({
              title: '删除例程',
              message: `确认永久删除「${r.name}」吗？`,
              confirmLabel: '删除',
              danger: true
            });
            if (ok) {
              await api.routines.remove(r.id);
              refreshRoutines();
            }
          }}
          onToggleRoutine={async (r, enabled) => {
            await api.routines.update(r.id, { enabled });
            refreshRoutines();
          }}
        />
      ) : null}

      {panel === 'library' && activeBot ? (
        <LibraryPanel tasks={botTasks} onClose={() => setPanel(null)} />
      ) : null}

      {panel === 'usage' && activeBot ? (
        <UsagePanel onClose={() => setPanel(null)} />
      ) : null}

      {panel === 'computer' && activeBot ? (
        <ComputerPanel
          engines={engines}
          tasks={tasks}
          workdir={activeBot.workdir}
          globalWorkdir={settings.globalWorkdir}
          onSetGlobalWorkdir={(dir) => runSafe(() => updateGlobalWorkdir(dir))}
          onClose={() => setPanel(null)}
        />
      ) : null}
      </Suspense>
      </FluidDrawer>
      </div>

      <Suspense fallback={null}>
      <FluidModal open={cmdOpen}>
      {cmdOpen ? (
        <CommandPaletteModal
          bots={bots}
          autonomyMode={settings.autonomyMode || 'safe'}
          onClose={() => setCmdOpen(false)}
          onSelectBot={setActiveId}
          onNewGroup={() => setGroupModal({ open: true, group: null })}
          onNewBot={() => setNewBotOpen(true)}
          onAutonomyChange={(mode) => runSafe(() => updateAutonomyMode(mode))}
          onCompact={() => {
            if (activeBot) runSafe(() => api.messages.compact(activeBot.id, activeThreadId));
          }}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenTutorial={() => setTutorialOpen(true)}
        />
      ) : null}
      </FluidModal>

      <FluidModal open={newBotOpen}>
      {newBotOpen ? (
        <NewBotModal
          onClose={() => setNewBotOpen(false)}
          onCreate={createBot}
          onEnginesChanged={() => {
            api.settings.get().then(setSettings).catch(() => {});
            api.engines.status().then(setEngines).catch(() => {});
          }}
          customEngines={settings?.customEngines || []}
        />
      ) : null}
      </FluidModal>

      <FluidModal open={groupModal.open}>
      {groupModal.open ? (
        <GroupModal
          allBots={bots}
          group={groupModal.group}
          onClose={() => setGroupModal({ open: false, group: null })}
          onSave={(data) => runSafe(() => saveGroup(data))}
        />
      ) : null}
      </FluidModal>

      <FluidModal open={Boolean(routineModal.open && activeBot)}>
      {routineModal.open && activeBot ? (
        <RoutineModal
          botId={activeBot.id}
          routine={routineModal.routine}
          onClose={() => setRoutineModal({ open: false, routine: null })}
          onSave={saveRoutine}
        />
      ) : null}
      </FluidModal>

      <FluidModal open={settingsOpen}>
      {settingsOpen ? (
        <SettingsModal
          settings={settings}
          engines={engines}
          dataDir={dataDir}
          initialTab={settingsTab}
          onClose={() => setSettingsOpen(false)}
          onSave={(patch) => runSafe(() => saveSettings(patch))}
          onCustomEnginesChanged={(list) => setSettings((s) => (s ? { ...s, customEngines: list } : s))}
          onBotsRefresh={() => api.bots.list().then(setBots)}
          onEnginesRefresh={() => api.engines.status().then(setEngines).catch(() => {})}
          onOpenDiscovery={() => setDiscoverOpen(true)}
          onOpenTutorial={() => setTutorialOpen(true)}
          onOpenGateway={() => setGatewayOpen(true)}
        />
      ) : null}
      </FluidModal>

      <FluidModal open={gatewayOpen}>
      {gatewayOpen ? (
        <GatewayModal
          customEngines={settings?.customEngines || []}
          onClose={() => setGatewayOpen(false)}
        />
      ) : null}
      </FluidModal>

      <FluidModal open={workbenchOpen}>
      {workbenchOpen ? (
        <WorkbenchModal
          bots={bots}
          messages={messages}
          tasks={tasks}
          engines={engines}
          onSelectBot={setActiveId}
          onUpdateBot={(botId, patch) => runSafe(() => updateBot(botId, patch))}
          initialTab={workbenchInitialTab}
          onClose={() => setWorkbenchOpen(false)}
        />
      ) : null}
      </FluidModal>

      <FluidModal open={localModelsOpen}>
      {localModelsOpen ? (
        <LocalModelsModal
          bots={bots}
          customEngines={settings?.customEngines || []}
          initialTab={localModelsInitialTab}
          onBindSuccess={(res) => {
            if (Array.isArray(res.bots)) setBots(res.bots);
            if (res.settings) setSettings(res.settings);
            if (res.bot?.id) selectBot(res.bot.id);
            api.engines.status().then(setEngines).catch(() => {});
            setLocalModelsOpen(false);
          }}
          onClose={() => setLocalModelsOpen(false)}
        />
      ) : null}
      </FluidModal>

      <FluidModal open={tutorialOpen}>
      {tutorialOpen ? (
        <TutorialModal
          onClose={() => {
            setTutorialOpen(false);
            if (settings && !settings.tutorialCompleted) {
              runSafe(() => api.settings.update({ tutorialCompleted: true }).then(setSettings));
            }
          }}
          onOpenDiscovery={() => setDiscoverOpen(true)}
        />
      ) : null}
      </FluidModal>

      <FluidModal open={discoverOpen}>
      {discoverOpen ? (
        <AgentDiscoveryModal
          onClose={() => setDiscoverOpen(false)}
          onApplied={(res) => {
            if (res?.bots) setBots(res.bots);
            if (res?.settings) setSettings(res.settings);
            if (res?.mainBotId) setActiveId(res.mainBotId);
            api.engines.status().then(setEngines).catch(() => {});
          }}
        />
      ) : null}
      </FluidModal>
      </Suspense>

      <SilentDialogHost />

      <FluidPresence
        present={Boolean(
          updateState &&
            !updateDismissed &&
            (updateState.phase === 'available' ||
              updateState.phase === 'downloading' ||
              updateState.phase === 'downloaded')
        )}
        exitMs={190}
        className="nm-floating-toast-bottom"
      >
        {updateState ? (
          <div
            style={{
              position: 'fixed',
              bottom: 20,
              right: 20,
              zIndex: 9998,
              width: 340,
              background: 'var(--card, #ffffff)',
              color: 'var(--text, #18181b)',
              border: '1px solid var(--border, #e4e4e7)',
              borderRadius: 14,
              padding: '14px 16px',
              boxShadow: '0 12px 32px rgba(0,0,0,0.16)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8
            }}
          >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <strong style={{ fontSize: 13 }}>
              {updateState.phase === 'downloaded'
                ? `🚀 v${updateState.latestVersion} 已准备就绪`
                : `✨ 发现新版本 v${updateState.latestVersion}`}
            </strong>
            <button
              type="button"
              onClick={() => setUpdateDismissed(true)}
              style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 14, color: 'inherit' }}
            >
              ×
            </button>
          </div>
          {updateState.releaseNotes ? (
            <div style={{ fontSize: 12, opacity: 0.8, lineHeight: 1.45 }}>{updateState.releaseNotes}</div>
          ) : null}
          {updateState.phase === 'downloading' ? (
            <div>
              <div style={{ fontSize: 12, marginBottom: 4 }}>
                {updateState.totalBytes > 0
                  ? `正在下载安装包… ${updateState.percent || 0}%`
                  : `正在下载安装包… ${((updateState.downloadedBytes || 0) / 1048576).toFixed(1)} MB`}
              </div>
              <div style={{ height: 6, borderRadius: 999, background: 'rgba(128,128,128,0.2)', overflow: 'hidden' }}>
                <div
                  style={{
                    height: '100%',
                    width: `${updateState.percent || 0}%`,
                    background: '#16a34a',
                    transition: 'width 150ms ease'
                  }}
                />
              </div>
            </div>
          ) : null}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 2 }}>
            {updateState.phase === 'downloading' ? (
              <button type="button" className="btn-ghost slim" onClick={() => api.update.cancel()}>
                取消下载
              </button>
            ) : updateState.phase === 'downloaded' ? (
              <button type="button" className="btn-primary slim" onClick={() => api.update.install()}>
                立即重启一键更新
              </button>
            ) : (
              <>
                <button type="button" className="btn-ghost slim" onClick={() => setUpdateDismissed(true)}>
                  稍后再说
                </button>
                <button type="button" className="btn-primary slim" onClick={() => api.update.download()}>
                  立即一键更新
                </button>
              </>
            )}
          </div>
        </div>
        ) : null}
      </FluidPresence>

      <FluidPresence present={Boolean(errorToast)} exitMs={180} className="nm-floating-toast-top">
        {errorToast ? (
          <div
            role="alert"
            style={{
              position: 'fixed',
              top: 58,
              right: 20,
              zIndex: 9999,
              maxWidth: 420,
              background: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#991b1b',
              padding: '10px 14px',
              borderRadius: 12,
              fontSize: 13,
              boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
              display: 'flex',
              alignItems: 'center',
              gap: 10
            }}
          >
            <span style={{ flex: 1, wordBreak: 'break-word' }}>{errorToast}</span>
            <button
              type="button"
              onClick={() => setErrorToast(null)}
              style={{
                border: 'none',
                background: 'transparent',
                color: '#991b1b',
                cursor: 'pointer',
                fontSize: 14,
                padding: 0
              }}
            >
              ✕
            </button>
          </div>
        ) : null}
      </FluidPresence>
      <BentoTooltipHost />
      <BentoToastHost />
    </div>
  );
}
