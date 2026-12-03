import mongoose from 'mongoose';

const monitorSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  url: { type: String, default: '', trim: true, maxlength: 2048 },
  targetType: { type: String, enum: ['PUBLIC_WEBSITE', 'LOCAL_WEBSITE', 'LOCAL_HOST'], default: 'PUBLIC_WEBSITE', index: true },
  ipAddress: { type: String, default: '', maxlength: 128 },
  hostname: { type: String, default: '', maxlength: 253 },
  operatingSystem: { type: String, default: '', maxlength: 80 },
  checkMode: { type: String, enum: ['CENTRAL', 'AGENT'], default: 'CENTRAL' },
  agentId: { type: String, default: '', maxlength: 128, index: true },
  applicationService: { type: String, default: '', maxlength: 128 },
  logSource: { type: String, default: '', maxlength: 256 },
  httpMonitoringEnabled: { type: Boolean, default: true },
  logMonitoringEnabled: { type: Boolean, default: false },
  resourceMonitoringEnabled: { type: Boolean, default: false },
  emailAlertEnabled: { type: Boolean, default: true },
  analysisServerId: { type: String, default: '' },
  enabled: { type: Boolean, default: true },
  intervalSeconds: { type: Number, default: 60 },
  slowThresholdMs: { type: Number, default: 1000 },
  ownerId: { type: String, default: '' },
  status: { type: String, enum: ['UP', 'DOWN', 'SLOW', 'UNKNOWN'], default: 'UNKNOWN' },
  lastCheckedAt: { type: Date, default: null },
  lastResponseTimeMs: { type: Number, default: null },
  lastHttpStatus: { type: Number, default: null },
  lastError: { type: String, default: '' },
}, { timestamps: true });

const checkSchema = new mongoose.Schema({
  monitorId: { type: String, required: true, index: true },
  status: { type: String, enum: ['UP', 'DOWN', 'SLOW'], required: true },
  responseTimeMs: { type: Number, default: null },
  httpStatus: { type: Number, default: null },
  error: { type: String, default: '' },
  diagnosis: { type: mongoose.Schema.Types.Mixed, default: null },
  checkedAt: { type: Date, default: Date.now, index: true },
});

const incidentSchema = new mongoose.Schema({
  monitorId: { type: String, required: true, index: true },
  monitorName: { type: String, required: true },
  monitorUrl: { type: String, required: true },
  startedAt: { type: Date, default: Date.now, index: true },
  resolvedAt: { type: Date, default: null },
  status: { type: String, enum: ['OPEN', 'RESOLVED'], default: 'OPEN' },
  durationMs: { type: Number, default: null },
  diagnosis: { type: mongoose.Schema.Types.Mixed, default: null },
});

const monitoringAgentSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  agentId: { type: String, required: true, unique: true, index: true, maxlength: 128 },
  ipAddress: { type: String, default: '', maxlength: 15 },
  ownerId: { type: String, default: '', index: true },
  monitorId: { type: String, default: '' },
  tokenHash: { type: String, required: true, unique: true, select: false },
  logTokenHash: { type: String, default: '', select: false },
  authVersion: { type: Number, default: 0 },
  intervalSeconds: { type: Number, default: 180, min: 15, max: 300 },
  logMonitoringEnabled: { type: Boolean, default: false },
  lastSeenAt: { type: Date, default: null },
  hostname: { type: String, default: '', maxlength: 253 },
  version: { type: String, default: '', maxlength: 64 },
  isActive: { type: Boolean, default: true },
}, { timestamps: true });

const agentMetricSchema = new mongoose.Schema({
  agentId: { type: String, required: true, index: true },
  sampledAt: { type: Date, required: true, index: true, expires: 2592000 },
  metrics: { type: mongoose.Schema.Types.Mixed, required: true },
});
agentMetricSchema.index({ agentId: 1, sampledAt: -1 });

const logEventSchema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true, maxlength: 128 },
  agentId: { type: String, required: true, index: true, maxlength: 128 },
  targetId: { type: String, default: '', index: true },
  hostname: { type: String, default: '', maxlength: 253 },
  timestamp: { type: Date, required: true },
  receivedAt: { type: Date, required: true, default: Date.now },
  source: { type: String, enum: ['system', 'application'], required: true, index: true },
  level: { type: String, enum: ['DEBUG', 'INFO', 'WARNING', 'ERROR', 'CRITICAL'], required: true, index: true },
  service: { type: String, default: '', maxlength: 128 },
  logSource: { type: String, default: '', maxlength: 256 },
  message: { type: String, required: true, maxlength: 64 * 1024 },
  rawData: { type: mongoose.Schema.Types.Mixed, default: null },
}, { timestamps: true });
logEventSchema.index({ agentId: 1, timestamp: -1 });
logEventSchema.index({ receivedAt: -1 });
logEventSchema.index({ agentId: 1, receivedAt: -1 });
logEventSchema.index({ timestamp: 1 }, { expireAfterSeconds: Number(process.env.LOG_RETENTION_DAYS || 30) * 24 * 60 * 60 });

const analysisServerSchema = new mongoose.Schema({
  serverId: { type: String, required: true, unique: true, index: true, maxlength: 128 },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  ipAddress: { type: String, default: '', maxlength: 128 },
  allowedAgentIds: { type: [String], default: [] },
  tokenHash: { type: String, required: true, select: false },
  authVersion: { type: Number, default: 0 },
  isActive: { type: Boolean, default: true },
  lastHeartbeatAt: { type: Date, default: null },
  lastForwardedAt: { type: Date, default: null },
  pendingQueue: { type: Number, default: null },
  retryQueue: { type: Number, default: null },
  sentMessages: { type: Number, default: null },
  lastError: { type: String, default: '', maxlength: 2048 },
}, { timestamps: true });

const analysisRecordSchema = new mongoose.Schema({
  entityId: { type: String, required: true, unique: true, maxlength: 128 },
  serverId: { type: String, required: true, index: true },
  payloadHash: { type: String, required: true, maxlength: 64 },
  targetId: { type: String, default: '', index: true },
  agentId: { type: String, default: '', index: true },
  hostname: { type: String, default: '', maxlength: 253 },
  service: { type: String, default: '', maxlength: 128 },
  severity: { type: String, default: '', maxlength: 32, index: true },
  occurredAt: { type: Date, default: Date.now, index: true },
  payload: { type: mongoose.Schema.Types.Mixed, required: true },
}, { timestamps: true });
analysisRecordSchema.index({ targetId: 1, occurredAt: -1 });

const systemIncidentSchema = new mongoose.Schema({
  entityId: { type: String, required: true, unique: true, maxlength: 128 },
  serverId: { type: String, required: true, index: true },
  targetId: { type: String, default: '', index: true },
  agentId: { type: String, default: '', index: true },
  hostname: { type: String, default: '', maxlength: 253, index: true },
  service: { type: String, default: '', maxlength: 128, index: true },
  title: { type: String, default: '', maxlength: 256 },
  severity: { type: String, default: 'ERROR', maxlength: 32, index: true },
  rootCause: { type: String, default: '', maxlength: 4096 },
  confidence: { type: Number, default: null, min: 0, max: 1 },
  evidence: { type: [mongoose.Schema.Types.Mixed], default: [] },
  recommendations: { type: [String], default: [] },
  relatedLogs: { type: [String], default: [] },
  status: { type: String, enum: ['OPEN', 'ACKNOWLEDGED', 'INVESTIGATING', 'RESOLVED'], default: 'OPEN', index: true },
  occurrences: { type: Number, default: 1, min: 1 },
  firstSeenAt: { type: Date, default: Date.now, index: true },
  lastSeenAt: { type: Date, default: Date.now, index: true },
  resolvedAt: { type: Date, default: null },
  notificationStatus: { type: String, enum: ['PENDING', 'SENT', 'SKIPPED', 'FAILED'], default: 'PENDING' },
  adminResolvedAt: { type: Date, default: null },
  payload: { type: mongoose.Schema.Types.Mixed, default: null },
}, { timestamps: true });
systemIncidentSchema.index({ hostname: 1, service: 1, status: 1 });

const analysisReceiptSchema = new mongoose.Schema({
  messageId: { type: String, required: true, maxlength: 128 },
  entityId: { type: String, required: true, maxlength: 128 },
  serverId: { type: String, required: true, index: true },
  entityType: { type: String, required: true, maxlength: 32 },
  payloadHash: { type: String, required: true, maxlength: 64 },
  receivedAt: { type: Date, default: Date.now },
});
analysisReceiptSchema.index({ messageId: 1, entityId: 1 }, { unique: true });

const notificationOutboxSchema = new mongoose.Schema({
  dedupeKey: { type: String, required: true, unique: true, maxlength: 256 },
  incidentId: { type: String, required: true, index: true },
  status: { type: String, enum: ['PENDING', 'SENT', 'SKIPPED', 'FAILED'], default: 'PENDING', index: true },
  attempts: { type: Number, default: 0 },
  lastError: { type: String, default: '', maxlength: 1024 },
  sentAt: { type: Date, default: null },
}, { timestamps: true });

export const Monitor = mongoose.model('Monitor', monitorSchema);
export const Check = mongoose.model('Check', checkSchema);
export const Incident = mongoose.model('Incident', incidentSchema);
export const MonitoringAgent = mongoose.model('MonitoringAgent', monitoringAgentSchema);
export const AgentMetric = mongoose.model('AgentMetric', agentMetricSchema);
export const LogEvent = mongoose.model('LogEvent', logEventSchema);
export const AnalysisServer = mongoose.model('AnalysisServer', analysisServerSchema);
export const LogAnalysis = mongoose.model('LogAnalysis', analysisRecordSchema);
export const LogCorrelation = mongoose.model('LogCorrelation', analysisRecordSchema);
export const LogAnomaly = mongoose.model('LogAnomaly', analysisRecordSchema);
export const RootCauseAnalysis = mongoose.model('RootCauseAnalysis', analysisRecordSchema);
export const SystemIncident = mongoose.model('SystemIncident', systemIncidentSchema);
export const AnalysisIngestionReceipt = mongoose.model('AnalysisIngestionReceipt', analysisReceiptSchema);
export const NotificationOutbox = mongoose.model('NotificationOutbox', notificationOutboxSchema);

export const analysisRecordModels = {
  log_analysis: LogAnalysis,
  log_correlation: LogCorrelation,
  log_anomaly: LogAnomaly,
  root_cause: RootCauseAnalysis,
};
