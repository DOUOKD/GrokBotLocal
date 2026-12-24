const fs = require('fs');
const path = require('path');
const store = require('./store.cjs');
const tasks = require('./tasks.cjs');

let timer = null;
const watchers = new Map();
const debounceTimers = new Map();

function nthWeekdayTime(base, weekday, hour, minute) {
  const d = new Date(base);
  d.setHours(hour, minute, 0, 0);
  const diff = (weekday - d.getDay() + 7) % 7;
  d.setDate(d.getDate() + diff);
  if (d.getTime() <= base.getTime()) d.setDate(d.getDate() + 7);
  return d;
}

function computeNext(routine, from = Date.now()) {
  const base = new Date(from);
  const [h, m] = String(routine.time || '08:00')
    .split(':')
    .map((x) => parseInt(x, 10) || 0);
  if (routine.schedule === 'hourly' || routine.schedule === 'interval') {
    return new Date(from + Math.max(5, routine.intervalMin || 60) * 60000).toISOString();
  }
  if (routine.schedule === 'daily') {
    const d = new Date(base);
    d.setHours(h, m, 0, 0);
    if (d.getTime() <= from) d.setDate(d.getDate() + 1);
    return d.toISOString();
  }
  if (routine.schedule === 'weekdays') {
    let d = new Date(base);
    d.setHours(h, m, 0, 0);
    if (d.getTime() <= from) d.setDate(d.getDate() + 1);
    while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
    return d.toISOString();
  }
  if (routine.schedule === 'weekly') {
    return nthWeekdayTime(base, routine.weekday == null ? 1 : routine.weekday, h, m).toISOString();
  }
  return new Date(from + 60 * 60000).toISOString();
}

function scheduleLabel(r) {
  if (r.trigger === 'file') {
    const dirName = r.watchPath ? path.basename(r.watchPath) : '未设目录';
    return `监听目录 · ${dirName}`;
  }
  if (r.schedule === 'hourly' || r.schedule === 'interval') return `每 ${r.intervalMin || 60} 分钟`;
  if (r.schedule === 'daily') return `每天 ${r.time || '08:00'}`;
  if (r.schedule === 'weekdays') return `工作日 ${r.time || '08:00'}`;
  if (r.schedule === 'weekly') {
    const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return `每${names[r.weekday == null ? 1 : r.weekday]} ${r.time || '08:00'}`;
  }
  return '自定义';
}

function triggerRoutine(routine, extraPrompt = '') {
  const bot = store.listBots().find((b) => b.id === routine.botId);
  if (!bot) return;
  const prompt = extraPrompt ? `${routine.prompt}\n\n${extraPrompt}` : routine.prompt;
  const startedAt = Date.now();
  const promise =
    bot.kind === 'group'
      ? tasks.runGroupChat({ group: bot, prompt })
      : tasks.runChat({
          botId: routine.botId,
          prompt,
          routineId: routine.id,
          label: routine.name
        });
  promise
    .then((res) => {
      store.recordRoutineRun(routine.id, {
        status: 'done',
        durationMs: Date.now() - startedAt,
        snippet: (res && (res.text || res.output)) || '已执行完成'
      });
    })
    .catch((err) => {
      store.recordRoutineRun(routine.id, {
        status: 'error',
        durationMs: Date.now() - startedAt,
        snippet: (err && err.message) || '执行失败'
      });
    });
}

function closeAllWatchers() {
  for (const w of watchers.values()) {
    try { w.close(); } catch (e) {}
  }
  watchers.clear();
  for (const t of debounceTimers.values()) {
    clearTimeout(t);
  }
  debounceTimers.clear();
}

function refreshWatchers() {
  closeAllWatchers();
  for (const routine of store.listRoutines()) {
    if (!routine.enabled || routine.trigger !== 'file' || !routine.watchPath) continue;
    if (!fs.existsSync(routine.watchPath)) continue;
    try {
      const watcher = fs.watch(routine.watchPath, { persistent: false }, (_eventType, filename) => {
        if (debounceTimers.has(routine.id)) clearTimeout(debounceTimers.get(routine.id));
        const t = setTimeout(() => {
          debounceTimers.delete(routine.id);
          const fresh = store.listRoutines().find((r) => r.id === routine.id);
          if (!fresh || !fresh.enabled || fresh.trigger !== 'file') return;
          const activeTasks = store.listTasks();
          const busy = activeTasks.some(
            (tk) => tk.routineId === fresh.id && (tk.status === 'running' || tk.status === 'queued')
          );
          if (busy) return;
          const fileHint = filename ? `（监听目录 ${fresh.watchPath} 检测到变动文件：${filename}）` : '';
          triggerRoutine(fresh, fileHint);
        }, 3000);
        debounceTimers.set(routine.id, t);
      });
      watcher.on('error', () => {});
      watchers.set(routine.id, watcher);
    } catch (e) {}
  }
}

function tick() {
  const now = Date.now();
  const activeTasks = store.listTasks();
  for (const routine of store.listRoutines()) {
    if (!routine.enabled || routine.trigger === 'file') continue;
    if (!routine.nextRunAt) {
      store.updateRoutine(routine.id, { nextRunAt: computeNext(routine, now) });
      continue;
    }
    if (new Date(routine.nextRunAt).getTime() > now) continue;
    const stillRunning = activeTasks.some(
      (t) => t.routineId === routine.id && (t.status === 'running' || t.status === 'queued')
    );
    if (stillRunning) continue;
    const next = computeNext(routine, now);
    store.updateRoutine(routine.id, { lastRunAt: new Date(now).toISOString(), nextRunAt: next });
    triggerRoutine(routine);
  }
}

function start() {
  if (timer) return;
  for (const routine of store.listRoutines()) {
    if (routine.trigger !== 'file' && !routine.nextRunAt) {
      store.updateRoutine(routine.id, { nextRunAt: computeNext(routine) });
    }
  }
  timer = setInterval(tick, 20000);
  refreshWatchers();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  closeAllWatchers();
}

module.exports = { start, stop, refreshWatchers, triggerRoutine, computeNext, scheduleLabel };
