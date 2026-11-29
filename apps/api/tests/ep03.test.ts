import { MemoryStore } from '../src/store/memory.js';
import { defineEp03 } from './support/ep03.js';

defineEp03('MemoryStore', async () => new MemoryStore());
