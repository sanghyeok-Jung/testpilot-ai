import { GoogleGenerativeAI } from '@google/generative-ai';
import OpenAI from 'openai';
import dotenv from 'dotenv';
import path from 'path';
import { pdfToPng } from 'pdf-to-png-converter';
import { PDFParse } from 'pdf-parse';
import { Agent, setGlobalDispatcher } from 'undici';

// Extend Node.js native fetch (undici) headers/body timeout limits to 30 minutes to support slow local GPU/CPU Ollama inferences
setGlobalDispatcher(new Agent({
  headersTimeout: 1800000,
  bodyTimeout: 1800000,
  keepAliveTimeout: 1800000,
  connectTimeout: 60000
}));

// Load environmental defaults
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

/**
 * Generates text response using various LLM providers based on custom configuration.
 * @param {string} prompt 
 * @param {object} options 
 * @param {object} config - LLM configuration { provider, apiKey, baseUrl, model }
 * @returns {Promise<string>}
 */
export async function generateText(prompt, options = {}, config = {}) {
  let provider = (config.provider && config.provider.trim() ? config.provider : (process.env.GEMINI_API_KEY ? 'gemini' : 'ollama')).toLowerCase();
  let apiKey = config.apiKey || getDefaultKey(provider);

  if ((provider === 'gemini' || provider === 'openai' || provider === 'anthropic') && !apiKey) {
    console.warn(`[LLM-FACTORY] ${provider.toUpperCase()} API key missing. Falling back to Ollama (${getDefaultModel('ollama')})...`);
    provider = 'ollama';
  }

  const modelName = await resolveModelName(provider, config.model, options.model, config.baseUrl);
  const systemInstruction = options.systemInstruction || undefined;
  const temperature = options.temperature ?? 0.2;

  console.log(`[LLM-FACTORY] generateText triggered. Provider: [${provider.toUpperCase()}], Model: [${modelName}]`);

  try {
    if (provider === 'gemini') {
      if (!apiKey) throw new Error("GEMINI_API_KEY is missing. Please set it in Settings or your .env file.");
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({ 
        model: modelName,
        ...(systemInstruction ? { systemInstruction } : {})
      });
      
      const generationConfig = {
        responseMimeType: options.responseMimeType || "text/plain",
        temperature,
      };
      
      console.log(`[LLM-GEMINI] Sending content generation request for model: [${modelName}]...`);
      const startTime = Date.now();
      
      const result = await model.generateContent({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig
      });
      
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      console.log(`[LLM-GEMINI] Generation completed successfully in ${elapsed}s`);
      return result.response.text();
    }
    
    if (provider === 'openai') {
      if (!apiKey) throw new Error("OPENAI_API_KEY is missing. Please set it in Settings.");
      const openai = new OpenAI({
        apiKey,
        baseURL: config.baseUrl || undefined
      });
      
      console.log(`[LLM-OPENAI] Sending chat completion request for model: [${modelName}]...`);
      const startTime = Date.now();
      
      const response = await openai.chat.completions.create({
        model: modelName,
        messages: [
          ...(systemInstruction ? [{ role: 'system', content: systemInstruction }] : []),
          { role: 'user', content: prompt }
        ],
        temperature,
        response_format: options.responseMimeType === 'application/json' ? { type: 'json_object' } : undefined
      });
      
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      console.log(`[LLM-OPENAI] Generation completed successfully in ${elapsed}s`);
      return response.choices[0].message.content;
    }
    
    if (provider === 'anthropic') {
      if (!apiKey) throw new Error("ANTHROPIC_API_KEY is missing. Please set it in Settings.");
      console.log(`[LLM-ANTHROPIC] Sending message request for model: [${modelName}]...`);
      const startTime = Date.now();
      
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          model: modelName,
          max_tokens: 4000,
          system: systemInstruction,
          messages: [{ role: 'user', content: prompt }],
          temperature
        })
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Anthropic API error: ${errorText}`);
      }
      
      const data = await response.json();
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      console.log(`[LLM-ANTHROPIC] Generation completed successfully in ${elapsed}s`);
      return data.content[0].text;
    }
    
    if (provider === 'ollama') {
      const baseUrl = config.baseUrl || 'http://localhost:11434';
      const specName = options.title || 'Unnamed Spec';
      console.log(`[LLM-OLLAMA] Calling Ollama API at ${baseUrl}/api/generate for model [${modelName}] (Spec: [${specName}])...`);
      
      let seconds = 0;
      const progressTimer = setInterval(() => {
        seconds += 30;
        console.log(`[LLM-OLLAMA] [${specName}] Connection active. Evaluating / Generating tokens... (Elapsed: ${seconds}s)`);
        if (options.onProgress) {
          options.onProgress({ seconds, tokenCount: typeof tokenCount !== 'undefined' ? tokenCount : 0, status: 'generating' });
        }
      }, 30000);

      try {
        const response = await fetch(`${baseUrl}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.any([
            AbortSignal.timeout(1800000),
            ...(config.signal ? [config.signal] : [])
          ]),
          body: JSON.stringify({
            model: modelName,
            prompt,
            system: systemInstruction,
            stream: true,
            options: { 
              temperature: config.enableCot ? 0.0 : temperature,
              num_predict: 8192,
              num_ctx: Number(config.numCtx) || 16384
            }
          })
        });

        if (!response.ok) {
          clearInterval(progressTimer);
          if (response.status === 404) {
            throw new Error(`Ollama model [${modelName}] not found (HTTP 404). Please run 'ollama pull ${modelName}' or select your installed model in Settings.`);
          }
          throw new Error(`Ollama API error. Status: ${response.status}. Make sure Ollama is running at ${baseUrl}`);
        }

        console.log(`[LLM-OLLAMA] [${specName}] Connection established. Token generation started...`);

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let fullText = '';
        let tokenCount = 0;
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop(); // Keep unfinished line in buffer

          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const parsed = JSON.parse(line);
              if (parsed.response) {
                fullText += parsed.response;
                tokenCount++;
                // Print a dot for every 30 tokens to visualize activity, print token counts every 300 tokens
                if (tokenCount % 30 === 0) {
                  process.stdout.write('.');
                  if (options.onProgress) {
                    options.onProgress({ seconds, tokenCount, status: 'generating' });
                  }
                }
                if (tokenCount % 300 === 0) {
                  process.stdout.write(` [${tokenCount} tokens] `);
                }
              }
            } catch (e) {}
          }
        }

        // Parse any remaining bytes in buffer
        if (buffer.trim()) {
          try {
            const parsed = JSON.parse(buffer);
            if (parsed.response) {
              fullText += parsed.response;
              tokenCount++;
            }
          } catch (e) {}
        }

        clearInterval(progressTimer);
        console.log(`\n[LLM-OLLAMA] [${specName}] Generation completed successfully! Total generated: ${tokenCount} tokens.`);
        return fullText;
      } catch (err) {
        clearInterval(progressTimer);
        throw err;
      }
    }
    
    throw new Error(`Unsupported LLM provider: ${provider}`);
    
  } catch (error) {
    if (error.name === 'AbortError' || error.message?.includes('aborted')) {
      console.log(`[LLM] Request aborted gracefully. Provider: ${provider}, Model: ${modelName}`);
    } else {
      console.error(`[LLM Factory Error] Provider: ${provider}, Model: ${modelName}`, error);
    }
    throw error;
  }
}

/**
 * Generates text response using Gemini API by sending both prompt and a PDF file buffer.
 * @param {Buffer} pdfBuffer 
 * @param {string} prompt 
 * @param {object} options 
 * @param {object} config 
 * @returns {Promise<string>}
 */
function isVisionModel(provider, modelName) {
  const model = (modelName || '').toLowerCase();
  if (provider === 'gemini') return true;
  if (provider === 'openai') {
    return model.includes('gpt-4o') || model.includes('gpt-4-') || model.includes('vision') || model.includes('o1') || model.includes('o3');
  }
  if (provider === 'ollama') {
    return model.includes('llava') || model.includes('vision') || model.includes('vl') || model.includes('minicpm') || model.includes('gemma');
  }
  return false;
}

export async function generateTextWithPdf(pdfBuffer, prompt, options = {}, config = {}) {
  let provider = (config.provider && config.provider.trim() ? config.provider : (process.env.GEMINI_API_KEY ? 'gemini' : 'ollama')).toLowerCase();
  let apiKey = config.apiKey || getDefaultKey(provider);

  if ((provider === 'gemini' || provider === 'openai' || provider === 'anthropic') && !apiKey) {
    console.warn(`[LLM-FACTORY-MULTIMODAL] ${provider.toUpperCase()} API Key missing for PDF analysis. Falling back to Ollama (${getDefaultModel('ollama')})...`);
    provider = 'ollama';
  }

  const modelName = await resolveModelName(provider, config.model, options.model, config.baseUrl);
  const systemInstruction = options.systemInstruction || undefined;
  const temperature = options.temperature ?? 0.2;

  console.log(`[LLM-FACTORY-MULTIMODAL] generateTextWithPdf triggered. Provider: [${provider.toUpperCase()}], Model: [${modelName}], PDF Buffer: ${pdfBuffer.length} bytes`);

  // A. Gemini Native PDF Multimodal Pipeline
  if (provider === 'gemini') {
    const apiKey = config.apiKey || getDefaultKey('gemini');
    if (!apiKey) throw new Error("GEMINI_API_KEY is missing. Please set it in Settings.");

    try {
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({
        model: modelName,
        ...(systemInstruction ? { systemInstruction } : {})
      });

      const pdfPart = {
        inlineData: {
          data: pdfBuffer.toString('base64'),
          mimeType: 'application/pdf'
        }
      };

      const result = await model.generateContent({
        contents: [{ role: "user", parts: [pdfPart, { text: prompt }] }],
        generationConfig: {
          responseMimeType: options.responseMimeType || "text/plain",
          temperature,
        }
      });
      return result.response.text();
    } catch (e) {
      console.error(`[LLM Gemini PDF Error] Model: ${modelName}`, e);
      throw e;
    }
  }

  // B. Determine Vision Capability for OpenAI / Ollama
  const useVision = isVisionModel(provider, modelName);

  if (useVision) {
    console.log(`[LLM-MULTIMODAL] Vision model [${modelName}] detected for [${provider}]. Converting PDF to images...`);
    try {
      const pngPages = await pdfToPng(pdfBuffer, {
        viewportScale: 1.5
      });

      // B-1. OpenAI Vision Payload Structure
      if (provider === 'openai') {
        const apiKey = config.apiKey || getDefaultKey('openai');
        const baseUrl = config.baseUrl || undefined;
        if (!apiKey) throw new Error("OpenAI API Key is missing. Please set it in Settings.");

        const openai = new OpenAI({
          apiKey,
          ...(baseUrl ? { baseURL: baseUrl } : {})
        });

        const contentParts = [
          { type: "text", text: prompt }
        ];

        pngPages.forEach(page => {
          const base64Img = page.content.toString('base64');
          contentParts.push({
            type: "image_url",
            image_url: {
              url: `data:image/png;base64,${base64Img}`
            }
          });
        });

        const messages = [
          ...(systemInstruction ? [{ role: "system", content: systemInstruction }] : []),
          { role: "user", content: contentParts }
        ];

        const response = await openai.chat.completions.create({
          model: modelName,
          messages,
          temperature,
          ...(options.responseMimeType === 'application/json' ? { response_format: { type: "json_object" } } : {})
        });

        return response.choices[0].message.content;
      }

      // B-2. Ollama Vision Payload Structure
      if (provider === 'ollama') {
        const baseUrl = config.baseUrl || 'http://localhost:11434';
        const base64Images = pngPages.map(page => page.content.toString('base64'));

        const payload = {
          model: modelName,
          prompt: prompt,
          images: base64Images,
          stream: false,
          options: {
            temperature: config.enableCot ? 0.0 : temperature,
            num_predict: 8192,
            num_ctx: Number(config.numCtx) || 16384
          },
          ...(systemInstruction ? { system: systemInstruction } : {})
        };
        payload.stream = true;

        const specName = options.title || 'Unnamed PDF';
        const fetchUrl = `${baseUrl}/api/generate`;
        console.log(`[LLM-OLLAMA-VISION] Fetching Ollama Vision API: ${fetchUrl} for model [${modelName}] (Spec: [${specName}], Images count: ${base64Images.length})...`);
        
        let seconds = 0;
        const progressTimer = setInterval(() => {
          seconds += 30;
          console.log(`[LLM-OLLAMA-VISION] [${specName}] Connection active. Analyzing / Generating tokens... (Elapsed: ${seconds}s)`);
          if (options.onProgress) {
            options.onProgress({ seconds, tokenCount: typeof tokenCount !== 'undefined' ? tokenCount : 0, status: 'generating' });
          }
        }, 30000);

        try {
          const response = await fetch(fetchUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.any([
              AbortSignal.timeout(1800000),
              ...(config.signal ? [config.signal] : [])
            ]),
            body: JSON.stringify(payload)
          });

          if (!response.ok) {
            clearInterval(progressTimer);
            throw new Error(`Ollama Vision request failed with status: ${response.status} ${await response.text()}`);
          }

          console.log(`[LLM-OLLAMA-VISION] [${specName}] Connection established. Token generation started...`);

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let fullText = '';
          let tokenCount = 0;
          let buffer = '';

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop(); // Keep unfinished line in buffer

            for (const line of lines) {
              if (!line.trim()) continue;
              try {
                const parsed = JSON.parse(line);
                if (parsed.response) {
                  fullText += parsed.response;
                  tokenCount++;
                  if (tokenCount % 30 === 0) {
                    process.stdout.write('.');
                    if (options.onProgress) {
                      options.onProgress({ seconds, tokenCount, status: 'generating' });
                    }
                  }
                  if (tokenCount % 300 === 0) {
                    process.stdout.write(` [${tokenCount} tokens] `);
                  }
                }
              } catch (e) {}
            }
          }

          if (buffer.trim()) {
            try {
              const parsed = JSON.parse(buffer);
              if (parsed.response) {
                fullText += parsed.response;
                tokenCount++;
              }
            } catch (e) {}
          }

          clearInterval(progressTimer);
          console.log(`\n[LLM-OLLAMA-VISION] [${specName}] Image analysis completed successfully! Total generated: ${tokenCount} tokens.`);
          return fullText;
        } catch (err) {
          clearInterval(progressTimer);
          throw err;
        }
      }

    } catch (err) {
      console.error(`[LLM-MULTIMODAL-ERROR] PDF to Image Multimodal processing crashed:`, err);
      if (err.name === 'AbortError' || err.name === 'TimeoutError') {
        throw err;
      }
      console.log("[LLM-FALLBACK] Retrying parsing using plain text extraction fallback...");
    }
  }

  // C. Fallback: Plain Text Extraction
  console.log(`[LLM-FALLBACK] Using plain text extraction via PDFParse for: ${provider}`);
  try {
    const parser = new PDFParse({ data: pdfBuffer });
    const result = await parser.getText();
    const extractedText = result.text;
    
    const promptWithText = `
    The following is the extracted text content from the uploaded specification PDF:
    === EXTRACTED PDF TEXT START ===
    ${extractedText}
    === EXTRACTED PDF TEXT END ===

    Using this specification text, answer the following request:
    ${prompt}
    `;

    return await generateText(promptWithText, options, config);
  } catch (err) {
    if (err.name === 'AbortError' || err.message?.includes('aborted')) {
      console.log(`[LLM-FALLBACK] PDF text fallback skipped (request was aborted).`);
      throw err;
    }
    console.error("[LLM-FALLBACK-ERROR] PDF text extraction failed:", err);
    throw new Error(`Failed to parse PDF text content: ${err.message}`);
  }
}

function getDefaultKey(provider) {
  if (provider === 'gemini') return process.env.GEMINI_API_KEY;
  if (provider === 'openai') return process.env.OPENAI_API_KEY;
  if (provider === 'anthropic') return process.env.ANTHROPIC_API_KEY;
  return null;
}

let cachedOllamaModels = null;
let lastOllamaCacheTime = 0;

async function getSmallestOllamaModel(baseUrl = 'http://localhost:11434') {
  const now = Date.now();
  if (cachedOllamaModels && (now - lastOllamaCacheTime < 10000)) {
    return cachedOllamaModels[0]?.name || null;
  }

  try {
    const cleanUrl = (baseUrl || 'http://localhost:11434').replace(/\/+$/, '');
    const res = await fetch(`${cleanUrl}/api/tags`, {
      signal: AbortSignal.timeout(2000)
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.models || !Array.isArray(data.models) || data.models.length === 0) {
      return null;
    }

    // Filter out non-generative embedding & reranker models
    const genModels = data.models.filter(m => {
      const name = (m.name || '').toLowerCase();
      const family = (m.details?.family || '').toLowerCase();
      const families = (m.details?.families || []).map(f => f.toLowerCase());
      
      const isEmbed = name.includes('embed') || 
                      name.includes('rerank') || 
                      name.includes('bert') || 
                      family.includes('bert') || 
                      families.some(f => f.includes('bert'));

      return !isEmbed;
    });

    if (genModels.length === 0) return null;

    // Sort generative models by disk size (bytes) in ascending order (smallest model first)
    const sorted = [...genModels].sort((a, b) => (a.size || 0) - (b.size || 0));
    cachedOllamaModels = sorted;
    lastOllamaCacheTime = now;

    const smallest = sorted[0];
    console.log(`[LLM-OLLAMA-AUTO] Detected ${data.models.length} local pulled Ollama model(s) (${genModels.length} generative). Selected smallest: [${smallest.name}] (${(smallest.size / (1024 * 1024 * 1024)).toFixed(2)} GB)`);
    return smallest.name;
  } catch (err) {
    return null;
  }
}

function getDefaultModel(provider) {
  if (provider === 'gemini') return 'gemini-2.5-flash';
  if (provider === 'openai') return 'gpt-4o-mini';
  if (provider === 'anthropic') return 'claude-3-5-sonnet-latest';
  if (provider === 'ollama') return 'qwen2.5-coder:1.5b';
  return '';
}

async function resolveModelName(provider, configModel, optionsModel, baseUrl) {
  // 1. If user explicitly specified a model in settings, use it
  if (configModel && configModel.trim()) {
    return configModel.trim();
  }

  // 2. For Ollama: Dynamically query /api/tags to select smallest model ALREADY PULLED on the system!
  if (provider === 'ollama') {
    const smallestLocalModel = await getSmallestOllamaModel(baseUrl);
    if (smallestLocalModel) {
      return smallestLocalModel;
    }
  }

  // 3. Fallback for cloud providers or default models
  if (optionsModel && optionsModel.trim()) {
    const optModel = optionsModel.trim().toLowerCase();
    if (provider === 'ollama' && (optModel.includes('gemini') || optModel.includes('gpt') || optModel.includes('claude'))) {
      return getDefaultModel(provider);
    }
    if (provider === 'gemini' && (optModel.includes('qwen') || optModel.includes('ollama') || optModel.includes('llava') || optModel.includes('minicpm'))) {
      return getDefaultModel(provider);
    }
    return optionsModel.trim();
  }

  return getDefaultModel(provider);
}

/**
 * Generates vector embeddings for a given text using the configured LLM provider.
 * Supports: Ollama (/api/embed), Gemini (text-embedding-004), OpenAI (text-embedding-3-small).
 * @param {string} text 
 * @param {object} config 
 * @returns {Promise<Array<number>>}
 */
export async function getEmbedding(text, config = {}) {
  const provider = (config.provider || 'gemini').toLowerCase();

  try {
    // --- Ollama Embedding ---
    if (provider === 'ollama') {
      const baseUrl = (config.baseUrl || 'http://localhost:11434').replace(/\/+$/, '');
      // Use nomic-embed-text if available; fallback to the user's configured model
      const embeddingModel = config.embeddingModel || 'nomic-embed-text';
      
      console.log(`[Embedding-OLLAMA] Generating embedding via ${baseUrl}/api/embed model: [${embeddingModel}]`);
      const response = await fetch(`${baseUrl}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: embeddingModel, input: text }),
        signal: AbortSignal.timeout(120000)
      });

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Ollama embed API error (${response.status}): ${errText}`);
      }

      const data = await response.json();
      // Ollama returns { embeddings: [[...numbers]] }
      if (data.embeddings && data.embeddings.length > 0) {
        return data.embeddings[0];
      }
      throw new Error('Ollama embed API returned empty embeddings array.');
    }

    // --- OpenAI Embedding ---
    if (provider === 'openai') {
      const apiKey = config.apiKey || process.env.OPENAI_API_KEY;
      if (!apiKey) throw new Error("OPENAI_API_KEY is missing. Cannot generate embeddings.");

      const openai = new OpenAI({ apiKey });
      const result = await openai.embeddings.create({
        model: 'text-embedding-3-small',
        input: text
      });
      return result.data[0].embedding;
    }

    // --- Gemini Embedding (default) ---
    const apiKey = config.apiKey || process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is missing. Cannot generate embeddings.");
    }

    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({ model: "text-embedding-004" });
    const result = await model.embedContent(text);
    return result.embedding.values;

  } catch (error) {
    console.error(`[Embedding Error] Provider: ${provider}. Failed to generate embedding vector:`, error.message);
    throw error;
  }
}
