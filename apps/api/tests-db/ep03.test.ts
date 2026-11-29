import { defineEp03 } from '../tests/support/ep03.js';
import { openTestStore, testStore } from './support/db.js';

// The second store is an independent Prisma client / connection pool on the same test
// database, so claims and quota reservations race for real (FOR UPDATE SKIP LOCKED).
defineEp03('MariaDB test database', testStore, openTestStore);
