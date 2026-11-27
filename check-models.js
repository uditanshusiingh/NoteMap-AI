import dotenv from "dotenv";
import OpenAI from "openai";
import { resolve } from "node:path";

dotenv.config({
  path: resolve(process.cwd(), ".env.local"),
  override: true
});

const apiKey = process.env.GROQ_API_KEY;

if (!apiKey) {
  console.error("GROQ_API_KEY not found in .env.local");
  process.exit(1);
}

const client = new OpenAI({
  apiKey,
  baseURL: "https://api.groq.com/openai/v1"
});

async function checkModels() {
  try {
    console.log("Checking available Groq models...");

    const response = await client.models.list();

    for (const model of response.data || []) {
      console.log(model.id);
    }

    console.log("Model listing completed.");
  } catch (error) {
    console.error("Model listing failed:", error.message);

    if (error.status) {
      console.error("HTTP status:", error.status);
    }

    process.exitCode = 1;
  }
}

checkModels();
