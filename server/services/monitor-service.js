export function createMonitorService({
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
}) {
  return {
    async list(user) {
      const monitors = await listMonitors();
      return visibleMonitors(user, monitors)
        .filter((monitor) => (monitor.targetType ?? 'PUBLIC_WEBSITE') === 'PUBLIC_WEBSITE');
    },

    async create(user, body) {
      const data = validateMonitorInput(body);
      if (data.ownerId && !await auth.isAssignableOwner(data.ownerId)) {
        throw Object.assign(new Error('Chỉ có thể gán website cho tài khoản User đang hoạt động.'), { status: 400 });
      }
      await validateMonitorUrl(data.url);
      return createMonitor(data);
    },

    scheduleInitialCheck(monitorId) {
      void performCheck(monitorId).catch((error) =>
        console.error('[monitor] Kiểm tra lần đầu thất bại:', error));
    },

    async update(id, body) {
      const current = await getMonitor(id);
      if (!current) return null;
      const changes = validateMonitorInput(body, current);
      if (changes.ownerId && !await auth.isAssignableOwner(changes.ownerId)) {
        throw Object.assign(new Error('Chỉ có thể gán website cho tài khoản User đang hoạt động.'), { status: 400 });
      }
      if (changes.url !== current.url) await validateMonitorUrl(changes.url);
      const monitor = await updateMonitor(id, changes);
      if (changes.name !== current.name) await renameIncidentMonitor(monitor.id, changes.name);

      return {
        monitor,
        afterResponse: () => {
          if (changes.ownerId && changes.ownerId !== current.ownerId && current.status === 'DOWN') {
            void (async () => {
              const incident = await openIncidentFor(monitor.id);
              if (!incident) return;
              const recipients = await auth.notificationRecipients(changes.ownerId, {
                includeAdmins: false,
                includeDefault: false,
              });
              if (recipients.length) {
                await sendAlertEmail(monitor, 'down', current.lastCheckedAt ?? new Date(), {
                  httpStatus: current.lastHttpStatus,
                  error: current.lastError,
                  responseTimeMs: current.lastResponseTimeMs,
                  recipientsOverride: recipients,
                });
              }
            })().catch((error) => console.error(
              `[alert] Không thể gửi thông báo cho User mới được gán vào "${monitor.name}":`,
              error,
            ));
          }
          if (monitor.enabled && (!current.enabled || changes.url !== current.url)) {
            void performCheck(monitor.id).catch((error) =>
              console.error('[monitor] Kiểm tra website thất bại:', error));
          }
        },
      };
    },

    delete(id) {
      return deleteMonitor(id);
    },

    check(id) {
      return performCheck(id);
    },

    async checks(user, id, range) {
      const monitor = await getMonitor(id);
      if (!canViewMonitor(user, monitor)) return null;
      return checksFor({ monitorId: id, since: rangeStart(range), limit: 1000 });
    },

    async incidents(user, query) {
      const monitorId = query.monitorId || undefined;
      if (monitorId && !isAdmin(user)) {
        const monitor = await getMonitor(monitorId);
        if (!canViewMonitor(user, monitor)) return null;
      }
      const monitorIds = isAdmin(user)
        ? undefined
        : (await listMonitors()).filter((monitor) => monitor.ownerId === user.id).map((monitor) => monitor.id);
      return incidentsFor({ monitorId, monitorIds, since: rangeStart(query.range) });
    },

    async reports(user, query) {
      const since = rangeStart(query.range);
      const monitorId = query.monitorId || undefined;
      const userMonitors = visibleMonitors(user, await listMonitors())
        .filter((monitor) => (monitor.targetType ?? 'PUBLIC_WEBSITE') === 'PUBLIC_WEBSITE');
      if (monitorId && !userMonitors.some((monitor) => monitor.id === monitorId)) return null;
      const monitorIds = isAdmin(user) ? undefined : userMonitors.map((monitor) => monitor.id);
      const [checks, incidents] = await Promise.all([
        checksFor({ monitorId, monitorIds, since, limit: null }),
        incidentsFor({ monitorId, monitorIds, since, limit: 1000 }),
      ]);
      const selectedMonitors = userMonitors.filter((monitor) => !monitorId || monitor.id === monitorId);
      const buckets = new Map();
      const bucketSize = query.range === '30d' || query.range === '7d'
        ? 60 * 60 * 1000
        : 15 * 60 * 1000;
      for (const check of [...checks].reverse()) {
        const date = new Date(check.checkedAt);
        const key = new Date(Math.floor(date.getTime() / bucketSize) * bucketSize).toISOString();
        const bucket = buckets.get(key) ?? { timestamp: key, total: 0, responseTotal: 0, responseCount: 0 };
        bucket.total += 1;
        if (check.responseTimeMs !== null && check.responseTimeMs !== undefined && check.status !== 'DOWN') {
          bucket.responseTotal += check.responseTimeMs;
          bucket.responseCount += 1;
        }
        buckets.set(key, bucket);
      }
      const responseTimes = checks
        .filter((check) => check.status !== 'DOWN' && check.responseTimeMs !== null)
        .map((check) => check.responseTimeMs);
      const total = checks.length;
      const up = checks.filter((check) => check.status !== 'DOWN').length;
      const recovered = incidents.filter((incident) => incident.durationMs !== null);

      return {
        summary: {
          totalMonitors: selectedMonitors.filter((monitor) => monitor.enabled).length,
          up: selectedMonitors.filter((monitor) => monitor.enabled && monitor.status === 'UP').length,
          slow: selectedMonitors.filter((monitor) => monitor.enabled && monitor.status === 'SLOW').length,
          down: selectedMonitors.filter((monitor) => monitor.enabled && monitor.status === 'DOWN').length,
          uptimePercent: total ? (up / total) * 100 : null,
          averageResponseTimeMs: responseTimes.length
            ? responseTimes.reduce((sum, value) => sum + value, 0) / responseTimes.length
            : null,
          totalChecks: total,
          incidentCount: incidents.length,
          meanRecoveryTimeMs: recovered.length
            ? recovered.reduce((sum, incident) => sum + incident.durationMs, 0) / recovered.length
            : null,
        },
        series: [...buckets.values()].map((bucket) => ({
          timestamp: bucket.timestamp,
          averageResponseTimeMs: bucket.responseCount ? bucket.responseTotal / bucket.responseCount : null,
        })),
        monitors: await Promise.all(selectedMonitors.map(async (monitor) => {
          const monitorChecks = checks.filter((check) => check.monitorId === monitor.id);
          const available = monitorChecks.filter((check) => check.status !== 'DOWN');
          const latencies = available
            .filter((check) => check.responseTimeMs !== null)
            .map((check) => check.responseTimeMs);
          const monitorIncidents = incidents.filter((incident) => incident.monitorId === monitor.id);
          return {
            ...monitor,
            uptimePercent: monitorChecks.length ? (available.length / monitorChecks.length) * 100 : null,
            averageResponseTimeMs: latencies.length
              ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length
              : null,
            checks: monitorChecks.length,
            incidents: monitorIncidents.length,
          };
        })),
      };
    },
  };
}
