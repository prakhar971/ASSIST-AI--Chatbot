import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { Queue, Worker } from "bullmq";
import Redis from "ioredis";

const QUEUE_NAME = "chat";
const CONCURRENCY = 1;
const DEMO_DELAY_MS = 2_000; //2 seconds
const JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function createQueue(handler, signal, { queueName = QUEUE_NAME, delayMs = DEMO_DELAY_MS } = {}) {
  const deadline = AbortSignal.timeout(15_000);
  const startupSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  startupSignal.throwIfAborted();
  const redisUrl = process.env.REDIS_URL || "redis://127.0.0.1:6379";
  const producerConnection = new Redis(redisUrl, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });

  let queue;
  let worker;
  let workerConnection;

  function disconnect() {
    workerConnection?.disconnect();
    producerConnection.disconnect();
  }

  async function close(force = false) {
    try {
      await worker?.close(force);
      await queue?.close();
    } finally {
      disconnect();
    }
  }

  startupSignal.addEventListener("abort", disconnect, { once: true });
  try {
    await producerConnection.connect();
    startupSignal.throwIfAborted();
    queue = new Queue(queueName, {
      connection: producerConnection,
      defaultJobOptions: {
        attempts: 1,
        removeOnComplete: { age: 3600 },
        removeOnFail: { age: 3600 },
      },
    });
    queue.on("error", (error) => console.error("Chat queue:", error.message));
    await queue.setGlobalConcurrency(CONCURRENCY);
    startupSignal.throwIfAborted();
    workerConnection = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: null,
    });
    worker = new Worker(queueName, processJob, {
      connection: workerConnection,
      concurrency: CONCURRENCY,
      maxStalledCount: 0,
      autorun: false,
    });
    worker.on("error", (error) => console.error("Chat worker:", error.message));
    worker.on("active", (job) => console.log(`[${queueName}] Processing job ${job.id}`));
    worker.on("completed", (job) => console.log(`[${queueName}] Completed job ${job.id}`));
    worker.on("failed", (job, error) => {
      console.error(`Chat job ${job?.id} failed:`, error.message);
    });
    await worker.waitUntilReady();
    startupSignal.throwIfAborted();
    void worker.run().catch((error) => console.error("Chat worker stopped:", error.message));
    console.log(`[${queueName}] Redis queue ready at ${producerConnection.options.host}:${producerConnection.options.port}`);
  } catch (error) {
    await close(true);
    startupSignal.throwIfAborted();
    throw error;
  
  } finally {
    startupSignal.removeEventListener("abort", disconnect);
  }

  async function processJob(job, _token, workerSignal) {
    if (delayMs > 0) await setTimeout(delayMs, undefined, { signal: workerSignal });
    return handler(job.data.data, workerSignal);
  }

  async function add(data, { name = "generate-reply", jobId = randomUUID() } = {}) {
    const job = await queue.add(name, { data }, { jobId });
    return job.id;
  }

  async function get(id) {
    if (!JOB_ID_PATTERN.test(id)) return undefined;
    // Use one Redis snapshot so a concurrent worker transition cannot mix statuses.
    const job = await queue.getJob(id);
    if (!job) return undefined;

    if (job.finishedOn) {
      if (job.failedReason) {
        return { status: "failed", error: "Something went wrong while generating your reply." };
      }
      return { status: "done", reply: job.returnvalue.reply };
    }
    return { status: job.processedOn ? "processing" : "pending" };
  }

  return { add, get, close, queue };
}
