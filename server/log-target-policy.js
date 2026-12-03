import { isAdmin } from './authorization.js';
import { isAllowedLocalIPv4, isAllowedLocalIPv4ByAllowlist } from './monitor-url-policy.js';

export function inferUniqueLocalHostTargetId(agentId, monitors) {
  if (!agentId || !Array.isArray(monitors)) return '';
  const targets = monitors.filter((target) =>
    target.targetType === 'LOCAL_HOST' && target.agentId === agentId);
  return targets.length === 1 && typeof targets[0].id === 'string' ? targets[0].id : '';
}

export function isAllowlistedLogAgent(agent, allowlist) {
  return Boolean(agent && isAllowedLocalIPv4(agent.ipAddress) &&
    isAllowedLocalIPv4ByAllowlist(agent.ipAddress, allowlist));
}

export function canViewLogAgent(user, agent, allowlist) {
  return Boolean(user && agent && (isAdmin(user) ||
    (agent.ownerId === user.id && isAllowlistedLogAgent(agent, allowlist))));
}
