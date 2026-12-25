const { app, BrowserWindow, Notification, Tray, Menu, nativeImage, screen, session } = require('electron');
const path = require('path');
const fs = require('fs');
const store = require('./store.cjs');
const tasks = require('./tasks.cjs');
const scheduler = require('./scheduler.cjs');
const ipc = require('./ipc.cjs');
const gateway = require('./gateway.cjs');
const updater = require('./updater.cjs');
const antigravitySync = require('./antigravitySync.cjs');
const voice = require('./voice.cjs');

// 默认开启 GPU 硬件加速以匹配显示器最高刷新率（120Hz/144Hz/240Hz）；仅显式传入 --software-gpu 时回退软渲染。
if (process.argv.includes('--software-gpu')) {
  app.disableHardwareAcceleration();
} else {
  app.commandLine.appendSwitch('enable-gpu-rasterization');
}

function getMaxDisplayHz() {
  try {
    const displays = screen.getAllDisplays();
    let maxHz = 60;
    for (const d of displays) {
      const hz = Number(d && d.displayFrequency);
      if (Number.isFinite(hz) && hz > maxHz) maxHz = hz;
    }
    return Math.max(60, Math.min(360, Math.round(maxHz)));
  } catch (e) {
    return 60;
  }
}

function syncMaxFrameRate() {
  if (!win || win.isDestroyed()) return;
  try {
    const hz = getMaxDisplayHz();
    win.webContents.setFrameRate(hz);
  } catch (e) {}
}

const devUrl = process.env.VITE_DEV_SERVER_URL;
let win = null;
let tray = null;
let quitting = false;

function syncWindowProgress() {
  if (!win || win.isDestroyed()) return;
  try {
    const allTasks = store.listTasks();
    const running = allTasks.filter((t) => t.status === 'running' || t.status === 'queued');
    const approvals = allTasks.filter((t) => t.status === 'needs_approval');
    if (running.length > 0) {
      const cur = running[0];
      const bot = store.listBots().find((b) => b.id === cur.botId);
      const liveLines = String(cur.live || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const step = liveLines.length ? liveLines[liveLines.length - 1].slice(0, 42) : (cur.label || '正在工作…');
      const title = `GrokBot Local · [${(bot && bot.name) || 'Bot'}] ${step}`;
      win.setTitle(title);
      win.setProgressBar(2, { mode: 'indeterminate' });
      if (tray) tray.setToolTip(title);
    } else if (approvals.length > 0) {
      const title = `GrokBot Local · ⚠ ${approvals.length} 项操作待批准`;
      win.setTitle(title);
      win.setProgressBar(1, { mode: 'paused' });
      if (tray) tray.setToolTip(title);
    } else {
      win.setTitle('GrokBot Local');
      win.setProgressBar(-1);
      if (tray) tray.setToolTip('GrokBot Local');
    }
  } catch (e) {}
}

function sendEvent(event) {
  if (!win || win.isDestroyed()) return;
  try {
    win.webContents.send('grokbot:event', event);
  } catch (e) {}
  if (event.type === 'task:update' || event.type === 'message:update') {
    syncWindowProgress();
  }
  if (event.type === 'task:update' && event.task) {
    const t = event.task;
    const notify = store.settings().notify !== false;
    if (notify && (t.status === 'done' || t.status === 'error') && Notification.isSupported()) {
      try {
        const body = t.status === 'done' ? (t.output || '').slice(0, 120) : t.error || '任务失败';
        const silent = store.settings().notifySilent !== false;
        new Notification({ title: `GrokBot Local · ${t.status === 'done' ? '任务完成' : '任务失败'}`, body, silent }).show();
      } catch (e) {}
    }
  }
}

function createTrayIcon() {
  try {
    const iconPath = path.join(__dirname, '..', 'assets', 'tray.png');
    if (fs.existsSync(iconPath)) return nativeImage.createFromPath(iconPath);
  } catch (e) {}
  return nativeImage.createEmpty();
}

function createWindow() {
  const themeArg = (process.argv.find((a) => a.startsWith('--theme=')) || '').split('=')[1] || '';
  const theme = themeArg || (store.settings() && store.settings().theme) || 'bento';
  const bgMap = {
    bento: '#fafafa',
    soot: '#0f0f0f',
    dark: '#0f0f0f',
    ivory: '#f6f4ef',
    light: '#fafafa',
    ios: '#f2f2f7',
    'ios-dark': '#000000'
  };
  const winBg = bgMap[theme] || '#fafafa';
  const isDark = theme === 'soot' || theme === 'dark' || theme === 'ios-dark';
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1020,
    minHeight: 680,
    show: false,
    backgroundColor: winBg,
    title: 'GrokBot Local',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    ...(process.platform === 'win32'
      ? {
          titleBarOverlay: {
            color: '#00000000',
            symbolColor: isDark ? '#ffffff' : '#0a0a0a',
            height: 48
          }
        }
      : {}),
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      additionalArguments: [`--grokbot-version=${app.getVersion()}`]
    }
  });

  win.once('ready-to-show', () => {
    if (!win || win.isDestroyed()) return;
    if (screenshotPath) {
      win.setOpacity(1);
      win.show();
      return;
    }
    win.setOpacity(0);
    win.show();
    const start = Date.now();
    const duration = 180;
    const step = () => {
      if (!win || win.isDestroyed()) return;
      const t = Math.min(1, (Date.now() - start) / duration);
      // easeOutCubic
      const eased = 1 - Math.pow(1 - t, 3);
      try { win.setOpacity(eased); } catch (e) {}
      if (t < 1) setTimeout(step, 8);
    };
    step();
  });

  if (devUrl) win.loadURL(devUrl);
  else {
    const panelArg = (process.argv.find((a) => a.startsWith('--panel=')) || '').split('=')[1] || '';
    win.loadFile(path.join(__dirname, '..', 'dist-renderer', 'index.html'), {
      query: {
        panel: panelArg,
        theme: themeArg,
        settings: process.argv.includes('--show-settings') ? '1' : '',
        settingsTab: (process.argv.find((a) => a.startsWith('--settings-tab=')) || '').split('=')[1] || '',
        fresh: process.argv.includes('--fresh') ? '1' : '',
        tools: process.argv.includes('--show-tools') ? '1' : '',
        rt: process.argv.includes('--show-rt') ? '1' : '',
        workbench: (process.argv.find((a) => a.startsWith('--show-workbench=')) || '').split('=')[1] || '',
        active: (process.argv.find((a) => a.startsWith('--active=')) || '').split('=')[1] || '',
        deck: (process.argv.find((a) => a.startsWith('--deck=')) || '').split('=')[1] || ''
      }
    });
  }

  syncMaxFrameRate();
  win.on('moved', syncMaxFrameRate);
  win.on('close', (e) => {
    if (!quitting && store.settings().runInTray) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    win = null;
  });
}

function setupTray() {
  try {
    tray = new Tray(createTrayIcon());
    tray.setToolTip('GrokBot Local');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: '打开 GrokBot Local',
          click: () => {
            if (win) {
              win.show();
              win.focus();
            } else {
              createWindow();
            }
          }
        },
        { type: 'separator' },
        {
          label: '退出',
          click: () => {
            quitting = true;
            app.quit();
          }
        }
      ])
    );
    tray.on('double-click', () => {
      if (win) {
        win.show();
        win.focus();
      }
    });
  } catch (e) {
    // tray is optional
  }
}

const screenshotArg = process.argv.find((a) => a.startsWith('--screenshot='));
const screenshotPath = screenshotArg ? screenshotArg.split('=').slice(1).join('=') : null;
const shotDelayArg = process.argv.find((a) => a.startsWith('--screenshot-delay='));
const shotDelay = shotDelayArg && Number(shotDelayArg.split('=')[1]) > 0 ? Number(shotDelayArg.split('=')[1]) : 3000;
const previewDataArg = process.argv.find((a) => a.startsWith('--preview-data-dir='));
if (previewDataArg) {
  app.setPath('userData', previewDataArg.split('=').slice(1).join('='));
}
const skipSingleInstance = Boolean(previewDataArg);
const openDevtools = process.argv.includes('--devtools');
const gotLock = skipSingleInstance ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else if (!skipSingleInstance) {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    } else {
      createWindow();
    }
  });
}
const chatTestArg = process.argv.find((a) => a.startsWith('--selftest-chat='));
const computerTestArg = process.argv.find((a) => a.startsWith('--selftest-computer='));
const approvalTestArg = process.argv.find((a) => a.startsWith('--selftest-approval='));
const answerTestArg = process.argv.find((a) => a.startsWith('--selftest-answer='));
const resultArg = process.argv.find((a) => a.startsWith('--result='));
const resultPath = resultArg ? resultArg.split('=')[1] : null;
const botArg = process.argv.find((a) => a.startsWith('--bot='));

function writeResult(data) {
  if (!resultPath) return;
  try {
    fs.writeFileSync(resultPath, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {}
}

async function runSelfTest(kind, prompt) {
  const wanted = botArg ? decodeURIComponent(botArg.split('=').slice(1).join('=')) : null;
  const bot = wanted
    ? store.listBots().find((b) => b.name === wanted)
    : store.listBots()[0];
  if (!bot) {
    writeResult({ error: 'no bot' });
    quitting = true;
    app.quit();
    return;
  }
  const t0 = Date.now();
  let taskId = null;
  try {
    if (kind === 'chat') {
      await tasks.sendMessage(bot.id, prompt);
    } else if (kind === 'approval') {
      await tasks.sendMessage(bot.id, prompt);
      await new Promise((r) => setTimeout(r, 800));
      const pending = store.listTasks().find((t) => t.botId === bot.id && t.status === 'needs_approval');
      if (pending) {
        taskId = pending.id;
        await tasks.approveTask(pending.id);
      }
    } else if (kind === 'answer') {
      const choiceMsg = [...store.listMessages(bot.id)].reverse().find((m) => m.kind === 'choices' && !m.answered);
      if (!choiceMsg) throw new Error('没有待选择的选择卡');
      await tasks.answerChoice(bot.id, choiceMsg.id, prompt);
    } else {
      const t = store.addTask({ botId: bot.id, type: 'computer', status: 'running', prompt, label: 'selftest' });
      taskId = t.id;
      tasks.runComputer({ botId: bot.id, prompt, taskId }).catch(() => {});
    }
  } catch (e) {
    writeResult({ error: e.message });
    quitting = true;
    app.quit();
    return;
  }
  const timer = setInterval(() => {
    const task = taskId
      ? store.listTasks().find((t) => t.id === taskId)
      : store.listTasks().filter((t) => t.type === 'chat' && new Date(t.createdAt).getTime() >= t0)[0];
    const terminal = task && ['done', 'error', 'cancelled'].includes(task.status);
    if (terminal || Date.now() - t0 > 150000) {
      clearInterval(timer);
      const finish = () => {
        writeResult({
          kind,
          prompt,
          task,
          tasks: store.listTasks().slice(0, 4),
          messages: store.listMessages(bot.id).slice(-12)
        });
        quitting = true;
        app.quit();
      };
      if (kind === 'chat' && terminal) setTimeout(finish, 12000);
      else finish();
    }
  }, 1500);
}

app.whenReady().then(async () => {
  if (!gotLock) return;
  try {
    const markerFile = path.join(app.getPath('userData'), 'cache-version.txt');
    const curVer = app.getVersion();
    const prevVer = fs.existsSync(markerFile) ? fs.readFileSync(markerFile, 'utf8').trim() : '';
    if (prevVer !== curVer) {
      await session.defaultSession.clearCache();
      fs.writeFileSync(markerFile, curVer, 'utf8');
    }
  } catch (e) {}
  try {
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'media');
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');
  } catch (e) {}
  store.init();
  tasks.setEmitter(sendEvent);
  antigravitySync.setEmitter(sendEvent);
  updater.setEmitter(sendEvent);
  voice.setEmitter(sendEvent);
  ipc.register();
  scheduler.start();
  gateway.start().catch(() => {});
  createWindow();
  setTimeout(() => {
    antigravitySync.flushPendingSync().catch(() => {});
  }, 2500);
  if (!screenshotPath && !previewDataArg) {
    setTimeout(() => {
      voice.warmupIfDownloaded();
    }, 3500);
  }
  const agSyncTimer = setInterval(() => {
    if (antigravitySync.hasPendingWork()) {
      antigravitySync.flushPendingSync().catch(() => {});
    }
  }, 20000);
  if (typeof agSyncTimer.unref === 'function') agSyncTimer.unref();
  try {
    screen.on('display-metrics-changed', syncMaxFrameRate);
    screen.on('display-added', syncMaxFrameRate);
    screen.on('display-removed', syncMaxFrameRate);
  } catch (e) {}
  setupTray();
  if (!screenshotPath && !chatTestArg && !computerTestArg && !approvalTestArg && !answerTestArg) {
    const updCfg = (store.settings() && store.settings().update) || {};
    if (updCfg.autoCheck !== false && updCfg.feedUrl) {
      setTimeout(() => {
        updater.checkForUpdates({ silent: true }).catch(() => {});
      }, 3500);
    }
  }
  if (openDevtools && win) win.webContents.openDevTools({ mode: 'detach' });

  if (screenshotPath) {
    win.webContents.on('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const image = await win.webContents.capturePage();
          fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
          fs.writeFileSync(screenshotPath, image.toPNG());
        } catch (e) {
          console.error('screenshot failed', e);
        } finally {
          quitting = true;
          app.quit();
        }
      }, shotDelay);
    });
  }

  if (chatTestArg || computerTestArg || approvalTestArg || answerTestArg) {
    const arg = chatTestArg || computerTestArg || approvalTestArg || answerTestArg;
    const prompt = decodeURIComponent(arg.split('=').slice(1).join('='));
    const kind = answerTestArg ? 'answer' : approvalTestArg ? 'approval' : chatTestArg ? 'chat' : 'computer';
    setTimeout(() => runSelfTest(kind, prompt), 1200);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

process.on('uncaughtException', (err) => {
  try {
    console.error('[GrokBot uncaughtException]', err && err.stack ? err.stack : err);
  } catch (e) {}
});

process.on('unhandledRejection', (reason) => {
  try {
    console.error('[GrokBot unhandledRejection]', reason && reason.stack ? reason.stack : reason);
  } catch (e) {}
});

app.on('before-quit', () => {
  quitting = true;
  try { scheduler.stop(); } catch (e) {}
  try { gateway.stop(); } catch (e) {}
  try { tasks.cancelAll(); } catch (e) {}
  try { require('./engines/claude.cjs').closeWarmSessions(); } catch (e) {}
  try { voice.shutdown(); } catch (e) {}
  // 退出前把合并窗口里尚未落盘的状态强制写下去
  try { store.flush(); } catch (e) {}
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !store.settings().runInTray) app.quit();
});
