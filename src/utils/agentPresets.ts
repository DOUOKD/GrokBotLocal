import { Bot, PlanetPresetId } from '../types';

export interface PlanetPresetMeta {
  id: PlanetPresetId;
  label: string;
  desc: string;
  color: string;
  atmoColor: string;
  atmoRgb: [number, number, number];
  defaultRing: boolean;
}

export const PLANET_PRESETS: PlanetPresetMeta[] = [
  {
    id: 'earth',
    label: '蔚蓝地球',
    desc: '大陆海洋 + 云层 + 夜半球灯火',
    color: '#3B82F6',
    atmoColor: '#38bdf8',
    atmoRgb: [0.22, 0.74, 0.97],
    defaultRing: false
  },
  {
    id: 'saturn',
    label: '黄金环带星',
    desc: '气态条纹 + 卡西尼双环',
    color: '#D97757',
    atmoColor: '#fbbf24',
    atmoRgb: [0.98, 0.75, 0.14],
    defaultRing: true
  },
  {
    id: 'mars',
    label: '赤红火星',
    desc: '撞击坑 + 沙尘岩质地表',
    color: '#E05A47',
    atmoColor: '#f97316',
    atmoRgb: [0.98, 0.45, 0.09],
    defaultRing: false
  },
  {
    id: 'emerald',
    label: '翡翠气态星',
    desc: '青绿风暴带 + 极光冰环',
    color: '#10A37F',
    atmoColor: '#34d399',
    atmoRgb: [0.20, 0.83, 0.60],
    defaultRing: true
  },
  {
    id: 'amethyst',
    label: '紫晶冰巨星',
    desc: '深紫晶脉 + 冰晶边缘散射',
    color: '#7C3AED',
    atmoColor: '#a855f7',
    atmoRgb: [0.66, 0.33, 0.97],
    defaultRing: false
  },
  {
    id: 'obsidian_lava',
    label: '熔岩黑曜石',
    desc: '玄武岩外壳 + 地表熔岩裂隙',
    color: '#EA580C',
    atmoColor: '#fb7185',
    atmoRgb: [0.98, 0.35, 0.25],
    defaultRing: false
  },
  {
    id: 'ice',
    label: '极地冰封星',
    desc: '冰川裂谷 + 高反光冰面',
    color: '#06B6D4',
    atmoColor: '#67e8f9',
    atmoRgb: [0.40, 0.91, 0.98],
    defaultRing: true
  },
  {
    id: 'solar',
    label: '恒星日冕星',
    desc: '高能等离子耀斑 + 炽金光晕',
    color: '#F59E0B',
    atmoColor: '#fde047',
    atmoRgb: [0.99, 0.85, 0.28],
    defaultRing: false
  }
];

export function getPlanetMeta(id?: PlanetPresetId): PlanetPresetMeta {
  return PLANET_PRESETS.find((p) => p.id === id) || PLANET_PRESETS[0];
}

export function defaultPlanetForBot(bot: Pick<Bot, 'engine' | 'planetPreset' | 'planetRing'>, fallbackIndex = 0): {
  preset: PlanetPresetId;
  ring: boolean;
} {
  if (bot.planetPreset) {
    const meta = getPlanetMeta(bot.planetPreset);
    return { preset: meta.id, ring: typeof bot.planetRing === 'boolean' ? bot.planetRing : meta.defaultRing };
  }
  const eng = String(bot.engine || '').toLowerCase();
  if (eng === 'claude') return { preset: 'earth', ring: typeof bot.planetRing === 'boolean' ? bot.planetRing : false };
  if (eng === 'codex') return { preset: 'saturn', ring: typeof bot.planetRing === 'boolean' ? bot.planetRing : true };
  if (eng === 'antigravity') return { preset: 'mars', ring: typeof bot.planetRing === 'boolean' ? bot.planetRing : false };
  if (eng.includes('deepseek')) return { preset: 'emerald', ring: typeof bot.planetRing === 'boolean' ? bot.planetRing : true };
  if (eng.includes('kimi')) return { preset: 'amethyst', ring: typeof bot.planetRing === 'boolean' ? bot.planetRing : false };
  if (eng.includes('qwen')) return { preset: 'ice', ring: typeof bot.planetRing === 'boolean' ? bot.planetRing : true };
  if (eng.includes('ollama')) return { preset: 'obsidian_lava', ring: typeof bot.planetRing === 'boolean' ? bot.planetRing : false };
  const autoPool: PlanetPresetId[] = ['emerald', 'amethyst', 'ice', 'obsidian_lava', 'solar', 'saturn', 'mars'];
  const picked = autoPool[fallbackIndex % autoPool.length];
  const meta = getPlanetMeta(picked);
  return { preset: picked, ring: typeof bot.planetRing === 'boolean' ? bot.planetRing : meta.defaultRing };
}

export interface AgentPresetTemplate {
  id: string;
  label: string;
  badge: string;
  desc: string;
  defaultName: string;
  defaultRole: string;
  color: string;
  blob: number;
  planetPreset: PlanetPresetId;
  planetRing: boolean;
  engineKind: 'claude' | 'codex' | 'antigravity' | 'custom';
  baseUrl?: string;
  model?: string;
  keyHint?: string;
  needKey?: boolean;
}

export const AGENT_PRESETS: AgentPresetTemplate[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    badge: 'CL',
    desc: '主控统筹、架构设计与代码审查',
    defaultName: 'Claude 助手',
    defaultRole: '统筹与代码',
    color: '#00b3a4',
    blob: 0,
    planetPreset: 'earth',
    planetRing: false,
    engineKind: 'claude'
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    badge: 'CX',
    desc: '本机命令执行、重构与测试闭环',
    defaultName: 'Codex 执行',
    defaultRole: '执行与构建',
    color: '#f59e0b',
    blob: 1,
    planetPreset: 'saturn',
    planetRing: true,
    engineKind: 'codex'
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    badge: 'AG',
    desc: 'Gemini 长上下文调研与工具调用',
    defaultName: 'Antigravity 调研',
    defaultRole: '深度调研与对比',
    color: '#6366f1',
    blob: 2,
    planetPreset: 'mars',
    planetRing: false,
    engineKind: 'antigravity'
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    badge: 'DS',
    desc: 'DeepSeek Chat / R1 深度推理',
    defaultName: 'DeepSeek',
    defaultRole: '深度推理与算法',
    color: '#10b981',
    blob: 3,
    planetPreset: 'emerald',
    planetRing: true,
    engineKind: 'custom',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-reasoner',
    keyHint: 'sk-...',
    needKey: true
  },
  {
    id: 'kimi',
    label: 'Kimi / Moonshot',
    badge: 'KM',
    desc: '超长中文文档分析与总结',
    defaultName: 'Kimi',
    defaultRole: '长文分析与策划',
    color: '#7c3aed',
    blob: 1,
    planetPreset: 'amethyst',
    planetRing: false,
    engineKind: 'custom',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-auto',
    keyHint: 'sk-...',
    needKey: true
  },
  {
    id: 'qwen',
    label: '通义千问 Qwen',
    badge: 'QW',
    desc: '阿里云百炼 Qwen-Max / Coder',
    defaultName: 'Qwen 千问',
    defaultRole: '编码与中文撰写',
    color: '#06b6d4',
    blob: 2,
    planetPreset: 'ice',
    planetRing: true,
    engineKind: 'custom',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-max',
    keyHint: 'sk-...',
    needKey: true
  },
  {
    id: 'glm',
    label: '智谱清言 GLM',
    badge: 'GL',
    desc: 'GLM-4 工具调用与多轮问答',
    defaultName: 'GLM 智谱',
    defaultRole: '全能协作者',
    color: '#2563eb',
    blob: 0,
    planetPreset: 'solar',
    planetRing: false,
    engineKind: 'custom',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-plus',
    keyHint: 'API Key',
    needKey: true
  },
  {
    id: 'openai',
    label: 'OpenAI GPT',
    badge: 'OA',
    desc: 'GPT-4o / o3-mini 官方或中转接口',
    defaultName: 'GPT-4o',
    defaultRole: '通用智能助手',
    color: '#10a37f',
    blob: 1,
    planetPreset: 'saturn',
    planetRing: true,
    engineKind: 'custom',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    keyHint: 'sk-...',
    needKey: true
  },
  {
    id: 'ollama',
    label: '本地 Ollama',
    badge: 'OL',
    desc: '零成本本机私有大模型（11434端口）',
    defaultName: 'Ollama 本地',
    defaultRole: '本地离线隐私',
    color: '#ea580c',
    blob: 3,
    planetPreset: 'obsidian_lava',
    planetRing: false,
    engineKind: 'custom',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:14b',
    keyHint: '本地可留空',
    needKey: false
  },
  {
    id: 'custom_http',
    label: '自定义兼容接口',
    badge: 'HTTP',
    desc: '任意 OpenAI 兼容中转站 / 私有网关',
    defaultName: '自定义 Agent',
    defaultRole: '专属岗位',
    color: '#ec4899',
    blob: 2,
    planetPreset: 'amethyst',
    planetRing: true,
    engineKind: 'custom',
    baseUrl: 'https://',
    model: '',
    keyHint: 'sk-...',
    needKey: true
  }
];
