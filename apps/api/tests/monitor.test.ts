import { MemoryStore } from '../src/store/memory.js';
import { defineMonitor, defineMonitorApi } from './support/monitor.js';

defineMonitor('MemoryStore', async () => new MemoryStore());
defineMonitorApi('MemoryStore', async () => new MemoryStore());
