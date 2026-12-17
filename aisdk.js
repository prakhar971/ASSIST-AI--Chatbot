import "dotenv/config";
import { generateText } from "ai";
import { openai } from "@ai-sdk/openai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";

const google = createGoogleGenerativeAI({
  apiKey: process.env.GEMINI_API_KEY,
});
 
const prompt = "Explain REST API in simple words";

const a = await generateText({ model: openai("gpt-4.1-mini"), prompt });
console.log("\n--- OpenAI ---");
console.log(a.text);
console.log("usage:", JSON.stringify(a.usage));

const b = await generateText({ model: google("gemini-3.5-flash-lite"), prompt });
console.log("\n--- Gemini ---");
console.log(b.text);
console.log("usage:", JSON.stringify(b.usage));
