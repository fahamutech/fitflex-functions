// The trainer's own profile (/trainer/me and the self-service writes) carries
// the verified badge worked out from KYC, the same as members see it, not the
// stored column. Found in the 2026-12-06 trainer web run: after KYC approval
// the trainer's dashboard still said "Not verified yet".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTrainerService } from '../src/services/trainer-service.mjs';

const rows = [];
const trainers = {
  find: predicate => rows.find(predicate),
  filter: predicate => rows.filter(predicate),
  all: () => rows,
  update: (predicate, patch) => {
    const index = rows.findIndex(predicate);
    if (index < 0) return null;
    rows[index] = { ...rows[index], ...patch };
    return rows[index];
  },
  updateAsync: async (predicate, patch) => trainers.update(predicate, patch),
  upsertAsync: async (predicate, row) => {
    const index = rows.findIndex(predicate);
    if (index >= 0) rows[index] = row; else rows.push(row);
    return row;
  },
};

// A gate that knows which accounts have approved KYC.
const kycApproved = new Set();
const partnerGate = {
  isOperational: async userId => kycApproved.has(userId),
  operationalUserIds: async ids => new Set(ids.filter(id => kycApproved.has(id))),
  badgeTrainers: async list => list.map(t => ({ ...t, verified: kycApproved.has(t.userId) })),
};

const service = createTrainerService({
  trainers,
  gyms: { find: () => null },
  trainerBookings: { findAsync: async () => null },
  auditLog: { insert: () => {}, insertAsync: async () => {} },
  gymService: { slimGym: gym => gym, slimGymRef: gym => gym },
  partnerGate,
});

rows.push({ id: 'trn_badge', userId: 'usr_badge', displayName: 'Badge Trainer', status: 'active', verified: false, specialties: [] });

test('own profile is not verified while KYC is not approved', async () => {
  const me = await service.myProfile('usr_badge');
  assert.equal(me.trainer.verified, false);
});

test('own profile shows verified once KYC is approved, though the stored column is still false', async () => {
  kycApproved.add('usr_badge');
  const me = await service.myProfile('usr_badge');
  assert.equal(me.trainer.verified, true);
  assert.equal(rows[0].verified, false, 'the stored column is not rewritten');
});

test('a profile update answers with the same KYC badge', async () => {
  const updated = await service.updateProfile({ userId: 'usr_badge', body: { bio: 'New bio' } });
  assert.equal(updated.trainer.verified, true);
});
