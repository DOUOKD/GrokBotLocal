'use strict';

/**
 * GrokBot Local 协作内核 v4（Mission Engine）统一门面。
 * 对外完全保留 v3.2.8 全部导出名，并新增 parsePlan / parseResult / runMission / __setInvoker。
 */
const runtime = require('./collab/runtime.cjs');
const protocol = require('./collab/protocol.cjs');
const invoke = require('./collab/invoke.cjs');
const dag = require('./collab/dag.cjs');
const mission = require('./collab/mission.cjs');
const chat = require('./collab/chat.cjs');
const group = require('./collab/group.cjs');
const roundtable = require('./collab/roundtable.cjs');
const control = require('./collab/control.cjs');

module.exports = {
  setEmitter: runtime.setEmitter,
  sendMessage: control.sendMessage,
  editAndResend: control.editAndResend,
  compactConversation: chat.compactConversation,
  retryMessage: control.retryMessage,
  startRoundtable: roundtable.startRoundtable,
  addRoundtableRound: roundtable.addRoundtableRound,
  adoptRoundtableProposal: roundtable.adoptRoundtableProposal,
  runChat: chat.runChat,
  runGroupChat: group.runGroupChat,
  runComputer: chat.runComputer,
  approveTask: control.approveTask,
  resumeTask: control.resumeTask,
  cancelTask: control.cancelTask,
  cancelBotTasks: control.cancelBotTasks,
  cancelAll: control.cancelAll,
  parseHandoffs: protocol.parseHandoffs,
  stripHandoffs: protocol.stripHandoffs,
  rejectTask: control.rejectTask,
  answerChoice: control.answerChoice,
  needsComputer: protocol.needsComputer,
  parseDispatches: protocol.parseDispatches,
  stripDispatches: protocol.stripDispatches,
  runDagPool: dag.runDagPool,
  parseChoices: protocol.parseChoices,
  stripChoices: protocol.stripChoices,
  parseDiscuss: protocol.parseDiscuss,
  stripDiscuss: protocol.stripDiscuss,
  unwrapEngineResult: runtime.unwrapEngineResult,
  isBillingText: runtime.isBillingText,
  __probeEngine: invoke.probeEngine,
  // v4 新增导出
  parsePlan: protocol.parsePlan,
  parseResult: protocol.parseResult,
  runMission: mission.runMission,
  __setInvoker: invoke.setInvoker
};
