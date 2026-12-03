export type MonitorStatus = 'UP' | 'DOWN' | 'SLOW' | 'UNKNOWN';
export type MonitoringTargetType = 'PUBLIC_WEBSITE' | 'LOCAL_WEBSITE' | 'LOCAL_HOST';
export type HttpCheckMode = 'CENTRAL' | 'AGENT';
export type UserRole = 'admin' | 'user';

export interface Account {
  id: string;
  username: string;
  email: string;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
}

export interface Monitor {
  id: string;
  name: string;
  url: string;
  targetType?: MonitoringTargetType;
  ipAddress?: string;
  hostname?: string;
  operatingSystem?: string;
  checkMode?: HttpCheckMode;
  agentId?: string;
  applicationService?: string;
  logSource?: string;
  httpMonitoringEnabled?: boolean;
  logMonitoringEnabled?: boolean;
  resourceMonitoringEnabled?: boolean;
  emailAlertEnabled?: boolean;
  analysisServerId?: string;
  enabled: boolean;
  intervalSeconds: number;
  slowThresholdMs: number;
  ownerId: string;
  status: MonitorStatus;
  lastCheckedAt: string | null;
  lastResponseTimeMs: number | null;
  lastHttpStatus: number | null;
  lastError: string;
  createdAt: string;
}

export interface HealthCheck {
  id: string;
  monitorId: string;
  status: Exclude<MonitorStatus, 'UNKNOWN'>;
  responseTimeMs: number | null;
  httpStatus: number | null;
  error: string;
  diagnosis?: Diagnosis | null;
  checkedAt: string;
}

export interface Diagnosis {
  signal: Exclude<MonitorStatus, 'UNKNOWN'>;
  evidence: string[];
  possibleCauses: string[];
  recommendedActions: string[];
  confidenceNote: string;
  source?: 'rules';
}

export interface Incident {
  id: string;
  monitorId: string;
  monitorName: string;
  monitorUrl: string;
  startedAt: string;
  resolvedAt: string | null;
  status: 'OPEN' | 'RESOLVED';
  durationMs: number | null;
  diagnosis?: Diagnosis | null;
}

export interface ReportMonitor extends Monitor {
  uptimePercent: number | null;
  averageResponseTimeMs: number | null;
  checks: number;
  incidents: number;
}

export interface Report {
  summary: {
    totalMonitors: number;
    up: number;
    slow: number;
    down: number;
    uptimePercent: number | null;
    averageResponseTimeMs: number | null;
    totalChecks: number;
    incidentCount: number;
    meanRecoveryTimeMs: number | null;
  };
  series: { timestamp: string; averageResponseTimeMs: number | null }[];
  monitors: ReportMonitor[];
}

export interface ApiHealth {
  status: string;
  storage: 'mongodb' | 'memory';
  email: boolean;
}

export type LogLevel = 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL';
export type LogSource = 'system' | 'application';

export interface MonitoringAgentSummary {
  id: string;
  agentId: string;
  name: string;
  ipAddress: string;
  ownerId: string;
  intervalSeconds: number;
  hostname: string;
  lastSeenAt: string | null;
  status: 'ONLINE' | 'OFFLINE';
  logMonitoringEnabled: boolean;
}

export interface UpdateAgentInput {
  name: string;
  agentId: string;
  intervalSeconds: number;
  ipAddress: string;
  ownerId?: string;
}

export interface CreateAgentInput {
  name: string;
  agentId: string;
  intervalSeconds: number;
  ipAddress: string;
}

export interface CreatedMonitoringAgent {
  id: string;
  agentId: string;
  name: string;
  status: 'ONLINE' | 'OFFLINE';
  credentials: {
    monitoring_token: string;
    log_token: string;
  };
}

export interface AgentMetrics {
  sampledAt: string;
  memory: { usedBytes: number; totalBytes: number; usagePercent: number };
  cpu: { usagePercent: number };
  disks: { mount: string; usedBytes: number; totalBytes: number; usagePercent: number }[];
}

export interface AgentMetricsSample {
  sampledAt: string;
  metrics: AgentMetrics;
}

export interface AgentMetricsResponse {
  agent: MonitoringAgentSummary;
  samples: AgentMetricsSample[];
}

export interface LogEvent {
  id: string;
  eventId: string;
  agentId: string;
  hostname: string;
  timestamp: string;
  receivedAt: string;
  source: LogSource;
  level: LogLevel;
  service: string;
  message: string;
}

export interface LogPage {
  page: number;
  limit: number;
  total: number;
  items: LogEvent[];
}

export type LogAccessTarget =
  | {
    kind: 'agent';
    id: string;
    agentId: string;
    name: string;
    ipAddress: string;
    hostname: string;
    ownerId: string;
    allowed: boolean;
  }
  | {
    kind: 'monitor';
    id: string;
    name: string;
    ipAddress: string;
    hostname: string;
    targetType: MonitoringTargetType;
    agentId: string;
    ownerId: string;
    allowed: boolean;
  };

export type MonitorInput = Pick<
  Monitor,
  'name' | 'enabled' | 'intervalSeconds' | 'slowThresholdMs' | 'ownerId'
> & Partial<Pick<
  Monitor,
  | 'url'
  | 'targetType'
  | 'ipAddress'
  | 'hostname'
  | 'operatingSystem'
  | 'checkMode'
  | 'agentId'
  | 'applicationService'
  | 'logSource'
  | 'httpMonitoringEnabled'
  | 'logMonitoringEnabled'
  | 'resourceMonitoringEnabled'
  | 'emailAlertEnabled'
  | 'analysisServerId'
>>;

export interface AnalysisServerSummary {
  id: string;
  serverId: string;
  name: string;
  ipAddress: string;
  allowedAgentIds: string[];
  isActive: boolean;
  status: 'ONLINE' | 'OFFLINE' | 'UNKNOWN';
  lastHeartbeatAt: string | null;
  lastForwardedAt: string | null;
  pendingQueue: number | null;
  retryQueue: number | null;
  sentMessages: number | null;
  lastError: string;
}

export interface CreatedAnalysisServer extends AnalysisServerSummary {
  credentials: { analysis_server_token: string };
}

export type SystemIncidentStatus = 'OPEN' | 'ACKNOWLEDGED' | 'INVESTIGATING' | 'RESOLVED';

export interface SystemIncident {
  id: string;
  entityId: string;
  targetId: string;
  agentId: string;
  hostname: string;
  service: string;
  title?: string;
  severity: string;
  rootCause: string;
  confidence: number | null;
  evidence: unknown[];
  recommendations: string[];
  relatedLogs: string[];
  status: SystemIncidentStatus;
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  adminResolvedAt: string | null;
  notificationStatus: 'PENDING' | 'SENT' | 'SKIPPED' | 'FAILED';
}

export interface SystemMonitoringSummary {
  targets: { total: number; publicWebsites: number; localWebsites: number; localHosts: number };
  agents: { online: number; offline: number };
  analysisServers: { online: number; offline: number; unknown: number };
  logs: { total: number; errors: number; byLevel: Record<string, number> };
  activeSystemIncidents: number;
  resources: {
    targetId: string;
    name: string;
    agentId: string;
    agentStatus: 'ONLINE' | 'OFFLINE';
    sampledAt: string | null;
    metrics: AgentMetrics | null;
  }[];
  thresholds: { cpu: number; memory: number; disk: number };
}

export interface AnalysisRecord {
  id: string;
  entityId: string;
  targetId: string;
  agentId: string;
  hostname: string;
  service: string;
  severity: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}
