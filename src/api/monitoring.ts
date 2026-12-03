import type {
  AnalysisServerSummary,
  AnalysisRecord,
  CreatedAnalysisServer,
  Monitor,
  MonitorInput,
  SystemIncident,
  SystemIncidentStatus,
  SystemMonitoringSummary,
} from '../types/monitor';
import { request } from './client';

export interface CreateAnalysisServerInput {
  serverId: string;
  name: string;
  ipAddress: string;
  allowedAgentIds: string[];
}

export const monitoringApi = {
  monitoringTargets: () => request<Monitor[]>('/api/monitoring-targets'),
  createMonitoringTarget: (data: MonitorInput) =>
    request<Monitor>('/api/monitoring-targets', { method: 'POST', body: JSON.stringify(data) }),
  updateMonitoringTarget: (id: string, data: MonitorInput) =>
    request<Monitor>(`/api/monitoring-targets/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  systemSummary: () => request<SystemMonitoringSummary>('/api/dashboard/system-summary'),
  analysisServers: () => request<AnalysisServerSummary[]>('/api/analysis-servers'),
  createAnalysisServer: (data: CreateAnalysisServerInput) =>
    request<CreatedAnalysisServer>('/api/analysis-servers', { method: 'POST', body: JSON.stringify(data) }),
  updateAnalysisServer: (id: string, data: CreateAnalysisServerInput) =>
    request<AnalysisServerSummary>(`/api/analysis-servers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  rotateAnalysisServerCredential: (id: string) =>
    request<{ serverId: string; credentials: { analysis_server_token: string } }>(
      `/api/analysis-servers/${encodeURIComponent(id)}/credentials/rotate`,
      { method: 'POST' },
    ),
  deleteAnalysisServer: (id: string) =>
    request<void>(`/api/analysis-servers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  systemIncidents: (filters: {
    status?: SystemIncidentStatus;
    targetId?: string;
    agentId?: string;
    severity?: string;
    from?: string;
    to?: string;
  } = {}) => {
    const query = new URLSearchParams();
    if (filters.status) query.set('status', filters.status);
    if (filters.targetId) query.set('targetId', filters.targetId);
    if (filters.agentId) query.set('agentId', filters.agentId);
    if (filters.severity) query.set('severity', filters.severity);
    if (filters.from) query.set('from', filters.from);
    if (filters.to) query.set('to', filters.to);
    return request<SystemIncident[]>(`/api/system-incidents${query.size ? `?${query}` : ''}`);
  },
  analysisRecords: (type: 'log-analysis' | 'log-correlations' | 'log-anomalies' | 'root-causes') =>
    request<AnalysisRecord[]>(`/api/${type}`),
  updateSystemIncident: (id: string, status: SystemIncidentStatus) =>
    request<SystemIncident>(`/api/system-incidents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
};
