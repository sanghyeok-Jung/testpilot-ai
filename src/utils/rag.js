import fs from 'fs';
import path from 'path';
import { getEmbedding } from './llm.js';

const EMBEDDINGS_PATH = path.resolve(process.cwd(), 'data/knowledge_base/embeddings.json');

// Ensure path directory exists
if (!fs.existsSync(path.dirname(EMBEDDINGS_PATH))) {
  fs.mkdirSync(path.dirname(EMBEDDINGS_PATH), { recursive: true });
}

/**
 * Splits text content into chunks of roughly equal size, respecting paragraphs.
 * @param {string} text 
 * @param {number} chunkSize - target character size per chunk
 * @returns {Array<string>}
 */
export function chunkText(text, chunkSize = 500) {
  const paragraphs = text.split(/\n\n+/);
  const chunks = [];
  let currentChunk = "";

  for (const para of paragraphs) {
    if ((currentChunk + para).length > chunkSize) {
      if (currentChunk.trim()) {
        chunks.push(currentChunk.trim());
      }
      currentChunk = para;
    } else {
      currentChunk += (currentChunk ? "\n\n" : "") + para;
    }
  }
  
  if (currentChunk.trim()) {
    chunks.push(currentChunk.trim());
  }

  return chunks;
}

/**
 * Computes Cosine Similarity between two numeric vectors.
 * @param {Array<number>} vecA 
 * @param {Array<number>} vecB 
 * @returns {number}
 */
export function cosineSimilarity(vecA, vecB) {
  if (vecA.length !== vecB.length) return 0;
  
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;
  
  for (let i = 0; i < vecA.length; i++) {
    dotProduct += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  
  if (normA === 0 || normB === 0) return 0;
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Builds and saves embeddings index for a given specification file.
 * @param {string} filename 
 * @param {string} content 
 * @param {object} config 
 */
export async function buildIndexForFile(filename, content, config = {}) {
  const chunks = chunkText(content);
  const indexedChunks = [];
  
  console.log(`[RAG Indexer] Generating embeddings for ${filename} (${chunks.length} chunks)...`);
  
  for (let i = 0; i < chunks.length; i++) {
    const text = chunks[i];
    try {
      const vector = await getEmbedding(text, config);
      indexedChunks.push({
        id: `${filename}_chunk_${i}`,
        text,
        vector
      });
    } catch (e) {
      console.error(`[RAG Indexer] Failed to embed chunk ${i} of ${filename}:`, e.message);
    }
  }

  // Load existing index
  let index = {};
  if (fs.existsSync(EMBEDDINGS_PATH)) {
    try {
      index = JSON.parse(fs.readFileSync(EMBEDDINGS_PATH, 'utf-8'));
    } catch (e) {
      index = {};
    }
  }

  // Save/Update index for this file
  index[filename] = indexedChunks;
  fs.writeFileSync(EMBEDDINGS_PATH, JSON.stringify(index, null, 2), 'utf-8');
  console.log(`[RAG Indexer] Indexed ${indexedChunks.length} chunks successfully for ${filename}.`);
}

/**
 * Retrieves the most relevant specification chunks for a query spec.
 * @param {string} queryText 
 * @param {object} config 
 * @param {number} limit 
 * @returns {Promise<string>} - Merged context string of relevant spec fragments.
 */
export async function retrieveRelevantContext(queryText, config = {}, limit = 3) {
  if (!fs.existsSync(EMBEDDINGS_PATH)) {
    return "(RAG Knowledge Base is not built yet. Loading all specs directly.)";
  }

  console.log(`[RAG Retrieve] Querying vector space similarity...`);
  
  let index = {};
  try {
    index = JSON.parse(fs.readFileSync(EMBEDDINGS_PATH, 'utf-8'));
  } catch (e) {
    return "(Failed to parse Knowledge Base. Falling back to full text load.)";
  }

  // Get query embedding
  let queryVector;
  try {
    queryVector = await getEmbedding(queryText, config);
  } catch (e) {
    console.error(`[RAG Retrieve] Failed to embed query text:`, e);
    return "(Embedding creation failed. Skipping vector retrieval, loading all policy files.)";
  }

  const matches = [];

  // Compare similarity across all file chunks
  const metadataPath = path.resolve(process.cwd(), 'data/knowledge_base/specs_metadata.json');
  let metadata = {};
  if (fs.existsSync(metadataPath)) {
    try {
      metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
    } catch (e) {}
  }

  for (const filename in index) {
    const title = filename.replace('.md', '').replace('.txt', '');
    if (metadata[title] && metadata[title].status !== 'completed') {
      continue;
    }
    const chunks = index[filename];
    for (const chunk of chunks) {
      const score = cosineSimilarity(queryVector, chunk.vector);
      matches.push({
        filename,
        text: chunk.text,
        score
      });
    }
  }

  // Sort by score descending
  matches.sort((a, b) => b.score - a.score);

  // Take top N
  const topMatches = matches.slice(0, limit);
  
  if (topMatches.length === 0) {
    return "(No relevant knowledge base entries matched.)";
  }

  console.log(`[RAG Retrieve] Retrieved top ${topMatches.length} chunks. Best score: ${topMatches[0].score.toFixed(3)}`);

  return topMatches.map(m => `--- Source: ${m.filename} (Similarity: ${m.score.toFixed(2)}) ---\n${m.text}`).join('\n\n');
}
