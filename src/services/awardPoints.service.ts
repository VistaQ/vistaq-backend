import coachingSessionRepository from '@src/repositories/coachingSession.repository';
import pointActivityTypeRepository from '@src/repositories/pointActivityType.repository';
import pointConfigRepository from '@src/repositories/pointConfig.repository';
import pointTransactionRepository from '@src/repositories/pointTransaction.repository';
import type { PointCategory } from '@src/types/agentPoints.types';
import type { IStreamChange } from '@src/types/stream.types';
import { handleServiceError } from '@src/utils/errorHandlers';
import { logError, logWarning } from '@src/utils/logger';

/******************************************************************************
                            Types
******************************************************************************/

interface IPendingAward {
  activity: string;
  userId: string;
  subjectId: string;
  subjectLabel?: string;
  hours?: number;
}

export interface IAwardOutcome {
  activity?: string;
  points: number;
  /** Set only when the change earned nothing. */
  reason?: string;
}

const COACHING_TYPE_ACTIVITY: Record<string, string> = {
  individual_coaching: 'coaching_individual_attended',
  group_coaching: 'coaching_group_attended',
  peer_circles: 'coaching_peer_circles_attended',
  seminar_attended: 'seminar_attended',
};

const HOUR_MS = 60 * 60 * 1000;

/******************************************************************************
                            Activity detection
******************************************************************************/

// Ported from the award-points edge function: one activity per change, in
// this order, so an update that sets an appointment and closes a sale at once
// awards only the appointment, as before.
export function detectProspectActivity(change: IStreamChange): string | null {
  if (change.eventName === 'REMOVE') return 'prospect_deleted';
  if (change.eventName === 'INSERT') return 'prospect_created';

  const before = change.oldImage ?? {};
  const after = change.newImage ?? {};
  if (
    before.appointment_status !== 'scheduled' &&
    after.appointment_status === 'scheduled'
  ) {
    return 'appointment_set';
  }
  if (
    before.appointment_status !== 'done' &&
    after.appointment_status === 'done'
  ) {
    return 'sales_meeting';
  }
  if (!before.sales_completed_at && after.sales_completed_at) {
    return 'sale_closed';
  }
  return null;
}

export function isAttendanceJoin(change: IStreamChange): boolean {
  if (change.newImage?.status !== 'joined') return false;
  return (
    change.eventName === 'INSERT' ||
    (change.eventName === 'MODIFY' && change.oldImage?.status !== 'joined')
  );
}

/** Whole hours, rounded up; null when the dates are unusable or not increasing. */
export function sessionHours(
  startDate: string,
  endDate: string,
): number | null {
  const start = Date.parse(startDate);
  const end = Date.parse(endDate);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return null;
  return Math.ceil((end - start) / HOUR_MS);
}

/******************************************************************************
                            AwardPointsService
******************************************************************************/

const nothing = (reason: string, activity?: string): IAwardOutcome => ({
  activity,
  points: 0,
  reason,
});

class AwardPointsService {
  async handleProspectChange(change: IStreamChange): Promise<IAwardOutcome> {
    try {
      const activity = detectProspectActivity(change);
      if (!activity) return nothing('no activity');

      const row =
        (change.eventName === 'REMOVE' ? change.oldImage : change.newImage) ??
        {};
      if (typeof row.agent_id !== 'string' || typeof row.id !== 'string')
        return nothing('incomplete record', activity);

      return await this.award({
        activity,
        userId: row.agent_id,
        subjectId: row.id,
        subjectLabel:
          typeof row.prospect_name === 'string' ? row.prospect_name : undefined,
      });
    } catch (error) {
      return handleServiceError(
        'AwardPointsService.handleProspectChange',
        error,
      );
    }
  }

  async handleAttendanceChange(change: IStreamChange): Promise<IAwardOutcome> {
    try {
      if (!isAttendanceJoin(change)) return nothing('no activity');
      const row = change.newImage ?? {};
      if (
        typeof row.agent_id !== 'string' ||
        typeof row.id !== 'string' ||
        typeof row.session_id !== 'string'
      ) {
        return nothing('incomplete record');
      }

      const session = await coachingSessionRepository.findById(row.session_id);
      if (!session) return nothing('session not found');
      const activity = COACHING_TYPE_ACTIVITY[session.coaching_type];
      const hours = sessionHours(session.start_date, session.end_date);
      if (!activity || hours === null) {
        const reason = activity ? 'invalid duration' : 'unknown coaching type';
        logWarning('coaching_points_skipped', {
          reason,
          coachingType: session.coaching_type,
          sessionId: session.id,
          recordId: row.id,
        });
        return nothing(reason, activity);
      }

      // The attendance row is the subject, so each attendee of a session gets
      // their own award.
      return await this.award({
        activity,
        userId: row.agent_id,
        subjectId: row.id,
        subjectLabel: session.title,
        hours,
      });
    } catch (error) {
      return handleServiceError(
        'AwardPointsService.handleAttendanceChange',
        error,
      );
    }
  }

  private async award(pending: IPendingAward): Promise<IAwardOutcome> {
    try {
      const { activity } = pending;
      const [activityType, config] = await Promise.all([
        pointActivityTypeRepository.findByName(activity),
        pointConfigRepository.findByActivity(activity),
      ]);
      if (!activityType || !config) {
        logError('points_not_configured', undefined, {
          activity,
          recordId: pending.subjectId,
        });
        return nothing('no points set', activity);
      }

      let points = config.points * (pending.hours ?? 1);
      if (activity === 'prospect_deleted') {
        const guards = await pointTransactionRepository.findGuards(
          pending.subjectId,
        );
        const awarded = guards
          .filter((guard) => guard.subject_type === 'prospect')
          .reduce((sum, guard) => sum + guard.points, 0);
        if (awarded <= 0) return nothing('no points to take back', activity);
        points = -awarded;
      }

      const isFirstAward = await pointTransactionRepository.awardOnce({
        user_id: pending.userId,
        activity,
        category: config.category as PointCategory,
        points,
        subject_type: activityType.subject_type,
        subject_id: pending.subjectId,
        subject_label: pending.subjectLabel,
      });
      return isFirstAward
        ? { activity, points }
        : nothing('already awarded', activity);
    } catch (error) {
      return handleServiceError('AwardPointsService.award', error);
    }
  }
}

/******************************************************************************
                                Export
******************************************************************************/

export const awardPointsService = new AwardPointsService();
export default awardPointsService;
