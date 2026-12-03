import 'dotenv/config';

import { promises as dns } from 'node:dns';
import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cron from 'node-cron';
import express from 'express';
import mongoose from 'mongoose';
import nodemailer from 'nodemailer';
import { timingSafeEqual } from 'node:crypto';
import { diagnoseCheck, formatHttpStatus } from './diagnosis.js';
import { payloadHash, validateAnalysisBatch } from './analysis-ingestion.js';
import { createAuthRouter } from './auth.js';
import {
  allowedErrorLogSeverities,
  canViewMonitor,
  isAdmin,
  userAssignedMonitorIds,
  visibleMonitors,
} from './authorization.js';
import { getAcceptedRecipients, getPendingRecipients } from './email-delivery.js';
import {
  assertMonitorRedirectAllowed,
  isAllowedLocalIPv4,
  isAllowedLocalIPv4ByAllowlist,
  isAllowlistedLocalMonitor,
  isLocalMonitorUrl,
} from './monitor-url-policy.js';
import { isMonitorAlertEnabled } from './notification-policy.js';
import {
  canViewLogAgent,
  inferUniqueLocalHostTargetId,
  isAllowlistedLogAgent,
} from './log-target-policy.js';
import {
  createAgentToken,
  getAgentStatus,
  hashAgentToken,
  validateAgentMetrics,
  validateAgentUpdate,
} from './monitoring-agent.js';
import { compareLogsByReceivedAtDescending, logReceivedAtSort } from './log-ordering.js';
import { buildSmtpTransportOptions } from './smtp-config.js';
import { startLogReceiver } from './log-receiver.js';
import { createTokenServiceFromEnv } from './token-service.js';
import { createMonitorController } from './controllers/monitor-controller.js';
import { createMonitorRoutes } from './routes/monitor-routes.js';
import { createMonitorService } from './services/monitor-service.js';
import {
  AnalysisIngestionReceipt,
  AnalysisServer,
  AgentMetric,
  Check,
  Incident,
  LogAnalysis,
  LogAnomaly,
  LogCorrelation,
  LogEvent,
  Monitor,
  MonitoringAgent,
  NotificationOutbox,
  RootCauseAnalysis,
  SystemIncident,
  analysisRecordModels,
} from './models/index.js';

const app = express();
const port = Number(process.env.PORT || 4000);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const memory = {
  monitors: [],
  checks: [],
  incidents: [],
  agents: [],
  agentMetrics: [],
  logs: [],
  analysisServers: [],
  logAnalyses: [],
  logCorrelations: [],
  logAnomalies: [],
  rootCauseAnalyses: [],
  systemIncidents: [],
  analysisReceipts: [],
  notificationOutbox: [],
};
let storageMode = 'memory';
let mailer;
const activeChecks = new Map();
const deletingMonitors = new Set();
const lastResourceChecks = new Map();
// Dem so lan SLOW lien tiep theo tung monitor (reset ve 0 khi site UP hoac DOWN)
const slowConsecutiveCounts = new Map();

async function releaseUserMonitors(userId) {
  if (storageMode === 'mongodb') {
    await Promise.all([
      Monitor.updateMany({ ownerId: userId }, { $set: { ownerId: '' } }),
      MonitoringAgent.updateMany({ ownerId: userId }, { $set: { ownerId: '' } }),
    ]);
    return;
  }
  for (const monitor of memory.monitors) {
    if (monitor.ownerId === userId) monitor.ownerId = '';
  }
  for (const agent of memory.agents) {
    if (agent.ownerId === userId) agent.ownerId = '';
  }
}

const serialize = (value) => {
  const record = value?.toObject ? value.toObject() : value;
  return record ? { ...record, id: String(record._id ?? record.id), _id: undefined, __v: undefined } : null;
};

function serializeAgent(value) {
  const record = value?.toObject ? value.toObject() : value;
  if (!record) return null;
  const { tokenHash: _tokenHash, logTokenHash: _logTokenHash, _id, __v, ...agent } = record;
  return { ...agent, id: String(_id ?? record.id) };
}

function serializeAnalysisServer(value) {
  const record = value?.toObject ? value.toObject() : value;
  if (!record) return null;
  const { tokenHash: _tokenHash, _id, __v, ...server } = record;
  return { ...server, agentId: server.serverId, id: String(_id ?? record.id) };
}

async function listAnalysisServers() {
  return storageMode === 'mongodb'
    ? (await AnalysisServer.find().sort({ createdAt: -1 })).map(serializeAnalysisServer)
    : [...memory.analysisServers].sort((a, b) => b.createdAt - a.createdAt).map(serializeAnalysisServer);
}

async function getAnalysisServer(id) {
  if (storageMode === 'mongodb') {
    if (!mongoose.isValidObjectId(id)) return null;
    return serializeAnalysisServer(await AnalysisServer.findById(id));
  }
  return serializeAnalysisServer(memory.analysisServers.find((server) => server.id === id));
}

async function getAnalysisServerByServerId(serverId) {
  if (storageMode === 'mongodb') {
    return serializeAnalysisServer(await AnalysisServer.findOne({ serverId }));
  }
  return serializeAnalysisServer(memory.analysisServers.find((server) => server.serverId === serverId));
}

async function getAnalysisServerCredential(serverId) {
  if (storageMode === 'mongodb') {
    const record = await AnalysisServer.findOne({ serverId, isActive: true }).select('+tokenHash');
    return record ? { ...serializeAnalysisServer(record), tokenHash: record.tokenHash } : null;
  }
  const record = memory.analysisServers.find((server) => server.serverId === serverId && server.isActive);
  return record ? { ...serializeAnalysisServer(record), tokenHash: record.tokenHash } : null;
}

async function createAnalysisServer(data) {
  if (storageMode === 'mongodb') return serializeAnalysisServer(await AnalysisServer.create(data));
  const now = new Date();
  const server = {
    ...data,
    id: crypto.randomUUID(),
    lastHeartbeatAt: null,
    lastForwardedAt: null,
    pendingQueue: null,
    retryQueue: null,
    sentMessages: null,
    lastError: '',
    createdAt: now,
    updatedAt: now,
  };
  memory.analysisServers.push(server);
  return serializeAnalysisServer(server);
}

async function updateAnalysisServer(id, changes) {
  if (storageMode === 'mongodb') {
    if (!mongoose.isValidObjectId(id)) return null;
    return serializeAnalysisServer(await AnalysisServer.findByIdAndUpdate(id, changes, {
      new: true,
      runValidators: true,
    }));
  }
  const server = memory.analysisServers.find((item) => item.id === id);
  if (!server) return null;
  Object.assign(server, changes, { updatedAt: new Date() });
  return serializeAnalysisServer(server);
}

async function listAgents() {
  return storageMode === 'mongodb'
    ? (await MonitoringAgent.find().sort({ createdAt: -1 })).map(serializeAgent)
    : [...memory.agents].sort((a, b) => b.createdAt - a.createdAt).map(serializeAgent);
}

async function getAgent(id) {
  if (storageMode === 'mongodb') {
    if (!mongoose.isValidObjectId(id)) return null;
    return serializeAgent(await MonitoringAgent.findById(id));
  }
  return serializeAgent(memory.agents.find((agent) => agent.id === id));
}

async function createAgent(data) {
  if (storageMode === 'mongodb') return serializeAgent(await MonitoringAgent.create(data));
  const now = new Date();
  const agent = {
    ...data,
    id: crypto.randomUUID(),
    lastSeenAt: null,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
  memory.agents.push(agent);
  return serializeAgent(agent);
}

async function updateAgent(id, changes) {
  if (storageMode === 'mongodb') {
    if (!mongoose.isValidObjectId(id)) return null;
    return serializeAgent(await MonitoringAgent.findByIdAndUpdate(id, changes, {
      new: true,
      runValidators: true,
    }));
  }
  const agent = memory.agents.find((item) => item.id === id);
  if (!agent) return null;
  Object.assign(agent, changes, { updatedAt: new Date() });
  return serializeAgent(agent);
}

async function agentIdInUse(agentId, exceptId) {
  if (storageMode === 'mongodb') {
    return Boolean(await MonitoringAgent.exists({ agentId, _id: { $ne: exceptId } }));
  }
  return memory.agents.some((agent) => agent.id !== exceptId && agent.agentId === agentId);
}

async function migrateAgentIdentityData(previousAgentId, agentId) {
  if (storageMode === 'mongodb') {
    await Promise.all([
      LogEvent.updateMany({ agentId: previousAgentId }, { $set: { agentId } }),
      AgentMetric.updateMany({ agentId: previousAgentId }, { $set: { agentId } }),
    ]);
    return;
  }
  for (const log of memory.logs) {
    if (log.agentId === previousAgentId) log.agentId = agentId;
  }
  for (const metric of memory.agentMetrics) {
    if (metric.agentId === previousAgentId) metric.agentId = agentId;
  }
}

async function removeAgent(id) {
  if (storageMode === 'mongodb') {
    if (!mongoose.isValidObjectId(id)) return false;
    const deleted = await MonitoringAgent.findByIdAndDelete(id);
    if (!deleted) return false;
    await AgentMetric.deleteMany({ agentId: id });
    return true;
  }
  const exists = memory.agents.some((agent) => agent.id === id);
  memory.agents = memory.agents.filter((agent) => agent.id !== id);
  memory.agentMetrics = memory.agentMetrics.filter((metric) => metric.agentId !== id);
  return exists;
}

async function findAgentCredential(agentId, token, agentType) {
  const tokenHash = hashAgentToken(token);
  if (storageMode === 'mongodb') {
    const credentialField = agentType === 'monitoring-agent' ? 'tokenHash' : 'logTokenHash';
    const identity = { isActive: true };
    const credential = {
      $or: [
        { [credentialField]: tokenHash },
        ...(agentType === 'log-agent'
          ? [{ logTokenHash: '' }, { logTokenHash: { $exists: false } }]
          : []),
      ],
    };
    let agent = await MonitoringAgent.findOne({
      $and: [{ agentId }, identity, credential],
    }).select('+tokenHash +logTokenHash');
    if (!agent && mongoose.isValidObjectId(agentId)) {
      agent = await MonitoringAgent.findOne({
        $and: [{ _id: agentId }, identity, credential],
      }).select('+tokenHash +logTokenHash');
    }
    if (!agent) return null;
    if (agentType === 'log-agent' && agent.logTokenHash && agent.logTokenHash !== tokenHash) return null;
    if (agentType === 'log-agent' && !agent.logTokenHash && agent.tokenHash !== tokenHash) return null;
    return serializeAgent(agent);
  }
  const agent = memory.agents.find((item) => {
    if ((item.agentId !== agentId && item.id !== agentId) || !item.isActive) return false;
    if (agentType === 'monitoring-agent') return item.tokenHash === tokenHash;
    return item.logTokenHash ? item.logTokenHash === tokenHash : item.tokenHash === tokenHash;
  });
  return agent ? serializeAgent(agent) : null;
}

async function updateAgentLastSeen(id, lastSeenAt) {
  if (storageMode === 'mongodb') {
    await MonitoringAgent.updateOne({ _id: id }, { $set: { lastSeenAt } });
    return;
  }
  const agent = memory.agents.find((item) => item.id === id);
  if (agent) agent.lastSeenAt = lastSeenAt;
}

async function saveAgentMetric(agentId, metric) {
  const record = { agentId, sampledAt: metric.sampledAt, metrics: metric };
  if (storageMode === 'mongodb') return AgentMetric.create(record);
  memory.agentMetrics.push({ ...record, id: crypto.randomUUID() });
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  memory.agentMetrics = memory.agentMetrics.filter((item) => new Date(item.sampledAt).getTime() >= cutoff);
  if (memory.agentMetrics.length > 10000) memory.agentMetrics.splice(0, memory.agentMetrics.length - 10000);
  return record;
}

async function agentMetricsFor(agentId, since) {
  if (storageMode === 'mongodb') {
    return AgentMetric.find({ agentId, sampledAt: { $gte: since } })
      .sort({ sampledAt: -1 })
      .limit(10000)
      .lean();
  }
  return memory.agentMetrics
    .filter((metric) => metric.agentId === agentId && new Date(metric.sampledAt).getTime() >= since.getTime())
    .sort((a, b) => new Date(b.sampledAt).getTime() - new Date(a.sampledAt).getTime())
    .slice(0, 10000);
}

async function findTcpAgent(agentId, token) {
  try {
    const claims = auth.tokenService.verifyAccessToken(token, { tokenAudience: 'log-agent' });
    if (claims.agent_type !== 'log-agent' || claims.agent_id !== agentId) return null;
    const agent = await getAgent(claims.sub);
    if (!agent?.isActive || agent.agentId !== agentId ||
      (agent.authVersion ?? 0) !== (claims.token_version ?? 0)) return null;
    return agent;
  } catch (error) {
    if (!['JsonWebTokenError', 'TokenExpiredError', 'NotBeforeError'].includes(error.name)) throw error;
  }

  const tokenHash = hashAgentToken(token);
  if (storageMode === 'mongodb') {
    const agent = await MonitoringAgent.findOne({
      agentId,
      tokenHash,
      $or: [{ logTokenHash: '' }, { logTokenHash: { $exists: false } }],
      isActive: true,
    }).select('+tokenHash +logTokenHash');
    return serializeAgent(agent);
  }
  const agent = memory.agents.find((item) => item.agentId === agentId &&
    item.tokenHash === tokenHash && !item.logTokenHash && item.isActive);
  return agent ? serializeAgent(agent) : null;
}

async function saveTcpLog(agent, event, fallbackTargetId) {
  if (agent.logMonitoringEnabled !== true) return false;
  const allowedLevels = new Set(['DEBUG', 'INFO', 'WARNING', 'ERROR', 'CRITICAL']);
  const allowedSources = new Set(['system', 'application']);
  if (typeof event.event_id !== 'string' || event.event_id.length > 128 ||
    typeof event.message !== 'string' || event.message.length > 64 * 1024 ||
    !allowedLevels.has(String(event.level).toUpperCase()) ||
    !allowedSources.has(String(event.source).toLowerCase())) {
    throw Object.assign(new Error('Log event không hợp lệ.'), { status: 400 });
  }
  const timestamp = new Date(event.timestamp);
  if (!Number.isFinite(timestamp.getTime())) {
    throw Object.assign(new Error('Timestamp log không hợp lệ.'), { status: 400 });
  }

  const record = {
    eventId: event.event_id,
    agentId: agent.agentId,
    targetId: '',
    hostname: typeof event.hostname === 'string' ? event.hostname.slice(0, 253) : '',
    timestamp,
    receivedAt: new Date(),
    source: String(event.source).toLowerCase(),
    level: String(event.level).toUpperCase(),
    service: typeof event.service === 'string' ? event.service.slice(0, 128) : '',
    logSource: typeof event.log_source === 'string' ? event.log_source.slice(0, 256) : String(event.source).toLowerCase(),
    message: event.message,
    rawData: event.raw_data && typeof event.raw_data === 'object' ? event.raw_data : null,
  };
  const eventTargetId = typeof event.target_id === 'string' ? event.target_id :
    typeof event.targetId === 'string' ? event.targetId : '';
  const inferredTargetId = fallbackTargetId === undefined && !eventTargetId
    ? await localHostTargetIdForAgent(agent.agentId)
    : fallbackTargetId ?? '';
  const targetId = await validateAgentLogTarget(agent, event, record, inferredTargetId);
  record.targetId = targetId;
  let inserted = false;

  if (storageMode === 'mongodb') {
    try {
      await LogEvent.create(record);
      inserted = true;
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
  } else {
    if (!memory.logs.some((item) => item.eventId === record.eventId)) {
      memory.logs.push({ ...record, id: crypto.randomUUID() });
      inserted = true;
      if (memory.logs.length > 10000) memory.logs.splice(0, memory.logs.length - 10000);
    }
  }
  await updateAgentLastSeen(agent.id, record.receivedAt);
  if (typeof agent.hostname !== 'undefined') {
    await mongooseUpdateAgentFields(agent.id, {
      hostname: record.hostname,
      lastSeenAt: record.receivedAt,
    });
  }
  const isOutOfMemory = /\bOOM\b|out of memory|memory exhaustion/i.test(record.message);
  if (inserted && (['ERROR', 'CRITICAL'].includes(record.level) || isOutOfMemory)) {
    await recordSystemLogIncident(agent, record, targetId);
  }
  return true;
}

async function findAgentByAgentId(agentId) {
  if (storageMode === 'mongodb') {
    return serializeAgent(await MonitoringAgent.findOne({ agentId }));
  }
  return serializeAgent(memory.agents.find((agent) => agent.agentId === agentId));
}

function analysisValue(payload, camelName, snakeName, fallback = '') {
  const value = payload[camelName] ?? payload[snakeName] ?? fallback;
  return typeof value === 'string' ? value.trim() : fallback;
}

async function validateAnalysisAgent(server, payload) {
  const agentId = analysisValue(payload, 'agentId', 'agent_id');
  if (!agentId || !server.allowedAgentIds?.includes(agentId)) {
    throw Object.assign(new Error('Analysis Server không được phép gửi dữ liệu cho Agent này.'), { status: 403 });
  }
  const agent = await findAgentByAgentId(agentId);
  if (!agent?.isActive) {
    throw Object.assign(new Error('Không tìm thấy Agent đang hoạt động được liên kết.'), { status: 400 });
  }
  const targetId = analysisValue(payload, 'targetId', 'target_id');
  if (targetId) {
    const target = await getMonitor(targetId);
    if (!target || target.agentId !== agentId) {
      throw Object.assign(new Error('Đối tượng giám sát không được liên kết với Agent gửi dữ liệu.'), { status: 403 });
    }
  }
  return { agent, agentId, targetId };
}

async function recordAnalysisReceipt(serverId, messageId, entity) {
  const record = {
    serverId,
    messageId,
    entityId: entity.entityId,
    entityType: entity.type,
    payloadHash: entity.payloadHash,
    receivedAt: new Date(),
  };
  if (storageMode === 'mongodb') {
    try {
      await AnalysisIngestionReceipt.create(record);
      return;
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const existing = await AnalysisIngestionReceipt.findOne({ messageId, entityId: entity.entityId });
      if (existing?.payloadHash === entity.payloadHash && existing.serverId === serverId) return;
      throw Object.assign(new Error('Message ID đã được sử dụng với payload khác.'), { status: 409 });
    }
  }
  const existing = memory.analysisReceipts.find((item) =>
    item.messageId === messageId && item.entityId === entity.entityId);
  if (existing) {
    if (existing.payloadHash === entity.payloadHash && existing.serverId === serverId) return;
    throw Object.assign(new Error('Message ID đã được sử dụng với payload khác.'), { status: 409 });
  }
  memory.analysisReceipts.push({ ...record, id: crypto.randomUUID() });
}

async function assertAnalysisReceiptAvailable(serverId, messageId, entity) {
  const existing = storageMode === 'mongodb'
    ? await AnalysisIngestionReceipt.findOne({ messageId, entityId: entity.entityId }).lean()
    : memory.analysisReceipts.find((item) =>
      item.messageId === messageId && item.entityId === entity.entityId);
  if (existing && (existing.payloadHash !== entity.payloadHash || existing.serverId !== serverId)) {
    throw Object.assign(new Error('Message ID đã được sử dụng với payload khác.'), { status: 409 });
  }
}

async function saveAnalysisEntity(server, entity) {
  const payload = entity.payload;
  const { agent, agentId, targetId } = await validateAnalysisAgent(server, payload);
  if (entity.type === 'raw_log') {
    const eventId = analysisValue(payload, 'eventId', 'event_id', entity.entityId);
    const event = {
      event_id: eventId,
      agent_id: agentId,
      hostname: analysisValue(payload, 'hostname', 'hostname', agent.hostname),
      timestamp: entity.occurredAt.toISOString(),
      source: analysisValue(payload, 'source', 'source', 'system').toLowerCase(),
      level: analysisValue(payload, 'level', 'severity', 'INFO').toUpperCase(),
      service: analysisValue(payload, 'service', 'service'),
      message: analysisValue(payload, 'message', 'message'),
      raw_data: payload.rawData ?? payload.raw_data ?? payload,
    };
    const saved = await saveTcpLog(agent, event);
    if (!saved) throw Object.assign(new Error('Theo dõi Log đang tắt cho Agent này.'), { status: 423 });
    return 'stored';
  }

  const occurredAt = entity.occurredAt;
  if (entity.type === 'system_incident') {
    const requestedStatus = analysisValue(payload, 'status', 'status', 'OPEN').toUpperCase();
    const status = ['OPEN', 'ACKNOWLEDGED', 'INVESTIGATING', 'RESOLVED'].includes(requestedStatus)
      ? requestedStatus
      : 'OPEN';
    const severity = analysisValue(payload, 'severity', 'severity', 'ERROR').toUpperCase();
    const rawFirstSeenAt = payload.firstSeenAt ?? payload.first_seen_at ?? occurredAt;
    const sourceFirstSeenAt = new Date(rawFirstSeenAt);
    if (!Number.isFinite(sourceFirstSeenAt.getTime()) || sourceFirstSeenAt.getTime() > occurredAt.getTime()) {
      throw Object.assign(new Error('Thời điểm bắt đầu System Incident không hợp lệ.'), { status: 400 });
    }
    const previous = storageMode === 'mongodb'
      ? await SystemIncident.findOne({ entityId: entity.entityId }).lean()
      : memory.systemIncidents.find((item) => item.entityId === entity.entityId);
    const record = {
      entityId: entity.entityId,
      serverId: server.serverId,
      targetId,
      agentId,
      hostname: analysisValue(payload, 'hostname', 'hostname', agent.hostname).slice(0, 253),
      service: analysisValue(payload, 'service', 'service').slice(0, 128),
      title: analysisValue(payload, 'title', 'title').slice(0, 256),
      severity: severity.slice(0, 32),
      rootCause: analysisValue(payload, 'rootCause', 'root_cause').slice(0, 4096),
      confidence: typeof payload.confidence === 'number' && payload.confidence >= 0 && payload.confidence <= 1
        ? payload.confidence
        : null,
      evidence: Array.isArray(payload.evidence) ? payload.evidence.slice(0, 100) : [],
      recommendations: Array.isArray(payload.recommendations)
        ? payload.recommendations.filter((item) => typeof item === 'string').slice(0, 50)
        : [],
      relatedLogs: Array.isArray(payload.relatedLogs ?? payload.related_logs)
        ? (payload.relatedLogs ?? payload.related_logs).filter((item) => typeof item === 'string').slice(0, 100)
        : [],
      status,
      occurrences: Number.isSafeInteger(payload.occurrences) && payload.occurrences > 0
        ? payload.occurrences
        : 1,
      firstSeenAt: previous?.status === 'RESOLVED' && status === 'OPEN'
        ? occurredAt
        : sourceFirstSeenAt,
      lastSeenAt: occurredAt,
      resolvedAt: status === 'RESOLVED' ? occurredAt : null,
      notificationStatus: previous?.status === 'RESOLVED' && status === 'OPEN'
        ? 'PENDING'
        : previous?.notificationStatus ?? 'PENDING',
      payload,
    };
    const saved = await upsertSystemIncident(record);
    if ((saved.created || saved.reopened) && status === 'OPEN' && ['ERROR', 'CRITICAL'].includes(record.severity)) {
      await sendSystemIncidentNotification(saved.incident);
    } else if (!saved.stale && previous && previous.status !== 'RESOLVED' && status === 'RESOLVED') {
      await sendSystemIncidentNotification(saved.incident, 'recovered');
    }
    return saved.stale ? 'stale' : saved.created ? 'stored' : 'updated';
  }

  const Model = analysisRecordModels[entity.type];
  if (!Model) throw Object.assign(new Error('Loại entity chưa được hỗ trợ.'), { status: 400 });
  const record = {
    entityId: entity.entityId,
    serverId: server.serverId,
    payloadHash: entity.payloadHash,
    targetId,
    agentId,
    hostname: analysisValue(payload, 'hostname', 'hostname', agent.hostname).slice(0, 253),
    service: analysisValue(payload, 'service', 'service').slice(0, 128),
    severity: analysisValue(payload, 'severity', 'severity').slice(0, 32),
    occurredAt,
    payload,
  };
  if (storageMode === 'mongodb') {
    const existing = await Model.findOne({ entityId: entity.entityId }).lean();
    if (existing && new Date(existing.occurredAt).getTime() >= occurredAt.getTime()) return 'stale';
    if (existing) {
      const update = await Model.updateOne(
        { entityId: entity.entityId, occurredAt: { $lt: occurredAt } },
        { $set: record },
      );
      return update.modifiedCount ? 'updated' : 'stale';
    }
    try {
      await Model.create(record);
      return 'stored';
    } catch (error) {
      if (error?.code !== 11000) throw error;
      return 'stale';
    }
  }
  const items = memory[{
    log_analysis: 'logAnalyses',
    log_correlation: 'logCorrelations',
    log_anomaly: 'logAnomalies',
    root_cause: 'rootCauseAnalyses',
  }[entity.type]];
  const existing = items.find((item) => item.entityId === entity.entityId);
  if (existing && new Date(existing.occurredAt).getTime() >= occurredAt.getTime()) return 'stale';
  if (existing) {
    Object.assign(existing, record, { updatedAt: new Date() });
    return 'updated';
  }
  items.push({ ...record, id: crypto.randomUUID(), createdAt: new Date(), updatedAt: new Date() });
  return 'stored';
}

async function updateSystemIncident(id, changes) {
  if (storageMode === 'mongodb') {
    return serialize(await SystemIncident.findByIdAndUpdate(id, changes, {
      new: true,
      runValidators: true,
    }));
  }
  const incident = memory.systemIncidents.find((item) => item.id === id);
  if (!incident) return null;
  Object.assign(incident, changes, { updatedAt: new Date() });
  return incident;
}

async function upsertSystemIncident(record) {
  if (storageMode === 'mongodb') {
    const existing = await SystemIncident.findOne({ entityId: record.entityId }).lean();
    if (existing) {
      if (new Date(existing.lastSeenAt).getTime() >= record.lastSeenAt.getTime()) {
        return { incident: serialize(existing), created: false, reopened: false, stale: true };
      }
      const reopened = existing.status === 'RESOLVED' && record.status === 'OPEN';
      const updated = await SystemIncident.findOneAndUpdate(
        { entityId: record.entityId, lastSeenAt: { $lt: record.lastSeenAt } },
        { $set: {
          ...record,
          status: record.status === 'OPEN' && ['ACKNOWLEDGED', 'INVESTIGATING'].includes(existing.status)
            ? existing.status
            : record.status,
          adminResolvedAt: existing.status === 'RESOLVED' && record.status === 'OPEN'
            ? null
            : existing.adminResolvedAt,
        } },
        { new: true, runValidators: true },
      );
      return updated
        ? { incident: serialize(updated), created: false, reopened, stale: false }
        : { incident: serialize(await SystemIncident.findOne({ entityId: record.entityId })), created: false, reopened: false, stale: true };
    }
    try {
      const created = await SystemIncident.create(record);
      return { incident: serialize(created), created: true, reopened: false, stale: false };
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const latest = await SystemIncident.findOne({ entityId: record.entityId });
      return { incident: serialize(latest), created: false, reopened: false, stale: true };
    }
  }
  const existing = memory.systemIncidents.find((item) => item.entityId === record.entityId);
  if (existing) {
    if (new Date(existing.lastSeenAt).getTime() >= record.lastSeenAt.getTime()) {
      return { incident: existing, created: false, reopened: false, stale: true };
    }
    const reopened = existing.status === 'RESOLVED' && record.status === 'OPEN';
    const status = record.status === 'OPEN' && ['ACKNOWLEDGED', 'INVESTIGATING'].includes(existing.status)
      ? existing.status
      : record.status;
    Object.assign(existing, record, {
      status,
      adminResolvedAt: existing.status === 'RESOLVED' && record.status === 'OPEN' ? null : existing.adminResolvedAt,
      updatedAt: new Date(),
    });
    return { incident: existing, created: false, reopened, stale: false };
  }
  const created = { ...record, id: crypto.randomUUID(), createdAt: new Date(), updatedAt: new Date() };
  memory.systemIncidents.push(created);
  return { incident: created, created: true, reopened: false, stale: false };
}

async function createNotificationOutbox(incident, dedupeKey = `system-incident:${incident.entityId}:opened:${new Date(incident.firstSeenAt).toISOString()}`) {
  const record = { dedupeKey, incidentId: incident.id, status: 'PENDING', attempts: 0 };
  if (storageMode === 'mongodb') {
    try {
      return serialize(await NotificationOutbox.create(record));
    } catch (error) {
      if (error?.code === 11000) return null;
      throw error;
    }
  }
  if (memory.notificationOutbox.some((item) => item.dedupeKey === dedupeKey)) return null;
  const outbox = { ...record, id: crypto.randomUUID(), createdAt: new Date(), updatedAt: new Date() };
  memory.notificationOutbox.push(outbox);
  return outbox;
}

async function sendSystemIncidentNotification(incident, notificationType = 'opened') {
  const dedupeKey = notificationType === 'recovered'
    ? `system-incident:${incident.entityId}:recovered:${new Date(incident.resolvedAt).toISOString()}`
    : undefined;
  const outbox = await createNotificationOutbox(incident, dedupeKey);
  if (!outbox) return;
  const agent = await findAgentByAgentId(incident.agentId);
  const target = incident.targetId ? await getMonitor(incident.targetId) : null;
  let status = 'SKIPPED';
  let lastError = '';
  let sentAt = null;
  try {
    if (agent?.agentId === 'ubuntu-test-001' || target?.emailAlertEnabled === false) {
      console.info(`[system-alert] Bỏ qua email kiểm thử hoặc email đã tắt cho sự cố "${incident.entityId}".`);
    } else if (!mailer) {
      status = 'FAILED';
      lastError = 'SMTP chưa được cấu hình.';
    } else {
      const recipients = getPendingRecipients(await auth.notificationRecipients(target?.ownerId ?? ''));
      if (recipients.length) {
        const subject = notificationType === 'recovered'
          ? `[Đã phục hồi] ${incident.hostname || incident.agentId}${incident.service ? ` · ${incident.service}` : ''}`
          : `[Sự cố hệ thống] ${incident.severity}: ${incident.hostname || incident.agentId}${incident.service ? ` · ${incident.service}` : ''}`;
        const text = [
          notificationType === 'recovered' ? 'Thông báo phục hồi hệ thống' : 'Thông báo sự cố hệ thống',
          `Incident ID: ${incident.entityId}`,
          `Máy chủ: ${incident.hostname || incident.agentId}`,
          `Agent ID: ${incident.agentId}`,
          `Dịch vụ: ${incident.service || '—'}`,
          `Mức độ: ${incident.severity}`,
          `Nguyên nhân gốc: ${incident.rootCause || 'Chưa có dữ liệu.'}`,
          `Lần đầu: ${new Date(incident.firstSeenAt).toISOString()}`,
          `Lần gần nhất: ${new Date(incident.lastSeenAt).toISOString()}`,
          ...(notificationType === 'recovered' && incident.resolvedAt
            ? [`Phục hồi lúc: ${new Date(incident.resolvedAt).toISOString()}`]
            : []),
        ].join('\n');
        const result = await mailer.sendMail({
          from: process.env.SMTP_FROM || process.env.SMTP_USER,
          to: recipients,
          subject,
          text,
        });
        const accepted = getAcceptedRecipients(result, recipients);
        status = accepted.length ? 'SENT' : 'FAILED';
        sentAt = accepted.length ? new Date() : null;
        if (!accepted.length) lastError = 'SMTP không chấp nhận người nhận nào.';
      }
    }
  } catch (error) {
    status = 'FAILED';
    lastError = error.message || 'Không thể gửi thông báo hệ thống.';
    console.error(`[system-alert] Gửi email cho sự cố "${incident.entityId}" thất bại:`, error.message);
  }

  if (storageMode === 'mongodb') {
    await NotificationOutbox.findByIdAndUpdate(outbox.id, {
      status,
      attempts: 1,
      lastError,
      sentAt,
    });
  } else {
    const stored = memory.notificationOutbox.find((item) => item.id === outbox.id);
    if (stored) Object.assign(stored, { status, attempts: 1, lastError, sentAt });
  }
  await updateSystemIncident(incident.id, { notificationStatus: status });
}

function boundedEnvironmentNumber(name, fallback, minimum, maximum) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be a number between ${minimum} and ${maximum}.`);
  }
  return value;
}

function resourceThresholds() {
  return {
    cpu: boundedEnvironmentNumber('RESOURCE_CPU_THRESHOLD_PERCENT', 95, 1, 100),
    memory: boundedEnvironmentNumber('RESOURCE_RAM_THRESHOLD_PERCENT', 90, 1, 100),
    disk: boundedEnvironmentNumber('RESOURCE_DISK_THRESHOLD_PERCENT', 95, 1, 100),
  };
}

async function processResourceMetrics(agent, metrics) {
  const targets = (await listMonitors()).filter((target) =>
    target.targetType === 'LOCAL_HOST' &&
    target.agentId === agent.agentId &&
    target.resourceMonitoringEnabled === true &&
    target.enabled);
  if (!targets.length) return;

  const intervalMs = boundedEnvironmentNumber('RESOURCE_METRICS_INTERVAL_SECONDS', 180, 30, 900) * 1000;
  const thresholds = resourceThresholds();
  const sampledAt = new Date(metrics.sampledAt);
  for (const target of targets) {
    const lastCheckedAt = lastResourceChecks.get(target.id) ?? 0;
    if (sampledAt.getTime() - lastCheckedAt < intervalMs) continue;
    lastResourceChecks.set(target.id, sampledAt.getTime());

    const measurements = [
      { kind: 'CPU', value: metrics.cpu.usagePercent, threshold: thresholds.cpu, key: 'cpu' },
      { kind: 'RAM', value: metrics.memory.usagePercent, threshold: thresholds.memory, key: 'ram' },
      ...metrics.disks.map((disk) => ({
        kind: `Disk ${disk.mount}`,
        value: disk.usagePercent,
        threshold: thresholds.disk,
        key: `disk-${disk.mount}`,
      })),
    ];
    for (const measurement of measurements) {
      const entityId = `resource:${target.id}:${measurement.key}`;
      const existing = storageMode === 'mongodb'
        ? await SystemIncident.findOne({ entityId }).lean()
        : memory.systemIncidents.find((item) => item.entityId === entityId);
      if (measurement.value >= measurement.threshold) {
        const incident = {
          entityId,
          serverId: 'central-resource-monitor',
          targetId: target.id,
          agentId: agent.agentId,
          hostname: agent.hostname || target.hostname || target.name,
          service: 'resource-monitoring',
          severity: 'CRITICAL',
          rootCause: `${measurement.kind} đạt ${measurement.value.toFixed(1)}%, vượt ngưỡng ${measurement.threshold}%.`,
          confidence: 1,
          evidence: [{ metric: measurement.kind, value: measurement.value, threshold: measurement.threshold }],
          recommendations: [`Kiểm tra và giải phóng ${measurement.kind} trên máy chủ.`],
          relatedLogs: [],
          status: 'OPEN',
          occurrences: (existing?.occurrences ?? 0) + 1,
          firstSeenAt: existing?.status === 'RESOLVED' ? sampledAt : existing?.firstSeenAt ?? sampledAt,
          lastSeenAt: sampledAt,
          resolvedAt: null,
          notificationStatus: existing?.status === 'RESOLVED' ? 'PENDING' : existing?.notificationStatus ?? 'PENDING',
          payload: null,
        };
        const result = await upsertSystemIncident(incident);
        if (result.created || result.reopened) await sendSystemIncidentNotification(result.incident);
      } else if (existing && existing.status !== 'RESOLVED') {
        const resolvedAt = sampledAt;
        const resolved = await updateSystemIncident(existing._id ?? existing.id, {
          status: 'RESOLVED',
          resolvedAt,
          lastSeenAt: sampledAt,
        });
        if (resolved) await sendSystemIncidentNotification(resolved, 'recovered');
      }
    }
  }
}

async function validateAgentLogTarget(agent, event, logRecord, inferredTargetId = '') {
  const eventTargetId = typeof event.target_id === 'string' ? event.target_id :
    typeof event.targetId === 'string' ? event.targetId : '';
  const explicitTargetId = eventTargetId || inferredTargetId;
  if (!explicitTargetId) return '';
  const target = await getMonitor(explicitTargetId);
  if (!target || target.agentId !== agent.agentId ||
    (target.targetType === 'LOCAL_WEBSITE' &&
      (target.applicationService !== logRecord.service ||
        (target.logSource && target.logSource !== logRecord.source && target.logSource !== event.log_source)))) {
    throw Object.assign(new Error('Log không khớp với liên kết Agent, Service hoặc Log Source của đối tượng.'), { status: 403 });
  }
  return target.id;
}

async function recordSystemLogIncident(agent, logRecord, targetId) {
  const service = logRecord.service;
  const normalizedMessage = logRecord.message.toLowerCase().replace(/\s+/g, ' ').slice(0, 512);
  const dedupeKey = payloadHash({ agentId: agent.agentId, service, source: logRecord.source, message: normalizedMessage });
  const entityId = `log-${dedupeKey}`;
  const existing = storageMode === 'mongodb'
    ? await SystemIncident.findOne({ entityId }).lean()
    : memory.systemIncidents.find((item) => item.entityId === entityId);
  const occurredAt = new Date(logRecord.receivedAt);
  const incident = {
    entityId,
    serverId: 'central-log-agent',
    targetId,
    agentId: agent.agentId,
    hostname: logRecord.hostname,
    service,
    severity: /\bOOM\b|out of memory|memory exhaustion/i.test(logRecord.message) ? 'CRITICAL' : logRecord.level,
    rootCause: 'Hệ thống nhận được Log mức ' + logRecord.level + '. Cần kiểm tra Log gốc và trạng thái dịch vụ.',
    confidence: null,
    evidence: [{ eventId: logRecord.eventId, message: logRecord.message }],
    recommendations: ['Kiểm tra Log của dịch vụ và trạng thái tiến trình liên quan.'],
    relatedLogs: [logRecord.eventId],
    status: 'OPEN',
    occurrences: (existing?.occurrences ?? 0) + 1,
    firstSeenAt: existing?.status === 'RESOLVED' ? occurredAt : existing?.firstSeenAt ?? occurredAt,
    lastSeenAt: occurredAt,
    notificationStatus: existing?.notificationStatus ?? 'PENDING',
    payload: null,
  };
  const saved = await upsertSystemIncident(incident);
  if (saved.created || saved.reopened) await sendSystemIncidentNotification(saved.incident);
}

async function mongooseUpdateAgentFields(id, changes) {
  if (storageMode !== 'mongodb') return;
  await MonitoringAgent.updateOne({ _id: id }, { $set: changes });
}


function isPrivateAddress(address) {
  const normalized = address.toLowerCase();
  if (isIP(normalized) === 4) {
    const octets = normalized.split('.').map(Number);
    const [a, b] = octets;
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && octets[2] === 100) ||
      (a === 203 && b === 0 && octets[2] === 113);
  }
  return normalized === '::' || normalized === '::1' ||
    normalized.startsWith('fc') || normalized.startsWith('fd') ||
    normalized.startsWith('fe8') || normalized.startsWith('fe9') ||
    normalized.startsWith('fea') || normalized.startsWith('feb') ||
    normalized.startsWith('ff') || normalized.startsWith('::ffff:');
}

async function validateMonitorUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('URL không hợp lệ.');
  }

  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Chỉ chấp nhận URL HTTP/HTTPS công khai, không chứa thông tin đăng nhập.');
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) {
    throw new Error('URL không có tên máy chủ hợp lệ.');
  }

  if (hostname === 'localhost') {
    return url;
  }
  const allowedLocalNetworks = (process.env.MONITOR_LOCAL_IP_ALLOWLIST || '')
    .split(',').map((entry) => entry.trim()).filter(Boolean);
  if (isAllowedLocalIPv4(hostname)) {
    if (isAllowedLocalIPv4ByAllowlist(hostname, allowedLocalNetworks)) return url;
    throw new Error('Địa chỉ IP nội bộ chưa nằm trong MONITOR_LOCAL_IP_ALLOWLIST.');
  }
  if (hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('Địa chỉ local chỉ hỗ trợ localhost hoặc IP IPv4 riêng trực tiếp.');
  }

  const addresses = isIP(hostname) ? [{ address: hostname }] : await dns.lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error('Tên miền phải phân giải đến địa chỉ IP công khai.');
  }
  return url;
}

async function listMonitors() {
  return storageMode === 'mongodb'
    ? (await Monitor.find().sort({ createdAt: -1 })).map(serialize)
    : [...memory.monitors].sort((a, b) => b.createdAt - a.createdAt);
}

async function localHostTargetIdForAgent(agentId) {
  const monitors = storageMode === 'mongodb'
    ? (await Monitor.find({ targetType: 'LOCAL_HOST', agentId })
      .select('_id agentId targetType').limit(2).lean())
      .map((monitor) => ({ id: String(monitor._id), agentId: monitor.agentId, targetType: monitor.targetType }))
    : memory.monitors;
  return inferUniqueLocalHostTargetId(agentId, monitors);
}

async function getMonitor(id) {
  if (storageMode === 'mongodb') {
    if (!mongoose.isValidObjectId(id)) return null;
    return serialize(await Monitor.findById(id));
  }
  return memory.monitors.find((monitor) => monitor.id === id) ?? null;
}

async function createMonitor(data) {
  if (storageMode === 'mongodb') return serialize(await Monitor.create(data));
  const now = new Date();
  const monitor = {
    ...data,
    id: crypto.randomUUID(),
    status: 'UNKNOWN',
    lastCheckedAt: null,
    lastResponseTimeMs: null,
    lastHttpStatus: null,
    lastError: '',
    createdAt: now,
    updatedAt: now,
  };
  memory.monitors.push(monitor);
  return monitor;
}

async function updateMonitor(id, changes) {
  if (storageMode === 'mongodb') {
    if (!mongoose.isValidObjectId(id)) return null;
    return serialize(await Monitor.findByIdAndUpdate(id, changes, { new: true, runValidators: true }));
  }
  const monitor = memory.monitors.find((item) => item.id === id);
  if (!monitor) return null;
  Object.assign(monitor, changes, { updatedAt: new Date() });
  return monitor;
}

async function renameIncidentMonitor(monitorId, name) {
  if (storageMode === 'mongodb') {
    await Incident.updateMany({ monitorId }, { $set: { monitorName: name } });
    return;
  }
  for (const incident of memory.incidents) {
    if (incident.monitorId === monitorId) incident.monitorName = name;
  }
}

async function deleteMonitor(id) {
  if (deletingMonitors.has(id)) return false;
  deletingMonitors.add(id);
  try {
    const pendingCheck = activeChecks.get(id);
    if (pendingCheck) await pendingCheck;
    if (storageMode === 'mongodb') {
      if (!mongoose.isValidObjectId(id)) return false;
      const deleted = await Monitor.findByIdAndDelete(id);
      if (!deleted) return false;
      await Promise.all([
        Check.deleteMany({ monitorId: id }),
        Incident.deleteMany({ monitorId: id }),
        MonitoringAgent.updateMany({ monitorId: id }, { $set: { monitorId: '' } }),
      ]);
      return true;
    }
    const existing = memory.monitors.length;
    memory.monitors = memory.monitors.filter((item) => item.id !== id);
    memory.checks = memory.checks.filter((item) => item.monitorId !== id);
    memory.incidents = memory.incidents.filter((item) => item.monitorId !== id);
    for (const agent of memory.agents) {
      if (agent.monitorId === id) agent.monitorId = '';
    }
    return memory.monitors.length !== existing;
  } finally {
    deletingMonitors.delete(id);
  }
}

async function saveCheck(data) {
  if (storageMode === 'mongodb') return serialize(await Check.create(data));
  const check = { ...data, id: crypto.randomUUID() };
  memory.checks.push(check);
  return check;
}

async function checksFor({ monitorId, monitorIds, since, limit = 1000 } = {}) {
  if (storageMode === 'mongodb') {
    const filter = {};
    if (monitorId) filter.monitorId = monitorId;
    else if (monitorIds) filter.monitorId = { $in: monitorIds };
    if (since) filter.checkedAt = { $gte: since };
    const query = Check.find(filter).sort({ checkedAt: -1 });
    if (limit) query.limit(limit);
    return (await query).map(serialize);
  }
  const results = memory.checks
    .filter((item) => (!monitorId || item.monitorId === monitorId) &&
      (!monitorIds || monitorIds.includes(item.monitorId)) && (!since || item.checkedAt >= since))
    .sort((a, b) => b.checkedAt - a.checkedAt);
  return limit ? results.slice(0, limit) : results;
}

async function openIncidentFor(monitorId) {
  if (storageMode === 'mongodb') return serialize(await Incident.findOne({ monitorId, status: 'OPEN' }));
  return memory.incidents.find((item) => item.monitorId === monitorId && item.status === 'OPEN') ?? null;
}

async function startIncident(monitor, diagnosis, startedAt) {
  const incident = {
    monitorId: monitor.id,
    monitorName: monitor.name,
    monitorUrl: monitor.url,
    startedAt,
    resolvedAt: null,
    status: 'OPEN',
    durationMs: null,
    diagnosis,
  };
  if (storageMode === 'mongodb') return serialize(await Incident.create(incident));
  const stored = { ...incident, id: crypto.randomUUID() };
  memory.incidents.push(stored);
  return stored;
}

async function resolveIncident(incident, resolvedAt) {
  const changes = {
    status: 'RESOLVED',
    resolvedAt,
    durationMs: resolvedAt.getTime() - new Date(incident.startedAt).getTime(),
  };
  if (storageMode === 'mongodb') {
    await Incident.findByIdAndUpdate(incident.id, changes);
    return;
  }
  Object.assign(incident, changes);
}

async function resolveOpenIncidentsFor(monitorId, resolvedAt) {
  const openIncidents = storageMode === 'mongodb'
    ? (await Incident.find({ monitorId, status: 'OPEN' })).map(serialize)
    : memory.incidents.filter((incident) => incident.monitorId === monitorId && incident.status === 'OPEN');
  await Promise.all(openIncidents.map((incident) => resolveIncident(incident, resolvedAt)));
  return openIncidents.length > 0;
}

async function incidentsFor({ monitorId, monitorIds, since, limit = 1000 } = {}) {
  let incidents;
  if (storageMode === 'mongodb') {
    const filter = {};
    if (monitorId) filter.monitorId = monitorId;
    else if (monitorIds) filter.monitorId = { $in: monitorIds };
    if (since) filter.$or = [{ startedAt: { $gte: since } }, { resolvedAt: { $gte: since } }, { status: 'OPEN' }];
    incidents = (await Incident.find(filter).sort({ startedAt: -1 }).limit(limit)).map(serialize);
  } else {
    incidents = memory.incidents
      .filter((item) => (!monitorId || item.monitorId === monitorId) &&
        (!monitorIds || monitorIds.includes(item.monitorId)) &&
        (!since || item.startedAt >= since || item.resolvedAt >= since || item.status === 'OPEN'))
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit);
  }
  return incidents.slice(0, limit);
}

function validateMonitorInput(body, current = {}) {
  const name = typeof body.name === 'string' ? body.name.trim() : current.name;
  const url = typeof body.url === 'string' ? body.url.trim() : current.url;
  const targetType = body.targetType ?? current.targetType ?? 'PUBLIC_WEBSITE';
  const ownerId = typeof body.ownerId === 'string' ? body.ownerId.trim() : current.ownerId ?? '';
  const intervalSeconds = body.intervalSeconds ?? current.intervalSeconds ?? 60;
  const slowThresholdMs = body.slowThresholdMs ?? current.slowThresholdMs ?? 1000;
  const enabled = body.enabled ?? current.enabled ?? true;
  const httpMonitoringEnabled = body.httpMonitoringEnabled ?? current.httpMonitoringEnabled ?? true;
  const logMonitoringEnabled = body.logMonitoringEnabled ?? current.logMonitoringEnabled ?? false;
  const resourceMonitoringEnabled = body.resourceMonitoringEnabled ?? current.resourceMonitoringEnabled ?? false;
  const emailAlertEnabled = body.emailAlertEnabled ?? current.emailAlertEnabled ?? true;
  const checkMode = body.checkMode ?? current.checkMode ?? 'CENTRAL';
  const ipAddress = typeof body.ipAddress === 'string' ? body.ipAddress.trim() : current.ipAddress ?? '';
  const hostname = typeof body.hostname === 'string' ? body.hostname.trim() : current.hostname ?? '';
  const operatingSystem = typeof body.operatingSystem === 'string' ? body.operatingSystem.trim() : current.operatingSystem ?? '';
  const agentId = typeof body.agentId === 'string' ? body.agentId.trim() : current.agentId ?? '';
  const applicationService = typeof body.applicationService === 'string' ? body.applicationService.trim() : current.applicationService ?? '';
  const logSource = typeof body.logSource === 'string' ? body.logSource.trim() : current.logSource ?? '';
  const analysisServerId = typeof body.analysisServerId === 'string' ? body.analysisServerId.trim() : current.analysisServerId ?? '';

  if (!name || name.length > 80) throw Object.assign(new Error('Tên website bắt buộc và tối đa 80 ký tự.'), { status: 400 });
  if (!['PUBLIC_WEBSITE', 'LOCAL_WEBSITE', 'LOCAL_HOST'].includes(targetType)) {
    throw Object.assign(new Error('Loại đối tượng giám sát không hợp lệ.'), { status: 400 });
  }
  if (targetType !== 'LOCAL_HOST' && (!url || url.length > 2048)) {
    throw Object.assign(new Error('URL website bắt buộc và tối đa 2048 ký tự.'), { status: 400 });
  }
  if (targetType === 'LOCAL_HOST' && !ipAddress && !hostname) {
    throw Object.assign(new Error('Máy chủ nội bộ cần có IP Address hoặc Hostname.'), { status: 400 });
  }
  if (![15, 30, 60, 180, 300, 900].includes(Number(intervalSeconds))) {
    throw Object.assign(new Error('Chu kỳ kiểm tra phải là 15, 30, 60, 180, 300 hoặc 900 giây.'), { status: 400 });
  }
  if (!Number.isInteger(Number(slowThresholdMs)) || Number(slowThresholdMs) < 100 || Number(slowThresholdMs) > 30000) {
    throw Object.assign(new Error('Ngưỡng SLOW phải từ 100 đến 30000 ms.'), { status: 400 });
  }
  if ([enabled, httpMonitoringEnabled, logMonitoringEnabled, resourceMonitoringEnabled, emailAlertEnabled]
    .some((value) => typeof value !== 'boolean')) {
    throw Object.assign(new Error('Trạng thái giám sát không hợp lệ.'), { status: 400 });
  }
  if (!['CENTRAL', 'AGENT'].includes(checkMode) ||
    (targetType !== 'LOCAL_WEBSITE' && checkMode !== 'CENTRAL')) {
    throw Object.assign(new Error('Phương thức HTTP Check không hợp lệ.'), { status: 400 });
  }
  if (targetType === 'LOCAL_WEBSITE' && checkMode === 'AGENT' && !agentId) {
    throw Object.assign(new Error('Website Local kiểm tra bằng Agent cần chọn Agent liên kết.'), { status: 400 });
  }
  if ([ipAddress, hostname, operatingSystem, applicationService, logSource].some((value) => value.length > 256)) {
    throw Object.assign(new Error('Thông tin đối tượng giám sát vượt quá giới hạn cho phép.'), { status: 400 });
  }
  if (agentId.length > 128 || analysisServerId.length > 128) {
    throw Object.assign(new Error('Mã Agent hoặc Analysis Server không hợp lệ.'), { status: 400 });
  }
  if (ipAddress && !isIP(ipAddress)) {
    throw Object.assign(new Error('IP Address không hợp lệ.'), { status: 400 });
  }
  if (ownerId && !mongoose.isValidObjectId(ownerId)) {
    throw Object.assign(new Error('Tài khoản được gán không hợp lệ.'), { status: 400 });
  }
  let normalizedUrl = '';
  if (targetType !== 'LOCAL_HOST') {
    let parsedUrl;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw Object.assign(new Error('URL không hợp lệ.'), { status: 400 });
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
      throw Object.assign(new Error('Chỉ chấp nhận URL HTTP/HTTPS, không chứa thông tin đăng nhập.'), { status: 400 });
    }
    normalizedUrl = parsedUrl.toString();
  }
  return {
    name,
    url: normalizedUrl,
    targetType,
    ipAddress,
    hostname,
    operatingSystem,
    checkMode,
    agentId,
    applicationService,
    logSource,
    httpMonitoringEnabled: targetType === 'LOCAL_HOST' ? false : httpMonitoringEnabled,
    logMonitoringEnabled,
    resourceMonitoringEnabled,
    emailAlertEnabled,
    analysisServerId,
    intervalSeconds: Number(intervalSeconds),
    slowThresholdMs: Number(slowThresholdMs),
    ownerId,
    enabled,
  };
}

function allowedLocalNetworks() {
  return (process.env.MONITOR_LOCAL_IP_ALLOWLIST || '')
    .split(',').map((entry) => entry.trim()).filter(Boolean);
}

async function validateMonitorTargetRelations(data) {
  if (data.url) await validateMonitorUrl(data.url);
  if (data.ipAddress && isAllowedLocalIPv4(data.ipAddress) &&
    !isAllowedLocalIPv4ByAllowlist(data.ipAddress, allowedLocalNetworks())) {
    throw Object.assign(new Error('Địa chỉ IP nội bộ chưa nằm trong MONITOR_LOCAL_IP_ALLOWLIST.'), { status: 400 });
  }
  if (data.targetType === 'LOCAL_HOST' && data.ipAddress && !isAllowedLocalIPv4(data.ipAddress)) {
    throw Object.assign(new Error('Máy chủ nội bộ chỉ chấp nhận IP thuộc mạng nội bộ được hỗ trợ.'), { status: 400 });
  }
  if (data.agentId) {
    const agent = await findAgentByAgentId(data.agentId);
    if (!agent?.isActive) {
      throw Object.assign(new Error('Không tìm thấy Agent đang hoạt động được liên kết.'), { status: 400 });
    }
  }
  if (data.analysisServerId) {
    const server = await getAnalysisServerByServerId(data.analysisServerId);
    if (!server?.isActive) {
      throw Object.assign(new Error('Không tìm thấy Analysis Server đang hoạt động được liên kết.'), { status: 400 });
    }
    if (data.agentId && !server.allowedAgentIds?.includes(data.agentId)) {
      throw Object.assign(new Error('Analysis Server chưa được cấp quyền cho Agent đã chọn.'), { status: 400 });
    }
  }
}

/**
 * Gửi email cảnh báo.
 * type: 'down'       - Website xuống lần này (gửi mỗi lần DOWN)
 *       'slow'       - SLOW liên tiếp đủ ngưỡng (count = số lần đầy)
 *       'recovered'  - Đã khôi phục từ DOWN
 */
async function sendAlertEmail(monitor, type, checkedAt, {
  httpStatus = null,
  error = '',
  responseTimeMs = null,
  slowCount = 0,
  recipientsOverride = null,
} = {}) {
  let subject, headerLines;
  if (type === 'down') {
    subject = `[Sự cố] ${monitor.name} đang DOWN${httpStatus !== null ? ` (HTTP ${httpStatus})` : ''}`;
    headerLines = [
      `Website: ${monitor.name}`,
      `URL: ${monitor.url}`,
      `Trạng thái: DOWN`,
      ...(httpStatus !== null ? [`Mã phản hồi: ${formatHttpStatus(httpStatus)}`] : []),
      ...(error ? [`Chi tiết lỗi: ${error}`] : []),
      ...(responseTimeMs !== null ? [`Thời gian phản hồi: ${responseTimeMs} ms`] : []),
      `Thời điểm: ${new Date(checkedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}`,
    ];
  } else if (type === 'slow') {
    subject = `[Cảnh báo chậm] ${monitor.name} phản hồi chậm ${slowCount} lần liên tiếp`;
    headerLines = [
      `Website: ${monitor.name}`,
      `URL: ${monitor.url}`,
      `Trạng thái: SLOW (chậm) - ${slowCount} lần liên tiếp`,
      ...(httpStatus !== null ? [`Mã phản hồi: ${formatHttpStatus(httpStatus)}`] : []),
      `Thời điểm: ${new Date(checkedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}`,
      ...(responseTimeMs !== null ? [`Thời gian phản hồi: ${responseTimeMs} ms (ngưỡng: ${monitor.slowThresholdMs} ms)`] : []),
    ];
  } else {
    subject = `[Đã khôi phục] ${monitor.name} đang hoạt động`;
    headerLines = [
      `Website: ${monitor.name}`,
      `URL: ${monitor.url}`,
      `Trạng thái: ĐÃ KHÔI PHỤC`,
      `Thời điểm: ${new Date(checkedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}`,
    ];
  }

  const text = headerLines.join('\n');
  try {
    const currentMonitor = await getMonitor(monitor.id);
    if (!isMonitorAlertEnabled(currentMonitor)) {
      console.info(`[alert] Bỏ qua email (${type}) cho website đang tạm dừng "${monitor.name}".`);
      return [];
    }
    const recipients = getPendingRecipients(recipientsOverride ?? await auth.notificationRecipients(monitor.ownerId));
    if (!recipients.length) {
      if (!recipientsOverride) {
        console.warn(`[alert] Chưa có email cấu hình cho Admin hoặc User được gán website "${monitor.name}".`);
      }
      return [];
    }
    if (!mailer) {
      console.warn(`[alert] Chưa cấu hình SMTP; không gửi được email cho "${monitor.name}".`);
      return [];
    }
    const result = await mailer.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to: recipients, subject, text });
    const acceptedRecipients = getAcceptedRecipients(result, recipients);
    if (acceptedRecipients.length) {
      console.info(`[alert] SMTP chấp nhận email (${type}) cho "${monitor.name}" (${acceptedRecipients.length}/${recipients.length} người nhận).`);
    }
    if (acceptedRecipients.length !== recipients.length) {
      console.warn(`[alert] SMTP chỉ chấp nhận ${acceptedRecipients.length}/${recipients.length} email (${type}) cho "${monitor.name}".`);
    }
    return acceptedRecipients;
  } catch (error) {
    console.error(`[alert] Gửi email cho "${monitor.name}" thất bại.`, {
      code: error.code,
      command: error.command,
      responseCode: error.responseCode,
    });
    return [];
  }
}

async function performCheck(id) {
  if (deletingMonitors.has(id)) throw Object.assign(new Error('Không tìm thấy website.'), { status: 404 });
  if (activeChecks.has(id)) return activeChecks.get(id);
  const operation = (async () => {
    const monitor = await getMonitor(id);
    if (!monitor) throw Object.assign(new Error('Không tìm thấy website.'), { status: 404 });
    if (monitor.targetType === 'LOCAL_HOST' || monitor.httpMonitoringEnabled === false) {
      throw Object.assign(new Error('Đối tượng này không bật HTTP Monitoring.'), { status: 409 });
    }
    if (monitor.checkMode === 'AGENT') {
      throw Object.assign(new Error('Website Local đang chờ kết quả HTTP Check từ Agent liên kết.'), { status: 409 });
    }

    const startedAt = Date.now();
    let httpStatus = null;
    let errorMessage = '';
    let responseTimeMs = null;
    let status = 'DOWN';
    try {
      let target = await validateMonitorUrl(monitor.url);
      const initialTarget = target;
      let response;
      for (let redirectCount = 0; redirectCount <= 5; redirectCount += 1) {
        response = await fetch(target, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(10000),
          headers: { 'user-agent': 'WebsiteReliabilityDashboard/1.0', range: 'bytes=0-0' },
        });
        if (response.status < 300 || response.status >= 400 || !response.headers.get('location')) break;
        if (redirectCount === 5) throw new Error('Website chuyển hướng quá 5 lần.');
        const nextTarget = await validateMonitorUrl(new URL(response.headers.get('location'), target).toString());
        assertMonitorRedirectAllowed(initialTarget, nextTarget);
        await response.body?.cancel();
        target = nextTarget;
      }
      responseTimeMs = Date.now() - startedAt;
      httpStatus = response.status;
      status = httpStatus >= 400 ? 'DOWN' : responseTimeMs > monitor.slowThresholdMs ? 'SLOW' : 'UP';
      await response.body?.cancel();
    } catch (error) {
      responseTimeMs = Date.now() - startedAt;
      errorMessage = error.name === 'TimeoutError' || error.name === 'AbortError'
        ? 'Hết thời gian chờ (10 giây).'
        : error.message || 'Không thể kết nối website.';
      status = 'DOWN';
    }

    const checkedAt = new Date();
    const previousStatus = monitor.status;
    const recentChecks = await checksFor({ monitorId: id, limit: 4 });
    const checkData = { monitorId: id, status, responseTimeMs, httpStatus, error: errorMessage, checkedAt };
    const diagnosis = diagnoseCheck(checkData, [checkData, ...recentChecks], monitor.slowThresholdMs);
    if (status === 'DOWN') {
      slowConsecutiveCounts.set(id, 0);
      await startIncident(monitor, diagnosis, checkedAt);
    }

    const updated = await updateMonitor(id, {
      status,
      lastCheckedAt: checkedAt,
      lastResponseTimeMs: responseTimeMs,
      lastHttpStatus: httpStatus,
      lastError: errorMessage,
    });
    const check = await saveCheck({ ...checkData, diagnosis });

    // --- Xữ lý cảnh báo & quản lý sự cố ---
    if (status === 'DOWN') {
      await sendAlertEmail(updated, 'down', checkedAt, { httpStatus, error: errorMessage, responseTimeMs });
    } else if (status === 'SLOW') {
      // Đếm số lần SLOW liên tiếp
      const prev = slowConsecutiveCounts.get(id) ?? 0;
      const next = prev + 1;
      slowConsecutiveCounts.set(id, next);
      if (next >= 3 && next % 3 === 0) {
        await sendAlertEmail(updated, 'slow', checkedAt, { httpStatus, responseTimeMs, slowCount: next });
      }
      // Nếu trước đó đang DOWN, đóng sự cố và gửi email khôi phục
      if (previousStatus === 'DOWN') {
        await resolveOpenIncidentsFor(id, checkedAt);
        await sendAlertEmail(updated, 'recovered', checkedAt);
      }
    } else {
      // UP: reset bộ đếm SLOW
      slowConsecutiveCounts.set(id, 0);
      // Nếu trước đó đang DOWN, đóng sự cố và gửi email khôi phục
      if (previousStatus === 'DOWN') {
        await resolveOpenIncidentsFor(id, checkedAt);
        await sendAlertEmail(updated, 'recovered', checkedAt);
      }
    }
    return { monitor: updated, check };
  })();
  activeChecks.set(id, operation);
  try {
    return await operation;
  } finally {
    activeChecks.delete(id);
  }
}

async function recordAgentHttpCheck(agent, body) {
  const targetId = typeof body?.targetId === 'string' ? body.targetId : '';
  const monitor = await getMonitor(targetId);
  if (!monitor || monitor.targetType !== 'LOCAL_WEBSITE' ||
    monitor.checkMode !== 'AGENT' || monitor.agentId !== agent.agentId ||
    !monitor.enabled || monitor.httpMonitoringEnabled === false) {
    throw Object.assign(new Error('Website Local không được gán cho Agent này hoặc HTTP Monitoring đang tắt.'), { status: 403 });
  }
  const checkedAt = new Date(body.checkedAt);
  const responseTimeMs = body.responseTimeMs;
  const httpStatus = body.httpStatus ?? null;
  const errorMessage = typeof body.error === 'string' ? body.error.slice(0, 1024) : '';
  if (typeof body.checkedAt !== 'string' || !Number.isFinite(checkedAt.getTime()) ||
    Math.abs(Date.now() - checkedAt.getTime()) > 5 * 60 * 1000 ||
    typeof responseTimeMs !== 'number' || !Number.isFinite(responseTimeMs) ||
    responseTimeMs < 0 || responseTimeMs > 120_000 ||
    (httpStatus !== null && (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599))) {
    throw Object.assign(new Error('Kết quả HTTP Check từ Agent không hợp lệ hoặc đã quá cũ.'), { status: 400 });
  }
  const status = httpStatus === null || httpStatus >= 400
    ? 'DOWN'
    : responseTimeMs > monitor.slowThresholdMs ? 'SLOW' : 'UP';
  const checkData = { monitorId: monitor.id, status, responseTimeMs, httpStatus, error: errorMessage, checkedAt };
  const recentChecks = await checksFor({ monitorId: monitor.id, limit: 4 });
  const diagnosis = diagnoseCheck(checkData, [checkData, ...recentChecks], monitor.slowThresholdMs);
  const previousStatus = monitor.status;
  if (status === 'DOWN') await startIncident(monitor, diagnosis, checkedAt);
  const updated = await updateMonitor(monitor.id, {
    status,
    lastCheckedAt: checkedAt,
    lastResponseTimeMs: responseTimeMs,
    lastHttpStatus: httpStatus,
    lastError: errorMessage,
  });
  const check = await saveCheck({ ...checkData, diagnosis });

  if (status === 'DOWN') {
    slowConsecutiveCounts.set(monitor.id, 0);
    await sendAlertEmail(updated, 'down', checkedAt, { httpStatus, error: errorMessage, responseTimeMs });
  } else if (status === 'SLOW') {
    const next = (slowConsecutiveCounts.get(monitor.id) ?? 0) + 1;
    slowConsecutiveCounts.set(monitor.id, next);
    if (next >= 3 && next % 3 === 0) {
      await sendAlertEmail(updated, 'slow', checkedAt, { httpStatus, responseTimeMs, slowCount: next });
    }
    if (previousStatus === 'DOWN') {
      await resolveOpenIncidentsFor(monitor.id, checkedAt);
      await sendAlertEmail(updated, 'recovered', checkedAt);
    }
  } else {
    slowConsecutiveCounts.set(monitor.id, 0);
    if (previousStatus === 'DOWN') {
      await resolveOpenIncidentsFor(monitor.id, checkedAt);
      await sendAlertEmail(updated, 'recovered', checkedAt);
    }
  }
  return { monitor: updated, check };
}


async function retryOpenIncidentAlerts() {
  const openIncidents = storageMode === 'mongodb'
    ? (await Incident.find({ status: 'OPEN' }).select('monitorId')).map((incident) => incident.monitorId)
    : memory.incidents.filter((incident) => incident.status === 'OPEN').map((incident) => incident.monitorId);
  const monitorIds = [...new Set(openIncidents)];
  const activeMonitors = (await Promise.all(monitorIds.map(getMonitor)))
    .filter(isMonitorAlertEnabled);
  await Promise.allSettled(activeMonitors.map(async (monitor) => {
    try {
      await performCheck(monitor.id);
    } catch (error) {
      console.error(`[alert] Không thể thử lại cảnh báo sự cố đang mở cho website ${monitor.id}:`, error);
    }
  }));
}

function rangeStart(value) {
  const days = value === '30d' ? 30 : value === '7d' ? 7 : 1;
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

app.disable('x-powered-by');
app.use(express.json({ limit: process.env.API_JSON_BODY_LIMIT || '1mb' }));
const auth = createAuthRouter({
  isMongoConnected: () => storageMode === 'mongodb',
  onUserDeleted: releaseUserMonitors,
  getMailer: () => mailer,
  tokenService: createTokenServiceFromEnv(),
});
app.use('/api/auth', auth.router);

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    storage: storageMode,
    email: Boolean(mailer),
  });
});

app.post('/api/agent/auth', async (req, res, next) => {
  try {
    const agentId = typeof req.body?.agent_id === 'string' ? req.body.agent_id.trim() : '';
    const credential = typeof req.body?.token === 'string' ? req.body.token : '';
    const agentType = req.body?.agent_type;
    if (!agentId || agentId.length > 128 || !['monitoring-agent', 'log-agent'].includes(agentType) ||
      !/^[a-f0-9]{64}$/i.test(credential)) {
      return res.status(401).json({ error: 'Thông tin xác thực Agent không hợp lệ.' });
    }
    const agent = await findAgentCredential(agentId, credential, agentType);
    if (!agent?.isActive) {
      return res.status(401).json({ error: 'Thông tin xác thực Agent không hợp lệ.' });
    }
    res.json({
      access_token: auth.issueAgentAccessToken(agent, agentType),
      expires_in: auth.tokenService.accessTokenSeconds,
      token_type: 'Bearer',
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/analysis-server/auth', async (req, res, next) => {
  try {
    const serverId = typeof req.body?.server_id === 'string' ? req.body.server_id.trim() : '';
    const credential = typeof req.body?.credential === 'string' ? req.body.credential : '';
    if (!serverId || !/^[a-zA-Z0-9._-]{1,128}$/.test(serverId) ||
      !/^[a-f0-9]{64}$/i.test(credential)) {
      return res.status(401).json({ error: 'Thông tin xác thực Analysis Server không hợp lệ.' });
    }
    const server = await getAnalysisServerCredential(serverId);
    if (!server?.tokenHash) return res.status(401).json({ error: 'Thông tin xác thực Analysis Server không hợp lệ.' });
    const suppliedHash = Buffer.from(hashAgentToken(credential), 'hex');
    const storedHash = Buffer.from(server.tokenHash, 'hex');
    if (suppliedHash.length !== storedHash.length || !timingSafeEqual(suppliedHash, storedHash)) {
      return res.status(401).json({ error: 'Thông tin xác thực Analysis Server không hợp lệ.' });
    }
    res.json({
      access_token: auth.issueAgentAccessToken(server, 'analysis-server'),
      expires_in: auth.tokenService.accessTokenSeconds,
      token_type: 'Bearer',
    });
  } catch (error) {
    next(error);
  }
});

const authenticateMonitoringAgent = auth.authenticateAgent('monitoring-agent', getAgent);
const authenticateLogAgent = auth.authenticateAgent('log-agent', getAgent);
const authenticateAnalysisServer = auth.authenticateAgent('analysis-server', getAnalysisServer);

async function receiveMonitoringMetrics(req, res, next) {
  try {
    const bodyAgentId = req.body?.agentId;
    if (bodyAgentId !== undefined && bodyAgentId !== req.agent.agentId && bodyAgentId !== req.agent.id) {
      return res.status(401).json({ error: 'Agent ID không khớp với access token.' });
    }
    let metrics;
    try {
      metrics = validateAgentMetrics(req.body?.metrics);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const receivedAt = new Date();
    if (Math.abs(receivedAt.getTime() - metrics.sampledAt.getTime()) > 5 * 60 * 1000) {
      return res.status(400).json({ error: 'Thời điểm metrics lệch quá 5 phút so với máy chủ.' });
    }

    await saveAgentMetric(req.agent.id, metrics);
    await updateAgentLastSeen(req.agent.id, receivedAt);
    await processResourceMetrics(req.agent, metrics);
    res.status(202).json({ receivedAt: receivedAt.toISOString() });
  } catch (error) {
    next(error);
  }
}

app.post('/api/agent/metrics', authenticateMonitoringAgent, receiveMonitoringMetrics);
app.post('/api/monitoring/heartbeat', authenticateMonitoringAgent, receiveMonitoringMetrics);

app.get('/api/agent/targets', authenticateMonitoringAgent, async (req, res, next) => {
  try {
    const targets = (await listMonitors())
      .filter((target) => target.targetType === 'LOCAL_WEBSITE' &&
        target.checkMode === 'AGENT' && target.agentId === req.agent.agentId &&
        target.enabled && target.httpMonitoringEnabled !== false)
      .map((target) => ({
        id: target.id,
        url: target.url,
        intervalSeconds: target.intervalSeconds,
        slowThresholdMs: target.slowThresholdMs,
      }));
    res.json({ targets });
  } catch (error) {
    next(error);
  }
});

app.post('/api/agent/http-checks', authenticateMonitoringAgent, async (req, res, next) => {
  try {
    if (!Array.isArray(req.body?.checks) || req.body.checks.length < 1 || req.body.checks.length > 50) {
      return res.status(400).json({ error: 'Yêu cầu cần có từ 1 đến 50 HTTP checks.' });
    }
    const results = [];
    for (const check of req.body.checks) {
      results.push(await recordAgentHttpCheck(req.agent, check));
    }
    res.status(202).json({ accepted: results.length });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.post('/api/logs/ingest', authenticateLogAgent, async (req, res, next) => {
  try {
    if (req.agent.logMonitoringEnabled !== true) {
      return res.status(423).json({ error: 'Theo dõi Log đang tắt cho Agent này.' });
    }
    const events = Array.isArray(req.body?.events)
      ? req.body.events
      : req.body?.event ? [req.body.event] : [];
    if (!events.length || events.length > 100) {
      return res.status(400).json({ error: 'Yêu cầu cần có từ 1 đến 100 log events.' });
    }
    const hasEventsWithoutTarget = events.some((event) =>
      !(typeof event.target_id === 'string' && event.target_id) &&
      !(typeof event.targetId === 'string' && event.targetId));
    const fallbackTargetId = hasEventsWithoutTarget
      ? await localHostTargetIdForAgent(req.agent.agentId)
      : '';
    for (const event of events) {
      if (event.agent_id !== undefined &&
        event.agent_id !== req.agent.agentId && event.agent_id !== req.agent.id) {
        return res.status(400).json({ error: 'Agent ID trong Log không khớp với access token.' });
      }
      await saveTcpLog(req.agent, { ...event, agent_id: req.agent.agentId }, fallbackTargetId);
    }
    res.status(202).json({ accepted: events.length });
  } catch (error) {
    next(error);
  }
});

app.post('/api/analysis-server/heartbeat', authenticateAnalysisServer, async (req, res, next) => {
  try {
    const counts = ['pendingQueue', 'retryQueue', 'sentMessages'];
    const changes = { lastHeartbeatAt: new Date() };
    for (const field of counts) {
      const value = req.body?.[field];
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
        return res.status(400).json({ error: `Giá trị ${field} không hợp lệ.` });
      }
      if (value !== undefined) changes[field] = value;
    }
    if (typeof req.body?.lastError === 'string') changes.lastError = req.body.lastError.slice(0, 2048);
    if (typeof req.body?.lastForwardedAt === 'string') {
      const lastForwardedAt = new Date(req.body.lastForwardedAt);
      if (!Number.isFinite(lastForwardedAt.getTime())) {
        return res.status(400).json({ error: 'Thời điểm Forward gần nhất không hợp lệ.' });
      }
      changes.lastForwardedAt = lastForwardedAt;
    }
    await updateAnalysisServer(req.agent.id, changes);
    res.json({ acknowledgedAt: changes.lastHeartbeatAt.toISOString() });
  } catch (error) {
    next(error);
  }
});

app.post('/api/analysis-server/ingest', authenticateAnalysisServer, async (req, res, next) => {
  try {
    let entities;
    try {
      entities = validateAnalysisBatch(req.body);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const accepted = [];
    for (const entity of entities) {
      await assertAnalysisReceiptAvailable(req.agent.id, req.body.messageId, entity);
      const result = await saveAnalysisEntity(req.agent, entity);
      await recordAnalysisReceipt(req.agent.id, req.body.messageId, entity);
      accepted.push({ entityId: entity.entityId, status: result });
    }
    await updateAnalysisServer(req.agent.id, { lastForwardedAt: new Date() });
    res.status(202).json({
      messageId: req.body.messageId,
      acknowledgedAt: new Date().toISOString(),
      accepted,
    });
  } catch (error) {
    next(error);
  }
});

app.use('/api', auth.authenticate);

app.get('/api/monitoring-targets', async (req, res, next) => {
  try {
    res.json(visibleMonitors(req.user, await listMonitors()));
  } catch (error) {
    next(error);
  }
});

app.post('/api/monitoring-targets', auth.requireAdmin, async (req, res, next) => {
  try {
    const data = validateMonitorInput(req.body);
    if (data.ownerId && !await auth.isAssignableOwner(data.ownerId)) {
      return res.status(400).json({ error: 'Chỉ có thể gán đối tượng cho tài khoản User đang hoạt động.' });
    }
    await validateMonitorTargetRelations(data);
    const target = await createMonitor(data);
    res.status(201).json(target);
    if (target.httpMonitoringEnabled && target.checkMode === 'CENTRAL' && target.targetType !== 'LOCAL_HOST') {
      void performCheck(target.id).catch((error) =>
        console.error(`[monitor] Kiểm tra đầu tiên cho "${target.name}" thất bại:`, error));
    }
  } catch (error) {
    if (error.status || error.message?.includes('URL') || error.message?.includes('địa chỉ') ||
      error.message?.includes('Tên miền')) {
      return res.status(error.status || 400).json({ error: error.message });
    }
    next(error);
  }
});

app.patch('/api/monitoring-targets/:id', auth.requireAdmin, async (req, res, next) => {
  try {
    const current = await getMonitor(req.params.id);
    if (!current) return res.status(404).json({ error: 'Không tìm thấy đối tượng giám sát.' });
    const changes = validateMonitorInput(req.body, current);
    if (changes.ownerId && !await auth.isAssignableOwner(changes.ownerId)) {
      return res.status(400).json({ error: 'Chỉ có thể gán đối tượng cho tài khoản User đang hoạt động.' });
    }
    await validateMonitorTargetRelations(changes);
    const target = await updateMonitor(current.id, changes);
    if (changes.name !== current.name) await renameIncidentMonitor(target.id, changes.name);
    res.json(target);
    if (target.httpMonitoringEnabled && target.checkMode === 'CENTRAL' &&
      target.targetType !== 'LOCAL_HOST' && (!current.httpMonitoringEnabled || current.url !== target.url)) {
      void performCheck(target.id).catch((error) =>
        console.error(`[monitor] Kiểm tra "${target.name}" thất bại:`, error));
    }
  } catch (error) {
    if (error.status || error.message?.includes('URL') || error.message?.includes('địa chỉ') ||
      error.message?.includes('Tên miền')) {
      return res.status(error.status || 400).json({ error: error.message });
    }
    next(error);
  }
});

app.get('/api/analysis-servers', auth.requireAdmin, async (_req, res, next) => {
  try {
    const timeoutMs = boundedEnvironmentNumber('ANALYSIS_SERVER_HEARTBEAT_TIMEOUT_SECONDS', 90, 30, 3600) * 1000;
    res.json((await listAnalysisServers()).map((server) => ({
      ...server,
      status: server.lastHeartbeatAt
        ? Date.now() - new Date(server.lastHeartbeatAt).getTime() <= timeoutMs ? 'ONLINE' : 'OFFLINE'
        : 'UNKNOWN',
    })));
  } catch (error) {
    next(error);
  }
});

app.post('/api/analysis-servers', auth.requireAdmin, async (req, res, next) => {
  try {
    const serverId = typeof req.body?.serverId === 'string' ? req.body.serverId.trim() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const ipAddress = typeof req.body?.ipAddress === 'string' ? req.body.ipAddress.trim() : '';
    const allowedAgentIds = req.body?.allowedAgentIds;
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(serverId) || !name || name.length > 80 ||
      ipAddress.length > 128 || !Array.isArray(allowedAgentIds) || allowedAgentIds.length > 100 ||
      allowedAgentIds.some((id) => typeof id !== 'string' || id.length > 128)) {
      return res.status(400).json({ error: 'Thông tin Analysis Server không hợp lệ.' });
    }
    if (await getAnalysisServerByServerId(serverId)) {
      return res.status(409).json({ error: 'Analysis Server ID này đã được sử dụng.' });
    }
    const agentIds = [...new Set(allowedAgentIds)];
    const existingAgentIds = new Set((await listAgents()).filter((agent) => agent.isActive).map((agent) => agent.agentId));
    if (agentIds.some((agentId) => !existingAgentIds.has(agentId))) {
      return res.status(400).json({ error: 'Danh sách Agent được cấp quyền chứa Agent không hợp lệ.' });
    }
    const credential = createAgentToken();
    const server = await createAnalysisServer({
      serverId,
      name,
      ipAddress,
      allowedAgentIds: agentIds,
      tokenHash: hashAgentToken(credential),
      authVersion: 0,
      isActive: true,
    });
    res.status(201).json({ ...server, credentials: { analysis_server_token: credential } });
  } catch (error) {
    next(error);
  }
});

app.patch('/api/analysis-servers/:id', auth.requireAdmin, async (req, res, next) => {
  try {
    const current = await getAnalysisServer(req.params.id);
    if (!current) return res.status(404).json({ error: 'Không tìm thấy Analysis Server.' });
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : current.name;
    const ipAddress = typeof req.body?.ipAddress === 'string' ? req.body.ipAddress.trim() : current.ipAddress;
    const allowedAgentIds = req.body?.allowedAgentIds ?? current.allowedAgentIds;
    if (!name || name.length > 80 || ipAddress.length > 128 || !Array.isArray(allowedAgentIds) ||
      allowedAgentIds.length > 100 || allowedAgentIds.some((id) => typeof id !== 'string' || id.length > 128)) {
      return res.status(400).json({ error: 'Thông tin Analysis Server không hợp lệ.' });
    }
    const agentIds = [...new Set(allowedAgentIds)];
    const existingAgentIds = new Set((await listAgents()).filter((agent) => agent.isActive).map((agent) => agent.agentId));
    if (agentIds.some((agentId) => !existingAgentIds.has(agentId))) {
      return res.status(400).json({ error: 'Danh sách Agent được cấp quyền chứa Agent không hợp lệ.' });
    }
    res.json(await updateAnalysisServer(current.id, { name, ipAddress, allowedAgentIds: agentIds }));
  } catch (error) {
    next(error);
  }
});

app.post('/api/analysis-servers/:id/credentials/rotate', auth.requireAdmin, async (req, res, next) => {
  try {
    const server = await getAnalysisServer(req.params.id);
    if (!server) return res.status(404).json({ error: 'Không tìm thấy Analysis Server.' });
    const credential = createAgentToken();
    await updateAnalysisServer(server.id, {
      tokenHash: hashAgentToken(credential),
      authVersion: (server.authVersion ?? 0) + 1,
    });
    res.json({ serverId: server.serverId, credentials: { analysis_server_token: credential } });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/analysis-servers/:id', auth.requireAdmin, async (req, res, next) => {
  try {
    const server = await getAnalysisServer(req.params.id);
    if (!server) return res.status(404).json({ error: 'Không tìm thấy Analysis Server.' });
    await updateAnalysisServer(server.id, { isActive: false, authVersion: (server.authVersion ?? 0) + 1 });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

async function analysisRecordsFor(Model, memoryKey, req) {
  const filter = {};
  for (const field of ['targetId', 'agentId', 'hostname', 'severity']) {
    if (typeof req.query[field] === 'string' && req.query[field].length <= 253) {
      filter[field] = field === 'severity' ? req.query[field].toUpperCase() : req.query[field];
    }
  }
  const since = req.query.from ? new Date(req.query.from) : null;
  const until = req.query.to ? new Date(req.query.to) : null;
  if ((since && !Number.isFinite(since.getTime())) || (until && !Number.isFinite(until.getTime()))) {
    throw Object.assign(new Error('Khoảng thời gian lọc không hợp lệ.'), { status: 400 });
  }
  if (since || until) {
    filter.occurredAt = {};
    if (since) filter.occurredAt.$gte = since;
    if (until) filter.occurredAt.$lte = until;
  }
  if (storageMode === 'mongodb') {
    return (await Model.find(filter).sort({ occurredAt: -1 }).limit(500).lean()).map(serialize);
  }
  return memory[memoryKey]
    .filter((record) =>
      Object.entries(filter).every(([key, value]) => {
        if (key !== 'occurredAt') return record[key] === value;
        const timestamp = new Date(record.occurredAt).getTime();
        return (!value.$gte || timestamp >= value.$gte.getTime()) &&
          (!value.$lte || timestamp <= value.$lte.getTime());
      }))
    .sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime())
    .slice(0, 500);
}

app.get('/api/log-analysis', auth.requireAdmin, async (req, res, next) => {
  try {
    res.json(await analysisRecordsFor(LogAnalysis, 'logAnalyses', req));
  } catch (error) {
    next(error);
  }
});

app.get('/api/log-correlations', auth.requireAdmin, async (req, res, next) => {
  try {
    res.json(await analysisRecordsFor(LogCorrelation, 'logCorrelations', req));
  } catch (error) {
    next(error);
  }
});

app.get('/api/log-anomalies', auth.requireAdmin, async (req, res, next) => {
  try {
    res.json(await analysisRecordsFor(LogAnomaly, 'logAnomalies', req));
  } catch (error) {
    next(error);
  }
});

app.get('/api/root-causes', auth.requireAdmin, async (req, res, next) => {
  try {
    res.json(await analysisRecordsFor(RootCauseAnalysis, 'rootCauseAnalyses', req));
  } catch (error) {
    next(error);
  }
});

function isAgentHeartbeatIncident(incident) {
  return incident.service?.toLowerCase() === 'agent heartbeat' ||
    incident.entityId?.startsWith('availability:agent:');
}

app.get('/api/system-incidents', async (req, res, next) => {
  try {
    const filter = {};
    for (const field of ['targetId', 'agentId', 'hostname', 'severity', 'status']) {
      if (typeof req.query[field] === 'string' && req.query[field].length <= 253) {
        filter[field] = field === 'severity' || field === 'status'
          ? req.query[field].toUpperCase()
          : req.query[field];
      }
    }
    const assignedTargetIds = isAdmin(req.user)
      ? null
      : userAssignedMonitorIds(req.user, await listMonitors());
    if (assignedTargetIds !== null) {
      if (filter.targetId && !assignedTargetIds.includes(filter.targetId)) return res.json([]);
      const allowedSeverities = allowedErrorLogSeverities(req.user);
      if (filter.severity && !allowedSeverities.includes(filter.severity)) return res.json([]);
      filter.targetId = { $in: filter.targetId ? [filter.targetId] : assignedTargetIds };
      filter.severity = filter.severity || { $in: allowedSeverities };
    }
    const since = req.query.from ? new Date(req.query.from) : null;
    const until = req.query.to ? new Date(req.query.to) : null;
    if ((since && !Number.isFinite(since.getTime())) || (until && !Number.isFinite(until.getTime()))) {
      return res.status(400).json({ error: 'Khoảng thời gian lọc không hợp lệ.' });
    }
    if (since || until) {
      filter.lastSeenAt = {};
      if (since) filter.lastSeenAt.$gte = since;
      if (until) filter.lastSeenAt.$lte = until;
    }
    const incidents = storageMode === 'mongodb'
      ? (await SystemIncident.find({
        ...filter,
        service: { $ne: 'Agent heartbeat' },
        entityId: { $not: /^availability:agent:/ },
      }).sort({ lastSeenAt: -1 }).limit(500).lean()).map(serialize)
      : memory.systemIncidents.filter((incident) =>
        !isAgentHeartbeatIncident(incident) &&
        Object.entries(filter).every(([key, value]) => {
          if (value && Array.isArray(value.$in)) return value.$in.includes(incident[key]);
          if (key !== 'lastSeenAt') return incident[key] === value;
          const timestamp = new Date(incident.lastSeenAt).getTime();
          return (!value.$gte || timestamp >= value.$gte.getTime()) &&
            (!value.$lte || timestamp <= value.$lte.getTime());
        }))
        .sort((a, b) => new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime())
        .slice(0, 500);
    res.json(incidents);
  } catch (error) {
    next(error);
  }
});

app.get('/api/system-incidents/:id', auth.requireAdmin, async (req, res, next) => {
  try {
    const incident = storageMode === 'mongodb'
      ? await SystemIncident.findOne({
        $or: [{ entityId: req.params.id }, ...(mongoose.isValidObjectId(req.params.id) ? [{ _id: req.params.id }] : [])],
      }).lean()
      : memory.systemIncidents.find((item) => item.id === req.params.id || item.entityId === req.params.id);
    if (!incident) return res.status(404).json({ error: 'Không tìm thấy System Incident.' });
    res.json(serialize(incident));
  } catch (error) {
    next(error);
  }
});

app.patch('/api/system-incidents/:id', auth.requireAdmin, async (req, res, next) => {
  try {
    const status = req.body?.status;
    if (!['ACKNOWLEDGED', 'INVESTIGATING', 'RESOLVED'].includes(status)) {
      return res.status(400).json({ error: 'Trạng thái xử lý System Incident không hợp lệ.' });
    }
    const incident = storageMode === 'mongodb'
      ? await SystemIncident.findOne({
        $or: [{ entityId: req.params.id }, ...(mongoose.isValidObjectId(req.params.id) ? [{ _id: req.params.id }] : [])],
      }).lean()
      : memory.systemIncidents.find((item) => item.id === req.params.id || item.entityId === req.params.id);
    if (!incident) return res.status(404).json({ error: 'Không tìm thấy System Incident.' });
    const changes = {
      status,
      adminResolvedAt: status === 'RESOLVED' ? new Date() : null,
    };
    const updated = await updateSystemIncident(incident._id ?? incident.id, changes);
    res.json(updated);
  } catch (error) {
    next(error);
  }
});

app.get('/api/dashboard/system-summary', auth.requireAdmin, async (_req, res, next) => {
  try {
    const [targets, agents, analysisServers, systemIncidents] = await Promise.all([
      listMonitors(),
      listAgents(),
      listAnalysisServers(),
      storageMode === 'mongodb' ? SystemIncident.find().lean() : memory.systemIncidents,
    ]);
    const agentByAgentId = new Map(agents.map((agent) => [agent.agentId, agent]));
    const resourceTargets = await Promise.all(targets
      .filter((target) => target.targetType === 'LOCAL_HOST' && target.resourceMonitoringEnabled)
      .map(async (target) => {
        const agent = agentByAgentId.get(target.agentId);
        const sample = agent
          ? (await agentMetricsFor(agent.id, new Date(Date.now() - 24 * 60 * 60 * 1000)))[0]
          : null;
        return {
          targetId: target.id,
          name: target.name,
          agentId: target.agentId,
          agentStatus: agent ? getAgentStatus(agent) : 'OFFLINE',
          sampledAt: sample?.sampledAt ?? null,
          metrics: sample?.metrics ?? null,
        };
      }));
    const logs = storageMode === 'mongodb'
      ? await LogEvent.aggregate([
        { $group: { _id: '$level', count: { $sum: 1 } } },
      ])
      : Object.entries(memory.logs.reduce((counts, log) => {
        counts[log.level] = (counts[log.level] ?? 0) + 1;
        return counts;
      }, {})).map(([level, count]) => ({ _id: level, count }));
    const logCounts = Object.fromEntries(logs.map((item) => [item._id, item.count]));
    const timeoutMs = boundedEnvironmentNumber('ANALYSIS_SERVER_HEARTBEAT_TIMEOUT_SECONDS', 90, 30, 3600) * 1000;
    res.json({
      targets: {
        total: targets.length,
        publicWebsites: targets.filter((item) => (item.targetType ?? 'PUBLIC_WEBSITE') === 'PUBLIC_WEBSITE').length,
        localWebsites: targets.filter((item) => item.targetType === 'LOCAL_WEBSITE').length,
        localHosts: targets.filter((item) => item.targetType === 'LOCAL_HOST').length,
      },
      agents: {
        online: agents.filter((agent) => getAgentStatus(agent) === 'ONLINE').length,
        offline: agents.filter((agent) => getAgentStatus(agent) === 'OFFLINE').length,
      },
      analysisServers: {
        online: analysisServers.filter((server) => server.lastHeartbeatAt &&
          Date.now() - new Date(server.lastHeartbeatAt).getTime() <= timeoutMs).length,
        offline: analysisServers.filter((server) => server.lastHeartbeatAt &&
          Date.now() - new Date(server.lastHeartbeatAt).getTime() > timeoutMs).length,
        unknown: analysisServers.filter((server) => !server.lastHeartbeatAt).length,
      },
      logs: {
        total: Object.values(logCounts).reduce((sum, count) => sum + count, 0),
        errors: (logCounts.ERROR ?? 0) + (logCounts.CRITICAL ?? 0),
        byLevel: logCounts,
      },
      activeSystemIncidents: systemIncidents.filter((incident) =>
        incident.status !== 'RESOLVED' && !isAgentHeartbeatIncident(incident)).length,
      resources: resourceTargets,
      thresholds: resourceThresholds(),
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/agents', auth.requireAdmin, async (_req, res, next) => {
  try {
    const [agents, monitors] = await Promise.all([listAgents(), listMonitors()]);
    const monitorById = new Map(monitors.map((monitor) => [monitor.id, monitor]));
    res.json(agents.map((agent) => ({
      ...agent,
      logMonitoringEnabled: agent.logMonitoringEnabled === true,
      status: getAgentStatus(agent),
      monitor: agent.monitorId ? monitorById.get(agent.monitorId) ?? null : null,
    })));
  } catch (error) {
    next(error);
  }
});

app.patch('/api/agents/:id', auth.requireAdmin, async (req, res, next) => {
  try {
    let changes;
    try {
      changes = validateAgentUpdate(req.body);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }

    const agent = await getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: 'Không tìm thấy Agent.' });
    if (changes.ownerId && !await auth.isAssignableOwner(changes.ownerId)) {
      return res.status(400).json({ error: 'Chỉ có thể gán Log Agent cho tài khoản User đang hoạt động.' });
    }
    if (changes.ownerId && !isAllowlistedLogAgent({ ...agent, ...changes }, allowedLocalNetworks())) {
      return res.status(400).json({ error: 'IP LAN chưa nằm trong MONITOR_LOCAL_IP_ALLOWLIST.' });
    }
    if (await agentIdInUse(changes.agentId, agent.id)) {
      return res.status(409).json({ error: 'Agent ID này đã được sử dụng.' });
    }

    if (agent.agentId !== changes.agentId) {
      await migrateAgentIdentityData(agent.agentId, changes.agentId);
    }

    let updatedAgent;
    try {
      updatedAgent = await updateAgent(agent.id, changes);
    } catch (error) {
      if (error?.code === 11000) {
        return res.status(409).json({ error: 'Agent ID này đã được sử dụng.' });
      }
      throw error;
    }
    if (!updatedAgent) return res.status(404).json({ error: 'Không tìm thấy Agent.' });
    res.json({
      ...updatedAgent,
      logMonitoringEnabled: updatedAgent.logMonitoringEnabled === true,
      status: getAgentStatus(updatedAgent),
    });
  } catch (error) {
    next(error);
  }
});

app.patch('/api/agents/:id/log-monitoring', auth.requireAdmin, async (req, res, next) => {
  try {
    if (typeof req.body?.enabled !== 'boolean') {
      return res.status(400).json({ error: 'Trạng thái theo dõi Log không hợp lệ.' });
    }
    const agent = await getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: 'Không tìm thấy Agent.' });

    if (storageMode === 'mongodb') {
      await MonitoringAgent.updateOne(
        { _id: agent.id },
        { $set: { logMonitoringEnabled: req.body.enabled } },
      );
    } else {
      const currentAgent = memory.agents.find((item) => item.id === agent.id);
      if (!currentAgent) return res.status(404).json({ error: 'Không tìm thấy Agent.' });
      currentAgent.logMonitoringEnabled = req.body.enabled;
    }
    const updatedAgent = await getAgent(agent.id);
    if (!updatedAgent) return res.status(404).json({ error: 'Không tìm thấy Agent.' });
    res.json({
      ...updatedAgent,
      logMonitoringEnabled: updatedAgent.logMonitoringEnabled === true,
      status: getAgentStatus(updatedAgent),
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/agents', auth.requireAdmin, async (req, res, next) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const agentId = typeof req.body?.agentId === 'string' ? req.body.agentId.trim() : '';
    const ipAddress = typeof req.body?.ipAddress === 'string' ? req.body.ipAddress.trim() : '';
    const intervalSeconds = req.body?.intervalSeconds === undefined ? 180 : req.body.intervalSeconds;
    const monitorId = req.body?.monitorId || '';
    if (!name || name.length > 80 || !agentId || agentId.length > 128 ||
      !/^[a-zA-Z0-9._-]+$/.test(agentId) ||
      (ipAddress && !isAllowedLocalIPv4(ipAddress)) ||
      !Number.isInteger(intervalSeconds) || intervalSeconds < 15 || intervalSeconds > 300 ||
      (monitorId && typeof monitorId !== 'string')) {
      return res.status(400).json({ error: 'Agent ID, IP LAN, tên, chu kỳ hoặc website liên kết không hợp lệ.' });
    }
    if (monitorId && !await getMonitor(monitorId)) {
      return res.status(400).json({ error: 'Không tìm thấy website cần liên kết với Agent.' });
    }

    const monitoringToken = createAgentToken();
    const logToken = createAgentToken();
    const agent = await createAgent({
      name,
      agentId,
      ipAddress,
      ownerId: '',
      monitorId,
      intervalSeconds,
      tokenHash: hashAgentToken(monitoringToken),
      logTokenHash: hashAgentToken(logToken),
      logMonitoringEnabled: false,
    });
    res.status(201).json({
      ...agent,
      status: 'OFFLINE',
      credentials: {
        monitoring_token: monitoringToken,
        log_token: logToken,
      },
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/agents/:id/credentials/rotate', auth.requireAdmin, async (req, res, next) => {
  try {
    const agent = await getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: 'Không tìm thấy Agent.' });

    const monitoringToken = createAgentToken();
    const logToken = createAgentToken();
    const credentialUpdate = {
      tokenHash: hashAgentToken(monitoringToken),
      logTokenHash: hashAgentToken(logToken),
    };
    if (storageMode === 'mongodb') {
      await MonitoringAgent.updateOne(
        { _id: agent.id },
        { $set: credentialUpdate, $inc: { authVersion: 1 } },
      );
    } else {
      Object.assign(memory.agents.find((item) => item.id === agent.id), credentialUpdate);
      const currentAgent = memory.agents.find((item) => item.id === agent.id);
      currentAgent.authVersion = (currentAgent.authVersion ?? 0) + 1;
    }
    res.json({
      agentId: agent.agentId,
      credentials: { monitoring_token: monitoringToken, log_token: logToken },
    });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/agents/:id', auth.requireAdmin, async (req, res, next) => {
  try {
    if (!await removeAgent(req.params.id)) return res.status(404).json({ error: 'Không tìm thấy Agent.' });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.get('/api/agents/:id/metrics', auth.requireAdmin, async (req, res, next) => {
  try {
    const agent = await getAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: 'Không tìm thấy Agent.' });
    res.json({
      agent: {
        ...agent,
        logMonitoringEnabled: agent.logMonitoringEnabled === true,
        status: getAgentStatus(agent),
      },
      samples: await agentMetricsFor(agent.id, rangeStart(req.query.range)),
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/logs', async (req, res, next) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const filter = {};
    const targetId = typeof req.query.targetId === 'string' ? req.query.targetId : '';
    const requestedAgentId = typeof req.query.agentId === 'string' ? req.query.agentId : '';
    if (!isAdmin(req.user) && !targetId && !requestedAgentId) {
      return res.status(403).json({ error: 'Cần chọn đối tượng được cấp quyền để xem Log.' });
    }
    if (!isAdmin(req.user) && !targetId && requestedAgentId) {
      const agent = await findAgentByAgentId(requestedAgentId);
      if (!canViewLogAgent(req.user, agent, allowedLocalNetworks())) {
        return res.status(403).json({ error: 'Chỉ được xem Log của Agent được gán và nằm trong dải mạng được cho phép.' });
      }
      filter.agentId = agent.agentId;
    }
    if (targetId) {
      const target = await getMonitor(targetId);
      if (!canViewMonitor(req.user, target)) return res.status(404).json({ error: 'Không tìm thấy đối tượng giám sát.' });
      if (!isAdmin(req.user) && !isAllowlistedLocalMonitor(target, allowedLocalNetworks())) {
        return res.status(403).json({ error: 'Chỉ được xem Log của máy local nằm trong dải mạng được cho phép.' });
      }
      if (!target.agentId) filter.agentId = { $in: [] };
      else filter.agentId = target.agentId;
      if (!isAdmin(req.user)) filter.targetId = targetId;
      if (target.targetType === 'LOCAL_WEBSITE') {
        if (!target.applicationService || !target.logSource) {
          return res.json({ page, limit, total: 0, items: [] });
        }
        filter.service = target.applicationService;
        if (['system', 'application'].includes(target.logSource.toLowerCase())) {
          filter.source = target.logSource.toLowerCase();
        } else {
          filter.logSource = target.logSource;
        }
      }
    }
    if (req.query.agentId) {
      if (targetId && filter.agentId !== String(req.query.agentId)) {
        return res.status(403).json({ error: 'Agent không thuộc đối tượng được chọn.' });
      }
      if (!targetId) filter.agentId = String(req.query.agentId);
    }
    else if (Object.prototype.hasOwnProperty.call(req.query, 'agentIds')) {
      const agentIds = String(req.query.agentIds || '').split(',').filter(Boolean);
      if (agentIds.length > 500) return res.status(400).json({ error: 'Chỉ được lọc tối đa 500 Agent.' });
      if (!targetId) filter.agentId = { $in: agentIds };
    }
    if (typeof req.query.service === 'string' && req.query.service.length <= 128) {
      if (targetId && filter.service !== req.query.service) {
        return res.status(403).json({ error: 'Service không thuộc đối tượng được chọn.' });
      }
      if (!targetId) filter.service = req.query.service;
    }
    const requestedLevel = typeof req.query.level === 'string' ? req.query.level.toUpperCase() : '';
    if (isAdmin(req.user)) {
      if (['DEBUG', 'INFO', 'WARNING', 'ERROR', 'CRITICAL'].includes(requestedLevel)) {
        filter.level = requestedLevel;
      }
    } else {
      const allowedSeverities = allowedErrorLogSeverities(req.user);
      if (requestedLevel && !allowedSeverities.includes(requestedLevel)) {
        return res.json({ page, limit, total: 0, items: [] });
      }
      filter.level = requestedLevel || { $in: allowedSeverities };
    }
    if (req.query.source && ['system', 'application'].includes(String(req.query.source).toLowerCase())) {
      const source = String(req.query.source).toLowerCase();
      if (targetId && filter.source && filter.source !== source) {
        return res.status(403).json({ error: 'Log Source không thuộc đối tượng được chọn.' });
      }
      if (!targetId) filter.source = source;
    }
    if (req.query.search) filter.message = { $regex: String(req.query.search).slice(0, 256), $options: 'i' };
    if (req.query.from || req.query.to) {
      filter.timestamp = {};
      if (req.query.from) {
        filter.timestamp.$gte = new Date(req.query.from);
        if (!Number.isFinite(filter.timestamp.$gte.getTime())) {
          return res.status(400).json({ error: 'Thời điểm bắt đầu không hợp lệ.' });
        }
      }
      if (req.query.to) {
        filter.timestamp.$lte = new Date(req.query.to);
        if (!Number.isFinite(filter.timestamp.$lte.getTime())) {
          return res.status(400).json({ error: 'Thời điểm kết thúc không hợp lệ.' });
        }
      }
    }

    let records;
    let total;
    if (storageMode === 'mongodb') {
      total = await LogEvent.countDocuments(filter);
      records = await LogEvent.find(filter).sort(logReceivedAtSort).skip((page - 1) * limit).limit(limit).lean();
      records = records.map((record) => ({
        ...serialize(record),
        id: String(record._id),
        eventId: record.eventId,
      }));
    } else {
      const levels = typeof filter.level === 'string'
        ? [filter.level]
        : Array.isArray(filter.level?.$in)
          ? filter.level.$in
          : null;
      const agentId = typeof filter.agentId === 'string' ? filter.agentId : null;
      const agentIds = Array.isArray(filter.agentId?.$in) ? filter.agentId.$in : null;
      const from = filter.timestamp?.$gte?.getTime();
      const to = filter.timestamp?.$lte?.getTime();
      records = memory.logs.filter((record) =>
        (!agentId || record.agentId === agentId) &&
        (!agentIds || agentIds.includes(record.agentId)) &&
        (!filter.targetId || record.targetId === filter.targetId) &&
        (!levels || levels.includes(record.level)) &&
        (!filter.service || record.service === filter.service) &&
        (!filter.logSource || record.logSource === filter.logSource) &&
        (!filter.source || record.source === filter.source) &&
        (!Number.isFinite(from) || new Date(record.timestamp).getTime() >= from) &&
        (!Number.isFinite(to) || new Date(record.timestamp).getTime() <= to) &&
        (!filter.message || record.message.toLowerCase().includes(String(req.query.search).toLowerCase())))
        .sort(compareLogsByReceivedAtDescending);
      total = records.length;
      records = records.slice((page - 1) * limit, page * limit);
    }
    res.json({ page, limit, total, items: records });
  } catch (error) {
    next(error);
  }
});

app.get('/api/logs/targets', async (req, res, next) => {
  try {
    const allowlist = allowedLocalNetworks();
    const admin = isAdmin(req.user);
    const monitors = (await listMonitors())
      .filter((target) =>
        ['LOCAL_HOST', 'LOCAL_WEBSITE'].includes(target.targetType) &&
        (admin || (canViewMonitor(req.user, target) && isAllowlistedLocalMonitor(target, allowlist))))
      .map((target) => ({
        kind: 'monitor',
        id: target.id,
        name: target.name,
        ipAddress: target.ipAddress || '',
        hostname: target.hostname || '',
        targetType: target.targetType,
        agentId: target.agentId || '',
        ownerId: target.ownerId || '',
        allowed: isAllowlistedLocalMonitor(target, allowlist),
      }));
    const agents = (await listAgents())
      .filter((agent) => admin || canViewLogAgent(req.user, agent, allowlist))
      .map((agent) => ({
        kind: 'agent',
        id: agent.id,
        agentId: agent.agentId,
        name: agent.name,
        ipAddress: agent.ipAddress || '',
        hostname: agent.hostname || '',
        ownerId: agent.ownerId || '',
        allowed: isAllowlistedLogAgent(agent, allowlist),
      }));
    const targets = [...monitors, ...agents];
    res.json(targets);
  } catch (error) {
    next(error);
  }
});

app.get('/api/logs/:id', auth.requireAdmin, async (req, res, next) => {
  try {
    let record;
    if (storageMode === 'mongodb') {
      record = await LogEvent.findOne({
        $or: [{ eventId: req.params.id }, ...(mongoose.isValidObjectId(req.params.id) ? [{ _id: req.params.id }] : [])],
      }).lean();
      if (record) record = { ...serialize(record), id: String(record._id), eventId: record.eventId };
    } else {
      record = memory.logs.find((item) => item.id === req.params.id || item.eventId === req.params.id) ?? null;
    }
    if (!record) return res.status(404).json({ error: 'Không tìm thấy log.' });
    res.json(record);
  } catch (error) {
    next(error);
  }
});

app.get('/api/dashboard/summary', auth.requireAdmin, async (_req, res, next) => {
  try {
    const [agents, monitors, logs, incidents] = await Promise.all([
      listAgents(),
      listMonitors(),
      storageMode === 'mongodb'
        ? LogEvent.find().sort({ timestamp: -1 }).limit(10000).lean()
        : memory.logs.slice(-10000),
      storageMode === 'mongodb'
        ? Incident.find().lean()
        : memory.incidents,
    ]);
    const counts = { INFO: 0, WARNING: 0, ERROR: 0, CRITICAL: 0 };
    for (const log of logs) if (counts[log.level] !== undefined) counts[log.level]++;
    res.json({
      totalAgents: agents.length,
      onlineAgents: agents.filter((agent) => getAgentStatus(agent) === 'ONLINE').length,
      offlineAgents: agents.filter((agent) => getAgentStatus(agent) === 'OFFLINE').length,
      totalLogs: storageMode === 'mongodb' ? await LogEvent.countDocuments() : memory.logs.length,
      ...counts,
      activeIncidents: incidents.filter((incident) => incident.status === 'OPEN').length,
      totalMonitors: monitors.length,
    });
  } catch (error) {
    next(error);
  }
});


const monitorService = createMonitorService({
  visibleMonitors,
  canViewMonitor,
  isAdmin,
  auth,
  listMonitors,
  validateMonitorInput,
  validateMonitorUrl,
  createMonitor,
  getMonitor,
  updateMonitor,
  renameIncidentMonitor,
  deleteMonitor,
  performCheck,
  checksFor,
  incidentsFor,
  rangeStart,
  openIncidentFor,
  sendAlertEmail,
});
const monitorController = createMonitorController(monitorService);
app.use('/api', createMonitorRoutes({ auth, controller: monitorController }));
const distDir = path.join(rootDir, 'dist');
app.use(express.static(distDir));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(distDir, 'index.html'), (error) => {
    if (error) next(error);
  });
});

app.use((error, _req, res, _next) => {
  console.error('[api] Lỗi xử lý yêu cầu:', error);
  if (res.headersSent) return;
  res.status(error.status || (error.name === 'ValidationError' ? 400 : 500)).json({
    error: error.status && error.status < 500 ? error.message : 'Có lỗi máy chủ. Kiểm tra nhật ký backend để biết chi tiết.',
  });
});

async function updateAvailabilityIncident({
  entityId,
  serverId,
  targetId = '',
  agentId,
  hostname,
  service,
  isOnline,
  observedAt,
}) {
  const existing = storageMode === 'mongodb'
    ? await SystemIncident.findOne({ entityId }).lean()
    : memory.systemIncidents.find((item) => item.entityId === entityId);
  if (isOnline) {
    if (existing && existing.status !== 'RESOLVED') {
      const resolved = await updateSystemIncident(existing._id ?? existing.id, {
        status: 'RESOLVED',
        lastSeenAt: observedAt,
        resolvedAt: observedAt,
      });
      if (resolved) await sendSystemIncidentNotification(resolved, 'recovered');
    }
    return;
  }

  if (existing && existing.status !== 'RESOLVED') {
    if (new Date(existing.lastSeenAt).getTime() < observedAt.getTime()) {
      await updateSystemIncident(existing._id ?? existing.id, { lastSeenAt: observedAt });
    }
    return;
  }
  const incident = {
    entityId,
    serverId,
    targetId,
    agentId,
    hostname,
    service,
    severity: 'ERROR',
    rootCause: `${service} không nhận được heartbeat hợp lệ trong thời gian cấu hình.`,
    confidence: 1,
    evidence: [{ observedAt: observedAt.toISOString() }],
    recommendations: ['Kiểm tra Agent, kết nối mạng và cấu hình heartbeat.'],
    relatedLogs: [],
    status: 'OPEN',
    occurrences: (existing?.occurrences ?? 0) + 1,
    firstSeenAt: observedAt,
    lastSeenAt: observedAt,
    resolvedAt: null,
    notificationStatus: 'PENDING',
    payload: null,
  };
  const saved = await upsertSystemIncident(incident);
  if (saved.created || saved.reopened) await sendSystemIncidentNotification(saved.incident);
}

async function evaluateSystemAvailability() {
  const analysisServers = await listAnalysisServers();
  const now = new Date();
  const timeoutMs = boundedEnvironmentNumber('ANALYSIS_SERVER_HEARTBEAT_TIMEOUT_SECONDS', 90, 30, 3600) * 1000;
  for (const server of analysisServers) {
    if (!server.lastHeartbeatAt) continue;
    const lastHeartbeatAt = new Date(server.lastHeartbeatAt);
    await updateAvailabilityIncident({
      entityId: `availability:analysis-server:${server.serverId}`,
      serverId: 'central-analysis-server-monitor',
      agentId: server.serverId,
      hostname: server.name,
      service: 'Analysis Server heartbeat',
      isOnline: now.getTime() - lastHeartbeatAt.getTime() <= timeoutMs,
      observedAt: lastHeartbeatAt,
    });
  }
}

async function runScheduledChecks() {
  await evaluateSystemAvailability().catch((error) =>
    console.error('[system-monitor] Không thể cập nhật trạng thái heartbeat:', error));
  const due = (await listMonitors()).filter((monitor) =>
    monitor.enabled &&
    monitor.targetType !== 'LOCAL_HOST' &&
    monitor.httpMonitoringEnabled !== false &&
    monitor.checkMode !== 'AGENT' &&
    (!monitor.lastCheckedAt || Date.now() - new Date(monitor.lastCheckedAt).getTime() >= monitor.intervalSeconds * 1000));
  await Promise.allSettled(due.map((monitor) =>
    performCheck(monitor.id).catch((error) => console.error(`[monitor] Kiểm tra "${monitor.name}" thất bại:`, error))));
}

async function start() {
  if (process.env.MONGODB_URI) {
    try {
      await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
      storageMode = 'mongodb';
      console.info('[storage] Đã kết nối MongoDB.');
    } catch (error) {
      console.error('[storage] Không thể kết nối MongoDB; đang chạy chế độ RAM, dữ liệu sẽ mất khi khởi động lại:', error.message);
    }
  } else {
    console.warn('[storage] Chưa cấu hình MONGODB_URI; đang chạy chế độ RAM, dữ liệu sẽ mất khi khởi động lại.');
  }

  if (storageMode === 'mongodb') await auth.bootstrapAdmin();

  if (process.env.SMTP_HOST) {
    mailer = nodemailer.createTransport(buildSmtpTransportOptions(process.env));
  } else {
    console.warn('[alert] Chưa cấu hình SMTP_HOST; email cảnh báo đang tắt.');
  }

  app.listen(port, '0.0.0.0', () => console.info(`[server] API sẵn sàng tại http://localhost:${port}`));
  startLogReceiver({
    port: Number(process.env.TCP_LOG_PORT || 5001),
    host: process.env.TCP_LOG_HOST || '0.0.0.0',
    authenticateAgent: findTcpAgent,
    saveLog: saveTcpLog,
    heartbeat: async (agentId) => {
      const agent = storageMode === 'mongodb'
        ? await MonitoringAgent.findById(agentId)
        : memory.agents.find((item) => item.id === agentId);
      if (!agent) return false;
      const heartbeatAt = new Date();
      await updateAgentLastSeen(agentId, heartbeatAt);
      return agent.logMonitoringEnabled === true;
    },
  });
  void retryOpenIncidentAlerts().catch((error) => console.error('[alert] Không thể thử lại các cảnh báo đang mở:', error));
  cron.schedule('* * * * *', () => {
    void runScheduledChecks().catch((error) => console.error('[monitor] Lịch kiểm tra thất bại:', error));
  });
  void runScheduledChecks().catch((error) => console.error('[monitor] Kiểm tra khởi động thất bại:', error));
}

start().catch(async (error) => {
  console.error('[server] Không thể khởi động máy chủ:', error);
  await mongoose.disconnect();
  process.exitCode = 1;
});
