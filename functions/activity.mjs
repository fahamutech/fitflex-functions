// Activity & Progress Engine REST surface — member activities, goals and
// workouts.
import '../src/bootstrap/init.mjs';
import { requireAuth } from '../src/auth/jwt.mjs';
import { activityService, goalService, workoutService } from '../src/bootstrap/services.mjs';

const created = new Date().toISOString();

function send(res, result) {
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result);
}

export const myActivities = {
  created, method: 'get', path: '/me/activities',
  description: 'Member: own activities, newest first. Optional ISO `from`/`to` (default last 90 days, max 366).',
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await activityService.list(req.user.sub, req.query || {}))
};

export const logMyActivity = {
  created, method: 'post', path: '/me/activities',
  description: 'Member: record an activity. Source is manual (default), fitflex or device.',
  requestSample: { type: 'running', startedAt: '2026-09-24T06:00:00.000Z', durationMinutes: 32, distanceKm: 5.1 },
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => {
    const result = await activityService.log(req.user.sub, req.body || {});
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json(result);
  }
};

export const syncMyDeviceActivities = {
  created, method: 'post', path: '/me/device-activities',
  description: 'Member app: sync readings from this phone (step sensor) or a health platform. { records: [{ devicePlatform, externalId, type, startedAt, … deviceName? }] }. A day\'s steps: externalId steps:yyyy-mm-dd, type walking, steps, distanceKm? — one record per day across sources, the higher count, only ever going up. A workout (health platforms only): any other externalId, any activity type, durationMinutes, distanceKm?, calories? — upserted by (devicePlatform, externalId), private.',
  requestSample: { records: [{ devicePlatform: 'phone_sensor', externalId: 'steps:2026-09-24', type: 'walking', startedAt: '2026-09-23T21:00:00.000Z', steps: 4210 }] },
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await activityService.syncDevice(req.user.sub, req.body || {}))
};

export const recordMyRun = {
  created, method: 'post', path: '/me/activities/runs',
  description: 'Member app: save a run recorded with GPS. { type: running, segments: [[[lat, lng, altitudeM, timeMs, accuracyM], …], …], notes?, steps? } — one segment per stretch between pauses; steps is what the phone counted during the run, kept as runSteps and never added to the day. Distance, moving time, splits, climb and estimated calories are worked out from the track.',
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => {
    const result = await activityService.recordRun(req.user.sub, req.body || {});
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json(result);
  }
};

export const myRunRoute = {
  created, method: 'get', path: '/me/activities/:id/route',
  description: 'Member: the GPS route of one of your own recorded runs. Private — never shown to trainers, gyms, companies or admins.',
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await activityService.route(req.user.sub, req.params.id))
};

export const deleteMyActivity = {
  created, method: 'delete', path: '/me/activities/:id',
  description: 'Member: delete an activity they recorded.',
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await activityService.remove(req.user.sub, req.params.id))
};

export const myGoals = {
  created, method: 'get', path: '/me/goals',
  description: 'Member: active and paused goals. Seeds the default goals the first time.',
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await goalService.list(req.user.sub))
};

export const createMyGoal = {
  created, method: 'post', path: '/me/goals',
  description: 'Member: create a goal. type steps|workouts|active_minutes|distance_km, period day|week|month|custom.',
  requestSample: { type: 'workouts', period: 'week', target: 4 },
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => {
    const result = await goalService.create(req.user.sub, req.body || {});
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json(result);
  }
};

export const updateMyGoal = {
  created, method: 'patch', path: '/me/goals/:id',
  description: 'Member: change a goal target, or pause/archive it.',
  requestSample: { status: 'archived' },
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await goalService.update(req.user.sub, req.params.id, req.body || {}))
};

export const checkInMyGoal = {
  created, method: 'post', path: '/me/goals/:id/check-in',
  description: 'Member: mark a coaching goal done now (counts toward this period).',
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await goalService.checkIn(req.user.sub, req.params.id))
};

export const undoMyGoalCheckIn = {
  created, method: 'post', path: '/me/goals/:id/check-in/undo',
  description: "Member: undo this period's latest \"done\" on a coaching goal.",
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await goalService.undoCheckIn(req.user.sub, req.params.id))
};

// ── Workouts ────────────────────────────────────────────────────────────────

export const workoutTemplates = {
  created, method: 'get', path: '/workouts/templates',
  description: 'Member: built-in workout templates to plan from.',
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => res.json(workoutService.templates())
};

export const myWorkouts = {
  created, method: 'get', path: '/me/workouts',
  description: 'Member: workouts, newest scheduled first. Optional `from`/`to` (YYYY-MM-DD) and `status`.',
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await workoutService.list(req.user.sub, req.query || {}))
};

export const planMyWorkout = {
  created, method: 'post', path: '/me/workouts',
  description: 'Member: plan a workout from { templateId, scheduledDate } or a custom { name, activityType, exercises, scheduledDate }.',
  requestSample: { templateId: 'tpl_upper_strength', scheduledDate: '2026-09-24' },
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => {
    const result = await workoutService.create(req.user.sub, req.body || {});
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json(result);
  }
};

export const myWorkout = {
  created, method: 'get', path: '/me/workouts/:id',
  description: 'Member: one workout with its exercises and sets.',
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await workoutService.get(req.user.sub, req.params.id))
};

export const startMyWorkout = {
  created, method: 'post', path: '/me/workouts/:id/start',
  description: 'Member: start a planned workout (idempotent while in progress).',
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await workoutService.start(req.user.sub, req.params.id))
};

export const saveMyWorkoutProgress = {
  created, method: 'patch', path: '/me/workouts/:id',
  description: 'Member: save logged sets and notes mid-session. { notes?, exercises: [{ id, notes?, workoutSets: [{ id, reps?, weight?, duration?, completed? }] }] }',
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await workoutService.saveProgress(req.user.sub, req.params.id, req.body || {}))
};

export const completeMyWorkout = {
  created, method: 'post', path: '/me/workouts/:id/complete',
  description: 'Member: finish a workout (same body as the progress save, plus optional durationMinutes). Records the Activity.',
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await workoutService.complete(req.user.sub, req.params.id, req.body || {}))
};

export const myWorkoutFeedback = {
  created, method: 'post', path: '/me/workouts/:id/feedback',
  description: 'Member: how a finished workout went. { rating?: too_easy|just_right|too_hard, exercises?: [{ id, reason: didnt_enjoy|couldnt_perform|equipment_unavailable|null }] }. Used to shape their next plan.',
  requestSample: { rating: 'just_right' },
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await workoutService.feedback(req.user.sub, req.params.id, req.body || {}))
};

export const skipMyWorkout = {
  created, method: 'post', path: '/me/workouts/:id/skip',
  description: 'Member: skip a workout that has not been completed.',
  onGuard: requireAuth('member'),
  onRequest: async (req, res) => send(res, await workoutService.skip(req.user.sub, req.params.id))
};
