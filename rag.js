import { MongoClient } from "mongodb";
// AI SDK function that turns text into numbers
import { embed } from "ai";
// Tool for making a fingerprint (hash) of text
import { createHash } from "node:crypto";

const DEFAULT_MIN_SCORE = Number(process.env.RAG_MIN_SCORE ?? 0.62);

// server.js calls this and passes in the Gemini setup
export function createRag(google, uri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/assist") {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 2_000 });
  const chunks = client.db("assist").collection("chunks");
  const model = google.embedding("gemini-embedding-2");


  // text to numbers
  async function toVector(value, abortSignal) {
    const { embedding } = await embed({
      model,
      value,
      abortSignal,

      providerOptions: { google: { outputDimensionality: 768 } },
    });
    return embedding;
  }
//chunking 
  // 1000-character chunks that overlap by 150, so context isn't lost at the edges
  function split(text, size = 1000, overlap = 150) {
    const clean = text.replace(/\s+/g, " ").trim();
    const parts = [];
    for (let i = 0; i < clean.length; i += size - overlap) {
      parts.push(clean.slice(i, i + size));
    }
    return parts;
  }

  //comparing meaning
  function cosine(a, b) {
    let dot = 0, x = 0, y = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      x += a[i] * a[i];
      y += b[i] * b[i];
    }
    return dot / (Math.sqrt(x * y) || 1);
  }

  return {

       async ingest({ source, text }, abortSignal) {
      const hash = createHash("sha256").update(text).digest("hex");
      if (await chunks.findOne({ source, hash })) return 0;

      const docs = [];
      for (const part of split(text)) {
        const embedding = await toVector(`title: ${source} | text: ${part}`, abortSignal);
        docs.push({ source, hash, text: part, embedding });
      }
      // save 
      await chunks.deleteMany({ source });
      if (docs.length) await chunks.insertMany(docs);
      return docs.length;
    },

    async search(question, abortSignal, limit = 4, minScore = DEFAULT_MIN_SCORE) {
      if (!(await chunks.findOne({}, { projection: { _id: 1 } }))) return [];
      const query = await toVector(`task: question answering | query: ${question}`, abortSignal);
      const all = await chunks.find({}).toArray();
      return all
        .map(({ source, text, embedding }) => ({ source, text, score: cosine(query, embedding) }))
        .filter(({ score }) => score >= minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
    },

    close: () => client.close(),
  };
}