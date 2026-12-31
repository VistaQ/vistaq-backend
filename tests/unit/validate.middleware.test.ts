import { describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';

import { validate } from '@src/middleware/validate';

const run = (schema: z.ZodType, body: unknown) => {
  const req = { body } as Request;
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  } as unknown as Response;
  const next = vi.fn() as unknown as NextFunction;
  validate(schema)(req, res, next);
  return { req, res, next };
};

describe('validate middleware', () => {
  it('replaces the body with the parsed value and continues', () => {
    const schema = z.object({ count: z.coerce.number() });

    const { req, res, next } = run(schema, { count: '3', extra: true });

    expect(req.body).toEqual({ count: 3 });
    expect(next).toHaveBeenCalledWith();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('answers 400 with field errors, nested ones under their top-level field', () => {
    const schema = z.object({
      name: z.string({ error: 'name must be text' }),
      address: z.object({ city: z.string({ error: 'city is required' }) }),
    });

    const { res, next } = run(schema, { name: 5, address: {} });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Validation failed',
      formErrors: [],
      fieldErrors: {
        name: ['name must be text'],
        address: ['city is required'],
      },
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('answers 400 with a form error for a rule across fields', () => {
    const schema = z
      .object({ start: z.number(), end: z.number() })
      .refine((d) => d.end > d.start, { error: 'end must be after start' });

    const { res } = run(schema, { start: 5, end: 1 });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Validation failed',
      formErrors: ['end must be after start'],
      fieldErrors: {},
    });
  });

  it('passes an error that is not a validation error to the error handler', () => {
    const boom = new Error('boom');
    const schema = {
      parse: () => {
        throw boom;
      },
    } as unknown as z.ZodType;

    const { res, next } = run(schema, {});

    expect(next).toHaveBeenCalledWith(boom);
    expect(res.status).not.toHaveBeenCalled();
  });
});
