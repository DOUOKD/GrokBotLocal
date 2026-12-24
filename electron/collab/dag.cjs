'use strict';

const store = require('../store.cjs');

const ENGINE_LIMITS = {
  antigravity: 2,
  codex: 2,
  claude: 3,
  default: 3
};

const engineActive = new Map();
const engineWaiters = new Map();

function limitForEngine(engineKey) {
  const k = String(engineKey || '').toLowerCase();
  if (ENGINE_LIMITS[k]) return ENGINE_LIMITS[k];
  return ENGINE_LIMITS.default;
}

function acquire(engineKey) {
  const key = String(engineKey || 'default');
  const limit = limitForEngine(key);
  const cur = engineActive.get(key) || 0;
  if (cur < limit) {
    engineActive.set(key, cur + 1);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const q = engineWaiters.get(key) || [];
    q.push(resolve);
    engineWaiters.set(key, q);
  });
}

function release(engineKey) {
  const key = String(engineKey || 'default');
  const cur = engineActive.get(key) || 0;
  const q = engineWaiters.get(key);
  if (q && q.length > 0) {
    const next = q.shift();
    if (q.length === 0) engineWaiters.delete(key);
    // 直接把配额交给下一个等待者，计数保持不变
    next();
    return;
  }
  if (cur <= 1) engineActive.delete(key);
  else engineActive.set(key, cur - 1);
}

function maxDagConcurrency() {
  const v = Number(store.settings().collabMaxParallel);
  return Number.isFinite(v) && v >= 1 ? Math.min(8, Math.floor(v)) : 4;
}

/**
 * 事件驱动 DAG 并发池：谁先完成谁先解锁下游依赖，不等整波慢节点。
 * 同时支持按 id 映射或 1-based 数组下标的 after 依赖。
 */
async function runDagPool(items, worker, { maxConcurrency = 0, budgetMs = 0 } = {}) {
  const n = items.length;
  const cap = maxConcurrency > 0 ? maxConcurrency : maxDagConcurrency();
  const results = new Array(n);

  const idToIdx = new Map();
  items.forEach((item, i) => {
    if (item && item.id != null && Number.isFinite(Number(item.id))) {
      idToIdx.set(Number(item.id), i);
    }
  });

  const depsOf = items.map((item, i) =>
    (Array.isArray(item.after) ? item.after : [])
      .map((num) => {
        const val = Number(num);
        if (idToIdx.has(val)) return idToIdx.get(val);
        return val - 1;
      })
      .filter((idx) => idx >= 0 && idx < n && idx !== i)
  );

  const started = new Set();
  const done = new Set();
  const running = new Map();
  const tStart = Date.now();

  const launch = (idx) => {
    started.add(idx);
    const p = Promise.resolve()
      .then(() => worker(items[idx], idx, depsOf[idx], results))
      .then((res) => {
        results[idx] = res;
        done.add(idx);
        running.delete(idx);
      })
      .catch((err) => {
        try { console.error('[GrokBot dag] 节点异常:', (err && err.stack) || err); } catch (e) {}
        results[idx] = { ok: false, output: (err && err.message) || String(err) };
        done.add(idx);
        running.delete(idx);
      });
    running.set(idx, p);
  };

  while (done.size < n) {
    const budgetExceeded = budgetMs > 0 && Date.now() - tStart >= budgetMs;
    if (budgetExceeded && running.size === 0) {
      for (let i = 0; i < n; i++) {
        if (!done.has(i)) {
          results[i] = { name: items[i].to || `Node-${i + 1}`, ok: false, status: 'blocked', output: '超出单次协作总时间预算，已自动收口。' };
          done.add(i);
        }
      }
      break;
    }

    if (!budgetExceeded) {
      let launchedAny = false;
      for (let i = 0; i < n && running.size < cap; i++) {
        if (started.has(i)) continue;
        if (depsOf[i].every((depIdx) => done.has(depIdx))) {
          launch(i);
          launchedAny = true;
        }
      }
      if (!launchedAny && running.size === 0) {
        for (let i = 0; i < n; i++) {
          if (!started.has(i)) {
            launch(i);
            break;
          }
        }
      }
    }

    if (running.size > 0) {
      await Promise.race(running.values());
    }
  }

  return results;
}

module.exports = {
  ENGINE_LIMITS,
  acquire,
  release,
  maxDagConcurrency,
  runDagPool
};
