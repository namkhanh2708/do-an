import assert from 'node:assert/strict';
import test from 'node:test';
import { createMonitorService } from './monitor-service.js';

test('lists only public monitors visible to the requesting user', async () => {
  const service = createMonitorService({
    visibleMonitors: (user, monitors) => monitors.filter((monitor) => monitor.ownerId === user.id),
    listMonitors: async () => [
      { id: 'public', ownerId: 'user-1', targetType: 'PUBLIC_WEBSITE' },
      { id: 'local', ownerId: 'user-1', targetType: 'LOCAL_HOST' },
      { id: 'other', ownerId: 'user-2', targetType: 'PUBLIC_WEBSITE' },
    ],
  });

  assert.deepEqual(await service.list({ id: 'user-1' }), [
    { id: 'public', ownerId: 'user-1', targetType: 'PUBLIC_WEBSITE' },
  ]);
});

test('builds report summary and per-monitor metrics from checks and incidents', async () => {
  const since = new Date('2026-01-01T00:00:00.000Z');
  const service = createMonitorService({
    visibleMonitors: (_user, monitors) => monitors,
    isAdmin: () => true,
    listMonitors: async () => [
      { id: 'public', targetType: 'PUBLIC_WEBSITE', enabled: true, status: 'UP' },
      { id: 'local', targetType: 'LOCAL_HOST', enabled: true, status: 'UP' },
    ],
    rangeStart: () => since,
    checksFor: async () => [
      { monitorId: 'public', checkedAt: since, status: 'UP', responseTimeMs: 100 },
      { monitorId: 'public', checkedAt: since, status: 'DOWN', responseTimeMs: null },
    ],
    incidentsFor: async () => [
      { monitorId: 'public', durationMs: 250 },
    ],
  });

  const report = await service.reports({ id: 'admin' }, {});

  assert.deepEqual(report.summary, {
    totalMonitors: 1,
    up: 1,
    slow: 0,
    down: 0,
    uptimePercent: 50,
    averageResponseTimeMs: 100,
    totalChecks: 2,
    incidentCount: 1,
    meanRecoveryTimeMs: 250,
  });
  assert.deepEqual(report.monitors.map(({ id, checks, incidents, uptimePercent }) => ({
    id,
    checks,
    incidents,
    uptimePercent,
  })), [{ id: 'public', checks: 2, incidents: 1, uptimePercent: 50 }]);
});
