import { defineEp05Remediation } from '../tests/support/ep05-remediation.js';
import { openTestStore, testStore } from './support/db.js';

// The second store is an independent Prisma client / connection pool on the same test
// database: claims, budget reservations, breaker trips and cohort removals race for real.
defineEp05Remediation('MariaDB test database', testStore, openTestStore);
