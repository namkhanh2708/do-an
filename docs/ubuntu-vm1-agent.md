# Ubuntu VM 1: Monitoring and Log Agents

This repository contains the Monitoring Agent (`agent/monitoring-agent.js`) and the Python Log Agent (`agent/log_agent.py`). They are separate processes and use separate credentials. The VM 1 project itself is not part of this repository, so service paths and log files below must be adjusted to the VM's deployment.

## Network and backend prerequisites

- The backend must use MongoDB for durable Agent credentials, metrics, and Log storage.
- VM 1 needs outbound HTTPS access to the backend API.
- The backend TCP Log Receiver listens on `TCP_LOG_HOST`/`TCP_LOG_PORT` (defaults `0.0.0.0:5001`). Allow inbound TCP `5001` only from the VM 1 network; do not expose it publicly.
- Local Website checks run from the assigned Monitoring Agent. The Agent only accepts HTTP/HTTPS URLs and same-origin redirects.
- If central checks will access a private IPv4 address, configure the narrow CIDRs in `MONITOR_LOCAL_IP_ALLOWLIST`. Do not add broad private ranges unless they are required.

## Register the VM

1. Sign in as an Admin and use **Add website → LAN machine** to create the Agent.
2. Save both credentials shown once: `monitoring_token` and `log_token`. The configured `agent_id` is the Agent ID string shown in the UI, not the database record ID.
3. In **System monitoring → Targets**, add a **Local host** and link it to that Agent. Enable resource monitoring as needed.
4. In the **Logs** page, enable Log monitoring for the Agent after the Python Log Agent is ready.
5. To check a private website from VM 1, create a **Local website**, choose that Agent, and select **Agent** as the HTTP check method.

## Monitoring Agent (CPU, RAM, Disk, local HTTP)

Install Node.js 20.19+ or 22.12+ on VM 1, copy the repository `agent/` directory, and install its dependency:

```bash
cd /opt/uptime-watch-agent
npm install
```

Set these environment variables in a protected service environment:

```dotenv
MONITORING_API_URL=https://your-backend.example.com
MONITORING_AGENT_ID=the-agent-id-from-the-admin-ui
MONITORING_AGENT_TOKEN=the-monitoring-token-shown-once
MONITORING_INTERVAL_SECONDS=30
```

Start it with `npm start`. It exchanges the static credential for a short-lived JWT, sends host metrics, polls assigned local HTTP targets, and reports their HTTP status and duration. HTTP 4xx/5xx responses are returned as check results; network failures are reported separately. The Agent rejects redirects to another origin.

## Python Log Agent

The Log Agent uses Python's standard library. Create `/etc/log-agent/config.json` with the one-time `log_token` and the backend address reachable from VM 1:

```json
{
  "agent_id": "the-agent-id-from-the-admin-ui",
  "log_token": "the-log-token-shown-once",
  "auth_url": "https://your-backend.example.com/api/agent/auth",
  "server_host": "BACKEND_REACHABLE_IP",
  "server_port": 5001,
  "heartbeat_seconds": 30,
  "collect_seconds": 30,
  "log_paths": ["/var/log/syslog"]
}
```

Protect the file (`chmod 600 /etc/log-agent/config.json`) and run `python3 /path/to/agent/log_agent.py` as a dedicated service account with only the permissions needed to read the selected logs and system journal. Add additional application log paths only when they exist and are readable by that account.

The Python Agent keeps queued events and collection checkpoints in its local SQLite queue. If Log monitoring is paused or the backend cannot be reached, queued events remain on VM 1 and are retried. Enable Log monitoring from the dashboard to allow ingestion.

## Resource thresholds

Set optional backend environment variables and restart the backend to change the defaults:

```dotenv
RESOURCE_METRICS_INTERVAL_SECONDS=180
RESOURCE_CPU_THRESHOLD_PERCENT=95
RESOURCE_RAM_THRESHOLD_PERCENT=90
RESOURCE_DISK_THRESHOLD_PERCENT=95
```

Thresholds must be between 1 and 100; the metrics evaluation interval must be between 30 and 900 seconds. Missing metrics are displayed as unavailable, not as zero.
