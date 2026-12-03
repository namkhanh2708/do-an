export function isAdmin(user) {
  return user?.role === 'admin';
}

export function canViewMonitor(user, monitor) {
  return Boolean(user && monitor && (isAdmin(user) || monitor.ownerId === user.id));
}

export function visibleMonitors(user, monitors) {
  return monitors.filter((monitor) => canViewMonitor(user, monitor));
}

export function userAssignedMonitorIds(user, monitors) {
  if (!user || isAdmin(user)) return null;
  return monitors.filter((monitor) => monitor.ownerId === user.id).map((monitor) => monitor.id);
}

export function allowedErrorLogSeverities(user) {
  return isAdmin(user) ? null : ['ERROR', 'CRITICAL'];
}
