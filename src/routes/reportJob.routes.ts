import express from 'express';
import { z } from 'zod';

import type {
  ICompleteJobReq,
  ICreateJobReq,
  IGetJobReq,
  IRetryJobReq,
  ISubmitJobReq,
} from '@src/controllers/reportJob.controller';
import reportJobController from '@src/controllers/reportJob.controller';
import { authenticate } from '@src/middleware/auth';
import { internalKey } from '@src/middleware/internalKey';
import { validate } from '@src/middleware/validate';

/******************************************************************************
                            Zod Schemas
******************************************************************************/

export const createJobSchema = z.object({
  reportYear: z.number().int().min(2000).max(2100),
  reportMonth: z.number().int().min(1).max(12),
  fileName: z
    .string()
    .trim()
    .max(255)
    .regex(/.\.xlsx$/i, 'fileName must end in .xlsx'),
});

const completeJobSchema = z
  .object({
    status: z.enum(['success', 'failed']),
    etl_result: z.unknown().optional(),
    error: z.string().optional(),
  })
  .refine(
    (d) => (d.status === 'success' ? d.etl_result !== undefined : d.error !== undefined),
    { message: 'success requires etl_result; failed requires error' },
  );

/******************************************************************************
                            Router
******************************************************************************/

const router = express.Router();

router.post('/', authenticate, validate(createJobSchema), (req, res, next) =>
  reportJobController.create(req as unknown as ICreateJobReq, res, next),
);

router.post('/:reference/submit', authenticate, (req, res, next) =>
  reportJobController.submit(req as unknown as ISubmitJobReq, res, next),
);

// Internal callback from the ETL service. Authed by shared key, NOT user JWT.
router.post(
  '/:reference/complete',
  internalKey,
  validate(completeJobSchema),
  (req, res, next) => reportJobController.complete(req as unknown as ICompleteJobReq, res, next),
);

router.get('/:reference', authenticate, (req, res, next) =>
  reportJobController.getById(req as unknown as IGetJobReq, res, next),
);

router.post('/:reference/retry', authenticate, (req, res, next) =>
  reportJobController.retry(req as unknown as IRetryJobReq, res, next),
);

export default router;
