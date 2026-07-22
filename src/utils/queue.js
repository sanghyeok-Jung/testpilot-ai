import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import path from 'path';
import fs from 'fs';
import { runAutonomousTest } from '../agent/browser_pilot.js';
import { exportToPlaywrightScript } from '../agent/script_exporter.js';

const REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';

let isRedisOnline = false;
let redisConnection = null;
let bullQueue = null;
let bullWorker = null;

const activeBrowsersMap = new Map();

class JobQueueManager {
  constructor() {
    this.jobs = []; // Mirrored local queue for status rendering
    this.activeJob = null; // Currently running job in local fallback
    this.wsBroadcaster = null;
  }

  async init() {
    console.log(`[QUEUE] Testing connection to Redis at ${REDIS_URL}...`);
    try {
      redisConnection = new IORedis(REDIS_URL, {
        maxRetriesPerRequest: null,
        connectTimeout: 2000
      });

      await new Promise((resolve, reject) => {
        redisConnection.on('connect', () => {
          console.log(`[QUEUE] Redis connection established. Enterprise BullMQ active.`);
          isRedisOnline = true;
          resolve();
        });
        redisConnection.on('error', (err) => {
          console.warn(`[QUEUE] Redis is unreachable. Falling back to In-Memory Scheduler.`);
          isRedisOnline = false;
          resolve(); // Resolve anyway to start fallback engine
        });
      });

      if (isRedisOnline) {
        this.initBullMQ();
      }
    } catch (err) {
      console.warn("[QUEUE] Fallback engine triggered due to error:", err.message);
      isRedisOnline = false;
    }
  }

  // ==========================================
  // Metadata Sync Helper
  // ==========================================
  syncMetadataTestCaseStatus(testcaseId, status, extra = {}) {
    const metadataPath = path.resolve(process.cwd(), 'data/knowledge_base/specs_metadata.json');
    if (!fs.existsSync(metadataPath)) return;
    try {
      const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
      let updated = false;
      for (const title in metadata) {
        const spec = metadata[title];
        if (spec.testcases && Array.isArray(spec.testcases)) {
          const tc = spec.testcases.find(t => t.id === testcaseId);
          if (tc) {
            tc.status = status;
            if (extra.scriptPath !== undefined) tc.scriptPath = extra.scriptPath;
            if (extra.rcaReportPath !== undefined) tc.rcaPath = extra.rcaReportPath;
            updated = true;
            break;
          }
        }
      }
      if (updated) {
        fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
        console.log(`[METADATA-SYNC] Synced ${testcaseId} state to: ${status}`);
      }
    } catch (e) {
      console.error("[METADATA-SYNC] Failed to sync testcase status:", e);
    }
  }

  async purgeStaleJobsAndMetadata() {
    console.log(`[QUEUE] Server boot detected. Purging stale jobs and resetting orphaned test statuses...`);
    this.jobs = [];
    this.activeJob = null;

    // 1. Reset orphaned 'running' / 'pending' testcase statuses in specs_metadata.json to 'cancelled'
    const metadataPath = path.resolve(process.cwd(), 'data/knowledge_base/specs_metadata.json');
    if (fs.existsSync(metadataPath)) {
      try {
        const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
        let modified = false;
        for (const title in metadata) {
          const spec = metadata[title];
          if (spec.testcases && Array.isArray(spec.testcases)) {
            for (const tc of spec.testcases) {
              if (tc.status === 'running' || tc.status === 'pending') {
                tc.status = 'cancelled';
                modified = true;
              }
            }
          }
        }
        if (modified) {
          fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
          console.log(`[METADATA-CLEANUP] Reset orphaned running/pending testcase statuses to 'cancelled'.`);
        }
      } catch (e) {
        console.error("[METADATA-CLEANUP] Error resetting metadata:", e.message);
      }
    }

    // 2. Clear BullMQ Redis Queue
    if (isRedisOnline && bullQueue) {
      try {
        await bullQueue.drain();
        await bullQueue.clean(0, 0, 'active');
        await bullQueue.clean(0, 0, 'wait');
        await bullQueue.clean(0, 0, 'delayed');
        await bullQueue.clean(0, 0, 'failed');
        await bullQueue.obliterate({ force: true }).catch(() => {});
        bullQueue = new Queue('AUTOPILOT_JOBS', { connection: redisConnection });
        console.log(`[QUEUE-BULL] Redis BullMQ queue purged clean on boot.`);
      } catch (err) {
        console.warn(`[QUEUE-BULL] Redis queue purge warning: ${err.message}`);
      }
    }
  }

  async initBullMQ() {
    bullQueue = new Queue('AUTOPILOT_JOBS', { connection: redisConnection });
    await this.purgeStaleJobsAndMetadata();

    bullWorker = new Worker('AUTOPILOT_JOBS', async (job) => {
      const { initialUrl, testcase, featureId, config } = job.data;
      console.log(`[QUEUE-BULL] Processing Job: ${job.id} / TC: ${testcase.id}`);

      this.broadcast({
        type: 'job_start',
        jobId: job.id,
        testcaseId: testcase.id,
        summary: testcase.summary
      });

      this.updateBullJobState(job.id, 'running');
      this.syncMetadataTestCaseStatus(testcase.id, 'running');

      try {
        const result = await runAutonomousTest(
          initialUrl,
          testcase,
          featureId,
          config,
          (stepLog) => {
            const memoryJob = this.jobs.find(j => j.id === job.id);
            if (memoryJob) {
              memoryJob.logs.push(stepLog);
            }
            this.broadcast({
              type: 'progress',
              jobId: job.id,
              log: stepLog
            });
            job.log(JSON.stringify(stepLog)).catch(() => {});
          },
          (browserInstance) => {
            activeBrowsersMap.set(job.id, browserInstance);
          }
        );

        const currentJobState = await job.getState();
        if (currentJobState === 'failed' || activeBrowsersMap.get(job.id) === 'cancelled') {
          throw new Error("Manually Cancelled");
        }

        let scriptPath = null;
        if (result.success) {
          try {
            const script = exportToPlaywrightScript(result.logs, initialUrl, featureId, testcase.id);
            scriptPath = script ? path.basename(script) : null;
          } catch (e) {
            console.error("[QUEUE-BULL] Failed to export script:", e);
          }
        }

        this.updateBullJobState(job.id, result.success ? 'completed' : 'failed', {
          error: result.error || null,
          rcaReportPath: result.rcaReportPath || null,
          scriptPath
        });

        this.syncMetadataTestCaseStatus(testcase.id, result.success ? 'success' : 'failed', {
          scriptPath,
          rcaReportPath: result.rcaReportPath || null
        });

        this.broadcast({
          type: 'job_end',
          jobId: job.id,
          testcaseId: testcase.id,
          status: result.success ? 'completed' : 'failed',
          error: result.error || null,
          rcaReportPath: result.rcaReportPath || null,
          scriptPath
        });

        return result;

      } catch (err) {
        activeBrowsersMap.delete(job.id);
        const wasCancelled = err.message === "Manually Cancelled" || activeBrowsersMap.get(job.id) === 'cancelled';
        
        this.updateBullJobState(job.id, wasCancelled ? 'cancelled' : 'failed', {
          error: wasCancelled ? "Test execution was manually cancelled." : err.message
        });

        this.syncMetadataTestCaseStatus(testcase.id, wasCancelled ? 'cancelled' : 'failed');

        this.broadcast({
          type: 'job_end',
          jobId: job.id,
          testcaseId: testcase.id,
          status: wasCancelled ? 'cancelled' : 'failed',
          error: wasCancelled ? "Test execution was manually cancelled." : err.message,
          rcaReportPath: null,
          scriptPath: null
        });

        throw err;
      } finally {
        activeBrowsersMap.delete(job.id);
      }
    }, { connection: redisConnection, concurrency: 1 });

    bullWorker.on('failed', (job, err) => {
      console.error(`[QUEUE-BULL] Job ${job?.id} failed or cancelled:`, err.message);
    });
  }

  updateBullJobState(jobId, status, extra = {}) {
    const idx = this.jobs.findIndex(j => j.id === jobId);
    if (idx !== -1) {
      this.jobs[idx].status = status;
      this.jobs[idx] = { ...this.jobs[idx], ...extra };
    }
    this.broadcastQueueStatus();
  }

  registerWsBroadcaster(broadcaster) {
    this.wsBroadcaster = broadcaster;
  }

  broadcast(message) {
    if (this.wsBroadcaster) {
      this.wsBroadcaster(message);
    }
  }

  getJobs() {
    return this.jobs.map(job => ({
      id: job.id,
      featureId: job.featureId,
      testcaseId: job.testcase.id,
      testcaseSummary: job.testcase.summary,
      status: job.status,
      error: job.error,
      scriptPath: job.scriptPath,
      rcaReportPath: job.rcaReportPath
    }));
  }

  enqueueJob(initialUrl, testcase, featureId, config = {}) {
    const jobId = `job_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
    const newJob = {
      id: jobId,
      initialUrl,
      testcase,
      featureId,
      config,
      status: 'pending',
      error: null,
      logs: [],
      rcaReportPath: null,
      scriptPath: null,
      abortFn: null
    };

    this.jobs.push(newJob);
    console.log(`[QUEUE] Enqueued Job: ${jobId} / TC: ${testcase.id}`);
    this.syncMetadataTestCaseStatus(testcase.id, 'pending');

    if (isRedisOnline) {
      bullQueue.add(jobId, { initialUrl, testcase, featureId, config }, { jobId }).then(() => {
        this.broadcastQueueStatus();
      }).catch(err => {
        console.error("[QUEUE-BULL] Add job failed:", err);
      });
    } else {
      this.broadcastQueueStatus();
      this.processNext();
    }

    return jobId;
  }

  // ==========================================
  // Memory Fallback Engine Logic
  // ==========================================
  async processNext() {
    if (isRedisOnline) return;

    if (this.activeJob) return;

    const nextJob = this.jobs.find(j => j.status === 'pending');
    if (!nextJob) {
      console.log(`[QUEUE] All pending jobs completed.`);
      return;
    }

    this.activeJob = nextJob;
    nextJob.status = 'running';
    console.log(`[QUEUE-MEM] Starting Job: ${nextJob.id} / TC: ${nextJob.testcase.id}`);
    this.syncMetadataTestCaseStatus(nextJob.testcase.id, 'running');
    this.broadcastQueueStatus();
    
    this.broadcast({
      type: 'job_start',
      jobId: nextJob.id,
      testcaseId: nextJob.testcase.id,
      summary: nextJob.testcase.summary
    });

    try {
      const result = await runAutonomousTest(
        nextJob.initialUrl,
        nextJob.testcase,
        nextJob.featureId,
        nextJob.config,
        (stepLog) => {
          nextJob.logs.push(stepLog);
          this.broadcast({
            type: 'progress',
            jobId: nextJob.id,
            log: stepLog
          });
        },
        (browserInstance) => {
          nextJob.abortFn = async () => {
            console.log(`[QUEUE-MEM] Aborting browser instance for Job: ${nextJob.id}`);
            try {
              await browserInstance.close();
            } catch (e) {
              console.error("Error closing browser on abort:", e);
            }
          };
        }
      );

      if (nextJob.status === 'cancelled') return;

      nextJob.status = result.success ? 'completed' : 'failed';
      nextJob.error = result.error || null;
      nextJob.rcaReportPath = result.rcaReportPath || null;
      
      if (result.success) {
        try {
          const script = exportToPlaywrightScript(result.logs, nextJob.initialUrl, nextJob.featureId, nextJob.testcase.id);
          nextJob.scriptPath = script ? path.basename(script) : null;
        } catch (e) {
          console.error("Failed to export script on success:", e);
        }
      }

      this.syncMetadataTestCaseStatus(nextJob.testcase.id, result.success ? 'success' : 'failed', {
        scriptPath: nextJob.scriptPath,
        rcaReportPath: nextJob.rcaReportPath
      });

    } catch (err) {
      console.error(`[QUEUE-MEM] Job ${nextJob.id} crashed:`, err);
      if (nextJob.status !== 'cancelled') {
        nextJob.status = 'failed';
        nextJob.error = err.message;
        this.syncMetadataTestCaseStatus(nextJob.testcase.id, 'failed');
      }
    } finally {
      this.activeJob = null;
      this.broadcastQueueStatus();
      
      this.broadcast({
        type: 'job_end',
        jobId: nextJob.id,
        status: nextJob.status,
        error: nextJob.error,
        rcaReportPath: nextJob.rcaReportPath,
        scriptPath: nextJob.scriptPath
      });

      this.processNext();
    }
  }

  // ==========================================
  // Cancellation Engine Logic
  // ==========================================
  async cancelJob(jobId, tcId) {
    let job = this.jobs.find(j => (jobId && j.id === jobId) || (tcId && j.testcase.id === tcId));
    if (!job && tcId) {
      console.log(`[QUEUE] Job not found in memory queue for tcId: ${tcId}. Syncing metadata status to cancelled...`);
      this.syncMetadataTestCaseStatus(tcId, 'cancelled');
      this.broadcastQueueStatus();
      return true;
    }
    if (!job) return false;

    const targetJobId = job.id;
    console.log(`[QUEUE] Requesting cancel for Job: ${targetJobId} / TC: ${job.testcase.id} (Current Status: ${job.status})`);

    if (isRedisOnline) {
      const bullJob = await bullQueue.getJob(jobId);
      if (job.status === 'pending') {
        if (bullJob) await bullJob.remove();
        this.updateBullJobState(jobId, 'cancelled', {
          error: "Test execution was manually cancelled by the user."
        });
        this.syncMetadataTestCaseStatus(job.testcase.id, 'cancelled');
        return true;
      }

      if (job.status === 'running') {
        if (bullJob) {
          await bullJob.discard();
        }
        
        const browser = activeBrowsersMap.get(jobId);
        if (browser) {
          activeBrowsersMap.set(jobId, 'cancelled');
          console.log(`[QUEUE-BULL] Force-closing browser for cancelled Job: ${jobId}`);
          try {
            await browser.close();
          } catch (e) {}
        }
        this.syncMetadataTestCaseStatus(job.testcase.id, 'cancelled');
        return true;
      }
    } else {
      if (job.status === 'pending') {
        job.status = 'cancelled';
        this.syncMetadataTestCaseStatus(job.testcase.id, 'cancelled');
        this.broadcastQueueStatus();
        return true;
      }

      if (job.status === 'running') {
        job.status = 'cancelled';
        job.error = "Test execution was manually cancelled by the user.";
        this.syncMetadataTestCaseStatus(job.testcase.id, 'cancelled');
        
        if (job.abortFn) {
          await job.abortFn();
        }
        
        this.activeJob = null;
        this.broadcastQueueStatus();
        
        this.broadcast({
          type: 'job_end',
          jobId: job.id,
          status: 'cancelled',
          error: job.error
        });

        this.processNext();
        return true;
      }
    }

    return false;
  }

  broadcastQueueStatus() {
    this.broadcast({
      type: 'queue_status',
      jobs: this.getJobs()
    });
  }
}

export const queueManager = new JobQueueManager();
