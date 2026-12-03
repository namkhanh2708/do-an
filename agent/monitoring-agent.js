import os from 'node:os';
import path from 'node:path';
import si from 'systeminformation';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const metricPath = '/api/agent/metrics';

export function parseConfiguration(env = process.env) {
  if (!env.MONITORING_API_URL) {
    throw new Error('Cần cấu hình MONITORING_API_URL của backend HTTPS.');
  }
  const apiUrl = new URL(env.MONITORING_API_URL);
  if (apiUrl.protocol !== 'https:' || apiUrl.username || apiUrl.password) {
    throw new Error('MONITORING_API_URL phải là URL HTTPS hợp lệ, không chứa thông tin đăng nhập.');
  }
  const agentId = env.MONITORING_AGENT_ID || '';
  const token = env.MONITORING_AGENT_TOKEN || '';
  if (!agentId || agentId.length > 128 || !/^[a-f0-9]{64}$/i.test(token)) {
    throw new Error('Cần cấu hình MONITORING_AGENT_ID và token hợp lệ trong MONITORING_AGENT_TOKEN.');
  }
  const intervalSeconds = Number(env.MONITORING_INTERVAL_SECONDS || 30);
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 15 || intervalSeconds > 300) {
    throw new Error('MONITORING_INTERVAL_SECONDS phải là số nguyên từ 15 đến 300.');
  }

  const trafficUrl = env.MONITORING_TRAFFIC_URL ? new URL(env.MONITORING_TRAFFIC_URL) : null;
  const trafficToken = env.MONITORING_TRAFFIC_TOKEN || '';
  if (trafficUrl && (!['http:', 'https:'].includes(trafficUrl.protocol) ||
    !['localhost', '127.0.0.1', '::1'].includes(trafficUrl.hostname) ||
    trafficUrl.username || trafficUrl.password || !trafficToken)) {
    throw new Error('Nguồn Traffic phải là URL cục bộ và cần MONITORING_TRAFFIC_TOKEN.');
  }
  if (!trafficUrl && trafficToken) {
    throw new Error('Chỉ cấu hình MONITORING_TRAFFIC_TOKEN khi đã có MONITORING_TRAFFIC_URL.');
  }

  apiUrl.pathname = apiUrl.pathname.replace(/\/+$/, '') || metricPath;
  if (apiUrl.pathname.endsWith('/api')) {
    apiUrl.pathname = `${apiUrl.pathname}/agent/metrics`;
  } else if (!apiUrl.pathname.endsWith(metricPath)) {
    apiUrl.pathname = `${apiUrl.pathname}${metricPath}`;
  }
  const authUrl = new URL(apiUrl);
  authUrl.pathname = authUrl.pathname.replace(/\/api\/agent\/metrics\/?$/, '/api/agent/auth');
  return { apiUrl, authUrl, agentId, token, intervalSeconds, trafficUrl, trafficToken };
}

export async function authenticateAgent(configuration, send = fetch) {
  const response = await send(configuration.authUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      agent_id: configuration.agentId,
      token: configuration.token,
      agent_type: 'monitoring-agent',
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Agent authentication failed with HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
  }
  const result = await response.json();
  if (typeof result.access_token !== 'string' || !Number.isInteger(result.expires_in)) {
    throw new Error('Backend returned an invalid Agent access token response.');
  }
  return {
    accessToken: result.access_token,
    expiresAt: Date.now() + result.expires_in * 1000,
  };
}

async function collectTraffic({ trafficUrl, trafficToken }) {
  if (!trafficUrl) return { traffic: null, trafficSourceStatus: 'not_configured' };
  const response = await fetch(trafficUrl, {
    headers: { authorization: `Bearer ${trafficToken}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Nguồn Traffic trả về HTTP ${response.status}.`);
  const traffic = await response.json();
  return { traffic, trafficSourceStatus: 'available' };
}

export async function collectMetrics(configuration, {
  systemInformation = si,
  fetchTraffic = collectTraffic,
  warn = console.warn,
} = {}) {
  const sampledAt = new Date().toISOString();
  const [memory, cpu, filesystems] = await Promise.all([
    systemInformation.mem(),
    systemInformation.currentLoad(),
    systemInformation.fsSize(),
  ]);
  let traffic;
  try {
    traffic = await fetchTraffic(configuration);
  } catch (error) {
    warn(`[agent] Không thể đọc nguồn Traffic: ${error.message}`);
    traffic = { traffic: null, trafficSourceStatus: 'unavailable' };
  }

  return {
    sampledAt,
    memory: {
      usedBytes: memory.used,
      totalBytes: memory.total,
      usagePercent: memory.total ? (memory.used / memory.total) * 100 : 0,
    },
    cpu: { usagePercent: cpu.currentLoad },
    disks: filesystems.map((filesystem) => ({
      mount: filesystem.mount,
      usedBytes: filesystem.used,
      totalBytes: filesystem.size,
      usagePercent: filesystem.size ? (filesystem.used / filesystem.size) * 100 : 0,
    })),
    ...traffic,
  };
}

function getAgentEndpoint(apiUrl, endpoint) {
  const url = new URL(apiUrl);
  url.pathname = url.pathname.replace(/\/agent\/metrics\/?$/, `/agent/${endpoint}`);
  return url;
}

export async function checkLocalTarget(target, {
  fetchRequest = fetch,
  now = () => Date.now(),
} = {}) {
  const startedAt = now();
  let url;
  try {
    url = new URL(target.url);
  } catch {
    return {
      targetId: target.id,
      checkedAt: new Date(startedAt).toISOString(),
      responseTimeMs: 0,
      httpStatus: null,
      error: 'Agent nhận URL không hợp lệ.',
    };
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    return {
      targetId: target.id,
      checkedAt: new Date(startedAt).toISOString(),
      responseTimeMs: 0,
      httpStatus: null,
      error: 'Agent chỉ kiểm tra URL HTTP/HTTPS không chứa thông tin đăng nhập.',
    };
  }

  try {
    let response;
    let targetUrl = url;
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      response = await fetchRequest(targetUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': 'WebsiteReliabilityDashboardAgent/1.0', range: 'bytes=0-0' },
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status < 300 || response.status >= 400 || !response.headers.get('location')) break;
      if (redirects === 5) throw new Error('Website chuyển hướng quá 5 lần.');
      const nextUrl = new URL(response.headers.get('location'), targetUrl);
      if (nextUrl.origin !== url.origin) throw new Error('Agent từ chối chuyển hướng HTTP sang origin khác.');
      await response.body?.cancel();
      targetUrl = nextUrl;
    }
    await response.body?.cancel();
    return {
      targetId: target.id,
      checkedAt: new Date(now()).toISOString(),
      responseTimeMs: Math.max(0, now() - startedAt),
      httpStatus: response.status,
      error: '',
    };
  } catch (error) {
    return {
      targetId: target.id,
      checkedAt: new Date(now()).toISOString(),
      responseTimeMs: Math.max(0, now() - startedAt),
      httpStatus: null,
      error: error.message || 'Không thể kết nối website local.',
    };
  }
}

export async function runAgent(configuration, {
  collect = collectMetrics,
  send = fetch,
  authenticate = authenticateAgent,
  log = console.info,
  errorLog = console.error,
  wait = delay,
  shouldStop = () => false,
} = {}) {
  const endpoint = configuration.apiUrl instanceof URL
    ? configuration.apiUrl
    : new URL(configuration.apiUrl);
  let accessToken = '';
  let accessTokenExpiresAt = 0;
  const lastTargetChecks = new Map();

  while (!shouldStop()) {
    try {
      if (!accessToken || accessTokenExpiresAt <= Date.now() + 30_000) {
        const credentials = await authenticate(configuration, send);
        accessToken = credentials.accessToken;
        accessTokenExpiresAt = credentials.expiresAt;
      }
      const metrics = await collect(configuration);
      const response = await send(endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ agentId: configuration.agentId, metrics }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        if (response.status === 401) {
          accessToken = '';
          accessTokenExpiresAt = 0;
        }
        const detail = await response.text();
        throw new Error(`Backend trả về HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
      }
      log(`[agent] Đã gửi metrics lúc ${metrics.sampledAt}.`);
      try {
        const targetsUrl = getAgentEndpoint(endpoint, 'targets');
        const targetsResponse = await send(targetsUrl, {
          headers: { authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(15000),
        });
        if (!targetsResponse.ok) throw new Error(`Backend trả về HTTP ${targetsResponse.status} khi lấy danh sách HTTP Check.`);
        const targetResult = await targetsResponse.json();
        if (!Array.isArray(targetResult.targets)) throw new Error('Backend trả danh sách Agent HTTP Check không hợp lệ.');
        const now = Date.now();
        const dueTargets = targetResult.targets.filter((target) =>
          typeof target.id === 'string' && typeof target.url === 'string' &&
          now - (lastTargetChecks.get(target.id) ?? 0) >= Math.max(15, target.intervalSeconds || 60) * 1000);
        for (const target of dueTargets) {
          lastTargetChecks.set(target.id, now);
          const result = await checkLocalTarget(target, { fetchRequest: send });
          const checkResponse = await send(getAgentEndpoint(endpoint, 'http-checks'), {
            method: 'POST',
            headers: {
              authorization: `Bearer ${accessToken}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ checks: [result] }),
            signal: AbortSignal.timeout(15000),
          });
          if (!checkResponse.ok) {
            const detail = await checkResponse.text();
            throw new Error(`Backend từ chối HTTP Check (HTTP ${checkResponse.status})${detail ? `: ${detail}` : ''}`);
          }
        }
      } catch (error) {
        errorLog(`[agent] Không thể thực hiện HTTP Check local: ${error.message}`);
      }
    } catch (error) {
      errorLog(`[agent] Gửi metrics thất bại: ${error.message}`);
    }
    if (!shouldStop()) await wait(configuration.intervalSeconds * 1000);
  }
}

async function main() {
  const configuration = parseConfiguration();
  console.info(`[agent] Bắt đầu giám sát máy chủ "${os.hostname()}".`);
  await runAgent(configuration);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`[agent] Không thể khởi động: ${error.message}`);
    process.exitCode = 1;
  });
}
