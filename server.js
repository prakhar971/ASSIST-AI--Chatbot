import "dotenv/config";
import express from "express";
import { generateText } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createQueue } from "./queue.js";

const google = createGoogleGenerativeAI({
  apiKey: process.env.GEMINI_API_KEY,
});
const MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

const chatQueue = await createQueue(async ({ messages }, abortSignal) => {
  const { text } = await generateText({
    model: google(MODEL),
    system: "You are a helpful assistant. Keep answers short and simple.",
    messages,
    abortSignal,
    maxRetries: 0,
  });
  return { reply: text };
}).catch((error) => {
  console.error("Could not start the chat queue:", error.message);
  process.exit(1);
});

const app = express();
app.use(express.json());
app.use(express.static("public"));

app.get("/chat", (req, res) => {
res.sendFile("index.html", {root: "public"});
})



app.post("/chat", async (req, res) => {
  const { messages } = req.body ?? {};
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: "messages array is required" });
  }
  const jobId = await chatQueue.add({ messages });
  console.log(`[chat] Accepted job ${jobId}`);
  res.status(202).json({ jobId });
});

app.get("/chat/:jobId", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const job = await chatQueue.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: "job not found" });
  res.json(job);
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.status >= 400 && error.status < 500) {
    return res.status(error.status).json({ error: "Invalid request body." });
  }
  console.error("Chat request:", error.message);
  res.status(503).json({ error: "The chat queue is unavailable. Please try again." });
});

const server = app.listen(3000, () => {
  console.log("Server running on http://localhost:3000");
});

async function shutdown() {
  server.close();
  try {
    await chatQueue.close();
  } catch (error) {
    console.error("Chat queue shutdown:", error.message);
    process.exitCode = 1;
  }
}

server.once("error", (error) => {
  console.error("Chat server:", error.message);
  process.exitCode = 1;
  void shutdown();
});
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
