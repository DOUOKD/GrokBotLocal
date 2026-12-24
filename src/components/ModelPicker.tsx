import React, { useEffect, useMemo, useState } from 'react';
import {
  Bot,
  CustomEngine,
  EffortTier,
  EngineModelCatalog,
  EngineModelItem,
  EngineModelTier,
  GroupPresetMode,
  ProjectThread
} from '../types';
import { api } from '../api';
import { BlobAvatar } from './BlobAvatar';
import {
  clampTierForModel,
  getTiersForModel,
  presetModeLabel,
  resolveEffectiveGroupMember,
  resolveEffectiveSingleModel,
  shortModelLabel,
  shortTierLabel,
  tierDotClass
} from '../utils/modelHelpers';

export type ModelUpdatePayload = {
  botId: string;
  threadId?: string | null;
  scope?: 'bot' | 'thread' | 'group';
  model?: string | null;
  effort?: EffortTier;
  memberId?: string | null;
  syncToGlobal?: boolean;
};

export function useEngineModels(
  botId: string,
  engine?: string,
  providerId?: string | null,
  enabled = true
) {
  const [catalog, setCatalog] = useState<EngineModelCatalog | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async (forceRefresh = false) => {
    setLoading(true);
    try {
      const res = await api?.engines?.listModels?.({
        botId,
        engine,
        providerId: providerId || '',
        forceRefresh
      });
      if (res) setCatalog(res);
    } catch (e) {
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!enabled) return;
    load(false);
  }, [botId, engine, providerId, enabled]);

  return { catalog, loading, refresh: () => load(true) };
}

function groupCatalogItems(items: EngineModelItem[], query: string) {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? items.filter(
        (it) =>
          it.id.toLowerCase().includes(q) ||
          it.label.toLowerCase().includes(q) ||
          (it.description && it.description.toLowerCase().includes(q))
      )
    : items;
  const groups: { title: string; items: EngineModelItem[] }[] = [];
  const map = new Map<string, EngineModelItem[]>();
  for (const it of filtered) {
    const g = it.group || '可用模型';
    let arr = map.get(g);
    if (!arr) {
      arr = [];
      map.set(g, arr);
      groups.push({ title: g, items: arr });
    }
    arr.push(it);
  }
  return groups;
}

export function TierCapsuleBar({
  tiers,
  activeTier,
  activeModelSelected = true,
  compact = false,
  onPick
}: {
  tiers: EngineModelTier[];
  activeTier: EffortTier;
  activeModelSelected?: boolean;
  compact?: boolean;
  onPick: (tier: EffortTier) => void;
}) {
  return (
    <div className={`model-tier-pills ${compact ? 'compact' : ''}`} role="group" aria-label="模型档位">
      {tiers.map((t) => {
        const isOn = activeModelSelected && activeTier === t.id;
        return (
          <button
            key={t.id}
            type="button"
            className={`model-tier-pill ${isOn ? `active ${tierDotClass(t.id)}` : ''}`}
            title={t.label}
            onClick={(e) => {
              e.stopPropagation();
              onPick(t.id);
            }}
          >
            {t.shortLabel}
          </button>
        );
      })}
    </div>
  );
}

export function SingleBotModelPopover({
  bot,
  activeThread,
  hasMultipleThreads,
  onSelectModel,
  onClose
}: {
  bot: Bot;
  activeThread?: ProjectThread | null;
  hasMultipleThreads?: boolean;
  onSelectModel: (payload: ModelUpdatePayload) => Promise<void> | void;
  onClose: () => void;
}) {
  const eff = resolveEffectiveSingleModel(bot, activeThread);
  const [scope, setScope] = useState<'bot' | 'thread'>(
    eff.isThreadScoped && activeThread ? 'thread' : 'bot'
  );
  const [query, setQuery] = useState('');
  const [customInput, setCustomInput] = useState('');
  const { catalog, loading, refresh } = useEngineModels(bot.id, bot.engine, bot.providerId, true);

  const grouped = useMemo(
    () => groupCatalogItems(catalog?.items || [], query),
    [catalog?.items, query]
  );

  const applyChoice = async (nextModel: string | null, nextEffort?: EffortTier, item?: EngineModelItem) => {
    const tiers = item?.tiers && item.tiers.length ? item.tiers : getTiersForModel(nextModel, bot.engine, catalog);
    const chosenEffort = clampTierForModel(nextEffort || eff.effort || item?.defaultTier, tiers);
    await onSelectModel({
      botId: bot.id,
      threadId: activeThread?.id || null,
      scope,
      model: nextModel,
      effort: chosenEffort
    });
    onClose();
  };

  const applyCustom = async () => {
    const clean = customInput.trim();
    if (!clean) return;
    await applyChoice(clean, eff.effort);
  };

  return (
    <div className="composer-popover model-popover" role="menu">
      <div className="cp-head model-pop-head">
        <span>{bot.name} · 选择模型与档位</span>
        <div className="model-pop-actions">
          {activeThread && (hasMultipleThreads || eff.isThreadScoped) ? (
            <div className="model-scope-seg" title="选择本次切换作用于 Bot 全局默认，还是仅作用于当前项目标签页">
              <button
                type="button"
                className={scope === 'bot' ? 'active' : ''}
                onClick={() => setScope('bot')}
              >
                全局默认
              </button>
              <button
                type="button"
                className={scope === 'thread' ? 'active' : ''}
                onClick={() => setScope('thread')}
              >
                仅本项目
              </button>
            </div>
          ) : null}
          <button
            type="button"
            className="model-refresh-btn"
            title="重新探测可用模型列表"
            onClick={refresh}
            disabled={loading}
          >
            {loading ? '…' : '↻'}
          </button>
        </div>
      </div>

      <div className="model-search-row">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索基础模型名…"
          className="model-mini-input"
        />
      </div>

      <div className="model-list-scroll">
        <div className={`model-row-item ${!eff.baseModel ? 'active' : ''}`}>
          <button
            type="button"
            className="model-row-main"
            onClick={() => applyChoice(null, eff.effort)}
          >
            <span className={`pill-dot ${tierDotClass(eff.effort)}`} />
            <div className="cp-meta">
              <strong className="model-item-title">
                <span>跟随默认配置</span>
                {!eff.baseModel ? <span className="cp-check">✓</span> : null}
              </strong>
              <span>{catalog?.defaultLabel || '使用当前引擎或供应商默认模型'}</span>
            </div>
          </button>
          <TierCapsuleBar
            tiers={getTiersForModel(null, bot.engine, catalog)}
            activeTier={eff.effort}
            activeModelSelected={!eff.baseModel}
            compact
            onPick={(t) => applyChoice(null, t)}
          />
        </div>

        {grouped.map((g) => (
          <div key={g.title} className="model-group-block">
            <div className="model-group-title">{g.title}</div>
            {g.items.map((item) => {
              const active = eff.baseModel === item.id;
              const tiers =
                item.tiers && item.tiers.length
                  ? item.tiers
                  : getTiersForModel(item.id, bot.engine, catalog);
              return (
                <div key={item.id} className={`model-row-item ${active ? 'active' : ''}`}>
                  <button
                    type="button"
                    className="model-row-main"
                    onClick={() => applyChoice(item.id, active ? eff.effort : item.defaultTier || eff.effort, item)}
                  >
                    <span
                      className={`pill-dot ${
                        item.badge === '极速'
                          ? 'effort-low'
                          : item.badge === '推荐'
                          ? 'effort-xhigh'
                          : 'effort-medium'
                      }`}
                    />
                    <div className="cp-meta">
                      <strong className="model-item-title">
                        <span>{item.label}</span>
                        {item.badge ? <em className="model-inline-badge">{item.badge}</em> : null}
                        {active ? <span className="cp-check">✓</span> : null}
                      </strong>
                      <span>{item.description || item.id}</span>
                    </div>
                  </button>
                  <TierCapsuleBar
                    tiers={tiers}
                    activeTier={eff.effort}
                    activeModelSelected={active}
                    compact
                    onPick={(t) => applyChoice(item.id, t, item)}
                  />
                </div>
              );
            })}
          </div>
        ))}

        {!loading && grouped.length === 0 ? (
          <div className="model-empty-hint">未匹配到预设模型，可在下方直接输入自定义模型 ID</div>
        ) : null}
      </div>

      <div className="model-custom-row">
        <input
          value={customInput}
          onChange={(e) => setCustomInput(e.target.value)}
          placeholder="自定义模型 ID（如 deepseek-chat / o3）"
          className="model-mini-input"
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              applyCustom();
            }
          }}
        />
        <button
          type="button"
          className="btn-primary slim"
          disabled={!customInput.trim()}
          onClick={applyCustom}
        >
          应用
        </button>
      </div>
    </div>
  );
}

function GroupMemberModelRow({
  group,
  activeThread,
  member,
  isHost,
  highlighted,
  scope,
  onUpdateModel,
  onFlash
}: {
  group: Bot;
  activeThread?: ProjectThread | null;
  member: Bot;
  isHost: boolean;
  highlighted: boolean;
  scope: 'group' | 'thread';
  onUpdateModel: (payload: ModelUpdatePayload) => Promise<void> | void;
  onFlash?: (msg: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [customId, setCustomId] = useState('');
  const { catalog, loading, refresh } = useEngineModels(
    member.id,
    member.engine,
    member.providerId,
    expanded
  );
  const state = resolveEffectiveGroupMember(
    member,
    group,
    scope === 'thread' ? activeThread : null
  );
  const memberTiers = useMemo(
    () => getTiersForModel(state.baseModel, member.engine, catalog),
    [state.baseModel, member.engine, catalog]
  );
  const writeScope = scope === 'thread' && activeThread ? 'thread' : 'bot';

  const applyMember = async (patch: {
    model?: string | null;
    effort?: EffortTier;
    syncToGlobal?: boolean;
  }) => {
    const nextBase = patch.model !== undefined ? patch.model : state.baseModel;
    const nextTiers = getTiersForModel(nextBase, member.engine, catalog);
    const nextEff = patch.effort
      ? clampTierForModel(patch.effort, nextTiers)
      : clampTierForModel(state.effort, nextTiers);
    await onUpdateModel({
      botId: group.id,
      threadId: activeThread?.id || null,
      scope: writeScope,
      memberId: member.id,
      model: nextBase,
      effort: nextEff,
      ...(patch.syncToGlobal ? { syncToGlobal: true } : {})
    });
  };

  return (
    <div className={`gmm-row ${highlighted ? 'highlighted' : ''} ${expanded ? 'expanded' : ''}`}>
      <div className="gmm-main">
        <div className="gmm-id">
          <BlobAvatar color={member.color} variant={member.blob} size={22} />
          <div className="gmm-name-wrap">
            <div className="gmm-name-line">
              <strong>{member.name}</strong>
              {isHost ? <span className="gmm-tag host">主持</span> : null}
              {highlighted && !isHost ? <span className="gmm-tag hit">将发言</span> : null}
              <span className={`gmm-tag src-${state.overrideSource}`}>
                {state.overrideSource === 'thread'
                  ? '本项目'
                  : state.overrideSource === 'group'
                  ? '本群'
                  : '全局'}
              </span>
            </div>
            <div className="gmm-sub">
              {member.engine || 'claude'}
              {state.baseModel
                ? ` · ${state.baseModel} (${shortTierLabel(state.effort, state.baseModel, member.engine)})`
                : ` · 跟随默认 (${shortTierLabel(state.effort, null, member.engine)})`}
            </div>
          </div>
        </div>

        <div className="gmm-controls">
          <button
            type="button"
            className="gmm-model-btn"
            onClick={() => setExpanded((v) => !v)}
            title="展开切换该成员的基础模型"
          >
            <span>{shortModelLabel(state.baseModel, member.engine)}</span>
            <span className="pill-caret">{expanded ? '▴' : '▾'}</span>
          </button>

          <TierCapsuleBar
            tiers={memberTiers}
            activeTier={state.effort}
            activeModelSelected
            compact
            onPick={(ef) => applyMember({ effort: ef })}
          />

          {state.overrideSource !== 'default' ? (
            <>
              <button
                type="button"
                className="gmm-mini-act"
                title="还原为该成员 Bot 自己的全局默认设置"
                onClick={async () => {
                  await onUpdateModel({
                    botId: group.id,
                    threadId: activeThread?.id || null,
                    scope: writeScope,
                    memberId: member.id,
                    model: null,
                    effort: member.effort || 'high'
                  });
                  onFlash?.(`已恢复「${member.name}」为全局默认`);
                }}
              >
                ↺
              </button>
              <button
                type="button"
                className="gmm-mini-act"
                title="把此配置同步设为该成员 Bot 的全局默认（单聊/其他群也会用）"
                onClick={async () => {
                  await applyMember({ model: state.baseModel, effort: state.effort, syncToGlobal: true });
                  onFlash?.(`已把「${member.name}」当前模型设为全局默认 ✓`);
                }}
              >
                全局
              </button>
            </>
          ) : null}
        </div>
      </div>

      {expanded ? (
        <div className="gmm-picker-drawer">
          <div className="gmm-picker-head">
            <span>选择「{member.name}」基础模型</span>
            <button type="button" className="model-refresh-btn" onClick={refresh} disabled={loading}>
              {loading ? '…' : '↻'}
            </button>
          </div>
          <div className="gmm-chip-grid">
            <button
              type="button"
              className={`gmm-model-chip ${!state.baseModel ? 'active' : ''}`}
              onClick={() => {
                applyMember({ model: null });
                setExpanded(false);
              }}
            >
              跟随成员默认
            </button>
            {(catalog?.items || []).map((it) => (
              <button
                key={it.id}
                type="button"
                className={`gmm-model-chip ${state.baseModel === it.id ? 'active' : ''}`}
                title={it.description || it.id}
                onClick={() => {
                  applyMember({ model: it.id, effort: state.baseModel === it.id ? state.effort : it.defaultTier || state.effort });
                  setExpanded(false);
                }}
              >
                {it.label}
              </button>
            ))}
          </div>
          <div className="model-custom-row" style={{ marginTop: 6, paddingTop: 6 }}>
            <input
              value={customId}
              onChange={(e) => setCustomId(e.target.value)}
              placeholder={`手动输入 ${member.name} 模型 ID`}
              className="model-mini-input"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && customId.trim()) {
                  e.preventDefault();
                  applyMember({ model: customId.trim() });
                  setCustomId('');
                  setExpanded(false);
                }
              }}
            />
            <button
              type="button"
              className="btn-primary slim"
              disabled={!customId.trim()}
              onClick={() => {
                if (!customId.trim()) return;
                applyMember({ model: customId.trim() });
                setCustomId('');
                setExpanded(false);
              }}
            >
              应用
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function GroupModelMatrixPopover({
  group,
  activeThread,
  hasMultipleThreads,
  members,
  hostBot,
  highlightedIds,
  onUpdateModel,
  onApplyPreset,
  onFlash,
  onClose
}: {
  group: Bot;
  activeThread?: ProjectThread | null;
  hasMultipleThreads?: boolean;
  members: Bot[];
  hostBot?: Bot | null;
  highlightedIds: Set<string>;
  onUpdateModel: (payload: ModelUpdatePayload) => Promise<void> | void;
  onApplyPreset: (payload: {
    botId: string;
    threadId?: string | null;
    scope?: 'group' | 'thread';
    mode: 'default' | 'speed' | 'balanced' | 'deep';
  }) => Promise<void> | void;
  onFlash?: (msg: string) => void;
  onClose: () => void;
}) {
  const hasThreadOverride = Boolean(
    activeThread?.groupModelOverrides && Object.keys(activeThread.groupModelOverrides).length
  );
  const [scope, setScope] = useState<'group' | 'thread'>(hasThreadOverride ? 'thread' : 'group');
  const [applyingPreset, setApplyingPreset] = useState<string | null>(null);
  const currentPreset = (
    (scope === 'thread' ? activeThread?.groupPresetMode : null) ||
    group.groupPresetMode ||
    'default'
  ) as GroupPresetMode;

  const triggerPreset = async (mode: 'default' | 'speed' | 'balanced' | 'deep') => {
    setApplyingPreset(mode);
    try {
      await onApplyPreset({
        botId: group.id,
        threadId: activeThread?.id || null,
        scope,
        mode
      });
      onFlash?.(`已将群模型切换为「${presetModeLabel(mode)}」✓`);
    } finally {
      setApplyingPreset(null);
    }
  };

  return (
    <div className="composer-popover group-model-popover" role="menu">
      <div className="cp-head model-pop-head">
        <span>{group.name} · 成员模型与档位矩阵</span>
        <div className="model-pop-actions">
          {activeThread && (hasMultipleThreads || hasThreadOverride) ? (
            <div className="model-scope-seg" title="选择本群默认还是仅当前项目标签页">
              <button
                type="button"
                className={scope === 'group' ? 'active' : ''}
                onClick={() => setScope('group')}
              >
                全群生效
              </button>
              <button
                type="button"
                className={scope === 'thread' ? 'active' : ''}
                onClick={() => setScope('thread')}
              >
                仅本项目
              </button>
            </div>
          ) : null}
          <button type="button" className="icon-btn small" onClick={onClose} title="关闭">
            ×
          </button>
        </div>
      </div>

      <div className="gmm-preset-bar">
        <span className="gmm-preset-label">一键情景</span>
        {(
          [
            ['default', '各跟默认', '清空本群覆盖，全部用各成员自己的配置'],
            ['speed', '极速省流', '全员切到各引擎轻量快模型 + 低档思考'],
            ['balanced', '均衡主力', '全员切到主力平衡模型 + 均衡档位'],
            ['deep', '最强深度', '全员切到各引擎旗舰推理模型 + 最高档位']
          ] as const
        ).map(([mode, label, desc]) => (
          <button
            key={mode}
            type="button"
            className={`gmm-preset-btn ${currentPreset === mode ? 'active' : ''}`}
            title={desc}
            disabled={Boolean(applyingPreset)}
            onClick={() => triggerPreset(mode)}
          >
            {applyingPreset === mode ? '切换中…' : label}
          </button>
        ))}
      </div>

      <div className="gmm-list">
        {members.map((m) => (
          <GroupMemberModelRow
            key={m.id}
            group={group}
            activeThread={activeThread}
            member={m}
            isHost={hostBot?.id === m.id}
            highlighted={highlightedIds.has(m.id)}
            scope={scope}
            onUpdateModel={onUpdateModel}
            onFlash={onFlash}
          />
        ))}
      </div>
    </div>
  );
}

export function DetailsModelSection({
  bot,
  activeThread,
  allBots,
  customEngines,
  onUpdateModel,
  onApplyPreset,
  onFlash
}: {
  bot: Bot;
  activeThread?: ProjectThread | null;
  allBots: Bot[];
  customEngines?: CustomEngine[];
  onUpdateModel: (payload: ModelUpdatePayload) => Promise<void> | void;
  onApplyPreset?: (payload: {
    botId: string;
    threadId?: string | null;
    scope?: 'group' | 'thread';
    mode: 'default' | 'speed' | 'balanced' | 'deep';
  }) => Promise<void> | void;
  onFlash: (msg: string) => void;
}) {
  const isGroup = bot.kind === 'group';
  const [customInput, setCustomInput] = useState('');
  const { catalog, loading, refresh } = useEngineModels(
    bot.id,
    bot.engine,
    bot.providerId,
    !isGroup
  );

  if (isGroup) {
    const members = allBots.filter(
      (b) => b.kind !== 'group' && Array.isArray(bot.memberIds) && bot.memberIds.includes(b.id)
    );
    const hostBot =
      members.find((m) => m.id === bot.hostBotId) ||
      members.find((m) => m.engine === 'claude') ||
      members[0] ||
      null;
    const preset = (activeThread?.groupPresetMode || bot.groupPresetMode || 'default') as GroupPresetMode;

    return (
      <div className="bento-drawer-card">
        <div className="bento-card-head">
          <span className="bento-card-title">
            <span>群成员模型配置</span>
            <span className="bento-pill soft">{presetModeLabel(preset)}</span>
          </span>
          {onApplyPreset ? (
            <button
              type="button"
              className="bento-pill outline"
              style={{ cursor: 'pointer' }}
              onClick={async () => {
                await onApplyPreset({ botId: bot.id, threadId: activeThread?.id || null, scope: 'group', mode: 'default' });
                onFlash('已重置全群成员模型为各自默认 ✓');
              }}
            >
              全部还原默认
            </button>
          ) : null}
        </div>
        <div className="gmm-details-list">
          {members.map((m) => (
            <GroupMemberModelRow
              key={m.id}
              group={bot}
              activeThread={activeThread}
              member={m}
              isHost={hostBot?.id === m.id}
              highlighted={false}
              scope="group"
              onUpdateModel={onUpdateModel}
              onFlash={onFlash}
            />
          ))}
        </div>
      </div>
    );
  }

  const eff = resolveEffectiveSingleModel(bot, activeThread);
  const tiers = getTiersForModel(eff.baseModel, bot.engine, catalog);
  const engineName =
    bot.engine === 'antigravity'
      ? 'Antigravity (agy CLI)'
      : bot.engine === 'codex'
      ? 'Codex CLI'
      : bot.engine?.startsWith('custom:')
      ? customEngines?.find((c) => `custom:${c.id}` === bot.engine)?.name || '自定义引擎'
      : 'Claude Code';

  return (
    <div className="bento-drawer-card">
      <div className="bento-card-head">
        <span className="bento-card-title">
          <span>默认模型与档位</span>
          <span className={`bento-pill ${eff.isThreadScoped ? 'blue' : 'soft'}`}>
            {eff.isThreadScoped
              ? '本项目覆盖'
              : `${shortModelLabel(eff.baseModel, bot.engine)} · ${shortTierLabel(eff.effort, eff.baseModel, bot.engine)}`}
          </span>
        </span>
        <button
          type="button"
          className="bento-pill outline"
          style={{ cursor: 'pointer' }}
          onClick={refresh}
          disabled={loading}
        >
          {loading ? '刷新中…' : '刷新列表'}
        </button>
      </div>

      <select
        style={{ width: '100%', padding: '6px 10px', fontSize: 12 }}
        value={eff.baseModel || ''}
        onChange={async (e) => {
          const val = e.target.value || null;
          const nextTiers = getTiersForModel(val, bot.engine, catalog);
          const nextEff = clampTierForModel(eff.effort, nextTiers);
          await onUpdateModel({
            botId: bot.id,
            threadId: activeThread?.id || null,
            scope: 'bot',
            model: val,
            effort: nextEff
          });
          onFlash(val ? `已切换默认模型为 ${shortModelLabel(val, bot.engine)} ✓` : '已恢复为跟随默认模型 ✓');
        }}
      >
        <option value="">{catalog?.defaultLabel || '跟随引擎 / 供应商默认'}</option>
        {(catalog?.items || []).map((it) => (
          <option key={it.id} value={it.id}>
            {it.label} ({it.id})
          </option>
        ))}
        {eff.baseModel && !(catalog?.items || []).some((it) => it.id === eff.baseModel) ? (
          <option value={eff.baseModel}>{eff.baseModel}（自定义）</option>
        ) : null}
      </select>

      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
        <input
          value={customInput}
          onChange={(e) => setCustomInput(e.target.value)}
          placeholder="手动输入自定义模型 ID…"
          style={{ flex: 1, padding: '5px 8px', fontSize: 12 }}
          onKeyDown={async (e) => {
            if (e.key === 'Enter' && customInput.trim()) {
              e.preventDefault();
              const val = customInput.trim();
              await onUpdateModel({ botId: bot.id, threadId: activeThread?.id || null, scope: 'bot', model: val, effort: eff.effort });
              setCustomInput('');
              onFlash(`已切换为 ${val} ✓`);
            }
          }}
        />
        <button
          type="button"
          className="btn-ghost slim"
          disabled={!customInput.trim()}
          onClick={async () => {
            const val = customInput.trim();
            if (!val) return;
            await onUpdateModel({ botId: bot.id, threadId: activeThread?.id || null, scope: 'bot', model: val, effort: eff.effort });
            setCustomInput('');
            onFlash(`已切换为 ${val} ✓`);
          }}
        >
          应用
        </button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, gap: 8, flexWrap: 'wrap' }}>
        <span className="bento-card-sub" style={{ margin: 0 }}>
          {engineName} · 档位
        </span>
        <TierCapsuleBar
          tiers={tiers}
          activeTier={eff.effort}
          activeModelSelected
          onPick={async (ef) => {
            await onUpdateModel({
              botId: bot.id,
              threadId: activeThread?.id || null,
              scope: eff.isThreadScoped && activeThread ? 'thread' : 'bot',
              model: eff.baseModel || null,
              effort: ef
            });
            onFlash(`档位已切换为「${shortTierLabel(ef, eff.baseModel, bot.engine)}」✓`);
          }}
        />
      </div>
    </div>
  );
}
