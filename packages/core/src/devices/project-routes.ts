import { Hono } from 'hono';
import type { AuthVars } from '../middleware/auth.js';
import { projectMachineHoldRoutes } from './machine-hold-routes.js';
import { projectPluginConflictRoutes } from './plugin-conflict-routes.js';

export const projectDeviceRoutes = new Hono<{ Variables: AuthVars }>();

projectDeviceRoutes.route('/', projectPluginConflictRoutes);
projectDeviceRoutes.route('/', projectMachineHoldRoutes);
