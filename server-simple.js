import "dotenv/config";
import express from "express";
import { generateText } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";

const google = createGoogleGenerativeAI({
  apiKey: process.env.GEMINI_API_KEY,
});
const MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

const app = express();
app.use(express.json());


app.use(express.static("public"));  

app.post("/chat", async (req, res) => {
  try {
    const { messages } = req.body;

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "messages array is required" });
    }

    const { text } = await generateText({
      model: google(MODEL),
      system: "You are a helpful assistant. Keep answers short and simple.",
      messages,
    });

    res.json({ reply: text });
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: "Something went wrong" });
  }
});

app.listen(3000, () => {
  console.log("Server running on http://localhost:3000");
});