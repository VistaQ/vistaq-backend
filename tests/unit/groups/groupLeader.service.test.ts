import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Mock } from 'vitest';

import { UserNotFoundError } from '@src/models/errors/auth.errors';
import groupRepository from '@src/repositories/group.repository';
import groupTrainerRepository from '@src/repositories/groupTrainer.repository';
import groupService from '@src/services/group.service';
import userService from '@src/services/user.service';

vi.mock('@src/repositories/group.repository', () => ({
  __esModule: true,
  default: { insertGroup: vi.fn(), findById: vi.fn(), updateGroup: vi.fn() },
}));
vi.mock('@src/repositories/groupTrainer.repository', () => ({
  __esModule: true,
  default: { insertGroupTrainers: vi.fn() },
}));
vi.mock('@src/services/user.service', () => ({
  __esModule: true,
  default: { getUserById: vi.fn(), findUsersByIds: vi.fn(), updateUser: vi.fn() },
}));

const agent = { id: 'a1', role: 'agent', group_id: 'old-group' };
const updates = () =>
  (userService.updateUser as Mock).mock.calls.map(([call]) => [call.userId, call.data]);

beforeEach(() => {
  vi.resetAllMocks();
  (userService.getUserById as Mock).mockResolvedValue(agent);
  (groupRepository.insertGroup as Mock).mockResolvedValue({ id: 'g1', leader_id: 'a1' });
});

describe('GroupService leader membership', () => {
  it('moves the leader of a new group into it', async () => {
    await groupService.createGroup({ name: 'North', leaderId: 'a1' });

    expect(updates()).toEqual([['a1', { role: 'group_leader', group_id: 'g1' }]]);
  });

  it('puts the leader back in their old group when the trainers cannot be saved', async () => {
    (userService.findUsersByIds as Mock).mockResolvedValue([{ id: 't1', role: 'trainer' }]);
    (groupTrainerRepository.insertGroupTrainers as Mock).mockRejectedValue(new Error('write failed'));

    await expect(
      groupService.createGroup({ name: 'North', leaderId: 'a1', trainerIds: ['t1'] }),
    ).rejects.toThrow();

    expect(updates()).toEqual([
      ['a1', { role: 'group_leader', group_id: 'g1' }],
      ['a1', { role: 'agent', group_id: 'old-group' }],
    ]);
  });

  it('moves a new leader into an existing group and leaves the old leader in it as an agent', async () => {
    (groupRepository.findById as Mock).mockResolvedValue({ id: 'g1', leader_id: 'a0' });

    await groupService.updateGroup({ groupId: 'g1', data: { leader_id: 'a1' } });

    expect(updates()).toEqual([
      ['a0', { role: 'agent' }],
      ['a1', { role: 'group_leader', group_id: 'g1' }],
    ]);
  });

  it('sets a new leader when the account of the old one was deleted', async () => {
    (groupRepository.findById as Mock).mockResolvedValue({ id: 'g1', leader_id: 'deleted' });
    (userService.getUserById as Mock).mockImplementation(async (id: string) => (id === 'a1' ? agent : null));
    (userService.updateUser as Mock).mockImplementation(async ({ userId }: { userId: string }) => {
      if (userId === 'deleted') throw new UserNotFoundError();
    });

    await groupService.updateGroup({ groupId: 'g1', data: { leader_id: 'a1' } });

    expect(updates()).toEqual([['a1', { role: 'group_leader', group_id: 'g1' }]]);
    expect(groupRepository.updateGroup).toHaveBeenCalledWith('g1', { leader_id: 'a1' });
  });
});
