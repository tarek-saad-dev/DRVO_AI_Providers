import { env } from '../config/env.js';
import { ConcurrencyQueue } from './queue.js';

/**
 * Single shared concurrency queue across ALL browser-based AI providers
 * so total simultaneous Chromium instances never exceed MAX_CONCURRENT_JOBS on the VPS.
 */
export const globalBrowserQueue = new ConcurrencyQueue(env.maxConcurrentJobs);
