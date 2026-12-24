import {
  Bot,
  EffortTier,
  EngineModelCatalog,
  EngineModelItem,
  EngineModelTier,
  GroupMemberModelOverride,
  GroupPresetMode,
  ProjectThread
} from '../types';

export interface EffectiveBotModelState {
  model: string | null;
  baseModel: string | null;
  effort: EffortTier;
  isThreadScoped: boolean;
  isInherited: boolean;
}

export interface EffectiveGroupMemberState {
  model: string | null;
  baseModel: string | null;
  effort: EffortTier;
  overrideSource: 'thread' | 'group' | 'default';
}

export const STANDARD_TIERS: EngineModelTier[] = [
  { id: 'low', label: '浅层速答 (Low)', shortLabel: 'Low' },
  { id: 'medium', label: '均衡思考 (Medium)', shortLabel: 'Med' },
  { id: 'high', label: '深度推理 (High)', shortLabel: 'High' }
];

export const AGY_FOUR_TIERS: EngineModelTier[] = [
  { id: 'low', label: '浅层速答 (Low)', shortLabel: 'Low' },
  { id: 'medium', label: '均衡思考 (Medium)', shortLabel: 'Med' },
  { id: 'high', label: '深度推理 (High)', shortLabel: 'High' },
  { id: 'xhigh', label: '极深推理 (XHigh)', shortLabel: 'XHigh' }
];

export const AGY_ORCHESTRATOR_TIERS: EngineModelTier[] = [
  { id: 'medium', label: 'Carbon 标准', shortLabel: 'Carbon', rawModelId: 'gemini-pro-orchestrator' },
  { id: 'high', label: 'Neon 增强', shortLabel: 'Neon', rawModelId: 'gemini-pro-orchestrator-neon' }
];

export function splitModelAndTier(
  rawModel?: string | null,
  rawEffort?: EffortTier | null,
  engine?: string
): { baseModel: string | null; effort: EffortTier } {
  const m = typeof rawModel === 'string' && rawModel.trim() ? rawModel.trim() : null;
  const eff = (rawEffort || (engine === 'antigravity' ? 'xhigh' : 'high')) as EffortTier;
  if (!m) {
    return { baseModel: null, effort: eff };
  }
  if (engine === 'antigravity') {
    if (m === 'gemini-4-hydrogen-tiered-xhigh') {
      return { baseModel: 'gemini-4-hydrogen', effort: 'xhigh' };
    }
    if (m === 'hydrogen') return { baseModel: 'gemini-4-hydrogen', effort: eff };
    if (m === 'pro') return { baseModel: 'gemini-4-hydrogen', effort: 'high' };
    if (m === 'flash') return { baseModel: 'gemini-helium', effort: 'medium' };
    if (m === 'flash_lite') return { baseModel: 'gemini-helium', effort: 'low' };
    if (m === 'gemini-pro-orchestrator-neon') {
      return { baseModel: 'gemini-pro-orchestrator', effort: 'high' };
    }
    if (m === 'gemini-pro-orchestrator') {
      return { baseModel: 'gemini-pro-orchestrator', effort: eff === 'high' ? 'high' : 'medium' };
    }
    const suffix = /^(.*)-(low|medium|high|xhigh)$/i.exec(m);
    if (suffix) {
      return { baseModel: suffix[1], effort: suffix[2].toLowerCase() as EffortTier };
    }
  }
  return { baseModel: m, effort: eff };
}

export function getTiersForModel(
  baseModel?: string | null,
  engine?: string,
  catalog?: EngineModelCatalog | null
): EngineModelTier[] {
  const clean = String(baseModel || '').trim();
  if (catalog && Array.isArray(catalog.items) && clean) {
    const found = catalog.items.find(
      (it) => it.id === clean || (Array.isArray(it.rawIds) && it.rawIds.includes(clean))
    );
    if (found && Array.isArray(found.tiers) && found.tiers.length) {
      return found.tiers;
    }
  }
  if (engine === 'antigravity') {
    if (!clean || clean === 'gemini-4-hydrogen' || clean === 'gemini-helium' || clean === 'gemini-4-neon') {
      return AGY_FOUR_TIERS;
    }
    if (clean === 'gemini-pro-orchestrator') {
      return AGY_ORCHESTRATOR_TIERS;
    }
    return STANDARD_TIERS;
  }
  return STANDARD_TIERS;
}

export function clampTierForModel(
  desired: EffortTier | undefined,
  tiers: EngineModelTier[]
): EffortTier {
  const eff = (desired || 'high') as EffortTier;
  if (tiers.some((t) => t.id === eff)) return eff;
  if (eff === 'xhigh') {
    const hi = tiers.find((t) => t.id === 'high');
    if (hi) return hi.id;
  }
  if (eff === 'low') return tiers[0]?.id || 'low';
  return tiers[tiers.length - 1]?.id || 'high';
}

export function resolveEffectiveSingleModel(
  bot: Bot,
  thread?: ProjectThread | null
): EffectiveBotModelState {
  const threadModel =
    thread && typeof thread.model === 'string' && thread.model.trim() ? thread.model.trim() : null;
  const botModel = typeof bot.model === 'string' && bot.model.trim() ? bot.model.trim() : null;
  const rawModel = threadModel || botModel || null;
  const rawEffort = (thread?.effort || bot.effort || (bot.engine === 'antigravity' && !rawModel ? 'xhigh' : 'high')) as EffortTier;
  const split = splitModelAndTier(rawModel, rawEffort, bot.engine);
  const tiers = getTiersForModel(split.baseModel, bot.engine);
  const effort = clampTierForModel(
    thread?.effort || (rawModel !== split.baseModel ? split.effort : bot.effort) || split.effort,
    tiers
  );
  return {
    model: rawModel,
    baseModel: split.baseModel,
    effort,
    isThreadScoped: Boolean(threadModel || thread?.effort),
    isInherited: !rawModel
  };
}

export function resolveEffectiveGroupMember(
  member: Bot,
  group: Bot,
  groupThread?: ProjectThread | null
): EffectiveGroupMemberState {
  const gtOv: GroupMemberModelOverride | undefined = groupThread?.groupModelOverrides?.[member.id];
  const gOv: GroupMemberModelOverride | undefined = group.groupModelOverrides?.[member.id];

  const gtModel = gtOv && typeof gtOv.model === 'string' && gtOv.model.trim() ? gtOv.model.trim() : null;
  const gModel = gOv && typeof gOv.model === 'string' && gOv.model.trim() ? gOv.model.trim() : null;
  const mModel = typeof member.model === 'string' && member.model.trim() ? member.model.trim() : null;

  const rawModel = gtModel || gModel || mModel || null;
  const rawEffort = (gtOv?.effort || gOv?.effort || member.effort || group.effort || (member.engine === 'antigravity' && !rawModel ? 'xhigh' : 'high')) as EffortTier;
  const split = splitModelAndTier(rawModel, rawEffort, member.engine);
  const tiers = getTiersForModel(split.baseModel, member.engine);
  const explicitEff = gtOv?.effort || gOv?.effort;
  const effort = clampTierForModel(
    explicitEff || (rawModel !== split.baseModel ? split.effort : split.effort),
    tiers
  );

  const overrideSource: 'thread' | 'group' | 'default' =
    gtOv && (gtModel || gtOv.effort)
      ? 'thread'
      : gOv && (gModel || gOv.effort)
      ? 'group'
      : 'default';

  return { model: rawModel, baseModel: split.baseModel, effort, overrideSource };
}

export function shortModelLabel(modelId?: string | null, engine?: string): string {
  const { baseModel } = splitModelAndTier(modelId, null, engine);
  const m = String(baseModel || '').trim();
  if (!m) {
    if (engine === 'antigravity') return 'Hydrogen · 默认';
    return '跟随默认';
  }
  if (m === 'gemini-4-hydrogen') return 'Gemini Hydrogen';
  if (m === 'gemini-helium') return 'Gemini Helium';
  if (m === 'gemini-4-neon') return 'Gemini Neon';
  if (m === 'gemini-4-carbon') return 'Gemini Carbon';
  if (m === 'gemini-pro-orchestrator') return 'Orchestrator';
  if (m === 'claude-opus-5-5') return 'Claude Opus 5.5';
  if (m === 'claude-sonnet-5-5') return 'Claude Sonnet 5.5';
  if (m === 'opus') return 'Opus';
  if (m === 'sonnet') return 'Sonnet';
  if (m === 'haiku') return 'Haiku';
  if (m === 'deepseek-reasoner') return 'DeepSeek R1';
  if (m === 'deepseek-chat') return 'DeepSeek Chat';
  if (m === 'deepseek-flash') return 'DeepSeek Flash';
  if (m.length > 22) return `${m.slice(0, 20)}…`;
  return m;
}

export function shortTierLabel(
  tier?: EffortTier | string | null,
  baseModel?: string | null,
  engine?: string
): string {
  const t = String(tier || 'high').toLowerCase();
  if (engine === 'antigravity' && baseModel === 'gemini-pro-orchestrator') {
    return t === 'high' || t === 'xhigh' ? 'Neon' : 'Carbon';
  }
  if (t === 'low') return 'Low';
  if (t === 'medium') return 'Med';
  if (t === 'xhigh') return 'XHigh';
  return 'High';
}

export function tierDotClass(tier?: EffortTier | string | null): string {
  const t = String(tier || 'high').toLowerCase();
  if (t === 'low') return 'effort-low';
  if (t === 'medium') return 'effort-medium';
  if (t === 'xhigh') return 'effort-xhigh';
  return 'effort-high';
}

export function findCatalogItem(
  catalog: EngineModelCatalog | null | undefined,
  baseModel?: string | null
): EngineModelItem | undefined {
  if (!catalog || !baseModel) return undefined;
  return catalog.items.find(
    (it) => it.id === baseModel || (Array.isArray(it.rawIds) && it.rawIds.includes(baseModel))
  );
}

export function presetModeLabel(mode?: GroupPresetMode): string {
  if (mode === 'speed') return '极速省流';
  if (mode === 'balanced') return '均衡主力';
  if (mode === 'deep') return '最强深度';
  if (mode === 'custom') return '自定义矩阵';
  return '各跟默认';
}

export function detectDraftGroupTargets(
  draftText: string,
  members: Bot[],
  hostBot?: Bot | null
): { mode: 'all' | 'mention' | 'host'; targets: Bot[] } {
  const text = String(draftText || '');
  if (/(?:^|\s)(?:@全体|@all|\/all)(?=\s|，|。|$)/i.test(text)) {
    return { mode: 'all', targets: members };
  }
  const lower = text.toLowerCase();
  const matched: Bot[] = [];
  for (const m of members) {
    const escaped = m.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const nameRe = new RegExp(`@${escaped}(?=[\\s，。！？,:：]|$)`, 'i');
    const engineRe = m.engine ? new RegExp(`@${m.engine}(?=[\\s，。！？,:：]|$)`, 'i') : null;
    if (nameRe.test(text) || (engineRe && engineRe.test(lower))) {
      matched.push(m);
    }
  }
  if (matched.length > 0) {
    return { mode: 'mention', targets: matched };
  }
  return { mode: 'host', targets: hostBot ? [hostBot] : members.slice(0, 1) };
}
