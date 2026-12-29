import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Mock } from 'vitest';

import prospectRepository from '@src/repositories/prospect.repository';
import prospectService from '@src/services/prospect.service';

vi.mock('@src/repositories/prospect.repository', () => ({
  __esModule: true,
  default: { findById: vi.fn(), updateProspect: vi.fn() },
}));

const FIRST = '2026-03-31T10:00:00.000Z';
const LATER = '2026-04-02T10:00:00.000Z';
const caller = { id: 'a1', role: 'agent', group_id: 'g1' };

const store = (fields: object) => {
  const stored = {
    id: 'p1',
    agent_id: 'a1',
    current_stage: 'sales',
    stage_history: [],
    appointment_completed_at: null,
    sales_completed_at: null,
    ...fields,
  };
  (prospectRepository.findById as Mock).mockResolvedValue(stored);
  (prospectRepository.updateProspect as Mock).mockImplementation(
    async (_id: string, changes: object) => ({ ...stored, ...changes }),
  );
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: new Date(LATER) });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ProspectService completion dates', () => {
  it('dates an appointment and a sale when they are first completed', async () => {
    store({ appointment_status: 'scheduled', sales_outcome: null });

    const saved = await prospectService.updateProspect({
      prospectId: 'p1',
      caller,
      data: { appointmentStatus: 'done', salesOutcome: 'successful' },
    });

    expect(saved).toMatchObject({ appointment_completed_at: LATER, sales_completed_at: LATER });
  });

  it('keeps the date of an appointment that is marked done again', async () => {
    store({ appointment_status: 'done', appointment_completed_at: FIRST });

    const saved = await prospectService.updateProspect({
      prospectId: 'p1',
      caller,
      data: { appointmentStatus: 'done' },
    });

    expect(saved.appointment_completed_at).toBe(FIRST);
  });

  it('keeps the date of a sale that is marked successful again, and still saves its new amount', async () => {
    store({ sales_outcome: 'successful', sales_completed_at: FIRST, products_sold: [{ productName: 'Plan', amount: 100 }] });

    const saved = await prospectService.updateProspect({
      prospectId: 'p1',
      caller,
      data: { salesOutcome: 'successful', products: [{ productName: 'Plan', amount: 250 }] },
    });

    expect(saved.sales_completed_at).toBe(FIRST);
    expect(saved.products_sold).toEqual([{ productName: 'Plan', amount: 250 }]);
  });
});
