import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canViewLogAgent,
  inferUniqueLocalHostTargetId,
  isAllowlistedLogAgent,
} from './log-target-policy.js';

test('infers a unique local host target for legacy log events without target IDs', () => {
  const monitors = [
    { id: 'public', targetType: 'PUBLIC_WEBSITE', agentId: 'agent-1' },
    { id: 'local-site', targetType: 'LOCAL_WEBSITE', agentId: 'agent-1' },
    { id: 'local-host', targetType: 'LOCAL_HOST', agentId: 'agent-1' },
    { id: 'other-host', targetType: 'LOCAL_HOST', agentId: 'agent-2' },
  ];
  assert.equal(inferUniqueLocalHostTargetId('agent-1', monitors), 'local-host');
});

test('does not infer a local host target when the Agent mapping is absent or ambiguous', () => {
  const monitors = [
    { id: 'host-1', targetType: 'LOCAL_HOST', agentId: 'agent-1' },
    { id: 'host-2', targetType: 'LOCAL_HOST', agentId: 'agent-1' },
  ];
  assert.equal(inferUniqueLocalHostTargetId('agent-2', monitors), '');
  assert.equal(inferUniqueLocalHostTargetId('agent-1', monitors), '');
  assert.equal(inferUniqueLocalHostTargetId('', monitors), '');
});

test('grants Agent Log access only to its assigned user and allowlisted local IP', () => {
  const allowlist = ['192.168.10.0/24'];
  const user = { id: 'user-1', role: 'user' };
  const agent = { ownerId: 'user-1', ipAddress: '192.168.10.20' };
  assert.equal(isAllowlistedLogAgent(agent, allowlist), true);
  assert.equal(canViewLogAgent(user, agent, allowlist), true);
  assert.equal(canViewLogAgent({ ...user, id: 'user-2' }, agent, allowlist), false);
  assert.equal(canViewLogAgent(user, { ...agent, ipAddress: '192.168.11.20' }, allowlist), false);
  assert.equal(canViewLogAgent({ role: 'admin' }, { ...agent, ipAddress: '' }, allowlist), true);
});
