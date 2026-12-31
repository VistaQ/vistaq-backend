import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import helmet from 'helmet';
import path from 'path';

import healthController from '@src/controllers/health.controller';
import { correlation } from '@src/middleware/correlation';
import { RouteError } from '@src/models/errors/route.error';
import router from '@src/routes/router';
import HttpStatusCodes from '@src/utils/HttpStatusCodes';
import { logError } from '@src/utils/logger';

import EnvVars from './utils/env';

/******************************************************************************
                                Setup
******************************************************************************/

const app = express();

/******************************************************************************
                                Middleware
******************************************************************************/

app.use(correlation);

// Parse JSON bodies
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Maintenance mode — returns 503 for all routes except /health
if (EnvVars.MaintenanceMode) {
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/health') return next();
    res.status(503).json({ message: 'System under maintenance' });
  });
}

app.use(helmet());

/******************************************************************************
                                Routes
******************************************************************************/

// API routes
app.use('/api', router);

// Health check endpoint
app.get('/health', healthController.check.bind(healthController));

// OpenAPI spec
app.get('/openapi.yaml', (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/yaml; charset=utf-8');
  res.sendFile(path.join(process.cwd(), 'openapi.yaml'));
});

/******************************************************************************
                            Error Handler
******************************************************************************/

app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
  const known = err instanceof RouteError;
  const status = known ? err.status : HttpStatusCodes.INTERNAL_SERVER_ERROR;
  if (status >= HttpStatusCodes.INTERNAL_SERVER_ERROR) {
    logError('request_failed', err, {
      correlationId: String(res.getHeader('x-correlation-id')),
      requestId: req.apiGateway?.context?.awsRequestId,
      method: req.method,
      path: req.originalUrl.split('?')[0],
      status,
    });
  }
  res.status(status).json({ message: known ? err.message : 'Server Error' });
});

/******************************************************************************
                                Export
******************************************************************************/

export default app;
