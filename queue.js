import { randomUUID } from "node:crypto";
import { Queue, UnrecoverableError, Worker } from "bullmq";
import Redis from "ioredis";

const QUEUE_NAME = "chat";
const WAITING_TIMEOUT = "waiting_timeout";
const PROCESSING_TIMEOUT = "processing_timeout";
const JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function readTimeout(name, defaultValue) {
  const value = Number(process.env[name] ?? defaultValue);
  if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new Error(`${name} must be an integer between 1 and 2147483647 milliseconds`);
  }
  return value;
}

export async function createQueue(handler) {
  const waitingTimeoutMs = readTimeout("CHAT_WAITING_TIMEOUT_MS", 20_000);
  const defaultProcessingTimeoutMs = readTimeout("CHAT_PROCESSING_TIMEOUT_MS", 30_000);
  const redisUrl = process.env.REDIS_URL || "redis://127.0.0.1:6379";
  const producerConnection = new Redis(redisUrl, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });

  const queue = new Queue(QUEUE_NAME, {
    connection: producerConnection,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: { age: 3600 },
      removeOnFail: { age: 3600 },
    },
  });
  queue.on("error", (error) => console.error("Chat queue:", error.message));

  let worker;
  let workerConnection;

  async function close() {
    try {
      await worker?.close();
      await queue.close();
    } finally {
      workerConnection?.disconnect();
      producerConnection.disconnect();
    }
  }

  try {
    await queue.setGlobalConcurrency(1);
    workerConnection = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: null,
    });
    worker = new Worker(QUEUE_NAME, processJob, {
      connection: workerConnection,
      concurrency: 1,
      maxStalledCount: 0,
      autorun: false,
    });
    worker.on("error", (error) => console.error("Chat worker:", error.message));
    worker.on("active", (job) => console.log(`[chat] Processing job ${job.id}`));
    worker.on("completed", (job) => console.log(`[chat] Completed job ${job.id}`));
    worker.on("failed", (job, error) => {
      console.error(`Chat job ${job?.id} failed:`, error.message);
    });
    await worker.waitUntilReady();
    void worker.run().catch((error) => console.error("Chat worker stopped:", error.message));
  } catch (error) {
    await close();
    throw error;
  }

  async function processJob(job, _token, workerSignal) {
    const { data, waitDeadline, processingTimeoutMs } = job.data;
    if (job.processedOn >= waitDeadline) {
      throw new UnrecoverableError(WAITING_TIMEOUT);
    }

    const processingDeadline = job.processedOn + processingTimeoutMs;
    const remainingMs = processingDeadline - Date.now();
    if (remainingMs <= 0) {
      throw new UnrecoverableError(PROCESSING_TIMEOUT);
    }

    const timeoutSignal = AbortSignal.timeout(remainingMs);
    const signal = workerSignal
      ? AbortSignal.any([timeoutSignal, workerSignal])
      : timeoutSignal;
    let result;
    try {
      signal.throwIfAborted();
      result = await handler(data, signal);
      signal.throwIfAborted();
    } catch (error) {
      if (timeoutSignal.aborted || Date.now() >= processingDeadline) {
        throw new UnrecoverableError(PROCESSING_TIMEOUT);
      }
      throw error;
    }
    if (Date.now() >= processingDeadline) {
      throw new UnrecoverableError(PROCESSING_TIMEOUT);
    }
    return result;
  }

  async function add(data) {
    const job = await queue.add("generate-reply", {
      data,
      waitDeadline: Date.now() + waitingTimeoutMs,
      processingTimeoutMs: defaultProcessingTimeoutMs,
    }, { jobId: randomUUID() });
    return job.id;
  }

  async function get(id) {
    if (!JOB_ID_PATTERN.test(id)) return undefined;
    // Use one Redis snapshot so a concurrent worker transition cannot mix statuses.
    const now = Date.now();
    const job = await queue.getJob(id);
    if (!job) return undefined;

    const { waitDeadline } = job.data;
    // Report expiry immediately, even if the worker has yet to reach this job.
    if (job.failedReason === WAITING_TIMEOUT || (job.processedOn ?? now) >= waitDeadline) {
      return { status: WAITING_TIMEOUT, error: "Your request waited too long in the queue. Please try again." };
    }
    if (job.failedReason === PROCESSING_TIMEOUT) {
      return { status: PROCESSING_TIMEOUT, error: "The chatbot took too long to respond. Please try again." };
    }
    if (job.finishedOn) {
      if (job.failedReason) {
        return { status: "failed", error: "Something went wrong while generating your reply." };
      }
      return { status: "done", reply: job.returnvalue.reply };
    }
    return { status: job.processedOn ? "processing" : "pending" };
  }

  return { add, get, close };
}
