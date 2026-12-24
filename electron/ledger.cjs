// 原生用量账本：JSONL 明细 + 读取时聚合，不把事件塞进 grokbot.json。
const fs = require('fs');
const path = require('path');

let lastCleanupDay = '';
let pricingCache = null;
let pricingCacheAt = 0;

function usageDir() {
  if (process.env.GROKBOT_USAGE_DIR) return process.env.GROKBOT_USAGE_DIR;
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'usage');
}

function ensureDir() {
  const dir = usageDir();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function dayOf(d) {
  const x = d instanceof Date ? d : new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

function monthFile(d) {
  const x = d instanceof Date ? d : new Date(d);
  return path.join(usageDir(), `events-${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}.jsonl`);
}

const BUILTIN_PRICING = {
  'deepseek-flash': { input: 0.27, output: 1.1, cacheRead: 0.07 },
  'deepseek-v4-flash': { input: 0.27, output: 1.1, cacheRead: 0.07 },
  'deepseek-v4-pro': { input: 0.55, output: 2.19, cacheRead: 0.14 },
  'deepseek-chat': { input: 0.27, output: 1.1, cacheRead: 0.07 },
  'claude-sonnet-5': { input: 3, output: 15, cacheRead: 0.3 },
  'claude-opus-5': { input: 15, output: 75, cacheRead: 1.5 },
  'claude-haiku-5-5': { input: 0.8, output: 4, cacheRead: 0.08 },
  'gpt-5.6-sol': { input: 1.25, output: 10, cacheRead: 0.125 }
};

function loadPricing() {
  const now = Date.now();
  if (pricingCache && now - pricingCacheAt < 60_000) return pricingCache;
  const map = { ...BUILTIN_PRICING };
  try {
    const usage = require('./usage.cjs');
    if (typeof usage.readModelPricingMap === 'function') {
      const extra = usage.readModelPricingMap();
      for (const [k, v] of Object.entries(extra || {})) {
        if (!map[k] && v && Number.isFinite(v.input)) map[k] = v;
      }
    }
  } catch (e) {}
  pricingCache = map;
  pricingCacheAt = now;
  return map;
}

function priceFor(model) {
  const name = String(model || '').trim();
  if (!name) return null;
  const map = loadPricing();
  if (map[name]) return map[name];
  const lower = name.toLowerCase();
  const hit = Object.keys(map).find((k) => lower.includes(k.toLowerCase()));
  return hit ? map[hit] : null;
}

function estimateCost({ model, inputTokens, outputTokens, cacheReadTokens, costMultiplier }) {
  const price = priceFor(model);
  if (!price) return 0;
  const mult = Number.isFinite(Number(costMultiplier)) ? Number(costMultiplier) : 1;
  const inp = (Number(inputTokens) || 0) / 1_000_000;
  const outp = (Number(outputTokens) || 0) / 1_000_000;
  const cache = (Number(cacheReadTokens) || 0) / 1_000_000;
  return (inp * price.input + outp * price.output + cache * (price.cacheRead || 0)) * mult;
}

function record(evt = {}) {
  const now = new Date();
  const entry = {
    ts: evt.ts || now.toISOString(),
    botId: evt.botId || '',
    providerId: evt.providerId || '',
    providerName: evt.providerName || '',
    engine: evt.engine || '',
    model: evt.model || '',
    inputTokens: Number(evt.inputTokens) || 0,
    outputTokens: Number(evt.outputTokens) || 0,
    cacheReadTokens: Number(evt.cacheReadTokens) || 0,
    latencyMs: Number(evt.latencyMs) || 0,
    status: evt.status === 'ok' ? 'ok' : 'error',
    error: String(evt.error || '').slice(0, 300),
    source: evt.source || 'chat',
    taskId: evt.taskId || '',
    attempt: Number(evt.attempt) || 1
  };
  entry.costUsd = Number(evt.costUsd != null ? evt.costUsd : estimateCost(entry).toFixed(6));
  try {
    ensureDir();
    fs.appendFileSync(monthFile(now), JSON.stringify(entry) + '\n', 'utf8');
    cleanup(now);
  } catch (e) {
    // 账本失败不能影响主流程
  }
  return entry;
}

function cleanup(now) {
  const day = dayOf(now);
  if (day === lastCleanupDay) return;
  lastCleanupDay = day;
  try {
    const dir = usageDir();
    const cutoff = now.getTime() - 30 * 86400000;
    for (const name of fs.readdirSync(dir)) {
      if (!/^events-\d{4}-\d{2}\.jsonl$/.test(name)) continue;
      const full = path.join(dir, name);
      const st = fs.statSync(full);
      if (st.mtimeMs < cutoff) fs.unlinkSync(full);
    }
  } catch (e) {}
}

function readEvents(days = 30) {
  const dir = usageDir();
  if (!fs.existsSync(dir)) return [];
  const cutoff = Date.now() - Math.max(1, Number(days) || 30) * 86400000;
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!/^events-\d{4}-\d{2}\.jsonl$/.test(name)) continue;
    let raw = '';
    try {
      raw = fs.readFileSync(path.join(dir, name), 'utf8');
    } catch (e) {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const evt = JSON.parse(line);
        const ts = new Date(evt.ts).getTime();
        if (Number.isFinite(ts) && ts >= cutoff) out.push(evt);
      } catch (e) {}
    }
  }
  return out.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
}

function emptyBucket() {
  return { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0, errors: 0, latencySum: 0, latencyCount: 0 };
}

function addTo(bucket, evt) {
  bucket.requests += 1;
  bucket.inputTokens += Number(evt.inputTokens) || 0;
  bucket.outputTokens += Number(evt.outputTokens) || 0;
  bucket.cacheReadTokens += Number(evt.cacheReadTokens) || 0;
  bucket.costUsd += Number(evt.costUsd) || 0;
  if (evt.status === 'error') bucket.errors += 1;
  if (Number(evt.latencyMs) > 0) {
    bucket.latencySum += Number(evt.latencyMs);
    bucket.latencyCount += 1;
  }
  return bucket;
}

function finish(bucket) {
  const avg = bucket.latencyCount ? Math.round(bucket.latencySum / bucket.latencyCount) : 0;
  return {
    requests: bucket.requests,
    inputTokens: bucket.inputTokens,
    outputTokens: bucket.outputTokens,
    cacheReadTokens: bucket.cacheReadTokens,
    costUsd: Math.round(bucket.costUsd * 10000) / 10000,
    errors: bucket.errors,
    avgLatencyMs: avg
  };
}

function summary(days = 30) {
  const events = readEvents(days);
  const today = dayOf(new Date());
  const weekCut = Date.now() - 6 * 86400000;
  const total = emptyBucket();
  const todayB = emptyBucket();
  const weekB = emptyBucket();
  const byProvider = new Map();
  const byModel = new Map();
  const byDay = new Map();
  for (const evt of events) {
    addTo(total, evt);
    const ts = new Date(evt.ts).getTime();
    if (dayOf(evt.ts) === today) addTo(todayB, evt);
    if (ts >= weekCut) addTo(weekB, evt);
    const pid = evt.providerId || evt.engine || 'legacy';
    const pb = byProvider.get(pid) || { providerId: pid, name: evt.providerName || pid, ...emptyBucket() };
    addTo(pb, evt);
    byProvider.set(pid, pb);
    const model = evt.model || 'unknown';
    const mb = byModel.get(model) || { model, ...emptyBucket() };
    addTo(mb, evt);
    byModel.set(model, mb);
    const day = dayOf(evt.ts);
    const db = byDay.get(day) || { date: day, requests: 0, costUsd: 0 };
    db.requests += 1;
    db.costUsd += Number(evt.costUsd) || 0;
    byDay.set(day, db);
  }
  return {
    total: finish(total),
    today: finish(todayB),
    week: finish(weekB),
    byProvider: [...byProvider.values()]
      .map((b) => ({ providerId: b.providerId, name: b.name, ...finish(b) }))
      .sort((a, b) => b.costUsd - a.costUsd)
      .slice(0, 12),
    byModel: [...byModel.values()]
      .map((b) => ({ model: b.model, ...finish(b) }))
      .sort((a, b) => b.costUsd - a.costUsd)
      .slice(0, 12),
    byDay: [...byDay.values()]
      .map((b) => ({ date: b.date, requests: b.requests, costUsd: Math.round(b.costUsd * 10000) / 10000 }))
      .slice(-14),
    firstDate: events.length ? dayOf(events[0].ts) : null,
    eventCount: events.length
  };
}

function listEvents(limit = 100) {
  const events = readEvents(30);
  return events.slice(-Math.max(1, Math.min(1000, Number(limit) || 100))).reverse();
}

function clearAll() {
  const dir = usageDir();
  if (!fs.existsSync(dir)) return 0;
  let n = 0;
  for (const name of fs.readdirSync(dir)) {
    if (/^events-\d{4}-\d{2}\.jsonl$/.test(name)) {
      fs.unlinkSync(path.join(dir, name));
      n += 1;
    }
  }
  return n;
}

module.exports = { usageDir, record, summary, listEvents, readEvents, estimateCost, clearAll };
