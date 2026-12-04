-- EP05 (2026-12-04) independent audit remediation: beta cohort (AUD-003), durable breaker index
-- (AUD-002) and FLOW monitor state (AUD-004). Additive only: three new tables, one index and one
-- foreign key. No existing table, column or row is changed or deleted; no row is inserted, so
-- the migration enables no sending and authorizes no participant.

-- CreateTable
CREATE TABLE `notification_cohort_members` (
    `id` CHAR(36) NOT NULL,
    `cohort` VARCHAR(24) NOT NULL,
    `userId` CHAR(36) NOT NULL,
    `addedByUserId` CHAR(36) NOT NULL,
    `addedAt` DATETIME(3) NOT NULL,
    `removedByUserId` CHAR(36) NULL,
    `removedAt` DATETIME(3) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `notification_cohort_members_cohort_removedAt_idx`(`cohort`, `removedAt`),
    INDEX `notification_cohort_members_userId_idx`(`userId`),
    UNIQUE INDEX `notification_cohort_members_cohort_userId_key`(`cohort`, `userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `monitor_checks` (
    `name` VARCHAR(40) NOT NULL,
    `level` ENUM('OK', 'INFO', 'WARNING', 'CRITICAL', 'UNKNOWN') NOT NULL,
    `detail` VARCHAR(200) NOT NULL,
    `observedAt` DATETIME(3) NOT NULL,
    `changedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `monitor_incidents` (
    `id` CHAR(36) NOT NULL,
    `checkName` VARCHAR(40) NOT NULL,
    `level` ENUM('OK', 'INFO', 'WARNING', 'CRITICAL', 'UNKNOWN') NOT NULL,
    `status` ENUM('OPEN', 'RESOLVED') NOT NULL DEFAULT 'OPEN',
    `detail` VARCHAR(200) NOT NULL,
    `openedAt` DATETIME(3) NOT NULL,
    `lastSeenAt` DATETIME(3) NOT NULL,
    `occurrences` INTEGER NOT NULL DEFAULT 1,
    `contained` BOOLEAN NOT NULL DEFAULT false,
    `alertedAt` DATETIME(3) NULL,
    `resolvedAt` DATETIME(3) NULL,

    INDEX `monitor_incidents_status_openedAt_idx`(`status`, `openedAt`),
    INDEX `monitor_incidents_checkName_status_idx`(`checkName`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `notification_deliveries_status_updatedAt_idx` ON `notification_deliveries`(`status`, `updatedAt`);

-- AddForeignKey
ALTER TABLE `notification_cohort_members` ADD CONSTRAINT `notification_cohort_members_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
