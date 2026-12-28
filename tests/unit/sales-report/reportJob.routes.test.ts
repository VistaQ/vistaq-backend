import { describe, it, expect, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';

import { createJobSchema } from '@src/routes/reportJob.routes';
import { validate } from '@src/middleware/validate';

const run = (body: unknown) => {
  const req = { body } as Request;
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response;
  const next = vi.fn() as unknown as NextFunction;
  validate(createJobSchema)(req, res, next);
  return { req, res, next };
};

describe('POST /reports/jobs body', () => {
  it('accepts a JSON year, month and xlsx file name', () => {
    const { req, next } = run({ reportYear: 2026, reportMonth: 5, fileName: ' May 2026.XLSX ' });

    expect(next).toHaveBeenCalledWith();
    expect(req.body).toEqual({ reportYear: 2026, reportMonth: 5, fileName: 'May 2026.XLSX' });
  });

  it.each([
    ['a file name that is not xlsx', { reportYear: 2026, reportMonth: 5, fileName: 'may.csv' }],
    ['an extension alone', { reportYear: 2026, reportMonth: 5, fileName: '.xlsx' }],
    ['no file name', { reportYear: 2026, reportMonth: 5 }],
    ['the multipart form strings', { reportYear: '2026', reportMonth: '5', fileName: 'may.xlsx' }],
    ['month 13', { reportYear: 2026, reportMonth: 13, fileName: 'may.xlsx' }],
  ])('answers 400 for %s', (_label, body) => {
    const { res, next } = run(body);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(next).not.toHaveBeenCalled();
  });
});
