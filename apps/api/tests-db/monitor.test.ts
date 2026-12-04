import { defineMonitor } from '../tests/support/monitor.js';
import { testStore } from './support/db.js';

defineMonitor('MariaDB test database', testStore);
