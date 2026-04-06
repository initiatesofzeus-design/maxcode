/**
 * MaxCode Configuration
 * 
 * LLM routing:
 * - Architect → via pi.dev harness (not managed here)
 * - Builder (MiniMax M2.7) → direct API subscription
 * - Sentinel (qwen2.5-coder:14b) → Ollama local on 3090
 * - Embeddings (nomic-embed-text) → Ollama local on 3090
 */

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

function loadEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  try {
    const envPath = resolve(__dirname, '..', '.env');
    const content = readFileSync(envPath, 'utf-8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
        const [key, ...rest] = trimmed.split('=');
        env[key.trim()] = rest.join('=').trim();
      }
    }
  } catch { /* .env optional */ }
  return env;
}

const env = loadEnv();
function getEnv(key: string, fallback = ''): string {
  return process.env[key] || env[key] || fallback;
}

export const config = {
  // MiniMax direct API
  minimaxApiKey: getEnv('MINIMAX_API_KEY'),
  minimaxModel: 'minimax-m2.7',

  // Ollama local (3090)
  ollamaUrl: getEnv('OLLAMA_URL', 'http://localhost:11434'),
  embeddingModel: getEnv('EMBEDDING_MODEL', 'nomic-embed-text'),
  sentinelModel: getEnv('SENTINEL_MODEL', 'qwen2.5-coder:14b'),

  // Paths
  projectRoot: resolve(__dirname, '..'),
  memoryStorePath: resolve(__dirname, '..', 'memory-store'),
  resultsPath: resolve(__dirname, '..', 'results'),

  // Evolution defaults
  evolution: {
    generations: 20,
    populationSize: 5,
    oracleMutationRate: 0.20,
    timeBoxSeconds: 300, // 5 min per experiment
  },

  // Memory defaults
  memory: {
    maxWorkingMemoryTokens: 8000,
    maxRetrievalTokens: 4000,
    retrievalTopK: 5,
    similarityThreshold: 0.7,
    decayRate: 0.05, // 5% per day
    compactionThreshold: 0.7, // compact at 70% of context
  },

  // Context budget (% of total context window)
  contextBudget: {
    systemPrompt: 0.15,
    workingMemory: 0.35,
    retrievedMemory: 0.20,
    toolState: 0.20,
    responseReserve: 0.10,
  },
} satisfies Record<string, any>;

export type Config = typeof config;
