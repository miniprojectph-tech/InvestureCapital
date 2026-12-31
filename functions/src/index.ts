import { onSchedule } from "firebase-functions/v2/scheduler";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db } from "./init";
import { loadCompPlan, processPlacementsForUser } from "./compplan";

// Game functions live in their own module.
export { castLine, claimQuest, claimDailyEnergy, claimDailyGameBonus, redeemReward, fishOfTheHour, weeklyReef } from "./game";

// Dragon Spire slot.
export { slotDayStart, slotSpin, slotSimulate, adminArmGrand, adminSetSlotPots, adminSlotPlayerSpins } from "./slot";
export { adminSetPoints } from "./admin-points";

// Color Game callables.
export { placeColorBet, resolveColorRound, adminAdjustColorJackpot, adminSetColorJackpotColor, adminSetColorJackpotConfig } from "./colorgame";

// Community chat: admin + join-date mirrors for RTDB rules, and storage stats.
// (History is kept forever — there is no pruning job.)
export { ensureCommunityAdmin, ensureCommunityMember, updateCommunityStats, refreshCommunityStats, updateOnlineCount, adminSetCommunityActive, onPlatformSettingsWritten, onUserCreatedWelcome, tlMembers, onInboxMemberMessage, onDmMessage, expireOldPins } from "./community";

// Web Push: bell notices as pushes, the community digest, admin "run now", member test.
export { onNotificationPush, pushDigest, adminPushDigestNow, pushTestSelf, adminPushDevices, adminPushTest } from "./push";

// Help & FAQ: one-vote-per-member "was this helpful" counters.
export { faqVote } from "./faq";
// Masterlist: prepared monthly lists (masked for members), admin entries and import.
export { masterlistSync, adminMasterlistSave, adminMasterlistDelete, adminMasterlistRebuild } from "./masterlist";

// Admin only: delete a member's account (members can't delete their own).
export { adminDeleteMember, adminResetMemberPassword, adminSetJoinedAt } from "./account";

// Bans and sign-up protection.
export { getBanNotice, checkSignup, recordSession, adminBanMember, adminUnbanMember, adminDismissFlag, adminLiftIpBan, liftExpiredBans, adminEditBanNote, adminMemberLinks, adminBannedDevices } from "./moderation";

// Admin: member directory export (Excel / CSV), audited.
export { adminExportMembers } from "./members-export";
export { adminRedemptionsExport } from "./redemptionsExport";

// Weekly rankings: admin reset / remove a (test) player.
export { adminResetRankings, adminRemoveFromRanking } from "./rankings";

// Compensation plan: placement activation (commissions + Fast-Start) and
// read-only downline stats for the Referrals page.
export {
  activatePlacement,
  adminAdvancePlacement,
  adminSetPlacementStart,
  adminChangePlacementTerm,
  adminCancelPlacement,
  adminResetMember,
  adminPaySkippedCommission,
  adminResetEconomy,
  adminSetTestClock,
  adminSetUpline,
  adminPayMissingCommissions,
  tickTestClocks,
} from "./compplan";
export { getReferralStats } from "./referral-stats";
// Admin: add to / remove from a member's wallet with a typed tag (audited, member sees it).
export { adminAdjustWallet } from "./wallet-adjust";
// Christmas letter game (Community Room): daily letter, spares, gifts, load to send.
export { xmasCollect, xmasTrade, xmasRedeem, xmasSetLoadNumber, adminXmasSavePool, adminXmasLoadSent, xmasDropTick, xmasCatch, adminXmasDropNow, adminXmasSaveSchedule } from "./christmas";
export { nyTick, nyShot, nyTrade, nyPickSpot, adminNySaveSchedule, adminNyStartNow, adminNyEndRound, adminNySetGift, adminNyAddWinner, adminNyLockGifts, adminNyClearTest, adminNyRevealTest, adminNyRushSave, adminNyRushStart, adminNyRushEnd, adminNyRushClearPractice } from "./newyear";
export { onWithdrawalWritten, requestWithdrawal, adminDecideWithdrawal, adminReleaseWithdrawals, adminDeleteWithdrawal, adminUndoRelease } from "./withdrawals";
export { adminPayoutMessageToday } from "./payoutMessage";
export { onPlacementQueued } from "./placementMessage";
export { adminInvestorTree } from "./investorTree";
export { adminTeamList, adminTeamSet, adminActivity } from "./adminTeam";
export { refreshChatAccess, adminChatLockStats, chatLockOptions, startTlChat } from "./chatLock";
export { adminSaveEvent, adminSetEventStatus, adminAddEventSlots, claimEventSlots, onPlanRequestWritten, spinWheel, onUserCreatedForEvents } from "./events";

// Community Tongits (Phase 1): room + economy callables + stale-room reaper.
import { reapStaleTongitsRooms } from "./tongits";
import { expireEventReservations } from "./events";
export {
  createTongitsRoom,
  joinTongitsRoom,
  setTongitsReady,
  confirmTongitsChallenge,
  leaveTongitsRoom,
  cancelTongitsRoom,
} from "./tongits";

// Community Tongits (Phase 2): the game engine callables.
export {
  startTongitsGame,
  tongitsDraw,
  tongitsTakeDiscard,
  tongitsMeld,
  tongitsSapaw,
  tongitsDiscard,
  tongitsCall,
  tongitsFightRespond,
  enforceTongitsTimeout,
  tongitsPlayAgain,
  splitTongitsJackpot,
  tongitsPostGameRespond,
  tongitsResolvePostGame,
  tongitsIdleAction,
} from "./tongits-game";

/**
 * Hourly economy tick: credits every completed payout cycle on each member's
 * placements (capital + Locked-In Bonus on the final one), pays Leadership
 * Bonuses, posts daily accrual notices, and reaps stale Tongits rooms.
 */
async function runMaintenance(): Promise<{
  usersScanned: number;
  usersUpdated: number;
  payouts: number;
  plansCompleted: number;
}> {
  const now = Date.now();
  const cfg = await loadCompPlan();

  // Reap abandoned Tongits rooms (refunding any locked stakes).
  try {
    const reaped = await reapStaleTongitsRooms(now);
    if (reaped > 0) logger.info(`reaped ${reaped} stale Tongits room(s)`);
  } catch (err) {
    logger.error("reapStaleTongitsRooms failed", err);
  }

  // Event slot reservations whose hold ran out go back to the pool.
  try {
    const expired = await expireEventReservations(now);
    if (expired > 0) logger.info(`released ${expired} expired event reservation(s)`);
  } catch (err) {
    logger.error("expireEventReservations failed", err);
  }

  // Only the placements field is needed to know who has an active plan; each member's
  // payout step re-reads their record inside its own transaction.
  const usersSnap = await db.collection("users").select("placements").get();
  const withPlans = usersSnap.docs.filter((d) => {
    const placements = d.data().placements as unknown[] | undefined;
    return Array.isArray(placements) && placements.length > 0;
  });
  let usersUpdated = 0;
  let payouts = 0;
  let plansCompleted = 0;
  let failed = 0;
  const run = async (uid: string) => {
    const r = await processPlacementsForUser(uid, cfg, now);
    if (r.payouts > 0 || r.completed > 0 || r.notified) usersUpdated++;
    payouts += r.payouts;
    plansCompleted += r.completed;
  };

  // A few members at a time: each member is still one transaction, so a payout can't be
  // credited twice; the shared counters are only touched between awaits. Members who share
  // an upline can collide when their plans finish together (the upline's record is read
  // inside the transaction) — those are retried one by one afterwards.
  const retry: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < withPlans.length) {
      const uid = withPlans[next++].id;
      try {
        await run(uid);
      } catch {
        retry.push(uid);
      }
    }
  };
  await Promise.all(Array.from({ length: MAINTENANCE_CONCURRENCY }, worker));
  for (const uid of retry) {
    try {
      await run(uid);
    } catch (err) {
      failed++;
      logger.error(`maintenance failed for user ${uid}`, err);
    }
  }

  logger.info("maintenance run complete", { usersScanned: usersSnap.size, withPlans: withPlans.length, usersUpdated, payouts, plansCompleted, retried: retry.length, failed, ms: Date.now() - now });
  return { usersScanned: usersSnap.size, usersUpdated, payouts, plansCompleted };
}

/** Members processed at the same time by the hourly payout run. */
const MAINTENANCE_CONCURRENCY = 20;
/** The payout run used to stop at the 60 s default and miss members (Dec 14, 2026). */
const MAINTENANCE_OPTS = { timeoutSeconds: 540, memory: "512MiB" as const };

export const dailyMaintenance = onSchedule({ schedule: "every 60 minutes", ...MAINTENANCE_OPTS }, async () => {
  await runMaintenance();
});

/** Admin-triggered manual run — same logic as the schedule, for testing without waiting an hour. */
export const runMaintenanceNow = onCall(MAINTENANCE_OPTS, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Sign in required.");
  }
  const callerSnap = await db.collection("users").doc(request.auth.uid).get();
  if (!callerSnap.exists || callerSnap.data()?.isAdmin !== true) {
    throw new HttpsError("permission-denied", "Admin role required.");
  }
  return runMaintenance();
});
