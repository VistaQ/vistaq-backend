import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Mock } from 'vitest';

import coachingSessionRepository from '@src/repositories/coachingSession.repository';
import coachingSessionService from '@src/services/coachingSession.service';
import scopeService from '@src/services/scope.service';

vi.mock('@src/repositories/coachingSession.repository', () => ({
  __esModule: true,
  default: {
    findAll: vi.fn(),
    findVisible: vi.fn(),
    findStatusesForAgent: vi.fn(),
  },
}));
vi.mock('@src/services/scope.service', () => ({
  __esModule: true,
  default: { resolveGroupScope: vi.fn() },
}));

const sessions = [{ id: 's1' }, { id: 's2' }];

beforeEach(() => {
  vi.resetAllMocks();
});

describe('CoachingSessionService.getSessions', () => {
  it.each(['agent', 'group_leader'])('gives a %s their own attendance on each session', async (role) => {
    (scopeService.resolveGroupScope as Mock).mockResolvedValue(['g1']);
    (coachingSessionRepository.findVisible as Mock).mockResolvedValue(sessions);
    (coachingSessionRepository.findStatusesForAgent as Mock).mockResolvedValue(
      new Map([['s1', 'joined']]),
    );

    const result = await coachingSessionService.getSessions({ id: 'u1', role, group_id: 'g1' });

    expect(result).toEqual([
      { id: 's1', my_attendance: 'joined' },
      { id: 's2', my_attendance: null },
    ]);
    expect(coachingSessionRepository.findStatusesForAgent).toHaveBeenCalledWith(['s1', 's2'], 'u1');
  });

  it.each([
    ['admin', null],
    ['master_trainer', null],
    ['trainer', ['g1']],
  ])('gives a %s null without reading attendance', async (role, scope) => {
    (scopeService.resolveGroupScope as Mock).mockResolvedValue(scope);
    (coachingSessionRepository.findAll as Mock).mockResolvedValue(sessions);
    (coachingSessionRepository.findVisible as Mock).mockResolvedValue(sessions);

    const result = await coachingSessionService.getSessions({ id: 'u1', role, group_id: null });

    expect(result.map((s) => s.my_attendance)).toEqual([null, null]);
    expect(coachingSessionRepository.findStatusesForAgent).not.toHaveBeenCalled();
  });
});
