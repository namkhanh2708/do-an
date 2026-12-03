import { isIP } from 'node:net';

export function isAllowedLocalIPv4(address) {
  if (isIP(address) !== 4) return false;
  const [first, second] = address.split('.').map(Number);
  return first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
}

export function isAllowedLocalIPv4ByAllowlist(address, allowlist) {
  if (isIP(address) !== 4 || !Array.isArray(allowlist)) return false;
  const octets = address.split('.').map(Number);
  const numericAddress = octets.reduce((value, octet) => value * 256 + octet, 0) >>> 0;
  return allowlist.some((entry) => {
    if (typeof entry !== 'string') return false;
    const [network, rawPrefix] = entry.trim().split('/');
    if (isIP(network) !== 4) return false;
    const networkAddress = network.split('.').map(Number)
      .reduce((value, octet) => value * 256 + octet, 0) >>> 0;
    if (rawPrefix === undefined) return numericAddress === networkAddress;
    const prefix = Number(rawPrefix);
    if (!Number.isInteger(prefix) || prefix < 1 || prefix > 32) return false;
    const mask = (0xffffffff << (32 - prefix)) >>> 0;
    return (numericAddress & mask) === (networkAddress & mask);
  });
}

export function isAllowlistedLocalMonitor(monitor, allowlist) {
  if (!monitor || !['LOCAL_WEBSITE', 'LOCAL_HOST'].includes(monitor.targetType)) return false;
  let address = monitor.ipAddress;
  if (!address && monitor.url) {
    try {
      const hostname = new URL(monitor.url).hostname.replace(/^\[|\]$/g, '');
      if (isIP(hostname) === 4) address = hostname;
    } catch {
      return false;
    }
  }
  return Boolean(address && isAllowedLocalIPv4(address) &&
    isAllowedLocalIPv4ByAllowlist(address, allowlist));
}

export function isLocalMonitorUrl(url) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return hostname === 'localhost' || isAllowedLocalIPv4(hostname);
}

export function assertMonitorRedirectAllowed(initialUrl, redirectUrl) {
  if (isLocalMonitorUrl(initialUrl) && redirectUrl.origin !== initialUrl.origin) {
    throw new Error('URL local chỉ được chuyển hướng trong cùng địa chỉ và cổng.');
  }
  if (!isLocalMonitorUrl(initialUrl) && isLocalMonitorUrl(redirectUrl)) {
    throw new Error('Không cho phép website công khai chuyển hướng đến địa chỉ local hoặc mạng riêng.');
  }
}
