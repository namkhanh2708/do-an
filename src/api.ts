 import { agentsApi } from './api/agents';
 import { authApi } from './api/auth';
 import { healthApi } from './api/health';
 import { incidentsApi } from './api/incidents';
 import { logsApi } from './api/logs';
 import { monitoringApi } from './api/monitoring';
 import { monitorsApi } from './api/monitors';
 import { reportsApi } from './api/reports';

 export const api = {
   ...agentsApi,
   ...authApi,
   ...healthApi,
   ...monitorsApi,
   ...incidentsApi,
   ...logsApi,
   ...monitoringApi,
   ...reportsApi,
 };
