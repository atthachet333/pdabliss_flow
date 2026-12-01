/**
 * Process entry for the FLOW worker under a process supervisor (EP05: PM2 fork mode).
 *
 * PM2 loads the script through its own container (ProcessContainerFork.js), so process.argv[1]
 * is never index.js and index.ts's direct-run check does not fire: the process would stay online
 * without ever ticking. This module always runs main(). deploy/ecosystem.config.cjs uses it.
 */
import { main } from './index.js';

void main(process.argv.slice(2)).then((code) => process.exit(code));
