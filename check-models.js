
import dotenv from "dotenv";
import { resolve } from "node:path";
import { GoogleGenAI } from "@google/genai";

// Load environment variables from project root
dotenv.config({
  path: resolve(process.cwd(), ".env.local"),
  override: true
});

const apiKey = process.env.GEMINI_API_KEY;

// Force API-key authentication instead of Vertex AI credentials
delete process.env.GOOGLE_GENAI_USE_VERTEXAI;
delete process.env.GOOGLE_CLOUD_PROJECT;
delete process.env.GOOGLE_CLOUD_LOCATION;

if (!apiKey) {
  console.error("GEMINI_API_KEY not found in .env.local");
  process.exit(1);
}

console.log("API key loaded:", true);
console.log("API key length:", apiKey.length);

const ai = new GoogleGenAI({
  apiKey,
  vertexai: false
});

async function checkModels() {
  try {
    console.log("\nChecking available Gemini models...\n");

    const models = await ai.models.list();

    for await (const model of models) {
      if (model.supportedActions?.includes("generateContent")) {
        console.log(model.name);
      }
    }

    console.log("\nModel listing completed.");

  } catch (error) {
    console.error("\nModel listing failed:");
    console.error(error.message);
  }
}

checkModels();
