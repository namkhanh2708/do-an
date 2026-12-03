import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, Cpu, Filter, HardDrive, MemoryStick, Pencil, RotateCcw, Server, X } from 'lucide-react';
import { api } from '../api';
import { LoadingRow, PanelHeading } from '../components/dashboard-widgets';
import type {
  AgentMetricsResponse,
  LogAccessTarget,
  LogPage,
  MonitoringAgentSummary,
  SystemIncident,
  UpdateAgentInput,
} from '../types/monitor';
import { formatDate } from '../utils/format';
import { useLanguage } from '../i18n';
import { tw } from './tailwind';

const incidentSeverities = ['CRITICAL', 'ERROR', 'WARNING'];
const incidentPageSize = 20;

interface FilterDraft {
  agentId: string;
  severity: string;
  from: string;
  to: string;
}

interface AgentEditDraft {
  name: string;
  agentId: string;
  ipAddress: string;
  intervalSeconds: string;
}

const emptyFilters: FilterDraft = {
  agentId: '',
  severity: '',
  from: '',
  to: '',
};

export default function LogsPage({ isAdmin }: { isAdmin: boolean }) {
  const { t, language } = useLanguage();
  const [agents, setAgents] = useState<MonitoringAgentSummary[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [agentSelectionOpen, setAgentSelectionOpen] = useState(false);
  const [agentMetrics, setAgentMetrics] = useState<AgentMetricsResponse | null>(null);
  const [agentMetricsLoading, setAgentMetricsLoading] = useState(false);
  const [agentMetricsError, setAgentMetricsError] = useState('');
  const [agentLogMonitoringError, setAgentLogMonitoringError] = useState('');
  const [updatingAgentLogMonitoring, setUpdatingAgentLogMonitoring] = useState(false);
  const [editingAgent, setEditingAgent] = useState<MonitoringAgentSummary | null>(null);
  const [agentEditDraft, setAgentEditDraft] = useState<AgentEditDraft>({
    name: '',
    agentId: '',
    ipAddress: '',
    intervalSeconds: '30',
  });
  const [agentEditError, setAgentEditError] = useState('');
  const [savingAgentEdit, setSavingAgentEdit] = useState(false);
  const [draft, setDraft] = useState<FilterDraft>(emptyFilters);
  const [filters, setFilters] = useState<FilterDraft>(emptyFilters);
  const [incidents, setIncidents] = useState<SystemIncident[]>([]);
  const [logTargets, setLogTargets] = useState<LogAccessTarget[]>([]);
  const [selectedLogTargetId, setSelectedLogTargetId] = useState('');
  const [logTargetsError, setLogTargetsError] = useState('');
  const [logPage, setLogPage] = useState<LogPage | null>(null);
  const [logPageNumber, setLogPageNumber] = useState(1);
  const [logPageLoading, setLogPageLoading] = useState(false);
  const [logPageError, setLogPageError] = useState('');
  const [incidentPage, setIncidentPage] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);
  const [incidentPollKey, setIncidentPollKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [logsError, setLogsError] = useState('');
  const [agentsError, setAgentsError] = useState('');
  const [filterError, setFilterError] = useState('');
  const visibleSeverities = isAdmin ? incidentSeverities : incidentSeverities.filter((severity) => severity !== 'WARNING');

  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    api.agents()
      .then((result) => {
        if (!active) return;
        setAgents(result);
        setAgentsError('');
        setSelectedAgentId((current) => (
          result.find((agent) => agent.id === current && agent.logMonitoringEnabled)?.id
          ?? result.find((agent) => agent.logMonitoringEnabled)?.id
          ?? ''
        ));
      })
      .catch(() => { if (active) setAgentsError(t('Không thể tải danh sách Agent.')); });
    return () => { active = false; };
  }, [isAdmin, reloadKey, t]);

  useEffect(() => {
    if (isAdmin) return;
    let active = true;
    api.logTargets()
      .then((targets) => {
        if (!active) return;
        setLogTargets(targets);
        setSelectedLogTargetId((current) => (
          targets.some((target) => target.id === current) ? current : targets[0]?.id ?? ''
        ));
        setLogTargetsError('');
      })
      .catch((error: unknown) => {
        if (active) setLogTargetsError(error instanceof Error ? error.message : t('Không thể tải máy local được gán.'));
      });
    return () => { active = false; };
  }, [isAdmin, reloadKey, t]);

  useEffect(() => {
    if (!isAdmin || !selectedAgentId) {
      setAgentMetrics(null);
      setAgentMetricsError('');
      return;
    }
    let active = true;
    setAgentMetricsLoading(true);
    setAgentMetricsError('');
    api.agentMetrics(selectedAgentId)
      .then((result) => { if (active) setAgentMetrics(result); })
      .catch((error: unknown) => {
        if (active) setAgentMetricsError(error instanceof Error ? error.message : t('Không thể tải chỉ số Agent.'));
      })
      .finally(() => { if (active) setAgentMetricsLoading(false); });
    return () => { active = false; };
  }, [isAdmin, selectedAgentId, reloadKey, t]);

  useEffect(() => {
    if (isAdmin || !selectedLogTargetId) {
      setLogPage(null);
      setLogPageLoading(false);
      return;
    }
    let active = true;
    setLogPageLoading(true);
    setLogPageError('');
    const selectedTarget = logTargets.find((target) => target.id === selectedLogTargetId);
    if (!selectedTarget) {
      setLogPage(null);
      setLogPageLoading(false);
      return;
    }
    const targetFilter = selectedTarget.kind === 'agent'
      ? { agentId: selectedTarget.agentId }
      : { targetId: selectedTarget.id };
    api.logs({ page: logPageNumber, limit: 50, ...targetFilter })
      .then((result) => { if (active) setLogPage(result); })
      .catch((error: unknown) => {
        if (active) setLogPageError(error instanceof Error ? error.message : t('Không thể tải Log.'));
      })
      .finally(() => { if (active) setLogPageLoading(false); });
    return () => { active = false; };
  }, [isAdmin, logPageNumber, logTargets, reloadKey, selectedLogTargetId, t]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        setIncidentPollKey((value) => value + 1);
      }
    }, 5_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setReloadKey((value) => value + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    setLogsError('');
    api.systemIncidents({
      agentId: filters.agentId || undefined,
      severity: filters.severity || undefined,
      from: filters.from || undefined,
      to: filters.to || undefined,
    })
      .then((result) => {
        if (!active) return;
        setIncidents(result);
      })
      .catch((error: unknown) => {
        if (active) setLogsError(error instanceof Error ? error.message : t('Không thể tải sự cố hệ thống.'));
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [filters, incidentPollKey, reloadKey, t]);

  const agentNames = new Map(agents.map((agent) => [agent.agentId, agent.name]));
  const criticalCount = incidents.filter((incident) => incident.severity.toUpperCase() === 'CRITICAL').length;
  const errorCount = incidents.filter((incident) => incident.severity.toUpperCase() === 'ERROR').length;
  const totalIncidentPages = Math.max(1, Math.ceil(incidents.length / incidentPageSize));
  const visibleIncidents = incidents.slice(
    (incidentPage - 1) * incidentPageSize,
    incidentPage * incidentPageSize,
  );
  const monitoredAgents = agents.filter((agent) => agent.logMonitoringEnabled);
  const selectedAgent = monitoredAgents.find((agent) => agent.id === selectedAgentId);
  const latestMetrics = agentMetrics?.samples[0]?.metrics;

  async function toggleAgentLogMonitoring(agent: MonitoringAgentSummary, enabled: boolean) {
    setUpdatingAgentLogMonitoring(true);
    setAgentLogMonitoringError('');
    try {
      const updatedAgent = await api.setAgentLogMonitoring(agent.id, enabled);
      setAgents((current) => current.map((item) => item.id === updatedAgent.id ? updatedAgent : item));
      if (enabled && !selectedAgentId) setSelectedAgentId(agent.id);
      if (!enabled && selectedAgentId === agent.id) {
        setSelectedAgentId(agents.find((item) => item.id !== agent.id && item.logMonitoringEnabled)?.id ?? '');
      }
      if (!enabled && filters.agentId === agent.agentId) {
        setDraft((current) => ({ ...current, agentId: '' }));
        setFilters((current) => ({ ...current, agentId: '' }));
      }
      setReloadKey((value) => value + 1);
    } catch (error) {
      setAgentLogMonitoringError(error instanceof Error ? error.message : t('Không thể cập nhật chọn máy giám sát Log.'));
    } finally {
      setUpdatingAgentLogMonitoring(false);
    }
  }

  function openAgentEditor(agent: MonitoringAgentSummary) {
    setAgentEditDraft({
      name: agent.name,
      agentId: agent.agentId,
      ipAddress: agent.ipAddress || '',
      intervalSeconds: String(agent.intervalSeconds),
    });
    setAgentEditError('');
    setAgentSelectionOpen(false);
    setEditingAgent(agent);
  }

  async function saveAgentEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingAgent) return;
    setSavingAgentEdit(true);
    setAgentEditError('');
    const changes: UpdateAgentInput = {
      name: agentEditDraft.name.trim(),
      agentId: agentEditDraft.agentId.trim(),
      ipAddress: agentEditDraft.ipAddress.trim(),
      intervalSeconds: Number(agentEditDraft.intervalSeconds),
    };
    try {
      const updatedAgent = await api.updateAgent(editingAgent.id, changes);
      setAgents((current) => current.map((item) => item.id === updatedAgent.id ? updatedAgent : item));
      if (editingAgent.agentId !== updatedAgent.agentId) {
        setDraft((current) => current.agentId === editingAgent.agentId
          ? { ...current, agentId: updatedAgent.agentId }
          : current);
        setFilters((current) => current.agentId === editingAgent.agentId
          ? { ...current, agentId: updatedAgent.agentId }
          : current);
      }
      setEditingAgent(null);
      setReloadKey((value) => value + 1);
    } catch (error) {
      setAgentEditError(error instanceof Error ? t(error.message) : t('Không thể cập nhật máy LAN.'));
    } finally {
      setSavingAgentEdit(false);
    }
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilterError('');
    const from = draft.from ? new Date(draft.from) : null;
    const to = draft.to ? new Date(draft.to) : null;
    if (from && !Number.isFinite(from.getTime())) {
      setFilterError(t('Ngày bắt đầu không hợp lệ.'));
      return;
    }
    if (to && !Number.isFinite(to.getTime())) {
      setFilterError(t('Ngày kết thúc không hợp lệ.'));
      return;
    }
    if (from && to && from > to) {
      setFilterError(t('Thời điểm bắt đầu phải trước thời điểm kết thúc.'));
      return;
    }

    setFilters({
      ...draft,
      from: from?.toISOString() ?? '',
      to: to?.toISOString() ?? '',
    });
    setIncidentPage(1);
    setLoading(true);
    setReloadKey((value) => value + 1);
  }

  function clearFilters() {
    setDraft(emptyFilters);
    setFilters(emptyFilters);
    setFilterError('');
    setIncidentPage(1);
    setLoading(true);
    setReloadKey((value) => value + 1);
  }

  return (
    <>
      {isAdmin && (
        <>
      <section className={tw('panel table-panel')}>
        <PanelHeading
          title={t('Máy chủ đã thêm')}
          subtitle={t('Chỉ số mới nhất từ máy đã thêm')}
          action={(
            <button
              className={tw('button button-secondary agent-selection-trigger')}
              type="button"
              disabled={agents.length === 0 || updatingAgentLogMonitoring}
              onClick={() => setAgentSelectionOpen(true)}
            >
              <Server size={14} /> {t('Chọn máy giám sát Log')} <span>{monitoredAgents.length}</span>
            </button>
          )}
        />
        {agentsError ? (
          <div className={tw('inline-error')} role="alert">{agentsError}</div>
        ) : agents.length === 0 ? (
          <p className={tw('agent-empty')}>{t('Chưa có máy Agent. Thêm máy bằng nút Thêm website → Máy LAN.')}</p>
        ) : (
          <div className={tw('agent-metrics-content')}>
            <div className={tw('agent-monitored-list')}>
              <div className={tw('agent-monitored-heading')}>
                <strong>{t('Máy đang giám sát')}</strong>
                <small>{monitoredAgents.length}</small>
              </div>
              {monitoredAgents.map((agent) => (
                <div key={agent.id} className={tw('agent-monitored-row')}>
                  <button
                    type="button"
                    className={tw(`agent-monitored-option${agent.id === selectedAgentId ? ' agent-monitored-option-active' : ''}`)}
                    aria-pressed={agent.id === selectedAgentId}
                    onClick={() => setSelectedAgentId(agent.id)}
                  >
                    <span>
                      <strong>{agent.name}</strong>
                      <small>{agent.hostname || agent.agentId} · {agent.agentId}</small>
                    </span>
                    <small>{t('Lần gửi cuối')}: {formatDate(agent.lastSeenAt, language)}</small>
                  </button>
                  <button
                    type="button"
                    className={tw('button button-secondary agent-edit-button')}
                    aria-label={`${t('Chỉnh sửa')} ${agent.name}`}
                    disabled={updatingAgentLogMonitoring}
                    onClick={() => openAgentEditor(agent)}
                  >
                    <Pencil size={14} />
                  </button>
                </div>
              ))}
              {monitoredAgents.length === 0 && (
                <p className={tw('agent-monitored-empty')}>{t('Chưa chọn máy nào giám sát Log.')}</p>
              )}
            </div>
            {selectedAgent && <strong className={tw('agent-metrics-title')}>{t('Chỉ số máy')}: {selectedAgent.name}</strong>}
            {agentMetricsError && <p role="alert" className={tw('filter-error')}>{agentMetricsError}</p>}
            {agentMetricsLoading ? <LoadingRow /> : latestMetrics ? (
              <>
                <small className={tw('agent-sampled-at')}>{t('Mẫu lúc')} {formatDate(latestMetrics.sampledAt, language)}</small>
                <div className={tw('agent-resource-grid')}>
                  <div><Cpu size={15} /><span>CPU</span><strong>{latestMetrics.cpu.usagePercent.toFixed(1)}%</strong></div>
                  <div><MemoryStick size={15} /><span>{t('RAM')}</span><strong>{latestMetrics.memory.usagePercent.toFixed(1)}%</strong></div>
                  <div className={tw('agent-disk-metrics')}><HardDrive size={15} /><span>{t('Disk')}</span>
                    {latestMetrics.disks.length
                      ? latestMetrics.disks.map((disk) => <strong key={disk.mount}>{disk.mount}: {disk.usagePercent.toFixed(1)}%</strong>)
                      : <strong>—</strong>}
                  </div>
                </div>
              </>
            ) : !agentMetricsError ? (
              selectedAgent
                ? <p className={tw('agent-empty')}><Server size={15} /> {t('Chưa nhận dữ liệu. Cài và chạy Agent trên máy đã đăng ký.')}</p>
                : null
            ) : null}
          </div>
        )}
      </section>
      {agentSelectionOpen && (
        <div
          className={tw('assignment-backdrop')}
          onMouseDown={(event) => event.target === event.currentTarget && !updatingAgentLogMonitoring && setAgentSelectionOpen(false)}
        >
          <section className={tw('assignment-dialog')} role="dialog" aria-modal="true" aria-labelledby="agent-selection-title">
            <div className={tw('assignment-heading')}>
              <div>
                <h2 id="agent-selection-title">{t('Chọn máy giám sát Log')}</h2>
                <p>{t('Chỉ máy được tích mới gửi Log lên server. Máy bỏ tích giữ Log cục bộ và gửi bù khi được bật lại; Log đã lưu trên server vẫn được giữ.')}</p>
              </div>
              <button
                type="button"
                className={tw('assignment-close')}
                aria-label={t('Đóng')}
                disabled={updatingAgentLogMonitoring}
                onClick={() => setAgentSelectionOpen(false)}
              >
                <X size={18} />
              </button>
            </div>
            <div className={tw('assignment-list')}>
              {agents.map((agent) => (
                <div key={agent.id} className={tw('agent-selection-row')}>
                  <label className={tw('assignment-option agent-selection-option')}>
                    <input
                      type="checkbox"
                      checked={agent.logMonitoringEnabled}
                      disabled={updatingAgentLogMonitoring}
                      onChange={(event) => void toggleAgentLogMonitoring(agent, event.target.checked)}
                    />
                    <span>
                      <strong>{agent.name}</strong>
                      <small>{agent.hostname || agent.agentId} · {agent.agentId}</small>
                    </span>
                  </label>
                  <button
                    type="button"
                    className={tw('button button-secondary agent-edit-button')}
                    aria-label={`${t('Chỉnh sửa')} ${agent.name}`}
                    disabled={updatingAgentLogMonitoring}
                    onClick={() => openAgentEditor(agent)}
                  >
                    <Pencil size={14} />
                  </button>
                </div>
              ))}
              {agentLogMonitoringError && <p role="alert" className={tw('filter-error')}>{agentLogMonitoringError}</p>}
            </div>
            <div className={tw('assignment-actions')}>
              <button
                type="button"
                className={tw('button button-secondary')}
                disabled={updatingAgentLogMonitoring}
                onClick={() => setAgentSelectionOpen(false)}
              >
                {t('Đóng')}
              </button>
            </div>
          </section>
        </div>
      )}
      {editingAgent && (
        <div
          className={tw('assignment-backdrop')}
          onMouseDown={(event) => event.target === event.currentTarget && !savingAgentEdit && setEditingAgent(null)}
        >
          <section className={tw('assignment-dialog')} role="dialog" aria-modal="true" aria-labelledby="agent-edit-title">
            <div className={tw('assignment-heading')}>
              <div>
                <h2 id="agent-edit-title">{t('Chỉnh sửa máy LAN')}</h2>
                <p>{t('Cập nhật thông tin máy đã đăng ký.')}</p>
              </div>
              <button
                type="button"
                className={tw('assignment-close')}
                aria-label={t('Đóng')}
                disabled={savingAgentEdit}
                onClick={() => setEditingAgent(null)}
              >
                <X size={18} />
              </button>
            </div>
            <form className={tw('monitor-form agent-edit-form')} onSubmit={(event) => void saveAgentEdit(event)}>
              <label>
                {t('Tên máy')}
                <input
                  autoFocus
                  required
                  maxLength={80}
                  value={agentEditDraft.name}
                  onChange={(event) => setAgentEditDraft((current) => ({ ...current, name: event.target.value }))}
                />
              </label>
              <label>
                {t('IPv4 hoặc mã Agent')}
                <input
                  required
                  maxLength={128}
                  pattern="[a-zA-Z0-9._-]+"
                  value={agentEditDraft.agentId}
                  onChange={(event) => setAgentEditDraft((current) => ({ ...current, agentId: event.target.value }))}
                />
                <small>{t('Nếu đổi Agent ID, hãy cập nhật agent_id trong cấu hình trên VM rồi khởi động lại Agent.')}</small>
              </label>
              <label>
                {t('Địa chỉ IPv4 LAN')}
                <input
                  required
                  type="text"
                  inputMode="decimal"
                  maxLength={15}
                  pattern="[0-9]{1,3}(\.[0-9]{1,3}){3}"
                  value={agentEditDraft.ipAddress}
                  onChange={(event) => setAgentEditDraft((current) => ({ ...current, ipAddress: event.target.value }))}
                />
                <small>{t('Chỉ Agent có IP nằm trong MONITOR_LOCAL_IP_ALLOWLIST mới được cấp quyền xem Log.')}</small>
              </label>
              <label>
                {t('Tần suất gửi chỉ số')}
                <select
                  value={agentEditDraft.intervalSeconds}
                  onChange={(event) => setAgentEditDraft((current) => ({ ...current, intervalSeconds: event.target.value }))}
                >
                  <option value="15">{t('Mỗi 15 giây')}</option>
                  <option value="30">{t('Mỗi 30 giây')}</option>
                  <option value="60">{t('Mỗi 1 phút')}</option>
                  <option value="180">{t('Mỗi 3 phút')}</option>
                  <option value="300">{t('Mỗi 5 phút')}</option>
                </select>
                <small>{t('Đổi chu kỳ cần cập nhật MONITORING_INTERVAL_SECONDS trên VM và khởi động lại Agent.')}</small>
              </label>
              {agentEditError && <p role="alert" className={tw('filter-error')}>{agentEditError}</p>}
              <div className={tw('assignment-actions')}>
                <button
                  type="button"
                  className={tw('button button-secondary')}
                  disabled={savingAgentEdit}
                  onClick={() => setEditingAgent(null)}
                >
                  {t('Hủy')}
                </button>
                <button type="submit" className={tw('button button-primary')} disabled={savingAgentEdit}>
                  <Pencil size={14} /> {t(savingAgentEdit ? 'Đang lưu…' : 'Lưu thay đổi')}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
        </>
      )}
      <section className={tw('panel table-panel')}>
        <form className={tw('log-filter-row')} onSubmit={applyFilters}>
          {isAdmin && <label className={tw('log-filter')}>
            {t('Từ Agent')}
            <select
              value={draft.agentId}
              onChange={(event) => setDraft({ ...draft, agentId: event.target.value })}
            >
              <option value="">{t('Mọi Agent')}</option>
              {agents.filter((agent) => agent.logMonitoringEnabled).map((agent) => (
                <option key={agent.agentId} value={agent.agentId}>
                  {agent.name} ({agent.agentId})
                </option>
              ))}
            </select>
          </label>}
          <label className={tw('log-filter')}>
            {t('Mức độ')}
            <select
              value={draft.severity}
              onChange={(event) => setDraft({ ...draft, severity: event.target.value })}
            >
              <option value="">{t(isAdmin ? 'Mọi mức độ' : 'ERROR / CRITICAL')}</option>
              {visibleSeverities.map((severity) => <option key={severity} value={severity}>{severity}</option>)}
            </select>
          </label>
          <label className={tw('log-filter')}>
            {t('Từ thời điểm')}
            <input
              type="datetime-local"
              value={draft.from}
              onChange={(event) => setDraft({ ...draft, from: event.target.value })}
            />
          </label>
          <label className={tw('log-filter')}>
            {t('Đến thời điểm')}
            <input
              type="datetime-local"
              value={draft.to}
              onChange={(event) => setDraft({ ...draft, to: event.target.value })}
            />
          </label>
          <div className={tw('log-filter-actions')}>
            <button className={tw('button button-primary')} type="submit">
              <Filter size={14} /> {t('Áp dụng bộ lọc')}
            </button>
            <button className={tw('button button-secondary')} type="button" onClick={clearFilters}>
              <RotateCcw size={14} /> {t('Xóa bộ lọc')}
            </button>
          </div>
        </form>
        {(filterError || agentsError) && (
          <div className={tw('log-filter-messages')}>
            {filterError && <p role="alert" className={tw('filter-error')}>{filterError}</p>}
            {agentsError && <p role="alert" className={tw('filter-error')}>{agentsError}</p>}
          </div>
        )}
      </section>

      {!isAdmin && (
        <section className={tw('panel table-panel')}>
          <PanelHeading
            title={t('Nhật ký Log local')}
            subtitle={t('Chỉ hiển thị Log ERROR/CRITICAL của máy local được Admin gán trong dải mạng được cho phép.')}
            action={logTargets.length > 0 && (
              <label className={tw('log-filter')}>
                {t('Máy local')}
                <select
                  value={selectedLogTargetId}
                  onChange={(event) => {
                    setSelectedLogTargetId(event.target.value);
                    setLogPageNumber(1);
                  }}
                >
                  {logTargets.map((target) => (
                    <option key={target.id} value={target.id}>
                      {target.name} ({target.ipAddress || target.hostname || target.agentId || target.id})
                    </option>
                  ))}
                </select>
              </label>
            )}
          />
          {logTargetsError ? (
            <div className={tw('inline-error')} role="alert">{logTargetsError}</div>
          ) : logTargets.length === 0 ? (
            <p className={tw('agent-empty')}>{t('Không có máy local trong dải mạng được phép đã được Admin gán cho bạn.')}</p>
          ) : logPageError ? (
            <div className={tw('inline-error')} role="alert">{logPageError}</div>
          ) : logPageLoading ? (
            <LoadingRow />
          ) : !logPage?.items.length ? (
            <p className={tw('agent-empty')}>{t('Chưa có Log ERROR/CRITICAL cho máy được chọn.')}</p>
          ) : (
            <>
              <div className={tw('table-scroll')}>
                <table>
                  <thead>
                    <tr>
                      <th>{t('THỜI ĐIỂM NHẬN')}</th>
                      <th>{t('MÁY CHỦ')}</th>
                      <th>{t('DỊCH VỤ')}</th>
                      <th>{t('MỨC ĐỘ')}</th>
                      <th>{t('NỘI DUNG')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logPage.items.map((log) => (
                      <tr key={log.id}>
                        <td>{formatDate(log.receivedAt, language)}</td>
                        <td>{log.hostname || '—'}</td>
                        <td>{log.service || '—'}</td>
                        <td>{log.level}</td>
                        <td>{log.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {logPage.total > logPage.limit && (
                <div className={tw('log-pagination')}>
                  <span>{t('Trang')} {logPageNumber} {t('trên')} {Math.ceil(logPage.total / logPage.limit)}</span>
                  <div className={tw('log-filter-actions')}>
                    <button
                      className={tw('button button-secondary')}
                      type="button"
                      disabled={logPageNumber <= 1}
                      onClick={() => setLogPageNumber((value) => Math.max(1, value - 1))}
                    >
                      <ChevronLeft size={14} /> {t('Trang trước')}
                    </button>
                    <button
                      className={tw('button button-secondary')}
                      type="button"
                      disabled={logPageNumber >= Math.ceil(logPage.total / logPage.limit)}
                      onClick={() => setLogPageNumber((value) => Math.min(
                        Math.ceil(logPage.total / logPage.limit),
                        value + 1,
                      ))}
                    >
                      {t('Trang sau')} <ChevronRight size={14} />
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}

      <section className={tw('panel table-panel')}>
        <PanelHeading
          title={t('Thông báo sự cố')}
          subtitle={t(isAdmin
            ? 'Tóm tắt nguyên nhân, dấu hiệu và hướng xử lý từ dữ liệu phân tích Log. Tự cập nhật mỗi 5 giây.'
            : 'Chỉ hiển thị sự cố ERROR/CRITICAL từ website được Admin gán cho bạn. Tự cập nhật mỗi 5 giây.')}
        />
        {logsError ? (
          <div className={tw('inline-error')} role="alert">{logsError}</div>
        ) : loading ? (
          <LoadingRow />
        ) : (
          <div className={tw('system-incident-content')}>
            <div className={tw('incident-summary-grid')}>
              <IncidentCountCard label={t('Tổng sự cố')} value={incidents.length} variant="total" />
              <IncidentCountCard label="Critical" value={criticalCount} variant="critical" />
              <IncidentCountCard label="Error" value={errorCount} variant="error" />
            </div>
            {incidents.length === 0 ? (
              <div className={tw('empty-state table-empty')}>
                <h3>{t('Không có sự cố từ Log')}</h3>
                <p>{t('Chưa có sự cố phù hợp với bộ lọc. Khi Analysis Server phát hiện sự cố, nguyên nhân và hướng xử lý sẽ hiển thị tại đây.')}</p>
              </div>
            ) : (
              <div className={tw('system-incident-list')} key={incidentPage}>
                {visibleIncidents.map((incident) => (
                  <SystemIncidentCard key={incident.id} incident={incident} agentName={agentNames.get(incident.agentId)} />
                ))}
              </div>
            )}
            {incidents.length > incidentPageSize && (
              <div className={tw('log-pagination')}>
                <span>
                  {t('Trang')} {incidentPage} {t('trên')} {totalIncidentPages} · {incidents.length.toLocaleString(language === 'vi' ? 'vi-VN' : 'en-US')} {t('bản ghi')}
                </span>
                <div className={tw('log-filter-actions')}>
                  <button
                    className={tw('button button-secondary')}
                    type="button"
                    aria-label={t('Trang trước')}
                    disabled={incidentPage <= 1}
                    onClick={() => setIncidentPage((value) => Math.max(1, value - 1))}
                  >
                    <ChevronLeft size={14} /> {t('Trang trước')}
                  </button>
                  <button
                    className={tw('button button-secondary')}
                    type="button"
                    aria-label={t('Trang sau')}
                    disabled={incidentPage >= totalIncidentPages}
                    onClick={() => setIncidentPage((value) => Math.min(totalIncidentPages, value + 1))}
                  >
                    {t('Trang sau')} <ChevronRight size={14} />
                  </button>
                </div>
              </div>
            )}
            <p className={tw('incident-disclaimer')}>{t('Nguyên nhân và hướng xử lý phụ thuộc vào dữ liệu do Analysis Server gửi.')}</p>
          </div>
        )}
      </section>
    </>
  );
}

function IncidentCountCard({
  label,
  value,
  variant,
}: {
  label: string;
  value: number;
  variant: 'total' | 'critical' | 'error';
}) {
  return (
    <div className={tw(`incident-summary-card incident-summary-${variant}`)}>
      <span>{label}</span>
      <strong>{value.toLocaleString()}</strong>
    </div>
  );
}

function SystemIncidentCard({ incident, agentName }: { incident: SystemIncident; agentName?: string }) {
  const { t, language } = useLanguage();
  const severity = incident.severity.toUpperCase();
  const evidence = incident.evidence.map((item) => formatEvidence(item, language)).filter((item): item is string => Boolean(item));
  const title = incident.title || incident.service || t('Sự cố Log');

  return (
    <article className={tw(`system-incident-card system-incident-${severity === 'CRITICAL' ? 'critical' : 'error'}`)}>
      <div className={tw('system-incident-heading')}>
        <div className={tw('system-incident-title')}>
          <AlertTriangle size={15} aria-hidden="true" />
          <h3>{title}</h3>
        </div>
        <span className={tw(`system-incident-severity system-incident-severity-${severity === 'CRITICAL' ? 'critical' : 'error'}`)}>
          {severity}
        </span>
      </div>
      <p className={tw('system-incident-meta')}>
        {agentName || incident.hostname || incident.agentId}
        {incident.service && ` · ${incident.service}`}
        {` · ${incident.occurrences} ${t('lần xuất hiện')}`}
      </p>
      <div className={tw('system-incident-details')}>
        <p><strong>{t('Nguyên nhân')}:</strong> {incident.rootCause || t('Chưa có thông tin nguyên nhân.')}</p>
        <p><strong>{t('Dấu hiệu')}:</strong></p>
        {evidence.length > 0 ? (
          <ul>{evidence.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
        ) : (
          <p>{t('Chưa có dấu hiệu chi tiết.')}</p>
        )}
        <p><strong>{t('Đề xuất xử lý')}:</strong></p>
        {incident.recommendations.length > 0 ? (
          <ul>{incident.recommendations.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
        ) : (
          <p>{t('Chưa có hướng xử lý được Analysis Server cung cấp.')}</p>
        )}
      </div>
      <div className={tw('system-incident-footer')}>
        <span>{t(incident.status)} · {formatDate(incident.lastSeenAt, language)}</span>
      </div>
    </article>
  );
}

function formatEvidence(value: unknown, language: 'vi' | 'en' = 'vi'): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const evidence = value as Record<string, unknown>;
  if (typeof evidence.message === 'string' && evidence.message.trim()) return evidence.message.trim();
  if (typeof evidence.description === 'string' && evidence.description.trim()) return evidence.description.trim();
  if (typeof evidence.signal === 'string' && evidence.signal.trim()) return evidence.signal.trim();
  if (typeof evidence.detail === 'string' && evidence.detail.trim()) return evidence.detail.trim();

  if (typeof evidence.observedAt === 'string') {
    const observedAt = new Date(evidence.observedAt);
    if (Number.isFinite(observedAt.getTime())) {
      const timeout = typeof evidence.timeoutSeconds === 'number'
        ? ` (${language === 'vi' ? 'thời gian chờ' : 'timeout'} ${evidence.timeoutSeconds}${language === 'vi' ? ' giây' : ' seconds'})`
        : '';
      const lastHeartbeat = typeof evidence.lastHeartbeatAt === 'string'
        ? `; ${language === 'vi' ? 'heartbeat cuối' : 'last heartbeat'}: ${formatDate(evidence.lastHeartbeatAt, language)}`
        : evidence.lastHeartbeatAt === null
          ? `; ${language === 'vi' ? 'Agent chưa từng gửi heartbeat lên server' : 'Agent has never sent a heartbeat to the server'}`
          : '';
      return `${language === 'vi' ? 'Thời điểm phát hiện' : 'Detected at'}: ${formatDate(evidence.observedAt, language)}${timeout}${lastHeartbeat}`;
    }
  }

  if (evidence.lastHeartbeatAt === null) {
    return 'Agent chưa từng gửi heartbeat lên server.';
  }

  for (const key of ['message', 'description', 'signal', 'detail']) {
    if (typeof evidence[key] === 'string' && evidence[key].trim()) return evidence[key].trim();
  }
  if (typeof evidence.metric === 'string') {
    const reading = typeof evidence.value === 'number' || typeof evidence.value === 'string'
      ? `: ${evidence.value}${typeof evidence.value === 'number' ? '%' : ''}`
      : '';
    const threshold = typeof evidence.threshold === 'number' || typeof evidence.threshold === 'string'
      ? ` (ngưỡng ${evidence.threshold}${typeof evidence.threshold === 'number' ? '%' : ''})`
      : '';
    return `${evidence.metric}${reading}${threshold}`;
  }
  return null;
}
