/**
 * Process entry for the FLOW gateway under a process supervisor (EP05: PM2 fork mode).
 *
 * PM2 loads the script through its own container (ProcessContainerFork.js), so process.argv[1]
 * is never gateway.js and gateway.ts's direct-run check does not fire: the process stays online
 * but binds nothing. This module always starts the gateway. deploy/ecosystem.config.cjs uses it.
 */
import { startGateway } from './gateway.js';

startGateway();
