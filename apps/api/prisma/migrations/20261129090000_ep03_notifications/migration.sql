-- EP03 (2026-11-29): persistent notification queue, delivery control, quota ledger, worker
-- heartbeats and the LINE friend registry. Additive only: five new tables, one foreign key and
-- one seeded control row. No existing table, column or row is changed or deleted.
-- Prisma's replay-only JSON alias statements for the four existing JSON columns are
-- intentionally omitted (no-ops on MariaDB; see docs/EP02.1-REMEDIATION-REPORT.md F01).
-- line_friends.lineUserId uses utf8mb4_bin like every other LINE identifier column.

-- CreateTable
CREATE TABLE `notification_deliveries` (
    `id` CHAR(36) NOT NULL,
    `dedupeKey` BINARY(32) NOT NULL,
    `appointmentId` CHAR(36) NOT NULL,
    `workspaceId` CHAR(36) NOT NULL,
    `ruleId` CHAR(36) NOT NULL,
    `ruleKind` ENUM('RELATIVE', 'CALENDAR') NOT NULL,
    `offsetMinutes` INTEGER NULL,
    `dayOffset` INTEGER NULL,
    `localTime` CHAR(5) NULL,
    `destinationId` CHAR(36) NOT NULL,
    `destinationKind` ENUM('PRIVATE_USER', 'GROUP') NOT NULL,
    `fireAt` DATETIME(3) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `appointmentVersion` INTEGER NOT NULL,
    `status` ENUM('PENDING', 'CLAIMED', 'SENDING', 'RETRY_PENDING', 'ACCEPTED', 'FAILED', 'SUPPRESSED', 'CANCELLED', 'EXPIRED', 'QUOTA_BLOCKED', 'DELIVERY_UNCERTAIN') NOT NULL DEFAULT 'PENDING',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `nextAttemptAt` DATETIME(3) NOT NULL,
    `leaseOwner` VARCHAR(64) NULL,
    `leaseUntil` DATETIME(3) NULL,
    `retryKey` CHAR(36) NOT NULL,
    `maybeSent` BOOLEAN NOT NULL DEFAULT false,
    `estimatedCost` INTEGER NULL,
    `reservedCost` INTEGER NOT NULL DEFAULT 0,
    `quotaMonth` CHAR(7) NULL,
    `mode` ENUM('DISABLED', 'DRY_RUN', 'LIVE_TEST', 'PRODUCTION') NULL,
    `liveSession` VARCHAR(40) NULL,
    `templateId` VARCHAR(24) NULL,
    `reasonCode` VARCHAR(40) NULL,
    `httpStatus` INTEGER NULL,
    `providerRequestId` VARCHAR(64) NULL,
    `createdAt` DATETIME(3) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,
    `firstAttemptAt` DATETIME(3) NULL,
    `acceptedAt` DATETIME(3) NULL,
    `completedAt` DATETIME(3) NULL,

    UNIQUE INDEX `notification_deliveries_dedupeKey_key`(`dedupeKey`),
    INDEX `notification_deliveries_status_nextAttemptAt_idx`(`status`, `nextAttemptAt`),
    INDEX `notification_deliveries_appointmentId_idx`(`appointmentId`),
    INDEX `notification_deliveries_fireAt_idx`(`fireAt`),
    INDEX `notification_deliveries_destinationId_status_idx`(`destinationId`, `status`),
    INDEX `notification_deliveries_liveSession_idx`(`liveSession`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notification_control` (
    `id` VARCHAR(16) NOT NULL,
    `state` ENUM('RUNNING', 'PAUSED', 'EMERGENCY_STOP') NOT NULL DEFAULT 'RUNNING',
    `reason` VARCHAR(200) NULL,
    `changedByUserId` CHAR(36) NULL,
    `changedAt` DATETIME(3) NULL,
    `quarantineBefore` DATETIME(3) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `line_quota_months` (
    `month` CHAR(7) NOT NULL,
    `providerType` VARCHAR(10) NULL,
    `providerLimit` INTEGER NULL,
    `providerUsed` INTEGER NULL,
    `providerReadAt` DATETIME(3) NULL,
    `reserved` INTEGER NOT NULL DEFAULT 0,
    `committedSinceRead` INTEGER NOT NULL DEFAULT 0,
    `committedTotal` INTEGER NOT NULL DEFAULT 0,
    `exhaustedAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`month`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `worker_heartbeats` (
    `workerId` VARCHAR(64) NOT NULL,
    `startedAt` DATETIME(3) NOT NULL,
    `lastBeatAt` DATETIME(3) NOT NULL,
    `stoppedAt` DATETIME(3) NULL,
    `mode` ENUM('DISABLED', 'DRY_RUN', 'LIVE_TEST', 'PRODUCTION') NOT NULL,
    `version` VARCHAR(24) NOT NULL,
    `ticks` INTEGER NOT NULL DEFAULT 0,
    `lastTickAt` DATETIME(3) NULL,
    `lastTickMs` INTEGER NULL,
    `lastReconcileAt` DATETIME(3) NULL,
    `lastProviderSuccessAt` DATETIME(3) NULL,
    `lastErrorClass` VARCHAR(60) NULL,
    `liveTestCap` INTEGER NULL,
    `liveTestUntil` DATETIME(3) NULL,
    `liveSession` VARCHAR(40) NULL,
    `allowListSize` INTEGER NULL,

    INDEX `worker_heartbeats_lastBeatAt_idx`(`lastBeatAt`),
    PRIMARY KEY (`workerId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `line_friends` (
    `id` CHAR(36) NOT NULL,
    `lineUserId` VARCHAR(33) COLLATE utf8mb4_bin NOT NULL,
    `status` ENUM('FOLLOWING', 'BLOCKED', 'UNKNOWN') NOT NULL DEFAULT 'UNKNOWN',
    `firstFollowAt` DATETIME(3) NULL,
    `lastFollowAt` DATETIME(3) NULL,
    `lastUnfollowAt` DATETIME(3) NULL,
    `lastEventAt` DATETIME(3) NOT NULL,
    `displayName` VARCHAR(100) NULL,
    `profileObservedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `line_friends_lineUserId_key`(`lineUserId`),
    INDEX `line_friends_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `notification_deliveries` ADD CONSTRAINT `notification_deliveries_destinationId_fkey` FOREIGN KEY (`destinationId`) REFERENCES `line_destinations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Seed the single control row. quarantineBefore = start of EP03 (2026-11-29 19:00 Asia/Bangkok):
-- every appointment or series created earlier (EP02 synthetic data) is never delivered.
INSERT INTO `notification_control` (`id`, `state`, `reason`, `changedByUserId`, `changedAt`, `quarantineBefore`, `version`, `updatedAt`)
VALUES ('global', 'RUNNING', NULL, NULL, NULL, '2026-11-29 12:00:00.000', 1, '2026-11-29 12:00:00.000');
