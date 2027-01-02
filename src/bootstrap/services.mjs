// Composition root — every service is instantiated exactly once here with its
// dependencies injected, then imported by the thin REST modules in functions/.
import { createPartnerCentreService } from '../services/partner-centre-service.mjs';
import { partnerCentreOn, partnerSubscriptionSelfServiceOn, partnerBillingOn as pcBillingOn, partnerAddOnsOn as pcAddOnsOn, partnerAddOnsSelfServiceOn as pcAddOnsSelfServiceOn, partnerUsageOn as pcUsageOn, partnerBillingPaymentsOn as pcPaymentsOn } from '../shared/feature-flags.mjs';
import { createMobileMoneyService } from '../services/mobile-money-service.mjs';
import { createAzamPayClient, azampaySettings, azampayConfigProblem } from '../integrations/payments/azampay.mjs';
import { pageReturnTargets, pageReturnUrls } from '../shared/azampay-return.mjs';
import { promoteStartedSubscriptions } from '../shared/subscription-status.mjs';
import { sign as signJwt, verify as verifyJwt, registerAccountStatusLookup, signPurpose, verifyPurpose, invalidateAccountStatus, signSession } from '../auth/jwt.mjs';
import { createUatSignInService } from '../services/uat-sign-in-service.mjs';
import { verifyFirebasePassword } from '../auth/firebase-password.mjs';
import { createPinAuthService } from '../services/pin-auth-service.mjs';
import { createRegistrationService } from '../services/registration-service.mjs';
import { createOnboardingService } from '../services/onboarding-service.mjs';
import { createIdentifierChangeService } from '../services/identifier-change-service.mjs';
import { createAccountRecoveryService } from '../services/account-recovery-service.mjs';
import { randomUUID } from 'node:crypto';
import { verifyFirebaseIdToken, initFirebaseAdmin, getAdminAuth } from '../auth/firebase.mjs';
import { firebaseAdminConfigured } from '../shared/firebase-identity.mjs';
import { createAccountErasure } from '../infra/account-erasure-store-pg.mjs';
import { issue as issueQr } from '../auth/qr-token.mjs';
import { createCheckInService } from '../services/check-in-service.mjs';
import { createSettlementConfigService } from '../services/settlement-config-service.mjs';
import { createSettlementService } from '../services/settlement-service.mjs';
import { createSettlementWorkflowService } from '../services/settlement-workflow-service.mjs';
import { createPayoutEligibility } from '../services/payout-eligibility.mjs';
import { createGymPayoutOwner } from '../services/gym-payout-owner.mjs';
import { createSettlementViewService } from '../services/settlement-view-service.mjs';
import { createSettlementClawbackService } from '../services/settlement-clawback-service.mjs';
import { createRefundClawbackService } from '../services/refund-clawback-service.mjs';
import { createCheckinStatusService } from '../services/checkin-status-service.mjs';
import { createMemberManagementService } from '../services/member-management-service.mjs';
import { createIdentityService } from '../services/identity-service.mjs';
import { createGymService } from '../services/gym-service.mjs';
import { createTrainerService } from '../services/trainer-service.mjs';
import { createTrainerBookingService } from '../services/trainer-booking-service.mjs';
import { createSettingsService } from '../services/settings-service.mjs';
import { createAuthService, isConfiguredAdminEmail, approvalStatusForRole } from '../services/auth-service.mjs';
import { createIdentityLinkService } from '../services/identity-link-service.mjs';
import { createOrgMembershipService } from '../services/org-membership-service.mjs';
import { createInvitationService } from '../services/invitation-service.mjs';
import { createIdentifierService } from '../services/identifier-service.mjs';
import { createHrOrgConversionService } from '../services/hr-org-conversion-service.mjs';
import { partnerBillingProviderOn, partnerProviderInitiationOn, partnerProviderCheckoutOn, partnerProviderAdminOn, partnerProviderReconcileOn, partnerProviderAmountAttestedOn, partnerProviderAllocationPaused } from '../shared/feature-flags.mjs';
import { azampayPaymentsOn, azampayTrainerProductsOn, azampayShopOrdersOn, azampaySandboxSettlesOn, azampaySandboxUnsignedCallbacksOn, azampayBankCheckoutOn, azampayCheckoutPageOn, scheduledRenewalsOn } from '../shared/feature-flags.mjs';
import { orgOnlySponsorsOn, identityFlag, trainerSessionOutcomesOn, vendorVatOn, eventsModuleOn } from '../shared/feature-flags.mjs';
import { createPgEventStore } from '../infra/event-store-pg.mjs';
import { createPaymentReferenceStore } from '../infra/payment-reference-store.mjs';
import { createLipaNambaService } from '../services/lipa-namba-service.mjs';
import { smsSender as plainSmsSender, emailSender } from '../infra/verification-senders.mjs';
import { createSmsProvider } from '../integrations/sms/provider.mjs';
import { createSmsService } from '../services/sms-service.mjs';
import { attachOrgMembershipSync } from './org-membership-hooks.mjs';
import { attachGymOwnershipSync } from './gym-ownership-hooks.mjs';
import { registerOrgMembershipLookup } from '../auth/org-authz.mjs';
import { createSubscriptionService } from '../services/subscription-service.mjs';
import { createAccountService } from '../services/account-service.mjs';
import { TERMINAL as ORDER_TERMINAL_STATUSES } from '../shared/order-lifecycle.mjs';
import { createGymPaymentQrService } from '../services/gym-payment-qr-service.mjs';
import { createStravaService } from '../services/strava-service.mjs';
import { createStravaStore } from '../infra/strava-store-pg.mjs';
import { stravaConfig } from '../shared/strava.mjs';
import { createGymPassSaleService } from '../services/gym-pass-sale-service.mjs';
import { createGymCashBookService } from '../services/gym-cash-book-service.mjs';
import { createGymPlanSalesService } from '../services/gym-plan-sales-service.mjs';
import { createGymPlanStatementService } from '../services/gym-plan-statement-service.mjs';
import { createGymParcelService } from '../services/gym-parcel-service.mjs';
import { createOperatorService } from '../services/operator-service.mjs';
import { createOwnerGymService } from '../services/owner-gym-service.mjs';
import { createOwnerStaffService, GYM_STAFF_ACL_SCOPES } from '../services/owner-staff-service.mjs';
import { createAdminMemberService } from '../services/admin-member-service.mjs';
import { createAdminPaymentService } from '../services/admin-payment-service.mjs';
import { createAdminOwnerService } from '../services/admin-owner-service.mjs';
import { createAdminApprovalService } from '../services/admin-approval-service.mjs';
import { createFinanceService } from '../services/finance-service.mjs';
import { createInvoiceService } from '../services/invoice-service.mjs';
import { createPortalUserService } from '../services/portal-user-service.mjs';
import { createTrainerEngagementService } from '../services/trainer-engagement-service.mjs';
import { createTermsService } from '../services/terms-service.mjs';
import { createPgShopOrderStore } from '../infra/shop-order-store-pg.mjs';
import { createPgVendorStockStore } from '../infra/vendor-stock-store-pg.mjs';
import { createPgVendorSaleStore } from '../infra/vendor-sale-store-pg.mjs';
import { createVendorSaleService } from '../services/vendor-sale-service.mjs';
import { createPgVendorImportStore } from '../infra/vendor-import-store-pg.mjs';
import { createVendorImportService } from '../services/vendor-import-service.mjs';
import { createPgVendorRefundStore } from '../infra/vendor-refund-store-pg.mjs';
import { createVendorRefundService } from '../services/vendor-refund-service.mjs';
import { createPgVendorPurchaseStore } from '../infra/vendor-purchase-store-pg.mjs';
import { createVendorPurchaseService } from '../services/vendor-purchase-service.mjs';
import { createPgVendorCustomerStore } from '../infra/vendor-customer-store-pg.mjs';
import { createVendorCustomerService } from '../services/vendor-customer-service.mjs';
import { createPgVendorBuyerRefStore } from '../infra/vendor-buyer-ref-store-pg.mjs';
import { createPgVendorTaxStore } from '../infra/vendor-tax-store-pg.mjs';
import { createVendorTaxService } from '../services/vendor-tax-service.mjs';
import { createPgVendorDocumentStore } from '../infra/vendor-document-store-pg.mjs';
import { createVendorDocumentService } from '../services/vendor-document-service.mjs';
import { renderDocumentHtml, renderDocumentsHtml } from '../shared/vendor-document-html.mjs';
import { renderDocumentPdf } from '../shared/vendor-document-pdf.mjs';
import { createShopReconciliationService } from '../services/shop-reconciliation-service.mjs';
import { createProductStatsRecomputeService } from '../services/product-stats-recompute-service.mjs';
import { createPgProductCodeStore } from '../infra/product-code-store-pg.mjs';
import { createShopService, STAFF_ROLES as VENDOR_STAFF_ROLES, STAFF_PERMISSIONS as VENDOR_STAFF_PERMISSIONS } from '../services/shop-service.mjs';
import { createGymReviewService } from '../services/gym-review-service.mjs';
import { createTrainerReviewService } from '../services/trainer-review-service.mjs';
import { createWhatsAppService } from '../services/whatsapp-service.mjs';
import { createFavoriteService } from '../services/favorite-service.mjs';
import { createActivityService } from '../services/activity-service.mjs';
import { createGoalService } from '../services/goal-service.mjs';
import { createWorkoutService } from '../services/workout-service.mjs';
import { createPartnerNotifier } from '../services/partner-notifier.mjs';
import { createSecurityEventService } from '../services/security-event-service.mjs';
import { createSecurityIncidentService } from '../services/security-incident-service.mjs';
import { webCheckinAlertsOn, securityIncidentReportsOn, securityReportMaxPerDay } from '../shared/feature-flags.mjs';
import { loyaltyFlags, loyaltyOn, loyaltyAutoEnableOn } from '../shared/feature-flags.mjs';
import { createLoyaltyEnablementService } from '../services/loyalty-enablement-service.mjs';
import { createLoyaltyAutoEnableService } from '../services/loyalty-auto-enable-service.mjs';
import { attachLoyaltyAutoEnable } from './loyalty-auto-enable-hook.mjs';
import { createLoyaltyCampaignService } from '../services/loyalty-campaign-service.mjs';
import { createLoyaltyLifecycleService } from '../services/loyalty-lifecycle-service.mjs';
import { createLoyaltyStampService } from '../services/loyalty-stamp-service.mjs';
import { createLoyaltyEnrolmentService } from '../services/loyalty-enrolment-service.mjs';
import { createLoyaltyReconcileService } from '../services/loyalty-reconcile-service.mjs';
import { createLoyaltyVisitService } from '../services/loyalty-visit-service.mjs';
import { createLoyaltyAttributionService } from '../services/loyalty-attribution-service.mjs';
import { createLoyaltyRedemptionService } from '../services/loyalty-redemption-service.mjs';
import { createLoyaltyRedemptionCaseService } from '../services/loyalty-redemption-case-service.mjs';
import { reportRedemptionConfig } from '../shared/loyalty-redemption-config.mjs';
import { partnerPlansOn as partnerPlansSwitchOn, partnerUsageOn as partnerUsageSwitchOn, partnerBillingJobsOn as partnerBillingJobsSwitchOn, partnerCostsOn as partnerCostsSwitchOn } from '../shared/feature-flags.mjs';
import { directoryPublicationBases, directoryReverifyMonths, gymActivationOn, gymCashBookOn, gymClaimsOn, gymCustomPassesOn, gymDemandOn, gymDirectoryOn, gymImportOn, gymParcelsOn, gymPaymentQrOn } from '../shared/feature-flags.mjs';
import { lipaNambaPaymentsOn } from '../shared/feature-flags.mjs';
import { gymPlanSalesFrom, gymPlanSalesOn, gymPlanStatementsOn } from '../shared/feature-flags.mjs';
import { createTrainingPreferenceService } from '../services/training/training-preference-service.mjs';
import { createRecommendationEngine } from '../services/training/recommendation-engine.mjs';
import { createRulesRecommendationProvider } from '../services/training/rules-recommendation-provider.mjs';
import { createTrainingPlanService } from '../services/training/training-plan-service.mjs';
import { createWorkoutExerciseService } from '../services/training/workout-exercise-service.mjs';
import { createTrainerPlanService } from '../services/training/trainer-plan-service.mjs';
import { createExerciseAdminService } from '../services/training/exercise-admin-service.mjs';
import { createSocialService } from '../services/social-service.mjs';
import { createSocialReportTargets } from '../services/social-report-targets.mjs';
import { forgetReportsAbout } from '../services/social-report-erasure.mjs';
import { ugcReportsExtendedOn } from '../shared/feature-flags.mjs';
import { createUsernameService } from '../services/username-service.mjs';
import { createFriendInvitationService } from '../services/friend-invitation-service.mjs';
import { createGymPassService } from '../services/gym-pass-service.mjs';
import { createPgGymPassStore } from '../infra/gym-pass-store-pg.mjs';
import { createVerifiedContacts } from '../shared/verified-contacts.mjs';
import { createTrainerClientService } from '../services/trainer-client-service.mjs';
import { createGymSharingService } from '../services/gym-sharing-service.mjs';
import { createChallengeService } from '../services/challenge-service.mjs';
import { createChallengeRewardService } from '../services/challenge-reward-service.mjs';
import { createAnalyticsService } from '../services/analytics-service.mjs';
import { createNotificationService } from '../services/notification-service.mjs';
import { getMessaging } from 'firebase-admin/messaging';
import { createCorporateService } from '../services/corporate-service.mjs';
import { createB2BService } from '../services/b2b-service.mjs';
import { createB2BMemberRequestService } from '../services/b2b-member-request-service.mjs';
import { createB2BProgramService } from '../services/b2b-program-service.mjs';
import { createB2BConsumptionService } from '../services/b2b-consumption-service.mjs';
import { createB2BBillingService } from '../services/b2b-billing-service.mjs';
import { createB2BCollectionsService } from '../services/b2b-collections-service.mjs';
import { createB2BAnalyticsService } from '../services/b2b-analytics-service.mjs';
import { createOpsService } from '../services/ops-service.mjs';
import { registerB2BJobs } from '../services/b2b-jobs.mjs';
import { createB2BWatchService } from '../services/b2b-watch-service.mjs';
import { createB2BBeneficiaryImportService } from '../services/b2b-beneficiary-import-service.mjs';
import { createB2BLifecycleService } from '../services/b2b-lifecycle-service.mjs';
import { createSegmentService } from '../services/segment-service.mjs';
import { createCampaignService } from '../services/campaign-service.mjs';
import { createTemplateService } from '../services/template-service.mjs';
import { createDeliveryService } from '../services/delivery-service.mjs';
import { createCommunicationPreferenceService } from '../services/communication-preference-service.mjs';
import { createWhatsAppChannelService } from '../services/whatsapp-channel-service.mjs';
import { createCommunicationHistoryService } from '../services/communication-history-service.mjs';
import { createAutomationService } from '../services/automation-service.mjs';
import { createCommunicationAnalyticsService } from '../services/communication-analytics-service.mjs';
import { createCommunicationAccess } from '../services/communication-access.mjs';
import { whatsappParameter } from '../shared/message-render.mjs';
import { createWhatsAppServiceMessages } from '../services/whatsapp-service-messages.mjs';
import { createWhatsAppProvider } from '../integrations/whatsapp/provider.mjs';
import { createPartnerKycService } from '../services/partner-kyc-service.mjs';
import { createPartnerProgressService } from '../services/partner-progress-service.mjs';
import { createPartnerGate } from '../services/partner-gate.mjs';
import { createRefundService } from '../services/refund-service.mjs';
import { createHeldPaymentsService } from '../services/held-payments-service.mjs';
import { heldPaymentsWorklistOn } from '../shared/feature-flags.mjs';
import { programmesCatalogueOn } from '../shared/feature-flags.mjs';
import { createProgrammeService } from '../services/training/programme-service.mjs';
import { createProgrammeCheckinService } from '../services/training/programme-checkin-service.mjs';
import { createKpiTargetService } from '../services/kpi-target-service.mjs';
import { createPartnerPlanService } from '../services/partner-plan-service.mjs';
import { createPartnerCommercialService } from '../services/partner-commercial-service.mjs';
import { createPartnerBillingService } from '../services/partner-billing-service.mjs';
import { createPartnerBillingLifecycle } from '../services/partner-billing-lifecycle.mjs';
import { createPartnerAddOnService } from '../services/partner-addon-service.mjs';
import { createPartnerUsageService } from '../services/partner-usage-service.mjs';
import { createPartnerCostService } from '../services/partner-cost-service.mjs';
import { createPartnerRetentionService } from '../services/partner-retention-service.mjs';
import { createPartnerProviderPaymentService } from '../services/partner-provider-payment-service.mjs';
import { createPartnerLookupService } from '../services/partner-lookup-service.mjs';
import { createPartnerObservationService } from '../services/partner-observation-service.mjs';
import { createPartnerIntelligenceService } from '../services/partner-intelligence-service.mjs';
import { createPartnerShadowService } from '../services/partner-shadow-service.mjs';
import { exerciseById } from '../shared/exercise-library.mjs';
import { createTierHolders } from '../services/tier-holders.mjs';
import { createB2BFinanceService } from '../services/b2b-finance-service.mjs';
import { createCompanyDirectory } from '../services/company-directory.mjs';
import { createB2BEngagementAccess } from '../services/b2b-engagement-access.mjs';
import { createTrainerSettlementService } from '../services/trainer-settlement-service.mjs';
import { createVendorSettlementService } from '../services/vendor-settlement-service.mjs';
import { createVendorReportService } from '../services/vendor-report-service.mjs';
import { createPgVendorReportStore } from '../infra/vendor-report-store-pg.mjs';
import { vendorStockLedgerOn, vendorWalkInSalesOn, vendorCustomersOn, vendorPurchasesOn } from '../shared/feature-flags.mjs';
import { createB2BSponsorRefundService } from '../services/b2b-sponsor-refund-service.mjs';
import { createModerationGate } from '../services/moderation-gate.mjs';
import { createEntityResolver } from '../services/promotion-entities.mjs';
import { createModerationService } from '../services/moderation-service.mjs';
import { createPromotionService } from '../services/promotion-service.mjs';
import { createShopBannerService } from '../services/shop-banner-service.mjs';
import { createFlashSaleService } from '../services/flash-sale-service.mjs';
import { createPgFlashSaleStore } from '../infra/flash-sale-store-pg.mjs';
import { createPgShopBannerStore } from '../infra/shop-banner-store-pg.mjs';
import { createJobGate, createPartnerMediaService } from '../services/partner-media-service.mjs';
import { createPgPartnerMediaStore } from '../infra/partner-media-store-pg.mjs';
import { orgAuthzMode } from '../shared/feature-flags.mjs';
import { createDiscoveryService } from '../services/discovery-service.mjs';
import { createShopHomeService } from '../services/shop-home-service.mjs';
import { createShopPreferenceService } from '../services/shop-preference-service.mjs';
import { createPgShopPreferenceStore, forgetShopPreference } from '../infra/shop-preference-store-pg.mjs';
import { signServedToken } from '../auth/promotion-token.mjs';
import { createPromotionEventsService } from '../services/promotion-events-service.mjs';
import { createWebsiteIntakeService } from '../services/website-intake-service.mjs';
import { createAcquisitionService } from '../services/acquisition-service.mjs';
import { acquisitionGatewayOn } from '../shared/feature-flags.mjs';
import { createPromotionAnalyticsService } from '../services/promotion-analytics-service.mjs';
import { createZebraDocumentStore, createZebraPublicStore } from '../infra/storage-client.mjs';
import { createPgPartnerDocumentFiles } from '../infra/partner-document-files-pg.mjs';
import { createPgEventCatalogueStore } from '../infra/event-catalogue-store-pg.mjs';
import { createEventsOrganizerService } from '../services/events-organizer-service.mjs';
import { createEventsAdminService } from '../services/events-admin-service.mjs';
import { createEventsDiscoveryService } from '../services/events-discovery-service.mjs';
import { createEventsRegistrationService } from '../services/events-registration-service.mjs';
import { createEventsRosterService } from '../services/events-roster-service.mjs';
import { createEventsPaymentService, eventOutcomeOf } from '../services/events-payment-service.mjs';
import { createEventsRefundService } from '../services/events-refund-service.mjs';
import { createPgEventMoneyStore } from '../infra/event-money-store-pg.mjs';
import { eventsPaymentsManualOn, eventsPaymentsAzampayOn } from '../shared/feature-flags.mjs';
import { eventTicketKeyRing, eventsRefundTargetDays } from '../shared/events-config.mjs';
import { eventsMaxParticipantsPerOrder, eventsConsentTextVersion } from '../shared/events-config.mjs';
import { registerOrganizerLookup } from '../auth/events-authz.mjs';
import { registerApiClientStore } from '../auth/organizer-api-auth.mjs';
import { createEventsOpsService } from '../services/events-ops-service.mjs';
import { createEventsSyncService } from '../services/events-sync-service.mjs';
import { createEventsIntegrationsService } from '../services/events-integrations-service.mjs';
import { createEventsWebhookService } from '../services/events-webhook-service.mjs';
import { createEventsResultsService } from '../services/events-results-service.mjs';
import { eventsResultsOn, eventsRunsOn, eventsRewardsOn, eventsMedalArtOn, eventsResultsPublicOn } from '../shared/feature-flags.mjs';
import { createEventsRewardService } from '../services/events-reward-service.mjs';
import { createEventsMedalService } from '../services/events-medal-service.mjs';
import { createEventsAwardService } from '../services/events-award-service.mjs';
import { eventsAwardBatch } from '../shared/events-config.mjs';
import { createEventsRunLinkService } from '../services/events-run-link-service.mjs';
import { eventsRunDistanceToleranceBps, eventsRunLinkMaxDaysAfter, eventsResultsImportMaxRows, eventsResultsDisputeDefaultHours, eventsResultsPushMax, eventsResultsConsentVersions } from '../shared/events-config.mjs';
import { webhookKeyRing } from '../shared/webhook-signing.mjs';
import { eventsKitOpsOn, eventsOrganizerApiOn, eventsWebhooksOn } from '../shared/feature-flags.mjs';
import { eventsKitOfflineOn, eventsWaitlistOn, eventsAnalyticsOn } from '../shared/feature-flags.mjs';
import { createEventsAnalyticsService } from '../services/events-analytics-service.mjs';
import { createEventsRetentionService } from '../services/events-retention-service.mjs';
import { eventsDeletedUserAnonymiseDays } from '../shared/events-config.mjs';
import { createEventsWaitlistService } from '../services/events-waitlist-service.mjs';
import { eventsWaitlistOfferHours, eventsWaitlistMinOfferMinutes, eventsWaitlistMaxActivePerUser, eventsWaitlistMaxQueue, eventsWaitlistMaxLapses, eventsWaitlistQuietHours, eventsWaitlistKeepDays } from '../shared/events-config.mjs';
import { createEventsKitOfflineService } from '../services/events-kit-offline-service.mjs';
import { eventsOfflineSessionHours, eventsOfflineMaxDevices, eventsOfflineMaxPerUser, eventsOfflineMaxRows, eventsOfflineSyncBatch, eventsOfflineMaxPending, eventsOfflineMaxStoredScans, eventsOfflineClockToleranceSeconds, eventsOfflineMinDeskBuild, eventsOfflineScanKeepDays, eventsOfflineMaxBibRange } from '../shared/events-config.mjs';
import { setApiErrorSink } from '../shared/events-api-error.mjs';
import { eventsWebhookPerHostBatch, eventsAnalyticsKeepDays, eventsAlertRules, eventsManualConfirmSlaHours, eventsRetentionMonths } from '../shared/events-config.mjs';
import {
  eventsApiTokenTtlSeconds, eventsApiMaxClients, eventsApiDefaultRate, eventsApiAllowlist, eventsWebhookMaxEndpoints, eventsWebhookTimeoutMs, eventsWebhookMaxAttempts,
  eventsWebhookBatch, eventsFeedLagSeconds, eventsExportMaxRows,
} from '../shared/events-config.mjs';
import { eventsFavouritesOn, eventsMoreTypesOn, eventsRegistrationOn, eventsPlaceHandoverOn, eventsClosingSoonHours, eventAutoCompleteGraceHours } from '../shared/feature-flags.mjs';
import { mustChangeStartCredential } from '../shared/credential-change.mjs';
import { createHeroImageService } from '../services/hero-image-service.mjs';
import { createPgHeroImageStore } from '../infra/hero-image-store-pg.mjs';
import { db } from '../infra/knex-store.mjs';
import { createKnowledgeStore } from '../assistant/knowledge/knowledge-store.mjs';
import { createKnowledgeRetrieval } from '../assistant/knowledge/knowledge-retrieval.mjs';
import { createKnowledgeAdminService } from '../assistant/knowledge/knowledge-admin-service.mjs';
import { createReviewWorkspace } from '../assistant/knowledge/review-workspace-service.mjs';
import { createReviewWorkspaceAi3a } from '../assistant/knowledge/review-workspace-ai3a.mjs';
import { createReviewWorkspaceAi3b, connectorBudget } from '../assistant/knowledge/review-workspace-ai3b.mjs';
import { ai3bWordingEntries } from '../assistant/planning/ai3b-customer-wording.mjs';
import { ai3b2WordingEntries } from '../assistant/planning/ai3b2-customer-wording.mjs';
import { ai3b3WordingEntries } from '../assistant/planning/ai3b3-customer-wording.mjs';
import { PRODUCT_REGISTER } from '../assistant/product-availability.mjs';
import { RUNTIME_CONTROL_NAMES, wireRuntimeProbes, resolveEnvironment } from '../assistant/runtime-controls.mjs';
import { createUsageAnalytics } from '../assistant/analytics/usage-analytics.mjs';
import { createKnowledgeTesterService, delegatedReader, TESTER_DELEGATION } from '../assistant/knowledge/knowledge-tester-service.mjs';
import knexFactory from 'knex';
import { createGymReferences } from '../infra/gym-references-pg.mjs';
import { createGymVisibility } from '../services/gym-visibility.mjs';
import { GYM_PURPOSES } from '../shared/gym-eligibility.mjs';
import { createGymCommerceGate } from '../services/gym-commerce-gate.mjs';
import { createGymStateService } from '../services/gym-state-service.mjs';
import { createGymDirectoryService } from '../services/gym-directory-service.mjs';
import { createGymClaimService } from '../services/gym-claim-service.mjs';
import { activatesHere, createGymActivationService } from '../services/gym-activation-service.mjs';
import { createGymDemandService } from '../services/gym-demand-service.mjs';
import { createGymImportService } from '../services/gym-import-service.mjs';
import { createPgTrainerOutcomeStore } from '../infra/trainer-outcome-store-pg.mjs';
import { createPgTrainerSlotStore } from '../infra/trainer-slot-store-pg.mjs';
import { createPersonalDetailsService } from '../services/personal-details-service.mjs';
import { forgetPersonDetails, readPersonDetails } from '../infra/person-details-store-pg.mjs';
import {
  moderationStates, moderationEvents, geoAreas, promotionCampaigns, promotions, promotionPlacements, placementConfigs,
  refunds,
  users, gyms, subscriptions, checkins, otps, auditLog, paymentRequests,
  trainers, trainerBookings, platformSettings, invoices, gymPayouts, gymOwners, webhookSeen,
  trainerEngagements, trainerSessions, products, shopOrders,
  marketplaceEnquiries, marketplaceNotifications, productReviews,
  gymReviews, trainerReviews,
  corporateAccounts, corporateEmployees, corporateBills,
  b2bOrganizations, b2bOrganizationUsers, b2bBeneficiaries, b2bPrograms, b2bBenefits,
  deviceTokens, notifications, activities, activityRoutes, goals, workouts,
  follows, friendInvitations, blocks, socialProfiles, socialGroups, socialGroupMembers, activityKudos, activityComments, activityViews, socialReports,
  memberUsernames, usernameReleases,
  trainerMemberRelationships, workoutPlans, trainingPlans, trainingExercises, programmes, programmeDayCompletions, gymMemberSharing, challenges, challengeParticipants,
  challengeTeams, challengeRewards,
  communicationPreferences, communicationCampaigns, communicationTemplates,
  partnerKycCases, partnerPeople, partnerDocuments, partnerChecks,
  partnerSettlementAccounts, partnerAgreements, partnerKycEvents,
} from './collections.mjs';

export { isConfiguredAdminEmail, approvalStatusForRole };
export {
  users, gyms, subscriptions, checkins, otps, auditLog, paymentRequests,
  trainers, trainerBookings, platformSettings, invoices, gymPayouts, gymOwners, webhookSeen,
  trainerEngagements, trainerSessions, products, shopOrders,
  marketplaceEnquiries, marketplaceNotifications, productReviews,
  gymReviews, trainerReviews,
  corporateAccounts, corporateEmployees, corporateBills,
};

// The key PINs (and portal start passwords) are mixed with before hashing. It
// must be set in production and never change afterwards, or every stored PIN
// stops matching. Null in production when unset: callers fail closed.
function pinPepper() {
  return process.env.PIN_PEPPER || (process.env.NODE_ENV === 'production' ? null : 'fitflex-dev-pin-pepper');
}

// requireAuth rejects tokens of suspended accounts (the JWT alone can't know).
// A suspended Person (FitFlex-level only) suspends every persona; a suspended
// persona never suspends the Person (invariant 30).
registerAccountStatusLookup(async id => {
  const user = await users.findByIdAsync(id);
  if (!user) {
    // S1: a portal user who was DELETED (remove() audits portal_user_deleted) is reported missing,
    // and requireAuth fails closed on it for portal staff tokens. An id with no row and no such
    // record keeps the old pass-through (existing behaviour; such a token cannot be minted in production).
    // FBS-1.0b A: gym staff an owner removed (gym_staff_removed) are reported the same way; requireAuth ends their
    // sessions only while STAFF_SESSION_REVOCATION is on.
    const deleted = await db('AuditLog').whereIn('action', ['portal_user_deleted', 'gym_staff_removed']).where({ target: id }).first('id');
    return deleted ? { status: null, missing: true } : null;
  }
  if (user.accountStatus === 'suspended') return 'suspended';
  // Sessions issued before this are over: the later of the profile's own cut-off
  // (a portal admin changed their start password) and the Person's (I7a: a PIN
  // reset or change).
  let validAfter = user.sessionsValidAfter ? +new Date(user.sessionsValidAfter) : null;
  if (user.personId) {
    const person = await db('Person').where({ id: user.personId }).first();
    if (person?.status === 'suspended') return 'suspended';
    if (person?.sessionsValidAfter) validAfter = Math.max(validAfter ?? 0, +new Date(person.sessionsValidAfter));
  }
  // Still on a start credential someone else chose (admin start password; gym staff
  // owner-chosen PIN while STAFF_PIN_CHANGE_REQUIRED is on): held to the change route.
  const passwordChangeRequired = mustChangeStartCredential(user);
  if (validAfter || passwordChangeRequired) {
    return {
      status: user.accountStatus ?? null,
      sessionsValidAfter: validAfter ? new Date(validAfter) : null,
      passwordChangeRequired,
    };
  }
  return user.accountStatus ?? null;
});

export const identityService = createIdentityService({ users });
// KYC enforcement for partners created from the enforcement start; existing ones are exempt.
export const partnerGate = createPartnerGate({ users, partnerKycCases });
/** What moderation keeps out of public lists (pending, rejected, suspended, hidden). */
export const moderationGate = createModerationGate({ states: moderationStates });
/** For a trainer or gym owner: is their own verification approved? Undefined for other roles. */
export const partnerVerifiedFor = async user => (
  ['trainer', 'gym_operator'].includes(user?.userType) ? partnerGate.isOperational(user.id) : undefined
);
const { resolveRequestUser, publicUserId } = identityService;

// A tier members still hold cannot be removed, renamed or switched off in Settings (409 tier_in_use).
export const settingsService = createSettingsService({ platformSettings, auditLog, tierHolders: createTierHolders({ db }), transaction: fn => db.transaction(fn) });
// partnerMediaService is defined further down; the follow-ups are only called later.
// R-03: a gym any table mentions (visits, invoices, payouts, owners, …) is never hard-deleted.
export const gymReferences = createGymReferences({ db });
export const gymService = createGymService({
  gyms, users, checkins, auditLog, gymReferences,
  onGymRemoved: gymId => partnerMediaService.purgeSubject('gym', gymId, { cause: 'gym_deleted' }),
});
// May a gym be used for a sale or a visit now? (gym directory Phase 1, R-05 and the commerce gate.)
// An owner account linked to the gym has an APPROVED KYC case (no exemption: used for gyms that began as listings).
const gymOwnerKycApproved = async (gym) => {
  const owners = (await users.filterByColumnAsync('userType', 'gym_operator'))
    .filter(o => (o.gymIds?.length ? o.gymIds : [o.gymId]).includes(gym.id));
  if (!owners.length) return false;
  const cases = await partnerKycCases.filterByColumnInAsync('userId', owners.map(o => o.id));
  return cases.some(c => c.partnerType === 'gym_owner' && c.status === 'approved');
};
// Reads the gym fresh from the database on every call. Owner KYC for a gym that began as a directory listing: an
// APPROVED case only, no exemption (a claim never grants eligibility).
export const gymGate = createGymCommerceGate({
  loadGym: id => gymService.loadById(id),
  ownerKycApproved: gymOwnerKycApproved,
});
// Gym directory Phase 1B: admin control of gym state and directory records (GYM_DIRECTORY, off by default).
export const gymStateService = createGymStateService({
  gyms, auditLog, gymService, enabled: gymDirectoryOn,
  ownerKycApproved: gymOwnerKycApproved, publicationCheckOf: (...a) => gymDirectoryService.publicationCheckOf(...a),
  // gymActivationService is defined later in this file; it's only called later.
  activationProblemsOf: gym => gymActivationService.problemsOf(gym),
});
// Gym directory Phase 2: the admin's tools for listings (permissions `directory` and `directory_manage`).
export const gymDirectoryService = createGymDirectoryService({ db, gyms, gymService, enabled: gymDirectoryOn, imageGate: createJobGate(), bases: directoryPublicationBases, months: directoryReverifyMonths });
// R-04: who may open a gym by id when it is not on the public list.
export const gymVisibility = createGymVisibility({ users, db, isPubliclyListed: g => gymService.isPubliclyListed(g) });
// Who is paid for a gym shared by several owners (GYM_PAYOUT_OWNER, dormant by default).
export const gymPayoutOwner = createGymPayoutOwner({ users, gyms, auditLog });
// Tells gym owners, staff and vendors what happens at their gym or shop (inbox + push).
export const partnerNotifier = createPartnerNotifier({
  usernames: { handleOf: userId => usernameService.handleOf(userId) }, users, gyms, trainers, subscriptions, paymentRequests, preferences: communicationPreferences,
  notify: (userId, message) => notificationService.notify(userId, message),
});
// Partner DOB slice 2 (docs/partner-dob-api.md): a person's own date of birth and gender on their Person.
export const personalDetailsService = createPersonalDetailsService({ db, auditLog, trainers });
export const trainerService = createTrainerService({
  trainers, gyms, trainerBookings, auditLog, gymService, partnerGate, gymGate,
  onGymRequest: request => partnerNotifier.gymTrainerRequest(request),
  // Partner DOB review L3: the declared date of birth goes once the Person has no personas left
  // (deleting only the profile leaves the trainer's account, so this usually keeps it).
  onTrainerRemoved: async prior => {
    // Partner media (functions#277 review M2): the profile's photo and logo go with it, whatever else fails.
    const purged = partnerMediaService.purgeSubject('trainer', prior?.id, { cause: 'trainer_profile_deleted' }).catch(err => err);
    const row = prior?.userId ? await db('User').where({ id: prior.userId }).first('personId') : null;
    await forgetPersonDetails(db, { personId: row?.personId || null });
    const result = await purged;
    if (result instanceof Error) throw result;
  },
});
export const trainerBookingService = createTrainerBookingService({
  trainerBookings, trainerSessions, trainers, gyms, users, auditLog, trainerService,
  subscriptions, paymentRequests, partnerGate, gymGate,
  // The Pass trainer discount only for a tier configured in Settings.
  getTierConfig: settingsService.getTierConfig,
  notify: (event, payload) => notificationService.notifyTrainerBooking(event, payload),
  // Phase B · B1a: no-show, admin no_show and `actions` (dormant unless TRAINER_SESSION_OUTCOMES).
  outcomesOn: trainerSessionOutcomesOn,
  // Outcome changes lock the statement and the booking, write conditionally and keep draft lines in step.
  outcomeStore: createPgTrainerOutcomeStore({ db }),
  // New bookings and revived sessions take the trainer slot's lock, so a slot is never held twice.
  slotStore: createPgTrainerSlotStore({ db }),
  // Sessions on a live trainer statement line, with that statement's status.
  statementLines: async (bookingIds) => {
    const rows = await db('TrainerSettlementLine as l').join('TrainerSettlement as s', 's.id', 'l.trainerSettlementId')
      .whereIn('l.bookingId', bookingIds).where('l.voided', false).whereNot('s.status', 'voided')
      .select('l.bookingId', 's.id as statementId', 's.status');
    return new Map(rows.map(r => [r.bookingId, { statementId: r.statementId, status: r.status }]));
  },
  // promotionEventsService is defined at the end of this file; this only runs later.
  onBookingConversion: ({ action, groupId, bookings }) => (action === 'credit' ? promotionEventsService.recordBooking(bookings) : promotionEventsService.reverseBooking(groupId)),
  // refundService is defined below; this only runs later.
  onRefundDue: ({ booking, reasonCode, actorId, role }) => refundService.raise({
    memberId: booking.memberId, kind: 'trainer_booking', sourceId: booking.id, paymentRequestId: booking.paymentRequestId,
    amountTzs: booking.amountTzs, currency: booking.currency || 'TZS', reasonCode,
    requestedBy: actorId, requestedRole: role, approved: true,
  }).then(out => out.refund || null),
  // A completed session may use a B2B trainer benefit; un-completing it gives the benefit back.
  // b2bConsumptionService is defined below; this only runs later.
  // The member paid the booking in full; once a sponsor covers it, that money goes back to the member.
  // A no-show uses the benefit as if the session happened (owner decision 2026-10-20).
  onStatusChanged: async ({ booking, from, actorId }) => {
    const happened = status => status === 'completed' || status === 'no_show';
    if (happened(booking.status)) {
      const used = await b2bConsumptionService.consumeTrainerSession({ booking });
      if (used.consumed) await b2bSponsorRefundService.onSessionConsumed({ booking, consumption: used.consumption });
      return used;
    }
    if (!happened(from)) return null;
    const released = await b2bConsumptionService.releaseForSource({ sourceType: 'trainer_booking', sourceId: booking.id, reason: `booking ${booking.status}`, actorId });
    if (released.released) await b2bSponsorRefundService.onSessionReleased({ booking, actorId });
    return released;
  },
});
export const trainerEngagementService = createTrainerEngagementService({
  trainerEngagements, trainers, users, trainerService,
  // notificationService is created further down; this only runs later.
  notify: (userId, message) => notificationService.notify(userId, message),
});
// Shop flash sales (SHOP_FLASH_SALES, Phase 2 slice 4; PRICING PATH): vendor proposals, staff approval
// (two-person), and the live sale prices the shop, the home and checkout read (`pricing`). The routes,
// the job and every pricing path check the flag; with it off no price changes.
export const flashSaleService = createFlashSaleService({
  store: createPgFlashSaleStore({ db }),
  partnerGate, moderationGate,
  // shopService is defined just below; this only runs later.
  notifyVendor: (vendorId, type, data) => shopService.notifyVendor(vendorId, type, data),
});
// Shop orders collected at a gym (GYM_PARCELS, off by default; docs/gym-parcels.md).
export const gymParcelService = createGymParcelService({
  db, enabled: gymParcelsOn, secret: process.env.JWT_SECRET || 'fitflex-dev-secret-change-me',
  // These are defined further down; they only run later.
  moveOrder: move => shopService.updateOrderStatus(move),
  gymGate: { check: (gymId, purpose) => gymGate.check(gymId, purpose) },
  notify: (userId, message) => notificationService.notify(userId, message),
  gymPeople: gymId => partnerNotifier.gymPeople(gymId, { scope: 'checkins' }),
  gymOwners: gymId => partnerNotifier.gymPeople(gymId, { ownersOnly: true }),
  gymsWithOwner: () => partnerNotifier.gymsWithOwner(),
  openGym: async gymId => (await gymService.listActiveAsync()).some(g => g.id === gymId) && !(await moderationGate.isBlocked('gym', gymId)),
});
export const shopService = createShopService({
  parcels: gymParcelService,
  products, shopOrders, users, auditLog, paymentRequests,
  // Reached lazily: the gate is defined further down and only runs at request time.
  gymGate: { check: (gymId, purpose) => gymGate.check(gymId, purpose) },
  flashSales: flashSaleService.pricing,
  onVendorSuspended: (vendorId, actorId) => flashSaleService.endForSuspendedVendor(vendorId, actorId),
  // Shop home slice 3: vendor "Based in" / "Delivers to" are checked against usable GeoAreas.
  geoAreas,
  // Stock reservation and cancellation are single database transactions.
  orderStore: createPgShopOrderStore({ db }),
  // Vendor tools · S1: stock ledger, cost price, reorder level (dormant behind VENDOR_TOOLS + VENDOR_STOCK_LEDGER).
  stockLedger: createPgVendorStockStore({ db }),
  // Vendor tools · S8: product barcodes (dormant behind VENDOR_TOOLS + VENDOR_STOCK_LEDGER + VENDOR_BARCODES).
  productCodes: createPgProductCodeStore({ db }),
  // Vendor tools · S2: pickup gym names and vendor-scoped buyer ids on vendor orders.
  gyms, buyerRefs: createPgVendorBuyerRefStore({ db }),
  requireVariantChoice: process.env.SHOP_REQUIRE_VARIANT === 'on',
  reservationTtlMinutes: Number(process.env.SHOP_RESERVATION_TTL_MINUTES) > 0 ? Number(process.env.SHOP_RESERVATION_TTL_MINUTES) : 48 * 60,
  onRefundDue: ({ order, amountTzs, reasonCode, actorId, role }) => refundService.raise({
    memberId: order.buyerId, kind: 'shop_order', sourceId: order.id,
    amountTzs: amountTzs ?? order.totalTzs, reasonCode, requestedBy: actorId, requestedRole: role, approved: true,
  }).then((out) => {
    // A refusal is a failure the shop records, not a quiet "no refund".
    if (out.error) throw new Error(`refund_${out.error}`);
    return out.refund;
  }),
  marketplaceEnquiries, marketplaceNotifications, productReviews, partnerGate, partnerKycCases, publicGate: moderationGate,
  onVendorEvent: (vendorId, event, data) => partnerNotifier.vendorEvent(vendorId, event, data),
  // A paid order is credited to the promotion the buyer opened (promotionEventsService is defined below; this only runs later).
  onOrderPaid: order => promotionEventsService.recordPaidOrder(order),
  onOrderCancelled: order => promotionEventsService.reversePaidOrder(order),
  // Vendor tools · S4: the buyer becomes (or is refreshed as) an app customer of each vendor (defined below; runs later).
  onVendorCustomerOrder: order => vendorCustomerService.marketplaceOrderPaid(order),
  // Vendor tools · S5: each vendor's invoice for the paid order is numbered (defined below; runs later).
  onVendorOrderInvoices: order => vendorDocumentService.orderPaid(order),
  // Payout display (security review #275 M1): an order is settled FOR THIS VENDOR only when the vendor's own live
  // statement line is on a paid statement; ShopOrder.settlementStatus is order-wide.
  vendorPaidOrderIds: async (vendorId) => new Set((await db('VendorSettlementLine as l')
    .join('VendorSettlement as s', 's.id', 'l.vendorSettlementId')
    .where({ 'l.vendorId': vendorId, 'l.voided': false, 's.status': 'paid' }).select('l.orderId')).map(r => r.orderId)),
  // Vendor tools · S5: product VAT codes (VENDOR_TOOLS + VENDOR_VAT).
  productVat: {
    on: vendorVatOn,
    allowedCodes: async () => (await vendorTaxStore.codes()).filter(c => c.inUse).map(c => c.code),
    set: input => vendorTaxStore.setProductVatCode(input),
    codesOf: (vendorId, ids) => vendorTaxStore.vatCodesOf(vendorId, ids),
    codesById: ids => vendorTaxStore.vatCodesById(ids),
  },
});
// Vendor tools · S5: VAT — tax profile + KYC review, tax rates (maker ≠ checker), product VAT codes
// (dormant behind VENDOR_TOOLS + VENDOR_VAT; the routes check the flag).
const vendorTaxStore = createPgVendorTaxStore({ db });
export const vendorTaxService = createVendorTaxService({
  store: vendorTaxStore,
  notifyVendor: (vendorId, type, data) => shopService.notifyVendor(vendorId, type, data),
});
// Vendor tools · S3: walk-in (counter) sales — no commission, no ShopOrder, no settlement
// (dormant behind VENDOR_TOOLS + VENDOR_WALKIN_SALES; the routes check the flag).
const vendorSaleStore = createPgVendorSaleStore({ db });
export const vendorSaleService = createVendorSaleService({
  store: vendorSaleStore,
  afterStockMoved: productIds => shopService.afterStockMoved(productIds),
  notifyVendor: (vendorId, type, data) => shopService.notifyVendor(vendorId, type, data),
});
// Vendor tools · Smart import V1: CSV import of products, stock counts and profile (dormant behind VENDOR_TOOLS +
// VENDOR_IMPORT; the routes check the flag). Rows go through shopService, so its validation and approval rules stay in force.
export const vendorImportService = createVendorImportService({
  store: createPgVendorImportStore({ db }),
  shop: shopService,
  auditLog,
});
// Vendor tools · S7: refunds on walk-in sales — credit notes, restock, undo (dormant behind VENDOR_TOOLS +
// VENDOR_WALKIN_SALES + VENDOR_REFUNDS for writes; the routes check the flags). No commission, no settlement.
const vendorRefundStore = createPgVendorRefundStore({ db, saleStore: vendorSaleStore });
export const vendorRefundService = createVendorRefundService({
  store: vendorRefundStore,
  afterStockMoved: productIds => shopService.afterStockMoved(productIds),
  notifyVendor: (vendorId, type, data) => shopService.notifyVendor(vendorId, type, data),
});
// Vendor tools · S9: suppliers, receiving stock (GRN), cost price from purchases, payables with instalments
// (dormant behind VENDOR_TOOLS + VENDOR_STOCK_LEDGER + VENDOR_PURCHASES; the routes check the flags).
// FitFlex moves no money for payables: no PaymentRequest, no commission, no settlement.
export const vendorPurchaseStore = createPgVendorPurchaseStore({ db });
export const vendorPurchaseService = createVendorPurchaseService({
  store: vendorPurchaseStore,
  afterStockMoved: productIds => shopService.afterStockMoved(productIds),
  notifyVendor: (vendorId, type, data) => shopService.notifyVendor(vendorId, type, data),
});
// Vendor tools · S4: customers, pay-later balances, customer payments, aging and the overdue digest
// (dormant behind VENDOR_TOOLS + VENDOR_CUSTOMERS; the routes and the digest job check the flag).
const vendorCustomerStore = createPgVendorCustomerStore({ db });
export const vendorCustomerService = createVendorCustomerService({
  store: vendorCustomerStore,
  saleStore: vendorSaleStore,
  saleService: vendorSaleService,
  notifyVendor: (vendorId, type, data) => shopService.notifyVendor(vendorId, type, data),
  // The digest goes to the vendor and to staff: each person gets their own push + inbox, in their language.
  notifyPerson: (userId, type, data) => partnerNotifier.vendorEvent(userId, type, data),
});
// Vendor tools · S5: share links, public page, PDF, order invoices (dormant behind VENDOR_TOOLS +
// VENDOR_DOCUMENTS; order invoice numbering on payment is bookkeeping and runs regardless).
export const vendorDocumentService = createVendorDocumentService({
  store: createPgVendorDocumentStore({ db, customerStore: vendorCustomerStore, refundStore: vendorRefundStore, vatOn: vendorVatOn }),
  renderHtml: renderDocumentHtml,
  renderManyHtml: renderDocumentsHtml,
  renderPdf: renderDocumentPdf,
  walkInSalesOn: vendorWalkInSalesOn,
});
// Vendor tools · S6: reports and their CSV / PDF exports — read only (dormant behind VENDOR_TOOLS +
// VENDOR_REPORTS; the routes check the flag). Never writes orders, sales, statements or money.
export const vendorReportService = createVendorReportService({
  store: createPgVendorReportStore({ db }), users, auditLog,
  // "Owed to you" / "Overdue" / aging come from S4 so the two screens always agree.
  owedTotals: async (vendorId) => {
    const out = await vendorCustomerService.aging({ vendorId, query: { limit: 1 } });
    return out.error ? null : out.totals;
  },
  flags: { stockLedger: vendorStockLedgerOn, walkInSales: vendorWalkInSalesOn, customers: vendorCustomersOn, purchases: vendorPurchasesOn },
  // S9: "Paid to suppliers (by you)" on Payment methods (reports + purchases + VENDOR_PURCHASES).
  paidToSuppliers: args => vendorPurchaseStore.paidToSuppliers(args),
});
export const shopReconciliationService = createShopReconciliationService({ db });
export const productStatsRecomputeService = createProductStatsRecomputeService({ db });
// Who an email / number belongs to, by verified LoginIdentifier rows only
// (never the self-editable User.email / User.phone). Used by friend
// invitations, B2B invite matching and import, and add-by-contact.
export const verifiedContacts = createVerifiedContacts(db);
// Requests a member must accept before an organisation adds them by user id
// (b2bMemberRequestService is defined below; these only run later, per request).
const memberRequestsLater = {
  attempt: requestedBy => b2bMemberRequestService.attempt(requestedBy),
  stub: args => b2bMemberRequestService.stub(args),
  adminAdded: args => b2bMemberRequestService.adminAdded(args),
  create: args => b2bMemberRequestService.create(args),
  createByContact: args => b2bMemberRequestService.createByContact(args),
  createFromInvite: args => b2bMemberRequestService.createFromInvite(args),
  cancelForInvite: args => b2bMemberRequestService.cancelForInvite(args),
  pendingForOrganization: args => b2bMemberRequestService.pendingForOrganization(args),
  pendingForCorporate: args => b2bMemberRequestService.pendingForCorporate(args),
  cancelForEmployee: args => b2bMemberRequestService.cancelForEmployee(args),
};
export const corporateService = createCorporateService({
  users, checkins, corporateAccounts, corporateEmployees, corporateBills, auditLog, settingsService,
  verifiedContacts, memberRequests: memberRequestsLater,
  // Every new company gets its employer B2B organisation. b2bService is defined
  // below; the hook only runs later, at onboarding.
  onAccountCreated: (account, actorId) => b2bService.ensureOrganizationForCorporate({ corporateId: account.id, actorId }),
  // A company moved onto a programme is invoiced there, not by seat bills.
  billedByProgramme: corporateId => b2bBillingService.billedByProgramme(corporateId),
  // B5a: with ORG_ONLY_SPONSORS on, a new HR login is also an organisation user (role hr).
  onHrUserCreated: (row, actorId) => (orgOnlySponsorsOn() ? hrOrgConversionService.convertHrUser({ userId: row.id, actorId }) : null),
});
// B2B Foundation V1: generalised organisations next to Corporate (which it reads through).
export const b2bService = createB2BService({
  users, corporateAccounts, corporateEmployees, partnerKycCases,
  organizations: b2bOrganizations, organizationUsers: b2bOrganizationUsers, beneficiaries: b2bBeneficiaries,
  auditLog, verifiedContacts, memberRequests: memberRequestsLater,
  // B5a: people of a company's organisation are written through the company staff path (flag ORG_ONLY_SPONSORS).
  corporateStaff: corporateService,
});
// B5a: company HR logins → organisation users with role hr (scripts/hr-to-org.mjs runs the same code).
export const hrOrgConversionService = createHrOrgConversionService({
  users, corporateAccounts, organizations: b2bOrganizations, organizationUsers: b2bOrganizationUsers, auditLog, b2bService,
});
// B2B Phase 2: wellness programmes and benefit rules (no usage counting or payouts).
export const b2bProgramService = createB2BProgramService({
  programs: b2bPrograms, benefits: b2bBenefits, gyms, trainers, users, challenges, auditLog, b2bService, settingsService,
  // b2bConsumptionService is defined below; these only run later, per request.
  usage: {
    allowanceFor: args => b2bConsumptionService.allowanceFor(args),
    sponsorSpentForProgram: id => b2bConsumptionService.sponsorSpentForProgram(id),
  },
  // Sponsored passes (b2bBillingService is defined below; this only runs later).
  passes: { passFor: args => b2bBillingService.passFor(args) },
});
// A member accepts or declines an organisation's request to add them by user id.
export const b2bMemberRequestService = createB2BMemberRequestService({
  db, b2bService, corporateService,
  previewBenefits: args => b2bProgramService.previewBenefits(args),
  // notificationService is created further down; this only runs later.
  notify: (userId, message) => notificationService.notify(userId, message),
  localeOf: async userId => (await communicationPreferences.findByIdAsync(userId))?.locale ?? null,
});
// B2B Phase 3: benefit evaluation and the consumption ledger (no payouts).
export const b2bConsumptionService = createB2BConsumptionService({
  db, programs: b2bPrograms, benefits: b2bBenefits, users, gyms, trainers, checkins, trainerBookings, auditLog, b2bService,
  // Reversing a gym visit voids its check-in (checkinStatusService is defined below; this only runs later).
  voidCheckin: ({ checkinId, reason, actorId }) => checkinStatusService.setStatus({ checkinId, status: 'voided', reason, actorId }),
  gymGate,
});
// B2B sponsor billing: flat-fee sponsored passes, sponsor invoices, member unlock (no provider payouts).
export const b2bBillingService = createB2BBillingService({
  db, programs: b2bPrograms, benefits: b2bBenefits, users, subscriptions, paymentRequests, corporateAccounts, auditLog,
  b2bService, b2bProgramService, settingsService,
  // "Mark paid" records a payment for what is owed and allocates it (b2bFinanceService is defined below; these only run later).
  settleInFull: async ({ invoice, reference, actorId }) => {
    const owed = invoice.totalTzs - (invoice.amountPaidTzs || 0);
    const out = await b2bFinanceService.recordPayment({
      organizationId: invoice.organizationId, actorId,
      body: { amountTzs: owed, method: 'other', reference, allocations: [{ invoiceId: invoice.id, amountTzs: owed }] },
    });
    // The reference is already a recorded payment: it is allocated from there, not recorded twice.
    if (out.existing) return { error: 'payment_reference_in_use', status: 409, paymentId: out.payment.id, hint: 'Allocate that payment to this invoice.' };
    return out;
  },
  settlementsOf: invoiceId => b2bFinanceService.settlementsOf(invoiceId),
});
// Challenges, rewards and groups run by a B2B organisation's own users.
export const b2bEngagementAccess = createB2BEngagementAccess({ b2bService });
// B2B billing and financial management (Phase 5): agreements, payments and allocation, notes, statements, reconciliation.
export const b2bFinanceService = createB2BFinanceService({ db, users, b2bService, billing: b2bBillingService });
// B2B collections: payment details, "we have paid" notices, overdue reminders and the late-payment hold.
export const b2bCollectionsService = createB2BCollectionsService({
  db, finance: b2bFinanceService, email: emailSender(),
  // notificationService is created further down; this only runs later.
  notify: (userId, message) => notificationService.notify(userId, message),
});
// B2B analytics and reporting: a read layer over the ledgers; stores nothing.
export const b2bAnalyticsService = createB2BAnalyticsService({
  db, b2bService, finance: b2bFinanceService, programs: b2bPrograms, benefits: b2bBenefits, gyms, trainers,
  // challengeService and notificationService are created further down; these only run later.
  challengeProgress: (creatorType, creatorId, memberId) => challengeService.memberProgressForCreator(creatorType, creatorId, memberId),
  notify: (userId, message) => notificationService.notify(userId, message),
});
// Operations: job runs, locks, catch-up and exception records; and the recurring B2B jobs it runs.
export const opsService = createOpsService({ db });
// Bulk import of an organisation's people, invites for those who have not joined yet, and their emails.
export const b2bBeneficiaryImportService = createB2BBeneficiaryImportService({
  db, b2bService, emailSender: () => emailSender(), verifiedContacts,
  // Consent slice (a): an invite that matches a member asks them (B2BMemberRequest) instead of enrolling them.
  memberRequests: memberRequestsLater,
  // Whether FitFlex can send email codes, i.e. whether someone listed by email
  // only can verify that address in the app (same source as emailCodes in GET /auth/options).
  emailCodes: () => emailSender().configured === true,
  // Invitation SMS goes through the shared SMS service (SMS_PROVIDER), so it is logged in SmsLog like every other SMS.
  // smsProvider and smsService are defined further down; this only runs later.
  smsSender: () => ({
    configured: smsProvider.configured === true,
    send: async (to, { text }) => {
      const out = await smsService.send({ category: 'invitation', text, recipients: [{ phone: to }], maxAttempts: 1 });
      const r = out.results[0] ?? {};
      return r.outcome === 'sent' ? { ok: true } : { ok: false, error: r.reason ?? r.error ?? 'not_accepted' };
    },
  }),
  // notificationService is created further down; this only runs later.
  notify: (userId, message) => notificationService.notify(userId, message),
});
// Benefit and programme lifecycle: notices to members and organisations, and renewal drafts.
export const b2bLifecycleService = createB2BLifecycleService({
  db, b2bService, programs: b2bPrograms, benefits: b2bBenefits, b2bProgramService, usage: b2bConsumptionService, emailSender: () => emailSender(),
  // notificationService is created further down; this only runs later.
  notify: (userId, message) => notificationService.notify(userId, message),
});
// Billing work that has waited too long, the provider-side checks, and alert emails to staff.
export const b2bWatchService = createB2BWatchService({ db, emailSender: () => emailSender() });
export const b2bOps = registerB2BJobs({
  ops: opsService, db, programs: b2bPrograms, b2bBeneficiaryImportService, b2bLifecycleService, b2bWatchService, b2bMemberRequestService,
  // Defined at the end of this file; only called when the job runs.
  promotionService: { runLifecycle: args => promotionService.runLifecycle(args) },
  promotionEventsService: { purge: args => promotionEventsService.purge(args) },
  b2bProgramService, b2bConsumptionService, b2bBillingService, b2bFinanceService, b2bCollectionsService, b2bAnalyticsService,
  // Defined further down; only called when the billing job runs.
  b2bSponsorRefundService: { repair: () => b2bSponsorRefundService.repair() },
});

// Marathon & running events · S1 (foundation): persistence, the hold primitive and the hold-expiry job.
// Dormant behind EVENTS_MODULE — nothing here is reachable from a route; the job returns at once while
// the flag is off. Construction is unconditional (like every other store) so the wiring is exercised.
export const eventStore = createPgEventStore({
  db,
  // S3: after an expired order's release commits, the purchaser is told once (eventsRegistrationService is
  // defined further down; the hook only runs later, from the job).
  hooks: { afterExpire: async (result) => { await eventsRegistrationService.onOrderExpired(result); if (eventsWaitlistOn()) await eventsWaitlistService.nudge(result); } },
});
// S4: the composable money primitives (confirm / rehold / cancel paid places / refund effects). Dormant with the payment flags.
export const eventMoneyStore = createPgEventMoneyStore({ db, eventStore });
opsService.register({
  name: 'event-hold-expiry', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event hold expiry', schedule: { type: 'every', minutes: 5 }, quiet: true,
  description: 'Gives back the places of unpaid event orders whose hold has lapsed (order expired, registrations cancelled). Does nothing unless EVENTS_MODULE is on.',
  run: async () => {
    if (!eventsModuleOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventStore.expireHolds();
    return { processed: r.due, succeeded: r.released, failed: 0, ...r };
  },
});

export const identityLinkService = createIdentityLinkService({ db });

// Identity V2 · I4: OrgMembership follows every write to its sources.
export const orgMembershipService = createOrgMembershipService({ db });
attachOrgMembershipSync({ users, trainers, subscriptions, orgMemberships: orgMembershipService });
// Gym directory Phase 1B: Gym.ownershipStatus follows the owner accounts linked to each gym.
export const gymOwnershipSync = attachGymOwnershipSync({ users, gyms, auditLog });

// Identity V2 · I5: the gym memberships a persona's organisation authority comes from.
registerOrgMembershipLookup(personaId => db('OrgMembership')
  .where({ personaId, orgType: 'gym' }).whereIn('role', ['owner', 'staff'])
  .select('gymId', 'role', 'status', 'aclPermissions'));
export const authService = createAuthService({
  users, gyms, subscriptions, trainers, otps, products,
  signJwt, verifyFirebaseIdToken, publicUserId, gymService, trainerService,
  identityLink: identityLinkService, auditLog, orgMemberships: orgMembershipService,
  // B5a: a company HR login's session says which organisations it opens (ORG_ONLY_SPONSORS).
  organizationMarks: user => b2bService.organizationSessionMarks({ userId: user.id, userType: user.userType }),
  partnerAgeGuard: ({ user }) => personalDetailsService.assertPartnerAge({ user }),
});

export const paymentReferenceStore = createPaymentReferenceStore({ db });
// Paying FitFlex's own Lipa Namba by hand, checked by staff (LIPA_NAMBA_PAYMENTS, off by default).
export const lipaNambaService = createLipaNambaService({
  db, references: q => createPaymentReferenceStore({ db: q }), settings: () => settingsService.adminGet(), enabled: lipaNambaPaymentsOn,
});
// A renewal paid before the member's current plan ended is stored 'scheduled' and becomes
// active when its start comes: on the member's next read or check-in, or by the sweep job.
// When it starts the member is told and the usual activation events run (they did not run
// at payment time); the promotion analytics were recorded when it was paid.
async function onScheduledPlanStarted(sub) {
  await finishSponsoredPass(sub);
  try { await notificationService.notifySubscriptionActivated(sub); } catch { /* best-effort */ }
  try { await partnerNotifier.gymMemberJoined(sub); } catch { /* best-effort */ }
  try { await automationService.handleEvent({ type: 'membership_activated', subscription: sub }); } catch { /* best-effort */ }
}
export const promoteStartedPlans = (subs, now = new Date()) =>
  promoteStartedSubscriptions(subscriptions, subs, { now, onStarted: onScheduledPlanStarted });
const onSubscriptionScheduled = async (sub, ctx) => {
  try { await promotionEventsService.recordSubscription(sub, ctx); } catch { /* best-effort */ }
};
export const subscriptionService = createSubscriptionService({
  subscriptions, paymentRequests, checkins, gyms, settingsService, publicUserId, gymGate,
  eventLabels: requests => eventsPaymentsService.paymentLabels(requests),
  promoteStarted: promoteStartedPlans,
});
// Account deletion (owner decision 2026-10-30). usernames are handled inside the erasure itself; the
// services below are defined further down this file, and these only run later.
const accountErasure = createAccountErasure({
  db,
  steps: [
    // Promotion analytics stop saying who a customer was.
    (trx, { userId }) => promotionEventsService.forgetUser(userId, { q: trx }),
    // Vendor tools · S4 (review #224 H1): vendors' app-customer records of the buyer lose their name, and
    // their link to the account unless money is owed.
    (trx, { userId }) => vendorCustomerService.forgetBuyer(userId, { q: trx }),
    // The "Personalised shop" switch goes once the Person has no personas left.
    (trx, { userId, personId }) => forgetShopPreference(trx, { userId, personId }),
    // Partner DOB slice 2: the declared date of birth and gender go with the last persona.
    (trx, { personId }) => forgetPersonDetails(trx, { personId }),
    // Reports ABOUT the person (the account, a review they wrote, a thread they were in): open ones go, resolved
    // ones lose the reporter's words (src/services/social-report-erasure.mjs).
    (trx, { userId }) => forgetReportsAbout(trx, { userId }),
  ],
});
export const accountService = createAccountService({
  users, trainers, trainerBookings, checkins, approvalStatusForRole,
  // The Strava connection goes with the account; once it has, Strava is told that FitFlex's permission has ended.
  eraseAccount: async (userId, options) => {
    const endStrava = await stravaService.beforeDeletion(userId);
    const erased = await accountErasure.erase(userId, options);
    if (erased.ok) await endStrava();
    return erased;
  },
  initFirebaseAdmin: () => portalFirebaseAdmin.init(), getAdminAuth: () => portalFirebaseAdmin.auth(),
  firebaseConfigured: () => portalFirebaseAdmin.configured(),
  memberDobGuard: args => personalDetailsService.assertMemberProfileAge(args),
  ownsEventOrganizer: async ({ userId }) => Boolean(await db('EventOrganizer').where({ ownerUserId: userId }).first('id')),
  hasOpenPaidOrder: async ({ userId }) => Boolean(await db('ShopOrder')
    .where({ buyerId: userId, paymentStatus: 'paid' })
    .whereNotIn('status', [...ORDER_TERMINAL_STATUSES, 'fulfilled']).first('id')),
  // Partner media (functions#277 review M2): a vendor's, a trainer's or an owner's last gyms' photos and logos.
  // The stored row goes along so this can see which ones. Nothing here touches another table's data.
  // Gym directory Phase 1: the erasure deletes the row itself, so the gyms an owner ran are synced here.
  onAccountDeleted: async (userId, deleted = null) => {
    await gymOwnershipSync.syncGyms(gymOwnershipSync.linkedGymIds(deleted));
    return partnerMediaService.purgeAccount(deleted || { id: userId }, { cause: 'account_deleted' });
  },
});

// Until a gym's owner is verified, only the gym's own members check in there.
// One check for the check-in and the scanner preview.
const gymOpenToPass = gymId => partnerGate.isGymOperational(gymId);
// Security events + web check-in alert (S3). notificationService is created further down; this only runs later.
export const securityEventService = createSecurityEventService({
  db, gyms, deviceTokens,
  notify: (userId, message) => notificationService.notify(userId, message),
  localeOf: async userId => (await communicationPreferences.findByIdAsync(userId))?.locale ?? null,
  alertsOn: webCheckinAlertsOn,
  // S4b: the incident service is created further down (after pinAuthService); these only run when a list is read.
  reportsOn: securityIncidentReportsOn,
  reportsFor: (userId, ids) => securityIncidentService.reportsFor(userId, ids),
});
// Programmes (B3): a visit on a programme's gym day marks that day done; a void reopens it.
// Never throws; does nothing while PROGRAMMES_CATALOGUE is off.
export const programmeCheckins = createProgrammeCheckinService({
  plans: trainingPlans, dayCompletions: programmeDayCompletions, checkins, enabled: programmesCatalogueOn,
});
// The gate's account test, the one sign-in applies (registerAccountStatusLookup): the persona is suspended,
// or its Person is (FitFlex-level; suspends every persona).
async function accountSuspended(user) {
  if (!user) return false;
  if (user.accountStatus === 'suspended') return true;
  if (!user.personId) return false;
  const person = await db('Person').where({ id: user.personId }).first('status');
  return person?.status === 'suspended';
}
export const checkInService = createCheckInService({
  users, gyms, subscriptions, checkins, trainers, getTierConfig: settingsService.getTierConfig,
  accountSuspended,
  // Independent reactions; none can block or fail another or the check-in (S3: web check-in security alert; B3: programme gym day).
  onCheckin: checkin => Promise.allSettled([
    partnerNotifier.gymCheckin(checkin), securityEventService.handleCheckin(checkin), programmeCheckins.recordCheckin(checkin),
    // FitFlex Rewards stamp (M3; defined further down, runs only later). A no-op unless LOYALTY + LOYALTY_STAMPS; never throws.
    loyaltyStampService.onCheckin(checkin),
  ]),
  // A sponsor's B2B benefit funds the visit first; the member's own pass is the fallback.
  b2bFunding: b2bConsumptionService,
  gymOpenToPass,
  gymGate,
  promoteStarted: promoteStartedPlans,
});
// Gym settlement configuration (settlement Phase 2): not used by any payout flow yet.
export const settlementConfigService = createSettlementConfigService();
// Calculates and stores settlements (settlement Phase 3). It never approves or pays.
export const settlementService = createSettlementService({ configService: settlementConfigService });
export const checkinStatusService = createCheckinStatusService({
  checkins, auditLog,
  // Voiding a visit gives its B2B allowance back.
  onVoided: async ({ checkin, reason, actorId }) => {
    // Reopens a programme gym day the visit had completed (never throws).
    await programmeCheckins.reverseCheckin(checkin, reason);
    await b2bConsumptionService.releaseForSource({
      sourceType: 'gym_checkin', sourceId: checkin.id, reason: `check-in voided: ${reason}`, actorId,
    });
    // If the visit was already settled, raise what the gyms were overpaid.
    await settlementClawbackService.sweepQuietly({ checkinId: checkin.id, actorId });
  },
  // FitFlex Rewards (M3): a disputed, flagged or voided visit reverses its stamp; a reinstated one restores it. A no-op
  // unless LOYALTY + LOYALTY_STAMPS; never throws (defined further down, runs only later).
  onStatusChanged: change => loyaltyStampService.onStatusChanged(change),
});
// Lifecycle events for gym automations. automationService is defined further
// down; these only run later, and never throw.
// A pass that becomes active may be a sponsored one waiting on the member's
// share: finish it first. Never let that stop the usual activation events.
async function finishSponsoredPass(sub) {
  try {
    await b2bBillingService.onSubscriptionActivated(sub);
  } catch (err) {
    console.warn('[b2b-billing] could not finish a sponsored pass (the daily job retries):', err?.message);
  }
}
const lifecycle = {
  activated: async (sub, ctx) => {
    await finishSponsoredPass(sub);
    // A gym membership that was paid for counts for the gym promotion the member tapped (never throws).
    await promotionEventsService.recordSubscription(sub, ctx);
    // A first membership at a gym is news for that gym (never throws; renewals are not).
    await partnerNotifier.gymMemberJoined(sub);
    return automationService.handleEvent({ type: 'membership_activated', subscription: sub });
  },
  paymentFailed: (sub, extra) => automationService.handleEvent({ type: 'payment_failed', subscription: sub, ...extra }),
};
// The username service is built further down; these only call it later.
const usernamesLazy = { handleOf: userId => usernameService.handleOf(userId) };
export const memberManagement = createMemberManagementService({
  usernames: usernamesLazy, users, gyms, subscriptions, checkins, paymentRequests, publicUserId, initFirebaseAdmin, getAdminAuth,
  onMembershipActivated: lifecycle.activated,
  onManualVisit: row => programmeCheckins.recordCheckin(row),
  gymGate,
});
// A gym's own payment QR, linked by staff, checks members in too (GYM_PAYMENT_QR, off by default).
export const gymPaymentQrService = createGymPaymentQrService({ db, enabled: gymPaymentQrOn });
// The gym's own plans sold in the app, as its owner sees them (GYM_PLAN_SALES, off by default).
export const gymPlanSalesService = createGymPlanSalesService({
  db, enabled: gymPlanSalesOn, startsOn: gymPlanSalesFrom,
  payouts: ids => gymPlanStatementService.payoutsOf(ids),
});
// A gym owner's own book of money in and out (GYM_CASH_BOOK, off by default).
export const gymCashBookService = createGymCashBookService({
  db, enabled: gymCashBookOn, customPassesOn: gymCustomPassesOn, plansToCome: id => gymPlanStatementService.toComeOf(id),
  // The invitation service is built further down; it is only called later.
  passSales: createGymPassSaleService({
    db, gymGate, onMembershipActivated: lifecycle.activated, registerMember: args => memberManagement.registerMember(args), invitesOn: () => identityFlag('V2_INVITES'),
    invitations: { recognise: args => invitationService.recognise(args), create: args => invitationService.create(args), cancel: args => invitationService.cancel(args), markRefunded: args => invitationService.markRefunded(args) },
  }),
});

export const operatorService = createOperatorService({
  users, gyms, subscriptions, checkins, checkInService, publicUserId, settingsService, memberManagement,
  accountSuspended,
  b2bFunding: b2bConsumptionService,
  settlementSummary: (args) => settlementViewService.ownerDashboard(args),
  // The scanner preview refuses as the check-in would (gym_not_verified).
  gymOpenToPass,
  gymGate,
  // Defined further down; read at call time.
  passLabels: ids => gymPassStore.passLabels(ids),
  paymentQrs: gymPaymentQrService,
  paymentQrOn: gymPaymentQrOn,
});

export const ownerGymService = createOwnerGymService({
  gyms, users, trainers, invoices, auditLog, gymService, trainerService, partnerGate, gymPayoutOwner,
  passLabels: ids => gymPassStore.passLabels(ids),
  onGymRemoved: gymId => partnerMediaService.purgeSubject('gym', gymId, { cause: 'gym_deleted' }),
  // FBS-1.0b B1 (STAFF_SESSION_REVOCATION). ownerStaffService is defined below; read at call time.
  onOwnerChange: args => ownerStaffService.unassignOnOwnerChange(args),
});
export const ownerStaffService = createOwnerStaffService({
  users, auditLog, db,
  // Through the replaceable holder (defined below; read at call time), so specs can stand in for Firebase.
  initFirebaseAdmin: () => portalFirebaseAdmin.init(), getAdminAuth: () => portalFirebaseAdmin.auth(),
  // B3a: the start-PIN digest uses the same server key as PINs; the held PIN is the I7a service's.
  pepper: () => pinPepper(), pinAuth: () => pinAuthService, forgetSession: invalidateAccountStatus,
  // Read at call time through the replaceable holder (defined below), as the PIN service does.
  verifyFirebasePassword: (...args) => firebasePasswordCheck.verify(...args),
});

export const adminMemberService = createAdminMemberService({
  users, subscriptions, paymentRequests, checkins, gyms, auditLog, issueQr,
  transaction: fn => db.transaction(fn),
});
export const adminPaymentService = createAdminPaymentService({
  paymentRequests, subscriptions, users, auditLog, gyms, gymGate,
  // Slice A3 (review L1): the final reference of an approval is checked for reuse when the request carries a typed transaction ID.
  referenceStore: paymentReferenceStore,
  onSubscriptionActivated: async (sub, ctx) => {
    await finishSponsoredPass(sub);
    await notificationService.notifySubscriptionActivated(sub);
    await lifecycle.activated(sub, ctx);
  },
  onSubscriptionScheduled,
  scheduleRenewals: scheduledRenewalsOn,
  onSubscriptionPaymentReversed: sub => promotionEventsService.reverseSubscription(sub),
  // An upgraded pass is the same plan: tell the member, nothing else (it is no new membership or conversion).
  onPassUpgraded: sub => notificationService.notifySubscriptionActivated(sub),
  onPaymentRejected: (sub, request) => lifecycle.paymentFailed(sub, { paymentRequestId: request.id, amountTzs: request.amountTzs }),
  onBookingPayment: (groupId, status, opts) => trainerBookingService.applyPaymentToGroup(groupId, status, opts),
  // Custom gym passes: one payment, one purchase; every covered person gets their own subscription (gymPassService is defined further down).
  onPassPayment: (request, status, opts) => gymPassService.onPaymentStatus(request, status, opts),
  // 409 group_slot_rebooked { bookingIds } when a rejected session's slot was booked by someone else since.
  beforeBookingPayment: request => trainerBookingService.checkGroupPayment(request.bookingGroupId, 'approved'),
  // The same, found only after the decision was written (a race): the decision was undone; staff must look.
  onBookingPaymentRefused: ({ request, refusal, rolledBack, actorId }) => opsService.raise({
    type: 'payment_conflict', severity: 'high',
    title: request.passPurchaseId
      ? (rolledBack
        ? `Gym pass payment ${request.id} was put back: the pass could not be activated (${refusal.error})`
        : `Gym pass payment ${request.id} could not be put back after the pass failed to activate — check it by hand`)
      : (rolledBack
        ? `Trainer booking payment ${request.id} was put back: a session's slot was booked by someone else`
        : `Trainer booking payment ${request.id} could not be put back after its group refused it — check it by hand`),
    dedupeKey: `${request.passPurchaseId ? 'gym_pass_activation_failed' : 'trainer_group_slot_rebooked'}:${request.id}`,
    entityType: 'payment_request', entityId: request.id,
    detail: { bookingGroupId: request.bookingGroupId, bookingIds: refusal.bookingIds || [], rolledBack, actorId },
  }),
  onOrderPayment: (orderId, status) => shopService.applyPaymentToOrder(orderId, status),
  beforeOrderPayment: (request, opts) => shopService.checkOrderPayment(request, opts),
  // Marathon & Events S4 (EVENT_ORDER; eventsPaymentsService is defined further down, these only run at request time).
  beforeEventOrderPayment: (request, opts) => eventsPaymentsService.beforeEventOrderPayment(request, opts),
  onEventOrderPayment: (request, status) => eventsPaymentsService.onEventOrderPayment(request, status),
  writeEventDecision: (request, patch, guard, meta) => eventsPaymentsService.writeEventDecision(request, patch, guard, meta),
  checkEventRejection: input => eventsPaymentsService.checkRejectInput(input),
  projectEventRequests: requests => eventsPaymentsService.projectRequests(requests),
  listEventRequests: opts => eventsPaymentsService.listRequests(opts),
  eventOutcomeOf,
  // Partner monetisation P4 (PARTNER_BILLING): the isolated partner billing product on this decision path.
  beforePartnerPayment: (request, opts) => partnerBillingService.beforePaymentDecision(request, opts),
  writePartnerDecision: (request, patch, guard, meta) => partnerBillingService.writePaymentDecision(request, patch, guard, meta),
});
// Pay by mobile money through AzamPay, the only payment provider (owner decision 2026-11-17).
// Dormant unless AZAMPAY_PAYMENTS is set; the client exists only when AZAMPAY_APP_NAME,
// AZAMPAY_CLIENT_ID and AZAMPAY_CLIENT_SECRET are set.
const azampayConfig = azampaySettings();
// AZAMPAY_ENV=live without usable live hosts: closed, never quietly the sandbox (azampaySettings answers null).
const azampayProblem = azampayConfigProblem();
if (azampayProblem) {
  const why = {
    live_hosts_missing: 'AZAMPAY_AUTH_URL / AZAMPAY_CHECKOUT_URL are not both set',
    live_hosts_not_https: 'a live host is not https://',
    live_callback_auth_missing: 'AZAMPAY_CALLBACK_USER / AZAMPAY_CALLBACK_PASSWORD are not both set',
  }[azampayProblem] ?? 'the live configuration is incomplete';
  console.error(`[azampay] MISCONFIGURED (${azampayProblem}): AZAMPAY_ENV is live but ${why}. AzamPay is CLOSED: nothing is offered and no callback settles until this is fixed.`);
}
export const azampayClient = azampayConfig ? createAzamPayClient({ settings: azampayConfig }) : null;
// One line at start-up: what AzamPay configuration this server sees (yes/no only, never a value).
console.info('[azampay] config', JSON.stringify({
  appName: Boolean(process.env.AZAMPAY_APP_NAME), clientId: Boolean(process.env.AZAMPAY_CLIENT_ID),
  clientSecret: Boolean(process.env.AZAMPAY_CLIENT_SECRET), apiKey: Boolean(process.env.AZAMPAY_API_KEY),
  callbackUser: Boolean(process.env.AZAMPAY_CALLBACK_USER), callbackPassword: Boolean(process.env.AZAMPAY_CALLBACK_PASSWORD),
  envSetting: process.env.AZAMPAY_ENV ?? null, environment: azampayConfig?.environment ?? null, client: Boolean(azampayConfig),
  problem: azampayProblem ?? null, payments: azampayPaymentsOn(), sandboxSettles: azampaySandboxSettlesOn(),
  sandboxUnsignedCallbacks: azampaySandboxUnsignedCallbacksOn(),
}));
if (azampayConfig && azampayPaymentsOn() && azampayConfig.environment !== 'live') {
  console.warn(`[azampay] payments are ON against the SANDBOX${azampaySandboxSettlesOn() ? ' and sandbox payments settle real plans (AZAMPAY_SANDBOX_SETTLES)' : ' but will not be offered (set AZAMPAY_SANDBOX_SETTLES to rehearse)'}`);
}
/** The mobile-money service the routes use (POST /me/payments/:id/mobile-money, POST /webhooks/azampay). */
export const mobileMoneyService = createMobileMoneyService({
  paymentRequests, subscriptions, adminPaymentService, auditLog, gymGate,
  client: azampayClient,
  enabled: azampayPaymentsOn,
  // Sandbox transactions still activate real plans, so against the sandbox this
  // must be asked for (AZAMPAY_SANDBOX_SETTLES); live needs nothing extra.
  canSettle: () => Boolean(azampayConfig) && (azampayConfig.environment === 'live' || azampaySandboxSettlesOn()),
  // Only tiers configured in Settings are sold (owner decision 2026-10-19).
  tierSellable: settingsService.isTierSellable,
  // B6a: trainer sessions and trainer gym passes (AZAMPAY_TRAINER_PRODUCTS, needs AZAMPAY_PAYMENTS).
  trainerProducts: azampayTrainerProductsOn,
  // A rejected session whose slot was booked by someone else since is not asked for (409 group_slot_rebooked).
  beforeBookingPayment: request => trainerBookingService.checkGroupPayment(request.bookingGroupId, 'approved'),
  // Marathon & Events S4 (EVENTS_PAYMENTS_AZAMPAY, off): event orders become payable by mobile money.
  eventOrders: {
    enabled: () => eventsPaymentsAzampayOn() && Boolean(eventTicketKeyRing()),
    beforePrompt: request => eventsPaymentsService.hooks.beforePrompt(request),
    afterPrompt: (request, transactionId, opts) => eventsPaymentsService.hooks.afterPrompt(request, transactionId, opts),
    onHeld: (request, reason, detail) => eventsPaymentsService.hooks.onHeld(request, reason, detail),
    onFailed: (request, remark) => eventsPaymentsService.hooks.onFailed(request, remark),
  },
  // Bank checkout and AzamPay's payment page (AZAMPAY_BANK_CHECKOUT / AZAMPAY_CHECKOUT_PAGE, off).
  bankCheckout: azampayBankCheckoutOn,
  checkoutPage: azampayCheckoutPageOn,
  // Where the page sends the payer afterwards: this server's own return page, or the member web portal. Built from
  // PUBLIC_API_URL / PORTAL_PUBLIC_URL only (src/shared/azampay-return.mjs); a client names the target, never an address.
  pageReturn: { targets: () => pageReturnTargets(), urls: (target, request) => pageReturnUrls(target, request) },
  // A verified success callback that names no payment request we know: staff are told. The exception is keyed on the
  // fields AzamPay SIGNS (utilityref + externalreference), never on transid (unsigned): a signed callback replayed
  // with other transaction ids is counted on the one exception (occurrences), it cannot open new ones.
  onUnmatched: async (detail) => {
    const { isNew } = await opsService.raise({
      type: 'payment_conflict', severity: 'high',
      title: 'AzamPay confirmed a payment that matches no payment request — check it by hand',
      dedupeKey: `azampay_unmatched:${String(detail.reference).slice(0, 140)}:${String(detail.externalReference ?? '').slice(0, 140)}`,
      entityType: 'payment_request', entityId: null, detail,
    });
    return { isNew };
  },
  // Money AzamPay confirmed that was not approved (passes, plans, trainer products, shop orders): staff are told
  // the way they are for events — an ops exception, one per request and transaction. Event orders raise their own.
  onHeld: (request, reason, detail) => opsService.raise({
    type: 'payment_conflict', severity: 'high',
    title: `AzamPay money for payment ${request.id} was not applied (${reason}) — check it by hand`,
    dedupeKey: `azampay_held:${request.id}:${detail?.transactionId ?? 'unknown'}`,
    entityType: 'payment_request', entityId: request.id,
    detail: { reason, ...detail },
  }),
  // Shop orders (AZAMPAY_SHOP_ORDERS, off): a member's own order, while it still waits for this payment.
  shopOrders: {
    enabled: azampayShopOrdersOn,
    beforePrompt: request => shopService.checkOrderPrompt(request),
  },
  webhookSeen: {
    has: async id => Boolean(await db('WebhookSeen').where({ id }).first('id')),
    mark: async id => { await db('WebhookSeen').insert({ id, at: new Date() }).onConflict('id').ignore(); },
  },
});
export const adminOwnerService = createAdminOwnerService({
  users, gyms, checkins, auditLog, gymService, gymPayoutOwner,
  onOwnerChange: args => ownerStaffService.unassignOnOwnerChange(args),
  onOwnerRemoved: async (prior) => {
    // Partner media (functions#277 review M2): gyms no open owner runs any more lose their photo and logo.
    const purged = partnerMediaService.purgeAccount(prior, { cause: 'owner_deleted' }).catch(err => err);
    await forgetPersonDetails(db, { personId: prior?.personId || null });
    const result = await purged;
    if (result instanceof Error) throw result;
  },
});
export const adminApprovalService = createAdminApprovalService({ users, auditLog, partnerKycCases, partnerGate });
export const financeService = createFinanceService({ gyms, checkins, invoices, users, gymPayouts, settingsService });
// Gym settlement workflow (settlement Phase 4): submit, approve, hold, pay.
export const payoutEligibility = createPayoutEligibility({ users, gyms, partnerGate, partnerSettlementAccounts, trainers, payoutOwner: gymPayoutOwner });
// Trainer payouts: a weekly statement per trainer on the same path as a gym statement.
export const trainerSettlementService = createTrainerSettlementService({
  trainers, users, payoutEligibility,
  // notificationService is created further down; this only runs later.
  notify: (userId, message) => notificationService.notify(userId, message),
});
// Vendor payouts: a weekly statement per vendor for delivered orders, on the same path.
export const vendorSettlementService = createVendorSettlementService({
  users, payoutEligibility,
  notify: (userId, message) => notificationService.notify(userId, message),
});
// What FitFlex owes a gym for its own plans sold in the app, week by week (GYM_PLAN_STATEMENTS, off by default).
export const gymPlanStatementService = createGymPlanStatementService({
  db, enabled: () => gymPlanSalesOn() && gymPlanStatementsOn(), startsOn: gymPlanSalesFrom, payoutEligibility,
  onStep: (statement, action) => partnerNotifier.gymPlanStatement(statement, action),
});
export const settlementWorkflowService = createSettlementWorkflowService({
  payoutEligibility, onStep: (statement, action) => partnerNotifier.gymStatement(statement, action),
});
export const settlementViewService = createSettlementViewService({ gyms, users, publicUserId, gymPayoutOwner });
// Recalculates a settled member cycle when one of its check-ins is voided and
// raises each gym's difference as an adjustment (settlement Phase 6).
export const settlementClawbackService = createSettlementClawbackService({ configService: settlementConfigService, workflow: settlementWorkflowService });
export const invoiceService = createInvoiceService({
  invoices, gyms, users, gymPayouts, auditLog, partnerGate, partnerSettlementAccounts, gymPayoutOwner, db,
});
// Replaceable, so specs can stand in for the Firebase admin SDK.
export const portalFirebaseAdmin = { init: initFirebaseAdmin, auth: getAdminAuth, configured: firebaseAdminConfigured };
export const portalUserService = createPortalUserService({
  users, auditLog, isConfiguredAdminEmail, db,
  initFirebaseAdmin: () => portalFirebaseAdmin.init(), getAdminAuth: () => portalFirebaseAdmin.auth(),
  // The start password is checked with the same server key as PINs.
  pepper: () => pinPepper(), forgetSession: invalidateAccountStatus,
});
export const gymReviewService = createGymReviewService({
  usernames: usernamesLazy, gymReviews, gyms, checkins, subscriptions, users, auditLog,
  onNewReview: review => partnerNotifier.gymReview(review),
});
export const trainerReviewService = createTrainerReviewService({ usernames: usernamesLazy, trainerReviews, trainers, trainerBookings, users, auditLog });
export const whatsAppService = createWhatsAppService({
  apiKey: process.env.AFRICAS_TALKING_API_KEY,
  apiUrl: process.env.AFRICAS_TALKING_API_URL || undefined,
  username: process.env.AFRICAS_TALKING_USERNAME || undefined,
  users, auditLog, preferences: communicationPreferences,
});

export { resolveRequestUser, publicUserId, signJwt, initFirebaseAdmin, getAdminAuth };
export const favoriteService = createFavoriteService({ users, gyms });
// Sharing activities between members (mutual follows, groups, company).
// Who belongs to a company or organisation: one lookup for challenges, rewards and groups.
export const companyDirectory = createCompanyDirectory({ users, corporateEmployees, beneficiaries: b2bBeneficiaries });
// Member usernames (flag MEMBER_USERNAMES): the endpoints are off until it is set.
export const usernameService = createUsernameService({ memberUsernames, usernameReleases, users, trainers, gyms, auditLog });
// Reviews and enquiry threads as report targets (UGC_REPORTS_EXTENDED; UGC_REPORTS.md).
export const socialReportTargets = createSocialReportTargets({
  gymReviews, trainerReviews, productReviews, trainerEngagements, marketplaceEnquiries,
  gyms, trainers, products, users, gymReviewService, trainerReviewService, shopService,
});
export const socialService = createSocialService({
  extendedTargets: socialReportTargets, extendedReportsOn: ugcReportsExtendedOn,
  usernames: usernameService, directory: companyDirectory, trainers,
  users, activities, follows, blocks, profiles: socialProfiles, groups: socialGroups,
  groupMembers: socialGroupMembers, kudos: activityKudos, comments: activityComments, views: activityViews, reports: socialReports,
  auditLog,
  // notificationService is defined further down; it's only called later.
  notify: (userId, message) => notificationService.notify(userId, message),
});
// Friend invitations by email / phone (Friends & Groups → People).
export const friendInvitationService = createFriendInvitationService({
  users, follows, blocks, invites: friendInvitations, notifications,
  notify: (userId, message) => notificationService.notify(userId, message),
  // Verified evidence only (LoginIdentifier.verifiedAt): never User.email /
  // User.phone, which are unverified and self-editable. See src/shared/verified-contacts.mjs.
  findMember: verifiedContacts.findMember, contactsFor: verifiedContacts.contactsFor,
  // FitFlex sends the invitation itself only when these are switched on
  // (FRIEND_INVITE_SMS / FRIEND_INVITE_WHATSAPP = on). SMS goes through the
  // shared SMS service and its registered sender name; WhatsApp needs an
  // approved template (FRIEND_INVITE_WHATSAPP_TEMPLATE) and a configured
  // provider. smsService / whatsApp* are defined further down; this runs later.
  delivery: () => ({
    sms: String(process.env.FRIEND_INVITE_SMS || '').toLowerCase() === 'on',
    whatsapp: String(process.env.FRIEND_INVITE_WHATSAPP || '').toLowerCase() === 'on',
  }),
  handleOf: userId => usernameService.handleOf(userId),
  smsDeliveryOf: invitationId => smsService.deliveryOf(`friend-invite:${invitationId}:`),
  // WhatsApp first (needs the channel enabled + configured and an approved
  // template); SMS through the shared SMS service when WhatsApp can't be used
  // or the number has no WhatsApp (the job in functions/jobs.mjs asks the
  // provider whether WhatsApp could deliver).
  channels: {
    whatsapp: async ({ phone, inviterName, link, locale, reference }) => {
      if (!whatsappChannelService.available()) return { status: 'skipped:whatsapp_not_available' };
      const language = locale === 'sw' ? 'sw' : 'en';
      const templateName = process.env.FRIEND_INVITE_WHATSAPP_TEMPLATE || 'friend_invitation';
      const approved = await db('WhatsAppTemplate')
        .where({ provider: whatsAppProvider.name, providerTemplateName: templateName, language, approvalStatus: 'approved' }).first('id');
      if (!approved) return { status: 'skipped:whatsapp_template_not_approved' };
      const to = whatsAppProvider.validateRecipient(phone);
      if (!to.ok) return { status: `skipped:${to.reason}` };
      const r = await whatsAppProvider.sendTemplate({
        to: to.to, templateName, language, parameters: [inviterName, link].map(whatsappParameter), category: 'utility', reference,
      });
      if (r.ok) return { status: 'sent', providerMessageId: r.providerMessageId ?? null };
      return { status: r.error === 'recipient_opted_out' ? 'skipped:recipient_opted_out' : 'failed' };
    },
    sms: async ({ phone, text, reference }) => {
      const r = await smsService.send({
        category: 'invitation', text, maxAttempts: 1,
        recipients: [{ phone, dedupeKey: `friend-invite:${reference}:${new Date().toISOString().slice(0, 13)}` }],
      });
      const x = r.results?.[0] ?? {};
      return { status: x.outcome === 'sent' ? 'sent' : (x.outcome === 'skipped' ? `skipped:${x.reason ?? 'not_sent'}` : 'failed') };
    },
    whatsappStatus: async (providerMessageId) => {
      if (!whatsappChannelService.available() || !providerMessageId) return null;
      const r = await whatsAppProvider.getDeliveryStatus(providerMessageId);
      return r?.error ? null : (r?.status ?? null);
    },
  },
  transition: async (id, from, patch, opts = {}) => {
    const q = db('FriendInvitation').where({ id, [opts.column ?? 'status']: from });
    if (opts.whereRecipientNull) q.whereNull('recipientUserId');
    return (await q.update(patch)) === 1;
  },
});
// Custom gym passes (GYM_CUSTOM_PASSES): plans, one-payment purchases and per-person subscriptions. The people a pass
// covers are notified (not asked): in-app + push, then WhatsApp, with SMS when WhatsApp cannot be used. WhatsApp needs
// an approved template per kind (GYM_PASS_WHATSAPP_TEMPLATE_ADDED / _INVITE) and a configured provider; until then SMS
// (through the shared SMS service, category 'invitation') carries the message. Contacts are VERIFIED ones only.
const gymPassWhatsapp = (kind) => ({
  template: kind === 'invite' ? (process.env.GYM_PASS_WHATSAPP_TEMPLATE_INVITE || 'gym_pass_invite') : (process.env.GYM_PASS_WHATSAPP_TEMPLATE_ADDED || 'gym_pass_added'),
  parameters: p => (kind === 'invite' ? [p.buyerName, p.planName, p.gymName, p.link] : [p.buyerName, p.planName, p.gymName, p.until]),
});
export const gymPassStore = createPgGymPassStore({ db });
export const gymPassService = createGymPassService({
  store: gymPassStore, gyms, users, auditLog, blocks, gymGate,
  contacts: { findMember: verifiedContacts.findMember, contactsFor: verifiedContacts.contactsFor },
  notify: (userId, message) => notificationService.notify(userId, message),
  localeOf: async userId => (await communicationPreferences.findByIdAsync(userId))?.locale ?? null,
  channels: {
    whatsapp: async ({ phone, kind, params, locale, reference }) => {
      if (!whatsappChannelService.available()) return { status: 'skipped:whatsapp_not_available' };
      const language = locale === 'sw' ? 'sw' : 'en';
      const cfg = gymPassWhatsapp(kind);
      const approved = await db('WhatsAppTemplate')
        .where({ provider: whatsAppProvider.name, providerTemplateName: cfg.template, language, approvalStatus: 'approved' }).first('id');
      if (!approved) return { status: 'skipped:whatsapp_template_not_approved' };
      const to = whatsAppProvider.validateRecipient(phone);
      if (!to.ok) return { status: `skipped:${to.reason}` };
      const r = await whatsAppProvider.sendTemplate({
        to: to.to, templateName: cfg.template, language, parameters: cfg.parameters({ ...params, buyerName: params.buyerName || 'FitFlex' }).map(whatsappParameter), category: 'utility', reference,
      });
      if (r.ok) return { status: 'sent' };
      return { status: r.error === 'recipient_opted_out' ? 'skipped:recipient_opted_out' : 'failed' };
    },
    sms: async ({ phone, text, reference, logText }) => {
      const r = await smsService.send({
        category: 'invitation', text, logText: logText ?? text, maxAttempts: 1,
        recipients: [{ phone, dedupeKey: `gym-pass:${reference}` }],
      });
      const x = r.results?.[0] ?? {};
      return { status: x.outcome === 'sent' ? 'sent' : (x.outcome === 'skipped' ? `skipped:${x.reason ?? 'not_sent'}` : 'failed') };
    },
  },
});
export const activityService = createActivityService({
  activities, users, routes: activityRoutes,
  resolveShare: (memberId, raw) => socialService.resolveShare(memberId, raw),
});
// A member's own runs, to their own Strava, when they tap (STRAVA_SEND, off by default).
export const stravaService = createStravaService({
  store: createStravaStore({ db }), activities, routes: activityRoutes, config: stravaConfig,
  signState: userId => signPurpose('strava_connect', { sub: userId }, '10m'),
  readState: state => (typeof state === 'string' ? verifyPurpose(state, 'strava_connect')?.sub ?? null : null),
});
export const goalService = createGoalService({ goals, trainers });
export const workoutService = createWorkoutService({
  workouts, activities, users, defaultShare: memberId => socialService.defaultShareFor(memberId),
});
export const trainingPreferenceService = createTrainingPreferenceService({ users });
// Plans come from rules today; an 'ai' provider can be added beside it later.
// FitFlex's own changes to the exercise library, laid over the built-in one.
export const exerciseAdminService = createExerciseAdminService({ exercises: trainingExercises, auditLog });
export const trainingRecommendationEngine = createRecommendationEngine({
  providers: { rules: createRulesRecommendationProvider() },
  beforeRecommend: () => exerciseAdminService.ensureFresh(),
});
export const workoutExerciseService = createWorkoutExerciseService({
  workouts, plans: trainingPlans, users, ensureLibrary: () => exerciseAdminService.ensureFresh(),
});
export const trainingPlanService = createTrainingPlanService({
  plans: trainingPlans, workouts, users, engine: trainingRecommendationEngine,
  trainers, relationships: trainerMemberRelationships, dayCompletions: programmeDayCompletions,
  notify: (userId, message) => notificationService.notify(userId, message),
});
// Programmes P1 (B1): FitFlex's authoring of published day-by-day programmes. Works while
// PROGRAMMES_CATALOGUE is off, so they can be prepared before launch.
export const programmeService = createProgrammeService({
  programmes, plans: trainingPlans, auditLog,
  exerciseExists: id => Boolean(exerciseById(id)?.active),
  ensureLibrary: () => exerciseAdminService.ensureFresh(),
  catalogueOn: programmesCatalogueOn,
});
export const trainerPlanService = createTrainerPlanService({
  plans: trainingPlans, workouts, users, relationships: trainerMemberRelationships, trainers, workoutPlans,
  engine: trainingRecommendationEngine,
  notify: (userId, message) => notificationService.notify(userId, message),
});
export const gymSharingService = createGymSharingService({
  usernames: usernamesLazy, sharing: gymMemberSharing, gyms, subscriptions, checkins, activities, users,
  challengeProgressFor: (...args) => challengeService.memberProgressForCreator(...args),
});
export const challengeService = createChallengeService({
  usernames: usernamesLazy, challenges, participants: challengeParticipants, users, trainers, gyms,
  relationships: trainerMemberRelationships, gymMemberSharing,
  gymMemberIds: memberId => gymSharingService.memberGymIds(memberId),
  activities, checkins, teams: challengeTeams, corporateEmployees, subscriptions, rewardAwards: challengeRewards,
  directory: companyDirectory,
});

// Internal product analytics (admin portal only).
export const analyticsService = createAnalyticsService({
  users, activities, workouts, goals, checkins, challenges,
  participants: challengeParticipants, relationships: trainerMemberRelationships,
  gymSharing: gymMemberSharing, gyms,
});

// Push is off unless PUSH_NOTIFICATIONS=on, so local dev and tests never call FCM.
export const notificationService = createNotificationService({
  users, deviceTokens, notifications, whatsApp: whatsAppService,
  getMessaging: process.env.PUSH_NOTIFICATIONS === 'on' ? () => { initFirebaseAdmin(); return getMessaging(); } : null,
  // Opens and taps of campaign messages update the communications ledger.
  // deliveryService is defined further down; these only run later.
  onOpened: (rows) => deliveryService.onOpened(rows),
  onClicked: (row, opts) => deliveryService.onClicked(row, opts),
  // The member's chosen message language: every text the server builds through
  // shared/notification-texts.mjs (and trainer_booking_no_show) is sent in it.
  localeOf: async userId => (await communicationPreferences.findByIdAsync(userId))?.locale ?? null,
  // A notice no phone took as a push may go by WhatsApp (WHATSAPP_SERVICE_MESSAGES, off by default).
  onPushMissed: (userId, notice) => whatsappServiceMessages.notice(userId, notice),
});

// Refunds: raised by cancellations the terms allow or by request; paid by FitFlex staff.
export const refundService = createRefundService({
  refunds, paymentRequests, subscriptions, users, auditLog,
  heldByGymGate: async (request) => {
    const target = request.passPurchaseId || request.bookingGroupId;
    if (!target) return false;
    return (await auditLog.filterByColumnAsync('target', target)).some(a =>
      ['gym_pass_purchase_fulfilment_held', 'trainer_booking_fulfilment_held'].includes(a.action) && a.after?.paymentRequestId === request.id);
  },
  notify: (userId, message) => notificationService.notify(userId, message),
  onPaid: refund => (refund.kind === 'shop_order' ? shopService.markOrderRefunded(refund.orderId) : refund.kind === 'event_order' ? eventsRefundsService.onPaid(refund) : null),
  // Marathon & Events S4 (kind event_order; eventsRefundsService is defined further down, these only run at request time).
  onApproved: refund => eventsRefundsService.onApproved(refund),
  beforePaid: refund => (refund.kind === 'event_order' ? eventsRefundsService.beforePaid(refund) : null),
  onRejected: refund => eventsRefundsService.onRejected(refund),
  tellEvent: async (refund, type, extra) => eventsRefundsService.tellRefund(refund, await db('Event').where({ id: refund.eventId }).first('title'), type, extra),
  enrichRows: rows => eventsRefundsService.enrich(rows),
  raiseForEventPayment: args => eventsRefundsService.adminRaiseForPayment(args),
  // Slice D (REFUND_STATEMENT_CLAWBACK, off by default): reached lazily, it runs at request time only.
  clawback: args => refundClawbackService.raiseForRefund(args),
});
export const refundClawbackService = createRefundClawbackService({ workflow: settlementWorkflowService });
// Held payments worklist (audit M5; HELD_PAYMENTS_WORKLIST): provider money no request could take, and its refund.
export const heldPaymentsService = createHeldPaymentsService({ auditLog, paymentRequests, refunds, refundService, enabled: heldPaymentsWorklistOn,
  // The request row is locked and re-read, and the refund and its audit rows are written, in one transaction.
  transact: fn => db.transaction(async trx => fn({
    lockTransaction: txn => trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`held-refund:${txn}`]),
    lockRequest: id => trx('PaymentRequest').where({ id }).forUpdate().first(),
    refunds: {
      filterByColumnAsync: (col, value) => trx('Refund').where({ [col]: value }),
      insertAsync: async row => (await trx('Refund').insert(row).returning('*'))[0],
    },
    auditLog: { insertAsync: row => trx('AuditLog').insert(row) },
  })),
});
// A sponsor-covered trainer session returns what the member paid for it (no double charge).
export const b2bSponsorRefundService = createB2BSponsorRefundService({ db, refundService, trainerBookings });

// Identity V2 · I6: invitations (gym staff and trainers; no credentials set by organisations).
export const invitationService = createInvitationService({
  db, users, trainers, auditLog, ownerStaffAclScopes: GYM_STAFF_ACL_SCOPES,
  reinstateStaff: args => ownerStaffService.reinstateReleased(args),
  notify: (userId, message) => notificationService.notify(userId, message),
  activateDirectMembership: args => memberManagement.activateDirectMembership(args),
  gymSaleGate: async gymId => gymGate.check(await gymService.loadById(gymId), GYM_PURPOSES.DESK_SALE),
  createPersona: args => identityLinkService.createPersona(args),
  vendorStaffRoles: [...VENDOR_STAFF_ROLES], vendorStaffPermissions: [...VENDOR_STAFF_PERMISSIONS],
  ensureVendor: vendorUserId => orgMembershipService.syncUser(vendorUserId),
  // The invited person is told directly; someone new to FitFlex gets a start
  // PIN (only while FitFlex keeps PINs). Declared below, so reached lazily.
  senders: { sms: () => smsSender(), email: () => emailSender() },
  startPin: {
    enabled: () => identityFlag('V2_PIN_LOGIN') && pinAuthService.configured(),
    hash: (invitationId, pin) => pinAuthService.startPinHash(invitationId, pin),
  },
  isRegistered: identifier => registrationService.alreadyRegistered(identifier),
  localeOf: async userId => (await communicationPreferences.findByIdAsync(userId))?.locale ?? null,
  // Placeholder until the app is in the stores: the web app.
  appLink: () => process.env.APP_DOWNLOAD_LINK || 'https://fitflex-af-app.web.app',
  newTrainerProfile: async ({ userId, displayName, email, phone }) => {
    const row = trainerService.normalizeTrainerPayload({
      id: `trn_${randomUUID().slice(0, 8)}`, userId, displayName: displayName || email || phone || 'Trainer',
      email, phone, gymIds: [], status: 'active', approvalStatus: 'approved',
    }, {});
    await trainers.upsertAsync(t => t.id === row.id, row);
    return trainers.find(t => t.id === row.id) || row;
  },
});
// Identity V2 · I6a: a person proves an email or phone with a code FitFlex sends.
export const identifierService = createIdentifierService({
  db, users, identityLink: identityLinkService, auditLog,
  senders: { sms: smsSender, email: emailSender },
  // Codes are stored as a keyed hash; the key is the server's signing secret.
  secret: process.env.JWT_SECRET || 'fitflex-dev-secret-change-me',
  claimInvitations: personId => invitationService.claimFor(personId),
  linkingEnabled: () => identityFlag('V2_LINKING'),
});
// Identity V2 · I7a: number or email + PIN, checked by FitFlex.
// Replaceable, so specs can stand in for Firebase.
export const firebasePasswordCheck = { verify: verifyFirebasePassword };
export const pinAuthService = createPinAuthService({
  db, users, codes: identifierService, identityLink: identityLinkService, auditLog,
  sessionForPerson: personId => authService.sessionForPerson(personId),
  verifyFirebasePassword: (...args) => firebasePasswordCheck.verify(...args), signPurpose, verifyPurpose,
  forgetSession: invalidateAccountStatus,
  invitationsFor: async personId => (await invitationService.listMine({ personId })).invitations,
  linkingEnabled: () => identityFlag('V2_LINKING'),
  // The key the PIN is mixed with before hashing. It must be set in production
  // and never change afterwards, or every stored PIN stops matching.
  pepper: () => pinPepper(),
});
// Security incident reports (S4b). Dormant behind SECURITY_INCIDENT_REPORTS (needs WEB_QR_CHECKIN).
export const securityIncidentService = createSecurityIncidentService({
  db, pinAuth: pinAuthService, ops: opsService, auditLog,
  notify: (userId, message) => notificationService.notify(userId, message),
  localeOf: async userId => (await communicationPreferences.findByIdAsync(userId))?.locale ?? null,
  reportsOn: securityIncidentReportsOn, maxPerDay: securityReportMaxPerDay,
});
// Identity V2 · I7b: register with a number or email, a code, then a PIN.
export const registrationService = createRegistrationService({
  db, users, codes: identifierService, identityLink: identityLinkService, pinAuth: pinAuthService, auditLog,
  sessionForPerson: personId => authService.sessionForPerson(personId),
  approvalStatusForRole, signPurpose, verifyPurpose,
  claimInvitations: personId => invitationService.claimFor(personId),
  linkingEnabled: () => identityFlag('V2_LINKING'),
  onAccountClosed: row => partnerMediaService.purgeAccount(row, { cause: 'registration_withdrawn' }),
});
// A person with no profile yet: invited with a start PIN, or still to choose a role.
export const onboardingService = createOnboardingService({
  db, users, pinAuth: pinAuthService, invitations: invitationService, identityLink: identityLinkService, auditLog,
  sessionForPerson: personId => authService.sessionForPerson(personId),
  isRegistered: identifier => registrationService.alreadyRegistered(identifier),
  approvalStatusForRole, verifyPurpose,
});
// Identity V2 · I7e: replace the number or email a person signs in with.
export const identifierChangeService = createIdentifierChangeService({
  db, users, codes: identifierService, pinAuth: pinAuthService, identityLink: identityLinkService, auditLog,
  senders: { sms: smsSender, email: emailSender },
  linkingEnabled: () => identityFlag('V2_LINKING'),
});
// Identity V2 · account recovery for someone who lost every verified number and email (member path).
export const accountRecoveryService = createAccountRecoveryService({
  db, users, codes: identifierService, pinAuth: pinAuthService, identityLink: identityLinkService,
  senders: { sms: smsSender, email: emailSender }, signPurpose, verifyPurpose, partnerGate, auditLog,
  linkingEnabled: () => identityFlag('V2_LINKING'),
});
// SMS for communications and reminders: the provider named by SMS_PROVIDER
// (credentials from the environment only), "not configured" by default.
export const smsProvider = createSmsProvider();
export const smsService = createSmsService({
  db, provider: smsProvider, auditLog,
  // automationService is defined further down; this only runs later.
  gymsWithReminders: () => automationService.gymsWithReminders(),
  whatsapp: () => whatsappServiceMessages,
});
// Verification codes keep their own sender (VERIFICATION_SMS_PROVIDER); each
// send is also written, redacted, to the SMS log. Hoisted: the identity
// services above take it as `senders.sms`.
function smsSender() { return smsService.verificationSender(plainSmsSender()); }
// WhatsApp for communications: the provider named by WHATSAPP_PROVIDER
// (credentials from the environment only), "not configured" by default.
// Available when a provider is configured and the admin kill switch is on.
export const whatsAppProvider = createWhatsAppProvider();
export const whatsappChannelService = createWhatsAppChannelService({ db, provider: whatsAppProvider, auditLog, serviceMessages: () => whatsappServiceMessages });
// One message to one person about their own session, pass or order
// (WHATSAPP_SERVICE_MESSAGES). Its SMS goes through the shared SMS service
// under the reminder's own key, so a reminder is never texted twice.
export const whatsappServiceMessages = createWhatsAppServiceMessages({
  db, channel: whatsappChannelService,
  sendSms: async ({ phone, userId, text, dedupeKey }) => {
    const r = await smsService.send({ category: 'reminder', text, recipients: [{ phone, userId, dedupeKey }] });
    return r.results[0];
  },
});
whatsappChannelService.isEnabled().catch(() => {});
// Communications audiences: who a gym (its direct members only) or FitFlex
// can message.
export const segmentService = createSegmentService({
  db, communicationPreferences, deviceTokens,
  pushAvailable: () => process.env.PUSH_NOTIFICATIONS === 'on',
  whatsappAvailable: () => whatsappChannelService.available(),
  smsAvailable: () => smsService.available(),
});
const positiveInt = (v, fallback) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : fallback);
// FitFlex system templates and each gym's own.
export const templateService = createTemplateService({
  db, templates: communicationTemplates, gyms,
  renewalLink: process.env.COMMS_RENEWAL_URL || null,
  whatsappProvider: () => (whatsAppProvider.configured ? whatsAppProvider.name : null),
});
// Communication history: reads the message ledger (campaigns, recipients,
// member timelines, the message log).
export const communicationHistoryService = createCommunicationHistoryService({ db });
// Communication analytics: delivery, engagement and attributed payments.
export const communicationAnalyticsService = createCommunicationAnalyticsService({ db });
// Who may send communications, and for which gyms — checked against the
// account on every request, not just the token.
export const communicationAccess = createCommunicationAccess({ db, resolveRequestUser });
// Lifecycle automations: welcome, expiry reminders, expired, failed
// payment, inactivity — sent through the same ledger and dispatcher.
export const automationService = createAutomationService({
  db, segmentService, templateService, auditLog,
  renewalLink: process.env.COMMS_RENEWAL_URL || null,
  maxPerRun: positiveInt(process.env.COMMS_AUTOMATION_MAX_PER_RUN, 300),
  marketingWeeklyCap: positiveInt(process.env.COMMS_MARKETING_WEEKLY_CAP, 2),
});
export const campaignService = createCampaignService({
  db, campaigns: communicationCampaigns, gyms, segmentService, auditLog, templateService,
  historyService: communicationHistoryService,
  largeSendThreshold: positiveInt(process.env.COMMS_LARGE_SEND_THRESHOLD, 200),
  marketingWeeklyCap: positiveInt(process.env.COMMS_MARKETING_WEEKLY_CAP, 2),
  renewalLink: process.env.COMMS_RENEWAL_URL || null,
});
// Delivers queued campaign messages through the inbox, FCM, WhatsApp and SMS above.
export const deliveryService = createDeliveryService({
  db, notificationService, campaignService, whatsappChannel: whatsappChannelService, smsChannel: smsService,
  batchSize: positiveInt(process.env.COMMS_DISPATCH_BATCH, 200),
});
export const communicationPreferenceService = createCommunicationPreferenceService({
  preferences: communicationPreferences,
  whatsappAvailable: () => whatsappChannelService.available(),
  smsAvailable: () => smsService.available(),
});
export const challengeRewardService = createChallengeRewardService({
  challenges, participants: challengeParticipants, awards: challengeRewards, users, corporateEmployees,
  challengeService, auditLog, directory: companyDirectory,
  notify: (userId, message) => notificationService.notify(userId, message),
});
export const trainerClientService = createTrainerClientService({
  usernames: usernamesLazy, relationships: trainerMemberRelationships, trainers, users, workouts, workoutPlans, activities, goals, partnerGate,
  notify: (userId, message) => notificationService.notify(userId, message),
  challengeProgressFor: (...args) => challengeService.memberProgressForCreator(...args),
  challenges, participants: challengeParticipants,
});
// Partner KYC/KYB: what gym owners, trainers, vendors and companies must provide.
export const partnerKycService = createPartnerKycService({
  users, gyms, trainers, corporateAccounts,
  partnerKycCases, partnerPeople, partnerDocuments, partnerChecks,
  partnerSettlementAccounts, partnerAgreements, partnerKycEvents, auditLog,
  // notificationService is defined earlier in this file; it's only called later.
  notify: (userId, message) => notificationService.notify(userId, message),
  // KYC documents stay private in the database; the API streams them after its own checks. Ones sent before that are on Zebra.
  documentFiles: createPgPartnerDocumentFiles({ db }),
  olderDocumentStore: createZebraDocumentStore(),
  // Events · S2: the organizer record its checklist reads, and the hook that keeps EventOrganizer.status
  // derived from the case (eventsOrganizerService is declared below; only called later).
  eventOrganizerOf: userId => eventCatalogueStore.organizerOfOwner(userId),
  onCaseStatusChanged: (kycCase, change) => eventsOrganizerService.syncOrganizerStatus(kycCase, { reasonNote: change?.reasonNote ?? null }),
  opensOnApproval: gym => !(gymActivationOn() && activatesHere(gym)),
});
// Gym directory Phase 4: a gym owner claims the listing of their gym (GYM_CLAIMS, off by default). Papers are kept in the database.
export const gymClaimService = createGymClaimService({
  db, gyms, enabled: gymClaimsOn, verifiedContactsOf: userId => verifiedContacts.contactsFor(userId),
  users, identityLink: identityLinkService, assertPartnerAge: ({ user }) => personalDetailsService.assertPartnerAge({ user }),
  notify: (userId, message) => notificationService.notify(userId, message), afterLink: userId => orgMembershipService.syncUser(userId),
});
// Gym directory Phase 6: members ask for a listed gym or report a mistake (GYM_DEMAND, off by default).
export const gymDemandService = createGymDemandService({ db, enabled: gymDemandOn, notify: (userId, message) => notificationService.notify(userId, message) });
// Gym directory Phase 8: many draft listings from one file (GYM_IMPORT, off by default).
export const gymImportService = createGymImportService({ db, gyms, directory: gymDirectoryService, enabled: gymImportOn });
// Gym directory Phase 5: a claimed listing becomes a partner gym (GYM_ACTIVATION, off by default).
export const gymActivationService = createGymActivationService({
  db, gyms, enabled: gymActivationOn,
  // Rewards first (never throws), then the members who asked to know.
  onOpened: async (gym) => { await loyaltyAutoEnableService.ensure(gym.id); return gymDemandService.opened(gym); },
  notify: (userId, message) => notificationService.notify(userId, message),
  kycOf: async (userId) => {
    const partner = await partnerKycService.resolvePartner('gym_owner', userId);
    return partner.error ? null : partnerKycService.overview(partner, { audience: 'admin' });
  },
});
// Phase B · B4a: one partner progress tracker on GET /me/kyc (flag PARTNER_PROGRESS; read-only).
export const partnerProgressService = createPartnerProgressService({ gyms, trainers, partnerGate, payoutEligibility });
export const termsService = createTermsService({ users, partnerKycService, auditLog });

// Moderation & Promotion. Moderation decides what may be shown; promotions decide
// what is highlighted among what may be shown. Neither changes discovery yet.
/**
 * Changes to promotions and moderation decisions are made one at a time across servers: a Postgres advisory lock
 * held for the length of the change (the same technique as the job locks in ops-service). Admin traffic is low,
 * so one lock for all of it is the simple and safe choice.
 */
const withPromotionLock = (key, fn) => db.transaction(async (trx) => {
  await trx.raw('select pg_advisory_xact_lock(hashtext(?))', [key]);
  return fn();
});
export const entityResolver = createEntityResolver({
  gyms, trainers, users, products, partnerGate,
  // Vendors are Users: read only those rows, not every member.
  listVendors: () => db('User').where({ userType: 'vendor' }),
});
export const moderationService = createModerationService({
  states: moderationStates, events: moderationEvents, entities: entityResolver, auditLog,
  // promotionService is defined below; this only runs later, per decision.
  onEntityBlocked: (...args) => promotionService.holdForEntity(...args),
  withLock: withPromotionLock,
});
export const promotionService = createPromotionService({
  promotions, placements: promotionPlacements, campaigns: promotionCampaigns, configs: placementConfigs,
  geoAreas, entities: entityResolver, moderation: moderationService, auditLog, organizations: b2bOrganizations,
  withLock: withPromotionLock,
});
export const discoveryService = createDiscoveryService({
  gymService, trainerService, shopService, partnerGate, moderationGate, promotionService, configs: placementConfigs, geoAreas,
  signToken: signServedToken,
});

// Promotion analytics: events from the apps, purchases the server can verify, and what they add up to.
export const promotionEventsService = createPromotionEventsService({ db, promotions });
export const promotionAnalyticsService = createPromotionAnalyticsService({
  db, promotions, campaigns: promotionCampaigns, entities: entityResolver,
});

// Shop home (GET /shop/home, behind SHOP_HOME_V2): role sections over the same catalogue, Featured system and orders.
// Sales are read from paid, not cancelled orders of the last 30 days only, newest first and capped, so memory stays bounded.
const SHOP_HOME_MAX_ORDERS = 20_000;
// Shop home banners (SHOP_BANNERS, Phase 2 slice 1): vendor proposals, staff approval, the live
// list for GET /shop/home. Photos use the app-photo pipeline: private on Zebra until approved.
export const shopBannerService = createShopBannerService({
  store: createPgShopBannerStore({ db }),
  documentStore: createZebraDocumentStore(),
  publicStore: createZebraPublicStore(),
  partnerGate, moderationGate,
  notifyVendor: (vendorId, type, data) => shopService.notifyVendor(vendorId, type, data),
});
// Partner hero photo and logo (PARTNER_MEDIA; plan partner-hero-media-plan.md): bytes in Postgres,
// live at once, FitFlex reviews afterwards; takedowns tell the partner (inbox + push).
export const partnerMediaService = createPartnerMediaService({
  store: createPgPartnerMediaStore({ db }),
  notify: (userId, message) => notificationService.notify(userId, message),
  localeOf: async userId => (await communicationPreferences.findByIdAsync(userId))?.locale ?? null,
  orgAuthzMode,
});
// "Personalised shop" switch (SHOP_PERSONALISATION, Phase 2 slice 2): one row per Person, no row = on.
export const shopPreferenceService = createShopPreferenceService({
  store: createPgShopPreferenceStore({ db }), users, identityLink: identityLinkService,
  trainerProfileOf: userId => trainerService.findProfileByUser(userId),
  // Partner DOB slice 4 (SHOP_PERSONALISATION_PARTNERS): the Person's declared date of birth and gender only.
  personDetailsOf: personId => readPersonDetails(db, personId),
  // Security review M1: every member persona of the Person, suspended or not (as memberDateOfBirth).
  memberRowsOf: personId => db('User').where({ personId, userType: 'member' }).select('id', 'memberProfile'),
});
// Purchase history is the person's own orders only, read per request; capped so memory stays bounded.
const SHOP_HISTORY_MAX_ORDERS = 500;
export const shopHomeService = createShopHomeService({
  bannerFeed: args => shopBannerService.feed(args),
  flashSales: flashSaleService.pricing,
  preferences: shopPreferenceService,
  buyerPaidOrders: ({ buyerIds, since }) => (buyerIds.length ? db('ShopOrder')
    .whereIn('buyerId', buyerIds).where({ paymentStatus: 'paid' }).whereNot({ status: 'cancelled' }).where('createdAt', '>=', since)
    .orderBy('createdAt', 'desc').limit(SHOP_HISTORY_MAX_ORDERS)
    .select('id', 'buyerId', 'items', 'status', 'paymentStatus', 'createdAt') : []),
  shopService, discoveryService, promotionService, users, trainerService, identityLink: identityLinkService,
  recentPaidOrders: ({ since }) => db('ShopOrder')
    .where({ paymentStatus: 'paid' }).whereNot({ status: 'cancelled' }).where('createdAt', '>=', since)
    .orderBy('createdAt', 'desc').limit(SHOP_HOME_MAX_ORDERS)
    // pickupGymId + buyerId: slice 3 counts DISTINCT buyers picking up at gyms in a city ("Popular near you",
    // k = 5). Both are dropped from the cached rows once counted (shop-home-service loadNear).
    .select('id', 'buyerRole', 'items', 'status', 'paymentStatus', 'createdAt', 'pickupGymId', 'buyerId'),
  signToken: signServedToken,
  // Slice 3 (SHOP_NEAR_YOU): areas and the pickup gyms' cities. Read only while the flag is on.
  geoAreas,
  gymAreas: () => db('Gym').whereNotNull('cityId').orWhereNotNull('regionId').select('id', 'cityId', 'regionId'),
});

// Admin-managed app photos (HERO_IMAGES_CMS, plan slice 4). Uploads stay private on Zebra (the
// KYC document store); public files are made only on publish.
export const heroImageService = createHeroImageService({
  store: createPgHeroImageStore({ db }),
  documentStore: createZebraDocumentStore(),
  publicStore: createZebraPublicStore(),
});

// Marathon & running events · S2: organizer capability, event management, admin moderation, discovery.
// Dormant behind EVENTS_MODULE (every route but GET /events/options answers 404 feature_disabled).
export const eventCatalogueStore = createPgEventCatalogueStore({ db, waitlistOn: eventsWaitlistOn });
registerOrganizerLookup(userId => eventCatalogueStore.organizerForUser(userId));
export const eventsOrganizerService = createEventsOrganizerService({
  db, eventStore, catalogue: eventCatalogueStore, users, identityLink: identityLinkService, partnerKyc: partnerKycService,
  invitations: invitationService, orgMemberships: orgMembershipService, auditLog,
  notify: (userId, message) => notificationService.notify(userId, message),
  closingSoonHours: eventsClosingSoonHours, autoCompleteGraceHours: eventAutoCompleteGraceHours,
  // S3: the overview counters (eventsRegistrationService is defined below; only called later).
  registrationTotals: organizerId => eventsRegistrationService.organizerTotals(organizerId),
  moreTypes: eventsMoreTypesOn,
});
// S5: a bilingual in-app notice to an organizer's owner and admins (payout schedule changed, API client events, webhook auto-disabled).
const notifyOrganizerTeam = async (organizerId, { id, type, en, sw, roles = ['owner', 'admin'] }) => {
  const staff = await db('EventOrganizerStaff').where({ organizerId, status: 'active' }).whereIn('role', roles).select('userId');
  for (const s of staff) {
    const locale = await communicationPreferences.findByIdAsync(s.userId).then(p => p?.locale ?? null).catch(() => null);
    const t = locale === 'sw' ? sw : en;
    await notificationService.notify(s.userId, { id: `${id}_${s.userId}`.slice(0, 60), type, title: t.title, body: t.body, data: { organizerId, locale: locale === 'sw' ? 'sw' : 'en', titleEn: en.title, bodyEn: en.body, titleSw: sw.title, bodySw: sw.body } });
  }
};
export const eventsAdminService = createEventsAdminService({ db, catalogue: eventCatalogueStore, organizerService: eventsOrganizerService, closingSoonHours: eventsClosingSoonHours, getRefunds: () => eventsRefundsService, notifyTeam: notifyOrganizerTeam });
export const eventsDiscoveryService = createEventsDiscoveryService({
  catalogue: eventCatalogueStore, closingSoonHours: eventsClosingSoonHours,
  flags: { module: eventsModuleOn, favourites: eventsFavouritesOn, registration: eventsRegistrationOn, moreTypes: eventsMoreTypesOn },
  // S5: the ops switches the apps and the portal read (webhooks is false without EVENTS_WEBHOOK_SECRET_KEY: fail closed).
  waitlistView: () => (eventsWaitlistOn() ? eventsWaitlistService.view() : null),
  opsOptions: () => ({ kit: eventsKitOpsOn(), api: eventsOrganizerApiOn(), webhooks: eventsWebhooksOn() && Boolean(webhookKeyRing()), kitOffline: eventsKitOfflineOn() && Boolean(eventTicketKeyRing()) }),
  // S3 (spec §3.1): the registration keys of the probe. payment is 'none' in S3 (S4 derives manual / provider).
  registrationOptions: () => ({
    holdTtlMinutes: eventStore.holdTtlMinutes(), maxParticipantsPerOrder: eventsMaxParticipantsPerOrder(), teams: true, corporate: true,
    claim: { smsCodes: smsSender().configured === true, emailCodes: emailSender().configured === true },
    consentTextVersion: eventsConsentTextVersion(),
    // Place handover (D86–D89): change who runs a paid unclaimed place; the ticket from the claim link.
    handover: eventsPlaceHandoverOn(),
    // S4 (§3.1): payment 'none' | 'manual' | 'provider' (fail closed without EVENT_TICKET_SECRET), the quoted targets, hold rules, ticket capabilities.
    ...eventsPaymentsService.optionsBlock(), refundDays: eventsRefundTargetDays(),
  }),
});
// Marathon & running events · S3: registration modes, checkout orders, claims, teams, corporate rosters.
// Dormant behind EVENTS_REGISTRATION (needs EVENTS_MODULE): every route answers 404 feature_disabled otherwise.
// Claim invitations and cancellation notices go through the shared SMS service like B2B invites.
const eventSenders = {
  sms: () => ({
    configured: smsProvider.configured === true,
    send: async (to, { text }) => {
      const out = await smsService.send({ category: 'invitation', text, recipients: [{ phone: to }], maxAttempts: 1 });
      const r = out.results[0] ?? {};
      return r.outcome === 'sent' ? { ok: true } : { ok: false, error: r.reason ?? r.error ?? 'not_accepted' };
    },
  }),
  email: () => emailSender(),
};
const eventsLocaleOf = async userId => (await communicationPreferences.findByIdAsync(userId))?.locale ?? null;
export const eventsRegistrationService = createEventsRegistrationService({
  db, eventStore, catalogue: eventCatalogueStore, users, verifiedContacts, auditLog,
  notify: (userId, message) => notificationService.notify(userId, message),
  localeOf: eventsLocaleOf,
  closingSoonHours: eventsClosingSoonHours,
  claimCodes: () => ({ smsCodes: smsSender().configured === true, emailCodes: emailSender().configured === true }),
  senders: eventSenders,
  handoverOn: eventsPlaceHandoverOn,
  // S4: payments and refunds (defined below; read at request time).
  getPayments: () => eventsPaymentsService, getRefunds: () => eventsRefundsService,
  // S5: the keyset roster, only while EVENTS_KIT_OPS is on.
  getRosterSync: () => (eventsKitOpsOn() ? eventsSyncService : null),
  // S7: the queue gate, the order `source` and the view flags, only while EVENTS_WAITLIST is on.
  getWaitlist: () => (eventsWaitlistOn() ? eventsWaitlistService : null),
});
export const eventsRosterService = createEventsRosterService({ db, registration: eventsRegistrationService, users, closingSoonHours: eventsClosingSoonHours, getRefunds: () => eventsRefundsService });

// Marathon & running events · S4: payments (members through AzamPay; an organisation by payment notice), tickets, refunds. Dormant behind
// EVENTS_PAYMENTS_AZAMPAY / EVENTS_PAYMENTS_MANUAL: with both off GET /events/options.payment is 'none' and S3 is unchanged.
export const eventsPaymentsService = createEventsPaymentService({
  db, eventStore, money: eventMoneyStore, registration: eventsRegistrationService, users, references: paymentReferenceStore,
  flags: { manual: eventsPaymentsManualOn, provider: eventsPaymentsAzampayOn },
  // A member's event order is paid through AzamPay.
  providerEffective: () => mobileMoneyService.options().enabled === true,
  providerSettle: requestId => mobileMoneyService.settleById(requestId),
  notify: (userId, message) => notificationService.notify(userId, message),
  localeOf: eventsLocaleOf,
  ops: opsService,
});
export const eventsRefundsService = createEventsRefundService({
  db, eventStore, money: eventMoneyStore, registration: eventsRegistrationService,
  getPayments: () => eventsPaymentsService, getRefundService: () => refundService,
  notice: (userId, n) => eventsPaymentsService.internals.notice(userId, n),
  senders: eventSenders, ops: opsService,
});
opsService.register({
  name: 'event-payment-reconciliation', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event payment reconciliation', schedule: { type: 'every', minutes: 60 }, quiet: true, domain: 'finance',
  description: 'Event payments: re-applies approved payments whose order is not confirmed, expires AzamPay prompts whose callback never came (AzamPay has no status query), retries unsent claim invitations once, and re-applies paid refunds whose places were not updated. Does nothing unless EVENTS_MODULE and EVENTS_REGISTRATION are on. Bounded to 100 rows per step; safe to run twice.',
  run: async () => {
    if (!eventsRegistrationOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventsPaymentsService.sweep({ refunds: eventsRefundsService });
    const processed = r.repaired + r.settled + r.expired + r.invited + r.refundsApplied + r.batchesResumed + r.failed;
    return { processed, succeeded: processed - r.failed, failed: r.failed, ...r };
  },
});
opsService.register({
  name: 'event-lifecycle', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event lifecycle', schedule: { type: 'every', minutes: 5 }, quiet: true,
  description: 'Moves events along automatically: published → registration_closed at registrationClosesAt, → in_progress at startsAt, in_progress → completed at endsAt + EVENT_AUTO_COMPLETE_GRACE_HOURS (default 6). Does nothing unless EVENTS_MODULE is on.',
  run: async () => {
    if (!eventsModuleOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventsOrganizerService.runLifecycle();
    return { processed: r.due, succeeded: r.moved, failed: r.failed, ...r };
  },
});

// Marathon & running events · S5: venue operations, the organizer API and signed webhooks. All dormant: every route answers
// 404 feature_disabled unless EVENTS_KIT_OPS / EVENTS_ORGANIZER_API / EVENTS_WEBHOOKS (each with EVENTS_MODULE and EVENTS_REGISTRATION) is on,
// and the webhook jobs also need EVENTS_WEBHOOK_SECRET_KEY. docs/design/events-s5-venue-api-and-webhooks.md.
export const eventsOpsService = createEventsOpsService({
  db, eventStore, ticketRing: eventTicketKeyRing, localeOf: eventsLocaleOf, notify: (userId, message) => notificationService.notify(userId, message),
});
export const eventsSyncService = createEventsSyncService({ db, feedLagSeconds: eventsFeedLagSeconds, exportMaxRows: eventsExportMaxRows });
export const eventsIntegrationsService = createEventsIntegrationsService({
  db, localeOf: eventsLocaleOf, notify: (userId, message) => notificationService.notify(userId, message),
  maxClients: eventsApiMaxClients, defaultRate: eventsApiDefaultRate, tokenTtlSeconds: eventsApiTokenTtlSeconds, allowlist: eventsApiAllowlist,
});
registerApiClientStore(eventsIntegrationsService.authStore);
export const eventsWebhookService = createEventsWebhookService({
  db, localeOf: eventsLocaleOf, notify: (userId, message) => notificationService.notify(userId, message), keyRing: webhookKeyRing,
  track: (name, props, opts) => eventsAnalyticsService.track(name, props, opts),
  config: { perHostBatch: eventsWebhookPerHostBatch, maxEndpoints: eventsWebhookMaxEndpoints, timeoutMs: eventsWebhookTimeoutMs, maxAttempts: eventsWebhookMaxAttempts, batch: eventsWebhookBatch, lagSeconds: eventsFeedLagSeconds },
});
opsService.register({
  name: 'event-webhook-fanout', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event webhook fan-out', schedule: { type: 'every', minutes: 1 }, quiet: true,
  description: 'Events webhooks (S5): turns unpublished outbox rows into deliveries for the SAME organizer\'s verified, subscribed endpoints (the organizer match is in the SQL join) and marks them published. Does nothing unless EVENTS_WEBHOOKS is on and EVENTS_WEBHOOK_SECRET_KEY is set.',
  run: async () => {
    if (!eventsWebhooksOn() || !eventsWebhookService.enabled()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventsWebhookService.fanout();
    return { processed: r.rows, succeeded: r.rows, failed: 0, ...r };
  },
});
opsService.register({
  name: 'event-webhook-deliver', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event webhook delivery', schedule: { type: 'every', minutes: 1 }, quiet: true,
  description: 'Events webhooks (S5): sends due deliveries (SKIP LOCKED claim with a lease, SSRF re-check and pinned connection on every attempt, backoff 1m·5m·15m·1h·3h·6h·12h·24h, dead letter, auto-disable with a notice). Does nothing unless EVENTS_WEBHOOKS is on and EVENTS_WEBHOOK_SECRET_KEY is set.',
  run: async () => {
    if (!eventsWebhooksOn() || !eventsWebhookService.enabled()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventsWebhookService.deliverDue();
    return { processed: r.claimed, succeeded: r.delivered, failed: r.failed + r.dead, ...r };
  },
});
opsService.register({
  name: 'event-webhook-retention', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event webhook retention', schedule: { type: 'daily', utc: '02:40' }, quiet: true,
  description: 'Events webhooks and API (S5): attempts kept 30 days, deliveries and published outbox rows 90 days, idempotency rows 7 days, API usage rows 90 days; API client expiry notices at 14 and 3 days. Does nothing unless EVENTS_MODULE and EVENTS_REGISTRATION are on.',
  run: async () => {
    if (!eventsRegistrationOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventsWebhookService.retention();
    const s = await eventsIntegrationsService.sweep();
    const processed = r.attempts + r.deliveries + r.outbox + r.idempotency + s.notices + s.purged;
    return { processed, succeeded: processed, failed: 0, ...r, ...s };
  },
});

// Marathon & running events · S6: results, run links, medals and rewards (docs/design/events-s6-runs-results-medals-rewards.md).
// Dormant behind EVENTS_RESULTS / EVENTS_RUNS / EVENTS_RESULTS_PUBLIC / EVENTS_REWARDS / EVENTS_MEDAL_ART (each with EVENTS_MODULE and
// EVENTS_REGISTRATION): with all five off every S6 route answers 404 feature_disabled and S5 behaviour is unchanged.
export const eventsResultsService = createEventsResultsService({
  db, eventStore, localeOf: eventsLocaleOf,
  notice: (userId, message) => eventsPaymentsService.internals.notice(userId, message),
  importMaxRows: eventsResultsImportMaxRows, disputeDefaultHours: eventsResultsDisputeDefaultHours, pushMax: eventsResultsPushMax, clauseVersions: eventsResultsConsentVersions,
  rewardsOn: eventsRewardsOn,
});
export const eventsRunLinkService = createEventsRunLinkService({
  db, results: eventsResultsService, recordRun: (memberId, body) => activityService.recordRun(memberId, body),
  toleranceBps: eventsRunDistanceToleranceBps, maxDaysAfter: eventsRunLinkMaxDaysAfter,
});
export const eventsRewardService = createEventsRewardService({
  db, ticketRing: eventTicketKeyRing, notice: (userId, message) => eventsPaymentsService.internals.notice(userId, message),
});
import { createEventsMedalArtService, MEDAL_ART_CONFIRMATION } from '../services/events-medal-art-service.mjs';
import { eventsMedalArtMaxBytes, eventsMedalArtMaxPixels, eventsMedalArtUploadsPerDay } from '../shared/events-config.mjs';
export const eventsMedalService = createEventsMedalService({ db, results: eventsResultsService, medalArtOn: eventsMedalArtOn, artConfirmation: () => MEDAL_ART_CONFIRMATION });
export const eventsMedalArtService = createEventsMedalArtService({
  db, results: eventsResultsService, notice: (userId, message) => eventsPaymentsService.internals.notice(userId, message),
  maxBytes: eventsMedalArtMaxBytes, maxPixels: eventsMedalArtMaxPixels, uploadsPerDay: eventsMedalArtUploadsPerDay,
});
export const eventsAwardService = createEventsAwardService({
  db, results: eventsResultsService, medals: eventsMedalService, rewards: eventsRewardService, notice: (userId, message) => eventsPaymentsService.internals.notice(userId, message), batch: eventsAwardBatch,
});
// S6 jobs. The award jobs run only while EVENTS_REWARDS is on, so tasks queued by releases wait (and are processed) once rewards are switched on.
opsService.register({
  name: 'event-awards-run', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event awards', schedule: { type: 'every', minutes: 1 }, quiet: true,
  description: 'Events (S6): takes a batch of award tasks (FOR UPDATE SKIP LOCKED) and awards or revokes medals, achievements and earned rewards from the current results. The only writer of awards. Does nothing unless EVENTS_REWARDS is on.',
  run: async () => {
    if (!eventsRewardsOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventsAwardService.runBatch();
    return { processed: r.claimed, succeeded: r.done, failed: r.failed, ...r };
  },
});
opsService.register({
  name: 'event-awards-reconcile', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event awards reconcile', schedule: { type: 'every', minutes: 10 }, quiet: true,
  description: 'Events (S6): finds cancelled or refunded places, cancelled events and new claims and queues award tasks; lapses reserved perks past their expiry. Reads registrations, so no payment code changes. Does nothing unless EVENTS_REWARDS is on.',
  run: async () => {
    if (!eventsRewardsOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventsAwardService.reconcile();
    return { processed: r.queued + r.expiredReservations, succeeded: r.queued + r.expiredReservations, failed: 0, ...r };
  },
});
opsService.register({
  name: 'event-reward-expire', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event reward expiry', schedule: { type: 'daily', utc: '23:00' }, quiet: true,
  description: 'Events (S6): writes an expire entry for unspent reward units older than their definition\'s expiryDays (02:00 Africa/Dar_es_Salaam). Does nothing unless EVENTS_REWARDS is on.',
  run: async () => {
    if (!eventsRewardsOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventsRewardService.expireUnits();
    const sweep = await db('EventMedalArtUploadAttempt').where('createdAt', '<', new Date(Date.now() - 2 * 86_400_000)).del();
    return { processed: r.expired + sweep, succeeded: r.expired + sweep, failed: 0, ...r, attemptsSwept: sweep };
  },
});

// Marathon & running events · S7: analytics counters, the launch dashboard and the alert rules (docs/design/events-s7-hardening-and-pilot.md §5).
// Dormant behind EVENTS_ANALYTICS (needs EVENTS_MODULE and EVENTS_REGISTRATION): track() does nothing, the endpoint and the Health tab answer
// 404 feature_disabled, and both jobs return at once while it is off.
export const eventsAnalyticsService = createEventsAnalyticsService({
  db, enabled: eventsAnalyticsOn, emailSender: () => emailSender(), keepDays: eventsAnalyticsKeepDays, alertRules: eventsAlertRules,
  jobStatus: () => opsService.jobStatus(),
  // Which flag a job needs before it is expected to run (alert A5 and the "late" marker only count jobs whose flag is on).
  jobFlags: {
    'event-hold-expiry': eventsModuleOn, 'event-lifecycle': eventsModuleOn, 'event-payment-reconciliation': eventsRegistrationOn,
    'event-webhook-fanout': eventsWebhooksOn, 'event-webhook-deliver': eventsWebhooksOn, 'event-webhook-retention': eventsRegistrationOn,
    'event-awards-run': eventsRewardsOn, 'event-awards-reconcile': eventsRewardsOn, 'event-reward-expire': eventsRewardsOn,
    'event-waitlist-promote': eventsWaitlistOn, 'event-waitlist-purge': eventsWaitlistOn, 'event-kit-offline-purge': eventsKitOfflineOn,
    'event-analytics-rollup': eventsAnalyticsOn, 'event-health-alert': eventsAnalyticsOn, 'event-organizer-status-sweep': eventsModuleOn,
    'event-registration-anonymise': () => eventsRetentionMonths() !== null || eventsDeletedUserAnonymiseDays() !== null,
  },
  setup: () => ({
    flags: {
      module: eventsModuleOn(), registration: eventsRegistrationOn(), kitOps: eventsKitOpsOn(), kitOffline: eventsKitOfflineOn(), waitlist: eventsWaitlistOn(), analytics: eventsAnalyticsOn(),
      webhooks: eventsWebhooksOn(), organizerApi: eventsOrganizerApiOn(), results: eventsResultsOn(), rewards: eventsRewardsOn(), medalArt: eventsMedalArtOn(),
    },
    payment: eventsPaymentsService.mode(), retentionConfigured: eventsRetentionMonths() !== null || eventsDeletedUserAnonymiseDays() !== null, consentTextVersion: eventsConsentTextVersion(),
  }),
  manualConfirmHours: eventsManualConfirmSlaHours, refundTargetDays: eventsRefundTargetDays,
});
setApiErrorSink((group, cls) => eventsAnalyticsService.track('api_error', { group, class: cls }));
// S7 · B1: the offline kit desk (docs/design/events-s7-hardening-and-pilot.md §3). RULE 6 AREA. Dormant behind EVENTS_KIT_OFFLINE (needs EVENTS_KIT_OPS).
export const eventsKitOfflineService = createEventsKitOfflineService({
  db, ops: eventsOpsService, ticketRing: eventTicketKeyRing, feedLagSeconds: eventsFeedLagSeconds, localeOf: eventsLocaleOf,
  track: (name, props, opts) => eventsAnalyticsService.track(name, props, opts),
  notice: (userId, message) => eventsOpsService.internals.notice(userId, message),
  notifyTeam: (organizerId, message) => notifyOrganizerTeam(organizerId, message),
  config: {
    sessionHours: eventsOfflineSessionHours, maxDevices: eventsOfflineMaxDevices, maxPerUser: eventsOfflineMaxPerUser, maxRows: eventsOfflineMaxRows, syncBatch: eventsOfflineSyncBatch,
    maxPending: eventsOfflineMaxPending, maxStoredScans: eventsOfflineMaxStoredScans, clockToleranceSeconds: eventsOfflineClockToleranceSeconds, minDeskBuild: eventsOfflineMinDeskBuild, scanKeepDays: eventsOfflineScanKeepDays, maxBibRange: eventsOfflineMaxBibRange,
  },
});
// S7 · B2: the waitlist (docs/design/events-s7-hardening-and-pilot.md §4). RULE 6 AREA. Dormant behind EVENTS_WAITLIST. An offer is a real order
// created through the registration service with a system actor; nothing in the store, payment or refund code changes.
export const eventsWaitlistService = createEventsWaitlistService({
  db, registration: eventsRegistrationService, eventStore, users, verifiedContacts, localeOf: eventsLocaleOf,
  track: (name, props, opts) => eventsAnalyticsService.track(name, props, opts),
  notice: (userId, message) => eventsPaymentsService.internals.notice(userId, message),
  paymentsMode: () => eventsPaymentsService.mode(), consentVersion: eventsConsentTextVersion,
  config: {
    offerHours: eventsWaitlistOfferHours, minOfferMinutes: eventsWaitlistMinOfferMinutes, maxActivePerUser: eventsWaitlistMaxActivePerUser, maxQueue: eventsWaitlistMaxQueue,
    maxLapses: eventsWaitlistMaxLapses, quietHours: eventsWaitlistQuietHours, keepDays: eventsWaitlistKeepDays,
  },
});
opsService.register({
  name: 'event-waitlist-promote', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event waitlist promotion', schedule: { type: 'every', minutes: 1 }, quiet: true,
  description: 'Events (S7): reconciles waitlist offers (converted, expired, declined, one-hour reminder), ends entries whose sale closed, and offers freed places to the head of each line by creating a normal order for the member (hold = the offer window, quiet hours 21:00 to 07:00 event time). Does nothing unless EVENTS_WAITLIST is on.',
  run: async () => {
    if (!eventsWaitlistOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const rec = await eventsWaitlistService.reconcile();
    const r = await eventsWaitlistService.promote();
    const processed = r.attempted + r.closed + rec.converted + rec.expired + rec.declined + rec.reminded;
    return { processed, succeeded: processed, failed: 0, ...r, reconciled: rec };
  },
});
opsService.register({
  name: 'event-waitlist-purge', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event waitlist purge', schedule: { type: 'daily', utc: '23:15' }, quiet: true,
  description: 'Events (S7): clears the stored registration details of waitlist entries 24 hours after they ended and deletes ended entries older than EVENTS_WAITLIST_KEEP_DAYS. Does nothing unless EVENTS_WAITLIST is on.',
  run: async () => {
    if (!eventsWaitlistOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventsWaitlistService.purge();
    return { processed: r.cleared + r.deleted, succeeded: r.cleared + r.deleted, failed: 0, ...r };
  },
});
// S7 · retention (RULE 6 AREA): ships UNSET. Both settings unset = the job does nothing.
export const eventsRetentionService = createEventsRetentionService({ db, months: eventsRetentionMonths, deletedUserDays: eventsDeletedUserAnonymiseDays });
opsService.register({
  name: 'event-registration-anonymise', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event registration anonymisation', schedule: { type: 'daily', utc: '01:10' }, quiet: true,
  description: 'Events (S7, D79): for events completed, cancelled or archived more than EVENTS_RETENTION_MONTHS ago (and places of deleted purchasers after EVENTS_DELETED_USER_ANONYMISE_DAYS), clears phone, email, date of birth, gender, emergency contact and claim token data; keeps first name, last initial, bib and results. With both settings unset it does nothing.',
  run: async () => {
    const r = await eventsRetentionService.run();
    return { processed: r.rows, succeeded: r.rows, failed: 0, ...r };
  },
});
opsService.register({
  name: 'event-organizer-status-sweep', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event organizer status sweep', schedule: { type: 'every', minutes: 60 }, quiet: true,
  description: 'Events (S7, H7): re-derives every event organizer\'s status from its KYC case through the same primitive the KYC hook uses and audits each correction (a failed hook after a committed decision is then repaired within the hour). Does nothing unless EVENTS_MODULE is on.',
  run: async () => {
    if (!eventsModuleOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventsOrganizerService.sweepOrganizerStatus();
    return { processed: r.corrected, succeeded: r.corrected, failed: 0, ...r };
  },
});
opsService.register({
  name: 'event-kit-offline-purge', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event offline desk purge', schedule: { type: 'daily', utc: '23:30' }, quiet: true,
  description: 'Events (S7): marks offline desks past their expiry as expired, removes desks of staff who left the organizer, and deletes offline scan records older than EVENTS_OFFLINE_SCAN_KEEP_DAYS (scans still waiting for review are kept). Does nothing unless EVENTS_KIT_OFFLINE is on.',
  run: async () => {
    if (!eventsKitOfflineOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventsKitOfflineService.purge();
    const processed = r.expired + r.revoked + r.scans + r.devices;
    return { processed, succeeded: processed, failed: 0, ...r };
  },
});
opsService.register({
  name: 'event-analytics-rollup', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event analytics roll-up', schedule: { type: 'every', minutes: 60 }, quiet: true,
  description: 'Events (S7): sums the existing `analytics.%` audit rows into daily counters (cursor, exactly once) and deletes counters older than EVENTS_ANALYTICS_KEEP_DAYS. Does nothing unless EVENTS_ANALYTICS is on.',
  run: async () => {
    if (!eventsAnalyticsOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventsAnalyticsService.rollup();
    const p = await eventsAnalyticsService.purge();
    return { processed: r.rows + p.deleted, succeeded: r.rows + p.deleted, failed: 0, ...r, purged: p.deleted };
  },
});
opsService.register({
  name: 'event-health-alert', hidden: () => !eventsModuleOn(), heartbeat: true, title: 'Event health alerts', schedule: { type: 'every', minutes: 15 }, quiet: true,
  description: 'Events (S7): evaluates the alert rules A1 to A13 and emails OPS_ALERT_EMAILS (one email per rule and subject per 6 hours; ids and counts only). With no recipients nothing is sent; the Health tab still shows what fires. Does nothing unless EVENTS_ANALYTICS is on.',
  run: async () => {
    if (!eventsAnalyticsOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await eventsAnalyticsService.runAlerts();
    return { processed: r.firing, succeeded: r.sent, failed: 0, ...r };
  },
});
void eventsRunsOn; void eventsMedalArtOn; void eventsResultsPublicOn; void eventsResultsOn;

// FR-K01: KPI targets admins view and change in the portal (audited).
export const kpiTargetService = createKpiTargetService({ db, auditLog });

// Partner plans · P1 foundation (PARTNER_PLANS): read-only catalogue, billing subject and entitlements.
export const partnerPlanService = createPartnerPlanService({ db });

// Partner monetisation · P2 (PARTNER_COMMERCIAL): admin commercial configuration with two-person approval. No charging, no enforcement.
export const partnerCommercialService = createPartnerCommercialService({ db, plans: partnerPlanService });

// Partner monetisation · P3: shadow observation and commercial insights. Records and reports; never refuses, never charges.
export const partnerShadowService = createPartnerShadowService({ db, plans: partnerPlanService, verifyToken: verifyJwt });
// P4c slice 0 (BL-34): failed shadow observations reach operations. Does nothing while PARTNER_PLANS is off.
opsService.register({
  name: 'partner-shadow-health', hidden: () => !partnerPlansSwitchOn(), title: 'Partner shadow observation health', schedule: { type: 'every', minutes: 60 }, quiet: true,
  description: 'Partner monetisation (shadow): when observations that failed to record today reach PARTNER_SHADOW_FAILURE_ALERT (default 20), raises one high-severity exception a day, which the staff alert job emails to OPS_ALERT_EMAILS. Feature keys, counts and error codes only.',
  run: async (ctx) => {
    if (!partnerPlansSwitchOn()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const r = await partnerShadowService.healthCheck({
      raise: e => ctx.raise(e), clear: k => ctx.clear(k, 'Below the alert level.'),
      liveKeys: () => db('OpsException').where({ type: 'partner_shadow_failures' }).whereIn('status', ['open', 'investigating', 'retrying', 'permanently_failed']).pluck('dedupeKey'),
    });
    return { processed: 1, succeeded: 1, failed: 0, ...r };
  },
});

// Partner monetisation · P4 (PARTNER_BILLING and its own switches, all off): charge ledger, TEST invoices, payment notices
// decided through adminPaymentService, subscription lifecycle. Charges nobody for real and restricts nobody.
export const partnerBillingService = createPartnerBillingService({ db, plans: partnerPlanService, adminPayments: () => adminPaymentService, addOns: () => partnerAddOnService });
export const partnerBillingLifecycle = createPartnerBillingLifecycle({ db, plans: partnerPlanService, billing: partnerBillingService, addOns: () => partnerAddOnService });

// Partner monetisation · P4b (PARTNER_ADDONS, off): modular add-ons on the same charge, invoice and payment engine.
// TEST records only; an add-on can only add to what a partner is entitled to, and nothing is restricted.
export const partnerAddOnService = createPartnerAddOnService({ db, plans: partnerPlanService, billing: partnerBillingService, usage: () => (partnerUsageSwitchOn() ? partnerUsageService : null) });

// Partner monetisation · P4c (PARTNER_USAGE, off): consumption ledger, allowances, packs, rating, periods, reconciliation
// and disputes on the same charge, invoice, payment and approval engine. TEST records only; nothing is restricted or charged for real.
export const partnerUsageService = createPartnerUsageService({ db, plans: partnerPlanService, billing: partnerBillingService });
export const partnerCostService = createPartnerCostService({ db, billing: partnerBillingService });
// P5b (PARTNER_USAGE_RETENTION, off): retention policies, legal holds, deletion preview and archival manifests. Never deletes.
export const partnerRetentionService = createPartnerRetentionService({ db, billing: partnerBillingService });
// P5c (PARTNER_BILLING_PROVIDER_*, all off): partner invoice payment through the AzamPay SANDBOX. Callbacks for attempts that
// already exist are processed whatever the switches say (routed inside POST /webhooks/azampay by the "pbk" reference).
export const partnerProviderPaymentService = createPartnerProviderPaymentService({
  db, billing: partnerBillingService, client: () => azampayClient,
  flags: { provider: partnerBillingProviderOn, initiation: partnerProviderInitiationOn, checkout: partnerProviderCheckoutOn, admin: partnerProviderAdminOn, reconcile: partnerProviderReconcileOn, amountAttested: partnerProviderAmountAttestedOn, allocationPaused: partnerProviderAllocationPaused },
});
// P6 (PARTNER_COMMERCIAL_CENTRE, PARTNER_SUBSCRIPTION_SELF_SERVICE; both off): the partner-facing commercial centre.
export const partnerCentreService = createPartnerCentreService({
  db, plans: partnerPlanService, billing: partnerBillingService, lifecycle: partnerBillingLifecycle,
  flags: {
    centre: partnerCentreOn, selfService: partnerSubscriptionSelfServiceOn, billing: pcBillingOn, addOns: pcAddOnsOn, addOnsSelfService: pcAddOnsSelfServiceOn,
    usage: pcUsageOn, payments: pcPaymentsOn, checkout: partnerProviderCheckoutOn,
  },
});
// P5b (PARTNER_BILLING_LOOKUP, off): finance-only billing-account lookup, scope partner_billing_lookup.
export const partnerLookupService = createPartnerLookupService({ db, billing: partnerBillingService });
// P5b (PARTNER_USAGE_OBSERVATION, off): isolated observation runs (non-production only) and Commercial Intelligence.
// P5b.1: observation reads and writes go through two dedicated least-privilege identities, connected only when both
// URLs are set (never the application's own connection). Small pools; nothing connects while observation is off.
let partnerObservationIdentities = null;
const observationIdentities = () => {
  const src = process.env.PARTNER_OBSERVATION_SOURCE_DATABASE_URL; const st = process.env.PARTNER_OBSERVATION_STORE_DATABASE_URL;
  if (!src || !st) return null;
  if (!partnerObservationIdentities) {
    const pool = { min: 0, max: 2, idleTimeoutMillis: 10_000 };
    partnerObservationIdentities = { source: knexFactory({ client: 'pg', connection: src, pool }), store: knexFactory({ client: 'pg', connection: st, pool }) };
  }
  return partnerObservationIdentities;
};
export const partnerObservationService = createPartnerObservationService({ db, billing: partnerBillingService, plans: partnerPlanService, identities: observationIdentities });
/** Close the observation identities' pools (tests and shutdown). */
export async function closeObservationIdentities() {
  const ids = partnerObservationIdentities; partnerObservationIdentities = null;
  if (ids) await Promise.all([ids.source.destroy(), ids.store.destroy()]);
}
export const partnerIntelligenceService = createPartnerIntelligenceService({ db, billing: partnerBillingService });
opsService.register({
  name: 'partner-usage', hidden: () => !partnerUsageSwitchOn(), title: 'Partner usage (TEST)', schedule: { type: 'every', minutes: 60 }, quiet: true,
  description: 'Partner monetisation (TEST): reads the usage adapters, expires reservations and packs, puts ended periods in review and reconciles. Needs PARTNER_USAGE and PARTNER_BILLING_JOBS.',
  run: async () => {
    // P5a: the database capture follows the switches even when the job is off, so switching off stops capture.
    if (!partnerUsageSwitchOn() || !partnerBillingJobsSwitchOn()) {
      const capture = await partnerUsageService.syncCaptureSwitch().catch(() => null);
      return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off', capture };
    }
    const r = await partnerUsageService.sweep();
    // BL-53 (owner 2026-12-16 §9): the overage running totals are reconciled on every run (alerts only; never sent).
    const recon = await partnerUsageService.reconcileOverage({ actor: 'system' });
    // P5a: cost estimates follow the usage ledger when the cost registry is on (PARTNER_USAGE_COSTS).
    const costs = partnerCostsSwitchOn() ? await partnerCostService.estimateCosts({}) : null;
    return { processed: 1, succeeded: 1, failed: 0, overageChecked: recon?.checked ?? null, overageMismatched: recon?.mismatched ?? null, reservationsExpired: r.reservationsExpired, packsExpired: r.packsExpired, periodsInReview: r.periodsInReview, costsEstimated: costs?.created ?? null };
  },
});

// FitFlex Rewards (Loyalty) · M1: which gyms may run a loyalty programme (admin, LOYALTY off by default). Reads the gym
// gate; writes only Loyalty tables and AuditLog.
export const loyaltyEnablementService = createLoyaltyEnablementService({ db, gymGate, flags: loyaltyFlags });
// Founder 2026-12-30: approved partner gyms get Rewards by themselves (LOYALTY_AUTO_ENABLE). The hook follows gym writes; the
// hourly job opens the partners that were there before and anything the hook missed.
export const loyaltyAutoEnableService = createLoyaltyAutoEnableService({ db, gymGate, enablement: loyaltyEnablementService, flags: loyaltyFlags, enabled: loyaltyAutoEnableOn });
attachLoyaltyAutoEnable({ gyms, autoEnable: loyaltyAutoEnableService });
opsService.register({
  name: 'loyalty-auto-enable', hidden: () => !loyaltyOn(), title: 'Rewards for approved partner gyms', schedule: { type: 'every', minutes: 60 }, quiet: true,
  description: 'FitFlex Rewards: opens Rewards at every approved partner gym that has no Rewards decision yet. Never touches a gym an admin opened or turned off, and never creates a campaign. Needs LOYALTY and LOYALTY_AUTO_ENABLE.',
  run: () => loyaltyAutoEnableService.sweep(),
});

// UAT test sign-in for the made-up UAT staff only (src/services/uat-sign-in-service.mjs). Off unless FITFLEX_ENV=uat.
export const uatSignInService = createUatSignInService({ db, signSession, invalidateAccountStatus });
// FitFlex Rewards M2 (dormant: routes behind LOYALTY + LOYALTY_CAMPAIGNS; processor behind LOYALTY_LIFECYCLE, no schedule).
export const loyaltyCampaignService = createLoyaltyCampaignService({ db, gymGate, flags: loyaltyFlags });
// M4: with LOYALTY_RECONCILIATION on, closing campaigns are reconciled before finalising (reconciler defined below; runs later).
export const loyaltyLifecycleService = createLoyaltyLifecycleService({ db, gymGate, flags: loyaltyFlags,
  reconciler: { reconcileCampaign: args => loyaltyReconcileService.reconcileCampaign(args) } });
// FitFlex Rewards · M3: automatic stamps from verified check-ins (LOYALTY + LOYALTY_STAMPS) and member enrolment
// (LOYALTY + LOYALTY_ENROLMENT). docs/loyalty-m3-enrolment-stamps.md. Both dormant.
// M6a: a card completed by a stamp is issued straight away when LOYALTY_ISSUANCE is on (the hook never throws).
export const loyaltyStampService = createLoyaltyStampService({ db, flags: loyaltyFlags,
  afterCompletion: ids => loyaltyRedemptionService.afterCompletion(ids) });
export const loyaltyEnrolmentService = createLoyaltyEnrolmentService({ db, gymGate, flags: loyaltyFlags });
// FitFlex Rewards · M4: reconciliation, replay, finalisation freshness and monitoring (LOYALTY + LOYALTY_STAMPS +
// LOYALTY_RECONCILIATION; admin runs also LOYALTY_ADMIN_REPLAY). docs/loyalty-m4-reconciliation-recovery.md. Dormant;
// NO job is registered (reconcileJobDefinition in the service module is prepared, unregistered).
export const loyaltyReconcileService = createLoyaltyReconcileService({ db, stamps: loyaltyStampService, flags: loyaltyFlags });
// M5 support: a member's own visits and missing-stamp requests (LOYALTY + LOYALTY_ENROLMENT). docs/loyalty-m5-member-support.md.
export const loyaltyVisitService = createLoyaltyVisitService({ db, stamps: loyaltyStampService, cards: loyaltyEnrolmentService });
// M5B: read-only attribution aggregates for one campaign (D-R42, D-R43).
export const loyaltyAttributionService = createLoyaltyAttributionService({ db });
// FitFlex Rewards · M6a: issuance (LOYALTY_ISSUANCE), member codes and partner redemption (LOYALTY_REDEEM), expiry and
// interruption protection. docs/loyalty-m6a-issuance-redemption.md. Dormant; NO job is registered.
export const loyaltyRedemptionService = createLoyaltyRedemptionService({ db, flags: loyaltyFlags });
if (loyaltyFlags().redeem) reportRedemptionConfig();
// A2: an environment change takes effect only through a restart, so recording the redemption switch at start captures
// every flip when it becomes effective, even if no run happens for days (best effort; never blocks start-up).
if (loyaltyFlags().loyalty && process.env.FITFLEX_SKIP_LOYALTY_START_RECORD !== '1') loyaltyRedemptionService.recordSwitchAtStart();
// FitFlex Rewards · M6b: partner correction requests, member disputes, FitFlex case decisions and appeals
// (LOYALTY_REDEMPTION_CORRECTIONS). docs/loyalty-m6b-redemption-cases.md. Dormant; NO job is registered.
export const loyaltyRedemptionCaseService = createLoyaltyRedemptionCaseService({ db, flags: loyaltyFlags, redemption: loyaltyRedemptionService });
// Website intake (dormant: routes behind WEBSITE_INTAKE): the public website's lead forms and button counts, moved here
// from the website's own Supabase project. WEBSITE_INTAKE.md.
export const websiteIntakeService = createWebsiteIntakeService({ db, sms: smsService });

// Acquisition gateway (initiative IOS; dormant: everything behind ACQUISITION_GATEWAY): the permanent install link's
// store addresses, the /join page's cookie-less events, a person's own source and the funnel report. ACQUISITION_GATEWAY.md.
export const acquisitionService = createAcquisitionService({ db, enabled: acquisitionGatewayOn });
opsService.register({
  name: 'testflight-expiry-check', hidden: () => !acquisitionGatewayOn(), title: 'TestFlight build expiry check', schedule: { type: 'daily', utc: '05:10' }, quiet: true,
  description: 'Acquisition gateway: while TestFlight is the iPhone install channel and switched on, raises one high-severity exception per build when its recorded expiry is 30, 14 and 7 days away and when it has expired (the staff alert job emails OPS_ALERT_EMAILS), and a medium one when no expiry date is recorded. Closes alerts that no longer apply. Does nothing unless ACQUISITION_GATEWAY is on.',
  run: ctx => acquisitionService.checkTestflightExpiry({ raise: e => ctx.raise(e), clear: (key, why) => ctx.clear(key, why) }),
});
opsService.register({
  name: 'acquisition-event-purge', hidden: () => !acquisitionGatewayOn(), title: 'Acquisition event retention', schedule: { type: 'daily', utc: '02:40' }, quiet: true,
  description: 'Acquisition gateway: deletes /join page event rows (AcquisitionEvent) older than 400 days (EVENT_RETENTION_DAYS in src/shared/acquisition.mjs). Does nothing unless ACQUISITION_GATEWAY is on.',
  run: () => acquisitionService.purgeOldEvents(),
});

// Flexi knowledge base (AI-2B). Dormant: its only routes (functions/assistant-knowledge-admin.mjs) answer 404 unless
// AI_KNOWLEDGE_ADMIN is on, and no customer-facing route, job or assistant endpoint uses it. Staff permissions are
// read from the stored account on every request; nobody has one until it is granted.
wireRuntimeProbes({ liveCollection: () => azampaySettings()?.environment === 'live', rewardsOn: () => loyaltyFlags().loyalty === true });
const assistantKnowledgeStore = createKnowledgeStore({ db, knownProducts: Object.keys(PRODUCT_REGISTER), knownControls: RUNTIME_CONTROL_NAMES });
export const assistantKnowledgeAdminService = createKnowledgeAdminService({
  store: assistantKnowledgeStore, retrieval: createKnowledgeRetrieval({ db }), db,
  readPermissions: async id => (await users.findByIdAsync(id))?.aclPermissions ?? [],
});
// AI-2E: the staff review workspace (decisions, Playground feedback, supplied customer phrasing). Same switch, same
// permissions; it calls the admin service's simulator and never the article lifecycle.
export const assistantReviewWorkspace = createReviewWorkspace({
  db, admin: assistantKnowledgeAdminService, readPermissions: async id => (await users.findByIdAsync(id))?.aclPermissions ?? [],
});
// AI-3A: the Customer Preview conversation, the proposed-language simulation, the comparison lab, Kiswahili draft
// states, reviewer assignment and the UAT summary. Staff only, same switch and permissions; no model is called.
export const assistantReviewWorkspaceAi3a = createReviewWorkspaceAi3a({
  db, admin: assistantKnowledgeAdminService, base: assistantReviewWorkspace, readPermissions: async id => (await users.findByIdAsync(id))?.aclPermissions ?? [],
  extraEntries: () => [...ai3bWordingEntries(), ...ai3b2WordingEntries(), ...ai3b3WordingEntries()],
});
// AI-3B.1: the customer-facing copy of the preview, the reconciled translation dashboard, the Kiswahili engineering
// review, and the model connector's status and comparison lab. Staff only, same switch and permissions. The model
// connector is shut unless every one of its own switches is set in an approved non-production trial environment.
export const assistantReviewWorkspaceAi3b = createReviewWorkspaceAi3b({
  db, admin: assistantKnowledgeAdminService, lab: assistantReviewWorkspaceAi3a, readPermissions: async id => (await users.findByIdAsync(id))?.aclPermissions ?? [],
});
// AI-3B.2 · usage and cost analytics (codes only; no question, reply or account is stored) and the restricted UAT
// knowledge tester. The tester's own routes exist only on a UAT backend. The three "tester-scoped" services below are
// the same workspace built a second time with a permission reader that answers ONLY for a verified made-up tester
// account; nothing but assistantKnowledgeTester holds them.
export const assistantUsageAnalytics = createUsageAnalytics({
  db, environment: () => resolveEnvironment(process.env).environment ?? 'unknown',
  budget: () => connectorBudget(process.env),
});
const readAccount = id => users.findByIdAsync(id);
const testerAdmin = createKnowledgeAdminService({ store: assistantKnowledgeStore, retrieval: createKnowledgeRetrieval({ db }), db, readPermissions: delegatedReader(readAccount, TESTER_DELEGATION.preview) });
const testerWork = createReviewWorkspace({ db, admin: testerAdmin, readPermissions: delegatedReader(readAccount, TESTER_DELEGATION.results) });
const testerLab = createReviewWorkspaceAi3a({ db, admin: testerAdmin, base: testerWork, readPermissions: delegatedReader(readAccount, TESTER_DELEGATION.preview), extraEntries: () => [...ai3bWordingEntries(), ...ai3b2WordingEntries(), ...ai3b3WordingEntries()] });
const testerAi3b = createReviewWorkspaceAi3b({ db, admin: testerAdmin, lab: testerLab, readPermissions: delegatedReader(readAccount, TESTER_DELEGATION.preview) });
export const assistantKnowledgeTester = createKnowledgeTesterService({ db, readAccount, work: testerWork, lab: testerLab, ai3b: testerAi3b, usage: assistantUsageAnalytics });
