import { setTimeout } from "node:timers/promises";
import { liveEndpoint } from "../public/voice.js";

const [mode = "voice", countArg = "3"] = process.argv.slice(2);
const count = Number(countArg);
if (!["voice", "text"].includes(mode) || !Number.isInteger(count) || count < 1 || count > 20) {
  console.error("Usage: node scripts/load-check.js <voice|text> <1-20>");
  process.exit(1);
}

const base = "http://localhost:3000";
const elapsed = (start) => Math.round(performance.now() - start);
const activeVoiceSockets = new Set();

async function request(path, body) {
  const options = { signal: AbortSignal.timeout(15_000) };
  if (body) {
    options.method = "POST";
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(base + path, options);
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${path}`);
  return response.json();
}

async function checkVoice() {
  const { token, setup } = await request("/voice/session", {});
  const url = new URL(liveEndpoint);
  url.searchParams.set("access_token", token);
  const socket = new WebSocket(url);
  try {
    await new Promise((resolve, reject) => {
      const deadline = AbortSignal.timeout(15_000);
      deadline.addEventListener("abort", () => reject(new Error("Voice setup timed out")), { once: true });
      socket.addEventListener("open", () => socket.send(JSON.stringify({ setup })), { once: true });
      socket.addEventListener("close", ({ code }) => reject(new Error(`Voice setup closed with code ${code}`)), { once: true });
      socket.addEventListener("error", () => reject(new Error("Voice WebSocket failed")), { once: true });
      socket.binaryType = "arraybuffer";
      socket.addEventListener("message", ({ data }) => {
        try {
          const body = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
          if (body.setupComplete) resolve();
          if (body.error) reject(new Error("Gemini rejected voice setup"));
        } catch (error) {
          reject(error);
        }
      });
    });
    activeVoiceSockets.add(socket);
  } catch (error) {
    socket.close();
    throw error;
  }
}

async function checkText(onAccepted) {
  const { jobId } = await request("/chat", { messages: [{ role: "user", content: "Say hello in one sentence." }] });
  onAccepted(jobId);
  const deadline = performance.now() + count * 35_000;
  while (performance.now() < deadline) {
    const { status, error } = await request("/chat/" + jobId);
    if (status === "done") return;
    if (status === "failed") throw new Error(error || "Chat job failed");
    await setTimeout(1_000);
  }
  throw new Error("Chat job was still pending or processing at the end of the check");
}

const results = await Promise.all(Array.from({ length: count }, async (_, index) => {
  const start = performance.now();
  const result = { request: index + 1 };
  try {
    if (mode === "voice") await checkVoice();
    else await checkText((jobId) => Object.assign(result, { jobId, acceptedMs: elapsed(start) }));
    result.outcome = "OK";
  } catch (error) {
    result.outcome = error.message;
  }
  return { ...result, totalMs: elapsed(start) };
}));
for (const socket of activeVoiceSockets) socket.close();
console.table(results);
if (results.some(({ outcome }) => outcome !== "OK")) process.exitCode = 1;
