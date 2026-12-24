const fs = require('fs');
const path = require('path');
const store = require('./store.cjs');

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function readCcSwitchUsage() {
  const dbPath = path.join(store.userHome(), '.cc-switch', 'cc-switch.db');
  if (!fs.existsSync(dbPath)) return { available: false };
  let db = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });
    const today = todayStr();
    const weekAgo = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);

    const todayRow = db
      .prepare(
        `SELECT COALESCE(SUM(request_count),0) AS reqs, COALESCE(SUM(success_count),0) AS ok,
                COALESCE(SUM(input_tokens),0) AS inp, COALESCE(SUM(output_tokens),0) AS outp,
                COALESCE(SUM(cache_read_tokens),0) AS cacheRead,
                COALESCE(SUM(CAST(total_cost_usd AS REAL)),0) AS costUsd,
                COALESCE(AVG(NULLIF(avg_latency_ms,0)),0) AS avgMs
         FROM usage_daily_rollups WHERE date = ?`
      )
      .get(today);

    const weekRow = db
      .prepare(
        `SELECT COALESCE(SUM(request_count),0) AS reqs, COALESCE(SUM(success_count),0) AS ok,
                COALESCE(SUM(input_tokens),0) AS inp, COALESCE(SUM(output_tokens),0) AS outp,
                COALESCE(SUM(cache_read_tokens),0) AS cacheRead,
                COALESCE(SUM(CAST(total_cost_usd AS REAL)),0) AS costUsd,
                COALESCE(AVG(NULLIF(avg_latency_ms,0)),0) AS avgMs
         FROM usage_daily_rollups WHERE date >= ?`
      )
      .get(weekAgo);

    const byModel = db
      .prepare(
        `SELECT model, SUM(request_count) AS reqs, SUM(input_tokens + output_tokens) AS tokens,
                SUM(CAST(total_cost_usd AS REAL)) AS costUsd
         FROM usage_daily_rollups WHERE date >= ?
         GROUP BY model ORDER BY tokens DESC LIMIT 8`
      )
      .all(weekAgo);

    return {
      available: true,
      today: {
        requests: Number(todayRow?.reqs || 0),
        success: Number(todayRow?.ok || 0),
        inputTokens: Number(todayRow?.inp || 0),
        outputTokens: Number(todayRow?.outp || 0),
        cacheReadTokens: Number(todayRow?.cacheRead || 0),
        costUsd: Number(todayRow?.costUsd || 0),
        avgLatencyMs: Math.round(Number(todayRow?.avgMs || 0))
      },
      week: {
        requests: Number(weekRow?.reqs || 0),
        success: Number(weekRow?.ok || 0),
        inputTokens: Number(weekRow?.inp || 0),
        outputTokens: Number(weekRow?.outp || 0),
        cacheReadTokens: Number(weekRow?.cacheRead || 0),
        costUsd: Number(weekRow?.costUsd || 0),
        avgLatencyMs: Math.round(Number(weekRow?.avgMs || 0))
      },
      byModel: byModel.map((r) => ({
        model: r.model,
        requests: Number(r.reqs || 0),
        tokens: Number(r.tokens || 0),
        costUsd: Number(r.costUsd || 0)
      }))
    };
  } catch (e) {
    return { available: false, error: e.message };
  } finally {
    try {
      if (db && typeof db.close === 'function') db.close();
    } catch (e) {}
  }
}

function readCcSwitchPromptsAndMcps() {
  const dbPath = path.join(store.userHome(), '.cc-switch', 'cc-switch.db');
  if (!fs.existsSync(dbPath)) return { available: false, prompts: [], mcps: [] };
  let db = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });
    const prompts = db
      .prepare('SELECT id, app_type, name, content, description FROM prompts LIMIT 30')
      .all()
      .map((p) => ({
        id: `cc:${p.app_type}:${p.id}`,
        name: p.name,
        description: p.description || `来自 CC Switch (${p.app_type})`,
        content: p.content,
        source: 'cc-switch'
      }));
    const mcps = db
      .prepare('SELECT id, name, description, enabled_claude, enabled_codex FROM mcp_servers LIMIT 30')
      .all()
      .map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description || '',
        enabledClaude: Boolean(m.enabled_claude),
        enabledCodex: Boolean(m.enabled_codex)
      }));
    return { available: true, prompts, mcps };
  } catch (e) {
    return { available: false, prompts: [], mcps: [], error: e.message };
  } finally {
    try {
      if (db && typeof db.close === 'function') db.close();
    } catch (e) {}
  }
}

function readModelPricingMap() {
  const dbPath = path.join(store.userHome(), '.cc-switch', 'cc-switch.db');
  if (!fs.existsSync(dbPath)) return {};
  let db = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare('SELECT model_id, input_cost_per_million, output_cost_per_million, cache_read_cost_per_million FROM model_pricing')
      .all();
    const map = {};
    for (const r of rows) {
      const input = Number(r.input_cost_per_million);
      const output = Number(r.output_cost_per_million);
      if (!Number.isFinite(input) || !Number.isFinite(output)) continue;
      const cacheRead = Number(r.cache_read_cost_per_million);
      map[r.model_id] = { input, output, cacheRead: Number.isFinite(cacheRead) ? cacheRead : 0 };
    }
    return map;
  } catch (e) {
    return {};
  } finally {
    try {
      if (db && typeof db.close === 'function') db.close();
    } catch (e) {}
  }
}

function getUsageSummary() {
  const tasks = store.listTasks();
  const bots = store.listBots();
  const botMap = new Map(bots.map((b) => [b.id, b]));
  const todayPrefix = todayStr();

  let totalTokens = 0;
  let todayTokens = 0;
  let totalDone = 0;
  let totalError = 0;
  let durSum = 0;
  let durCount = 0;
  const perBot = new Map();

  for (const t of tasks) {
    const tok = Number(t.tokens || 0);
    totalTokens += tok;
    if (String(t.createdAt || '').startsWith(todayPrefix)) todayTokens += tok;
    if (t.status === 'done') totalDone++;
    else if (t.status === 'error') totalError++;
    if (t.durationMs && t.durationMs > 0) {
      durSum += t.durationMs;
      durCount++;
    }
    const b = botMap.get(t.botId);
    const key = t.botId || 'unknown';
    const cur = perBot.get(key) || {
      botId: key,
      name: b ? b.name : t.label || '未知',
      color: b ? b.color : '#64748b',
      count: 0,
      tokens: 0,
      errors: 0
    };
    cur.count++;
    cur.tokens += tok;
    if (t.status === 'error') cur.errors++;
    perBot.set(key, cur);
  }

  return {
    local: {
      totalTasks: tasks.length,
      doneCount: totalDone,
      errorCount: totalError,
      successRate: totalDone + totalError > 0 ? Math.round((totalDone / (totalDone + totalError)) * 100) : 100,
      totalTokens,
      todayTokens,
      avgDurationMs: durCount > 0 ? Math.round(durSum / durCount) : 0,
      byBot: Array.from(perBot.values()).sort((a, b) => b.count - a.count).slice(0, 8)
    },
    ccSwitch: readCcSwitchUsage()
  };
}

module.exports = { getUsageSummary, readCcSwitchPromptsAndMcps, readModelPricingMap };
