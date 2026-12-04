import { MemoryStore } from '../src/store/memory.js';
import { defineEp05Remediation } from './support/ep05-remediation.js';

defineEp05Remediation('MemoryStore', async () => new MemoryStore());
