ALTER TABLE `worker_heartbeats`
    ADD COLUMN `clockStatus` VARCHAR(16) NULL,
    ADD COLUMN `clockCheckedAt` DATETIME(3) NULL,
    ADD COLUMN `clockOffsetMs` INTEGER NULL;

ALTER TABLE `sessions`
    ADD COLUMN `lineAuthenticatedAt` DATETIME(3) NULL;
