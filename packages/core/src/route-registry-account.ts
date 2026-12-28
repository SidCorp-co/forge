// Sign-in, the caller's own account and the project reads the registry mounts ahead of the project router, split out of route-registry.ts so the one registry stays within its file budget.
import type { Hono } from 'hono';
import {
  authRoutes,
  demoRoutes,
  loginRoutes,
  logoutRoutes,
  meRoutes,
  oauthRoutes,
  reauthRoutes,
  refreshRoutes,
  verifyRoutes,
} from './auth/routes.js';
import { mcpOauthRoutes } from './credentials/mcp-oauth-routes.js';
import { patRoutes } from './credentials/pat-routes.js';
import { projectDeviceRoutes } from './devices/routes.js';
import { projectHealthRoutes } from './health/index.js';
import { projectMetricsRoutes } from './metrics/routes.js';
import type { RequestIdVars } from './middleware/request-id.js';
import { declareCredentialRoutes } from './mounted-declarations.js';
import { preferenceRoutes } from './preferences/routes.js';
import { masterCharterRoutes } from './projects/routes.js';

/** Sign-in, the caller's own account, and project reads mounted ahead of the project router. */
export function mountAccountRoutes(app: Hono<{ Variables: RequestIdVars }>): void {
  app.route('/api/auth', authRoutes);
  app.route('/api/auth', loginRoutes);
  app.route('/api/auth', demoRoutes);
  app.route('/api/auth', refreshRoutes);
  app.route('/api/auth', verifyRoutes);
  app.route('/api/auth', meRoutes);
  app.route('/api/auth', preferenceRoutes);
  app.route('/api/auth', logoutRoutes);
  app.route('/api/auth', reauthRoutes);
  declareCredentialRoutes(app);
  app.route('/api', patRoutes);
  app.route('/api/mcp-auth', mcpOauthRoutes);
  app.route('/api/auth', oauthRoutes);
  app.route('/api/projects', projectHealthRoutes);
  app.route('/api/projects', projectMetricsRoutes);
  app.route('/api/projects', projectDeviceRoutes);
  app.route('/api/projects', masterCharterRoutes);
}
