// 引擎级可靠性：超时/重试/熔断/故障转移 + 统一记账。
// 红线：401/402/403、用户取消、blocked 一律不重试、不切节点。
const providers = require('./providers.cjs');
const ledger = require('./ledger.cjs');

const FATAL_RE = /401|402|403|鉴权|余额不足|unauthorized|forbidden|invalid\s*api\s*key|api\s*key.*(无效|缺失)|额度已用完/i;
const RETRY_RE = /timeout|超时|ECONNRESET|ECONNREFUSED|ETIMEDOUT|network|网络|socket|429|too many|rate limit|限流|HTTP\s*5\d\d|5\d\d\s*Server/i;

function classify(result) {
  const err = result && typeof result === 'object' ? result : {};
  const msg = String(err.error || err.message || '');
  if (err.cancelled) return { fatal: true, retryable: false, reason: 'cancelled' };
  if (err.quota || err.billing) return { fatal: true, retryable: false, reason: 'billing' };
  if (err.blocked) return { fatal: true, retryable: false, reason: 'blocked' };
  if (err.timeout) return { fatal: false, retryable: true, reason: 'timeout' };
  if (FATAL_RE.test(msg)) return { fatal: true, retryable: false, reason: 'auth_or_billing' };
  if (err.httpStatus === 401 || err.httpStatus === 402 || err.httpStatus === 403) {
    return { fatal: true, retryable: false, reason: 'http_' + err.httpStatus };
  }
  if (RETRY_RE.test(msg)) return { fatal: false, retryable: true, reason: 'transient' };
  return { fatal: true, retryable: false, reason: 'unknown' };
}

function extractUsage(result) {
  const u = result && result.usage;
  if (!u || typeof u !== 'object') return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  const input = Number(u.input_tokens ?? u.prompt_tokens ?? 0) || 0;
  const output = Number(u.output_tokens ?? u.completion_tokens ?? 0) || 0;
  const cache = Number(
    u.cache_read_input_tokens ?? u.cache_read_tokens ?? (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) ?? 0
  ) || 0;
  return { inputTokens: input, outputTokens: output, cacheReadTokens: cache };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function errorResult(message, extra = {}) {
  return { status: 'error', text: '', error: message, ...extra };
}

async function runEngine({ bot, kind, invoke, meta = {} }) {
  const list = providers.candidatesFor(bot, kind);
  let last = null;
  let attempts = 0;
  for (const provider of list) {
    if (provider && providers.isCircuitOpen(provider)) continue;
    const maxAttempts = provider ? 2 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      attempts += 1;
      const t0 = Date.now();
      let result;
      try {
        result = await invoke(provider);
      } catch (e) {
        result = errorResult((e && e.message) || String(e), {
          cancelled: !!(e && e.cancelled),
          timeout: !!(e && e.timeout),
          quota: !!(e && e.quota),
          billing: !!(e && e.billing),
          blocked: !!(e && e.blocked)
        });
      }
      const latencyMs = Date.now() - t0;
      const usage = extractUsage(result);
      const ok = !result || result.status !== 'error';
      const model = (result && result.model) || meta.model || (provider && provider.model) || '';
      ledger.record({
        botId: (bot && bot.id) || meta.botId || '',
        providerId: provider ? provider.id : '',
        providerName: provider ? provider.name : '',
        engine: meta.engine || kind,
        model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        latencyMs,
        status: ok ? 'ok' : 'error',
        error: ok ? '' : (result && result.error) || '',
        source: meta.source || 'chat',
        taskId: meta.taskId || '',
        attempt,
        costUsd: provider && usage.inputTokens + usage.outputTokens > 0
          ? ledger.estimateCost({ ...usage, model, costMultiplier: provider.costMultiplier }).toFixed(6)
          : undefined
      });
      if (provider) providers.markHealth(provider.id, ok, ok ? '' : (result && result.error) || '');
      if (ok) return result;
      last = result;
      const c = classify(result);
      if (c.fatal) return result;
      if (c.retryable && attempt < maxAttempts) {
        await sleep(400);
        continue;
      }
      break;
    }
  }
  if (last) return last;
  return errorResult(attempts ? '所有可用供应商均已熔断或调用失败' : '没有可用供应商', { cancelled: false });
}

module.exports = { runEngine, classify, extractUsage };
