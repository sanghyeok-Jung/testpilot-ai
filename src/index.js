import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import multer from 'multer';
import { createRequire } from 'module';
import { generateText, generateTextWithPdf } from './utils/llm.js';
import { exportMarkdownToPdf } from './utils/pdf_compiler.js';
import { reviewSpecification } from './analyzer/index.js';
import { generateTestCases } from './generator/index.js';
import { buildIndexForFile } from './utils/rag.js';
import { queueManager } from './utils/queue.js';
import { WebSocketServer } from 'ws';

const require = createRequire(import.meta.url);
const pdfParse = require('pdf-parse');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Serve static dashboard files
app.use(express.static(path.join(__dirname, 'dashboard')));

// Serve screenshots, generated PDFs, reviews, and automation files
app.use('/screenshots', express.static(path.resolve(process.cwd(), 'data/testcases/screenshots')));
app.use('/exported_scripts', express.static(path.resolve(process.cwd(), 'data/testcases/exported_scripts')));
app.use('/debug_reports', express.static(path.resolve(process.cwd(), 'data/testcases/debug_reports')));
app.use('/api/reports/script', express.static(path.resolve(process.cwd(), 'data/testcases/exported_scripts')));
app.use('/api/reports/rca', express.static(path.resolve(process.cwd(), 'data/testcases/debug_reports')));
app.use('/api/kb/pdf/originals', express.static(path.resolve(process.cwd(), 'data/knowledge_base/originals')));
app.use('/api/kb/pdf/ai_generated', express.static(path.resolve(process.cwd(), 'data/knowledge_base/ai_generated')));
app.use('/api/kb/reviews', express.static(path.resolve(process.cwd(), 'data/spec_reviews')));

// Setup directory structure
const ORIGINALS_DIR = path.resolve(process.cwd(), 'data/knowledge_base/originals');
const AI_GENERATED_DIR = path.resolve(process.cwd(), 'data/knowledge_base/ai_generated');
const METADATA_PATH = path.resolve(process.cwd(), 'data/knowledge_base/specs_metadata.json');
const REVIEWS_DIR = path.resolve(process.cwd(), 'data/spec_reviews');
const ARCHIVE_ROOT = path.resolve(process.cwd(), 'data/knowledge_base/archive');

if (!fs.existsSync(ORIGINALS_DIR)) fs.mkdirSync(ORIGINALS_DIR, { recursive: true });
if (!fs.existsSync(AI_GENERATED_DIR)) fs.mkdirSync(AI_GENERATED_DIR, { recursive: true });
if (!fs.existsSync(REVIEWS_DIR)) fs.mkdirSync(REVIEWS_DIR, { recursive: true });
if (!fs.existsSync(ARCHIVE_ROOT)) fs.mkdirSync(ARCHIVE_ROOT, { recursive: true });

// Initialize metadata file helper
function getMetadata() {
  if (!fs.existsSync(METADATA_PATH)) {
    fs.writeFileSync(METADATA_PATH, JSON.stringify({}), 'utf-8');
    return {};
  }
  try {
    return JSON.parse(fs.readFileSync(METADATA_PATH, 'utf-8'));
  } catch (e) {
    return {};
  }
}

function saveMetadata(metadata) {
  fs.writeFileSync(METADATA_PATH, JSON.stringify(metadata, null, 2), 'utf-8');
}

const getLlmConfig = (req) => {
  const configHeader = req.headers['x-llm-config'];
  if (configHeader) {
    try {
      return JSON.parse(configHeader);
    } catch (e) {
      return {};
    }
  }
  return {};
};

const upload = multer({ storage: multer.memoryStorage() });

// ==========================================
// Physical Archive and Restore Handlers
// ==========================================
function archiveVersion(title, version) {
  const archiveDir = path.join(ARCHIVE_ROOT, title, `v${version}`);
  if (!fs.existsSync(archiveDir)) fs.mkdirSync(archiveDir, { recursive: true });

  // Copy Original PDF
  const origPdf = path.join(ORIGINALS_DIR, `${title}.pdf`);
  if (fs.existsSync(origPdf)) fs.copyFileSync(origPdf, path.join(archiveDir, 'original.pdf'));

  // Copy AI Generated PDF & MD
  const aiPdf = path.join(AI_GENERATED_DIR, `${title}.pdf`);
  if (fs.existsSync(aiPdf)) fs.copyFileSync(aiPdf, path.join(archiveDir, 'ai_generated.pdf'));
  const aiMd = path.join(AI_GENERATED_DIR, `${title}.md`);
  if (fs.existsSync(aiMd)) fs.copyFileSync(aiMd, path.join(archiveDir, 'specification.md'));

  // Copy Spec Review Report
  const reviewMd = path.join(REVIEWS_DIR, `${title}_review.md`);
  if (fs.existsSync(reviewMd)) fs.copyFileSync(reviewMd, path.join(archiveDir, 'spec_review.md'));

  const metadata = getMetadata();
  const spec = metadata[title];
  if (spec && spec.testcases && Array.isArray(spec.testcases)) {
    // Save testcases json metadata
    fs.writeFileSync(path.join(archiveDir, 'testcases.json'), JSON.stringify(spec.testcases, null, 2), 'utf-8');

    const archScriptsDir = path.join(archiveDir, 'scripts');
    const archRcaDir = path.join(archiveDir, 'debug');
    if (!fs.existsSync(archScriptsDir)) fs.mkdirSync(archScriptsDir, { recursive: true });
    if (!fs.existsSync(archRcaDir)) fs.mkdirSync(archRcaDir, { recursive: true });

    spec.testcases.forEach(tc => {
      if (tc.scriptPath) {
        const scriptFile = path.resolve(process.cwd(), 'data/testcases/exported_scripts', tc.scriptPath);
        if (fs.existsSync(scriptFile)) fs.copyFileSync(scriptFile, path.join(archScriptsDir, tc.scriptPath));
      }
      if (tc.rcaPath) {
        const rcaFile = path.resolve(process.cwd(), 'data/testcases/debug_reports', tc.rcaPath);
        if (fs.existsSync(rcaFile)) fs.copyFileSync(rcaFile, path.join(archRcaDir, tc.rcaPath));
      }
    });
  }
  console.log(`[ARCHIVE] Saved version v${version} for: ${title}`);
}

function restoreVersion(title, version) {
  const archiveDir = path.join(ARCHIVE_ROOT, title, `v${version}`);
  if (!fs.existsSync(archiveDir)) throw new Error(`Archive version v${version} does not exist.`);

  // Restore Original PDF
  const archOrigPdf = path.join(archiveDir, 'original.pdf');
  if (fs.existsSync(archOrigPdf)) fs.copyFileSync(archOrigPdf, path.join(ORIGINALS_DIR, `${title}.pdf`));

  // Restore AI Generated PDF & MD
  const archAiPdf = path.join(archiveDir, 'ai_generated.pdf');
  if (fs.existsSync(archAiPdf)) fs.copyFileSync(archAiPdf, path.join(AI_GENERATED_DIR, `${title}.pdf`));
  const archAiMd = path.join(archiveDir, 'specification.md');
  if (fs.existsSync(archAiMd)) fs.copyFileSync(archAiMd, path.join(AI_GENERATED_DIR, `${title}.md`));

  // Restore Spec Review Report
  const archReviewMd = path.join(archiveDir, 'spec_review.md');
  if (fs.existsSync(archReviewMd)) {
    fs.copyFileSync(archReviewMd, path.join(REVIEWS_DIR, `${title}_review.md`));
  } else {
    const currentReview = path.join(REVIEWS_DIR, `${title}_review.md`);
    if (fs.existsSync(currentReview)) fs.unlinkSync(currentReview);
  }

  // Restore associated playwright scripts & RCA logs
  const archScriptsDir = path.join(archiveDir, 'scripts');
  if (fs.existsSync(archScriptsDir)) {
    const files = fs.readdirSync(archScriptsDir);
    files.forEach(f => {
      fs.copyFileSync(path.join(archScriptsDir, f), path.resolve(process.cwd(), 'data/testcases/exported_scripts', f));
    });
  }
  const archRcaDir = path.join(archiveDir, 'debug');
  if (fs.existsSync(archRcaDir)) {
    const files = fs.readdirSync(archRcaDir);
    files.forEach(f => {
      fs.copyFileSync(path.join(archRcaDir, f), path.resolve(process.cwd(), 'data/testcases/debug_reports', f));
    });
  }

  const tcJsonPath = path.join(archiveDir, 'testcases.json');
  let testcases = [];
  if (fs.existsSync(tcJsonPath)) {
    try {
      testcases = JSON.parse(fs.readFileSync(tcJsonPath, 'utf-8'));
    } catch (e) {}
  }
  console.log(`[ARCHIVE] Restored version v${version} for: ${title}`);
  return testcases;
}

// Clean helper for deleting directory recursively
function deleteFolderRecursive(dirPath) {
  if (fs.existsSync(dirPath)) {
    fs.readdirSync(dirPath).forEach((file) => {
      const curPath = path.join(dirPath, file);
      if (fs.lstatSync(curPath).isDirectory()) {
        deleteFolderRecursive(curPath);
      } else {
        fs.unlinkSync(curPath);
      }
    });
    fs.rmdirSync(dirPath);
  }
}

// ==========================================
// WebSocket Broadcast Helper for Specification updates
// ==========================================
function broadcastSpecUpdate(type, data) {
  if (typeof clients !== 'undefined') {
    const payload = JSON.stringify({ type, data });
    for (const client of clients) {
      if (client.readyState === 1) {
        client.send(payload);
      }
    }
  }
}

// ==========================================
// Policy spec review background runner
// ==========================================
async function runBackgroundReview(title, specification, config) {
  try {
    console.log(`[BACKGROUND-REVIEW] Starting cross-policy review for: ${title}`);
    const reviewResult = await reviewSpecification(specification, title, config);
    const reviewPath = path.join(REVIEWS_DIR, `${title}_review.md`);
    const contentToSave = typeof reviewResult === 'string' ? reviewResult : (reviewResult.reportContent || '');
    fs.writeFileSync(reviewPath, contentToSave, 'utf-8');
    console.log(`[BACKGROUND-REVIEW] Policy review completed for: ${title}`);
  } catch (err) {
    console.error(`[BACKGROUND-REVIEW-ERROR] Review failed for ${title}:`, err);
  }
}

// ==========================================
// Global Multi-LLM Sequential Job Queue (Strict Single Concurrency)
// ==========================================
class LlmJobQueue {
  constructor() {
    this.queue = [];
    this.activeJob = null;
  }

  isActive(title) {
    return this.activeJob && this.activeJob.title === title;
  }

  isQueued(title) {
    return this.queue.some(job => job.title === title);
  }

  enqueue(type, payload, config) {
    const title = payload.title || payload.tempTitle;
    this.cancel(title); // Cancel any overlapping jobs for this spec immediately

    const abortController = new AbortController();
    const job = {
      id: `${type}_${title}_${Math.random().toString(36).substring(2, 6)}`,
      type,
      title,
      payload,
      config,
      abortController
    };
    
    this.queue.push(job);
    console.log(`[LLM-JOB-QUEUE] Enqueued job [${type}] for spec: ${title}. Active: ${!!this.activeJob}. Length: ${this.queue.length}`);
    this.processNext();
  }

  cancel(title) {
    const initialLen = this.queue.length;
    this.queue = this.queue.filter(job => job.title !== title);
    if (this.queue.length < initialLen) {
      console.log(`[LLM-JOB-QUEUE] Cancelled pending jobs for spec: ${title}`);
    }

    if (this.activeJob && this.activeJob.title === title) {
      console.log(`[LLM-JOB-QUEUE] Aborting active job [${this.activeJob.type}] for spec: ${title}`);
      try {
        this.activeJob.abortController.abort();
      } catch (e) {
        console.warn("[LLM-JOB-QUEUE] Error during active job abort call:", e);
      }
      this.activeJob = null;
      return true;
    }
    return false;
  }

  async processNext() {
    if (this.activeJob) return; // Strict single concurrency

    const job = this.queue.shift();
    if (!job) {
      console.log("[LLM-JOB-QUEUE] All LLM tasks completed. Queue is empty.");
      return;
    }

    this.activeJob = job;
    const { type, title, payload, config, abortController } = job;
    console.log(`[LLM-JOB-QUEUE] >>> Starting active job [${type}] for spec: ${title}`);

    // Update metadata startedAt to current timestamp so we only measure actual processing time
    const metadata = getMetadata();
    if (metadata[title]) {
      metadata[title].startedAt = new Date().toISOString();
      saveMetadata(metadata);
    }
    broadcastSpecUpdate('spec_updated', { tempTitle: title });

    try {
      if (type === 'spec_review') {
        await executeSpecReviewJob(payload, config, abortController);
      } else if (type === 'finalize_testcase') {
        await executeFinalizeTestcaseJob(payload, config, abortController);
      } else if (type === 'feedback_rebuild') {
        await executeFeedbackRebuildJob(payload, config, abortController);
      }
    } catch (err) {
      if (err.name === 'AbortError' || err.message?.includes('aborted')) {
        console.log(`[LLM-JOB-QUEUE] Job [${type}] for [${title}] was aborted gracefully.`);
      } else {
        console.error(`[LLM-JOB-QUEUE-ERROR] Job [${type}] failed for spec: ${title}`, err);
        await handleJobFailure(type, title, err);
      }
    } finally {
      this.activeJob = null;
      broadcastSpecUpdate('spec_updated', { tempTitle: title });
      this.processNext();
    }
  }
}
const llmJobQueue = new LlmJobQueue();

// 1. PDF Upload & Policy Cross-Review Task Runner
async function executeSpecReviewJob(payload, config, abortController) {
  const { tempTitle, originalPdfPath, originalName } = payload;
  const pdfBuffer = fs.readFileSync(originalPdfPath);

  const prompt = `
  You are an expert systems analyst and QA director. Analyze the provided PDF file and extract its core software requirements.
  Construct a highly aligned, high-density, point-by-point product specification in Markdown format.

  Formatting & Content Instructions:
  1. Summarize the content to be extremely compact and concise, focusing on core requirements and major business scenarios.
  2. Avoid redundant details, wordy explanations, or copying long paragraphs from the original document. Keep statements punchy.
  3. Ensure no key point (especially business rules, critical constraints, security, and edge-case exceptions) is missed, but present them in a condensed, high-density format.
  4. Use clean bullet points, bold text for key terms, and markdown tables where appropriate to keep information scannable.

  Please start directly with a Markdown header and structure the document logically with:
  - 1. 제품 및 피처 개요 (Overview)
  - 2. 작동 프로세스 및 시나리오 (Flow & Scenario)
  - 3. 핵심 기능 동작 요건 (Functional Requirements)
  - 4. 제약 사항 및 예외 처리 (Constraints & Exceptions)

  Do NOT wrap your output in JSON, and do NOT write any markdown backticks wrap like \`\`\`json. Return only the raw markdown text.
  Write the response in ${config.locale === 'ko' ? 'Korean' : 'English'}.
  `;

  const taskConfig = { ...config, signal: abortController.signal };
  const responseText = await generateTextWithPdf(
    pdfBuffer,
    prompt,
    {
      responseMimeType: "text/plain",
      title: tempTitle,
      onProgress: (progressData) => {
        broadcastSpecUpdate('spec_generation_progress', {
          tempTitle,
          ...progressData
        });
      }
    },
    taskConfig
  );

  const specification = responseText.replace(/```markdown/gi, '').replace(/```/g, '').trim();

  let title = '';
  try {
    const titlePrompt = `
    Analyze the following software feature specification and decide a concise, representative title for it.

    Requirements:
    - The title must represent the primary feature name or system module (e.g., "기획 분석 엔진 및 RAG 정책 검증 시스템").
    - It must be in Korean if the specification is in Korean, otherwise in English.
    - Avoid generic titles like "System_Specification" or "Feature_Overview".
    - Do NOT use special characters. Only alphanumeric characters, Korean characters, and spaces/underscores are allowed. If spaces are present, replace them with underscores (_).
    - Limit the title to under 30 characters.
    - Output ONLY the raw title string, with no markdown formatting, no quotes, and no punctuation.

    [Specification]
    ${specification.substring(0, 3000)}
    `;

    console.log(`[LLM-JOB-QUEUE] Asking LLM to decide descriptive title for: ${tempTitle}`);
    const rawTitle = await generateText(
      titlePrompt,
      {
        systemInstruction: "You are a precise system analyst. You output ONLY the raw title string conforming to instructions.",
        temperature: 0.1,
      },
      config
    );

    title = rawTitle.trim()
      .replace(/[^a-zA-Z0-9_ㄱ-ㅎ가-힣 ]/g, '')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '');

    if (!title) {
      throw new Error("Generated title is empty after sanitization.");
    }
    console.log(`[LLM-JOB-QUEUE] LLM decided title: ${title}`);
  } catch (err) {
    console.error("[LLM-JOB-QUEUE] Title generation failed, falling back to original filename:", err);
    title = tempTitle.replace(/_[a-z0-9]{8}$/i, '');
    title = title.replace(/[^a-zA-Z0-9_ㄱ-ㅎ가-힣]/g, '_') || 'feat_compiled';
  }

  let uniqueTitle = title;
  let counter = 1;
  while (fs.existsSync(path.join(ORIGINALS_DIR, `${uniqueTitle}.pdf`))) {
    uniqueTitle = `${title}_${counter}`;
    counter++;
  }

  const finalOriginalPdfPath = path.join(ORIGINALS_DIR, `${uniqueTitle}.pdf`);
  const aiMdPath = path.join(AI_GENERATED_DIR, `${uniqueTitle}.md`);
  const aiPdfPath = path.join(AI_GENERATED_DIR, `${uniqueTitle}.pdf`);

  fs.renameSync(originalPdfPath, finalOriginalPdfPath);
  fs.writeFileSync(aiMdPath, specification, 'utf-8');

  console.log(`[LLM-JOB-QUEUE] Compiling AI Generated PDF for: ${uniqueTitle}`);
  await exportMarkdownToPdf(specification, aiPdfPath, `AI Generated Specification: ${uniqueTitle}`);

  const existingSpecs = fs.readdirSync(AI_GENERATED_DIR).filter(file => file.endsWith('.md'));
  if (existingSpecs.length > 1) {
    console.log(`[LLM-JOB-QUEUE] Other specs exist. Running policy cross-review for: ${uniqueTitle}`);
    await runBackgroundReview(uniqueTitle, specification, config);
  } else {
    console.log(`[LLM-JOB-QUEUE] Bypassing policy cross-review for: ${uniqueTitle}`);
    const reviewPath = path.join(REVIEWS_DIR, `${uniqueTitle}_review.md`);
    const skipReport = config.locale === 'ko'
      ? `# [Specification Cross-Review Report] ${uniqueTitle}\n\n* 최초로 등록된 기획서 사양서입니다. 비교 대조할 기존 지식베이스 정책이 존재하지 않아 교차 검증 검토가 생략되었습니다.*`
      : `# [Specification Cross-Review Report] ${uniqueTitle}\n\n* This is the first specification registered in the Knowledge Base. Since there are no existing system policies to cross-reference, the policy review step has been bypassed.*`;
    fs.writeFileSync(reviewPath, skipReport, 'utf-8');
  }

  const metadata = getMetadata();
  const originalNameFromMeta = metadata[tempTitle] ? metadata[tempTitle].originalName : (originalName || `${uniqueTitle}.pdf`);
  delete metadata[tempTitle];
  metadata[uniqueTitle] = {
    status: "draft",
    version: 1,
    originalPdfUrl: `/api/kb/pdf/originals/${uniqueTitle}.pdf`,
    aiPdfUrl: `/api/kb/pdf/ai_generated/${uniqueTitle}.pdf`,
    aiMdPath: aiMdPath,
    testcases: [],
    history: [],
    originalName: originalNameFromMeta
  };
  saveMetadata(metadata);
  console.log(`[LLM-JOB-QUEUE] Spec review completed. Saved draft for: ${uniqueTitle}`);
}

// 2. Finalize & Testcases Generation Runner
async function executeFinalizeTestcaseJob(payload, config, abortController) {
  const { title } = payload;
  const aiMdPath = path.join(AI_GENERATED_DIR, `${title}.md`);
  const specification = fs.readFileSync(aiMdPath, 'utf-8');

  const filename = `${title}.md`;
  await buildIndexForFile(filename, specification, config);
  console.log(`[LLM-JOB-QUEUE] RAG Indexing complete for: ${filename}`);

  console.log(`[LLM-JOB-QUEUE] Designing scenario testcases for: ${title}`);
  const featureId = 'FEAT-' + Math.floor(100 + Math.random() * 900);
  
  const taskConfig = { ...config, signal: abortController.signal };
  const tcResult = await generateTestCases(specification, featureId, title, taskConfig);
  console.log(`[LLM-JOB-QUEUE] Designed ${tcResult.testcases.length} testcases.`);

  const mappedTestCases = tcResult.testcases.map(tc => ({
    id: tc.id,
    summary: tc.summary,
    type: tc.type,
    scenario: tc.scenario,
    featureId: featureId,
    status: "idle",
    scriptPath: null,
    rcaPath: null
  }));

  const metadata = getMetadata();
  if (metadata[title]) {
    metadata[title].status = "completed";
    metadata[title].testcases = mappedTestCases;
    metadata[title].errorMsg = null;
    saveMetadata(metadata);
    console.log(`[LLM-JOB-QUEUE] Spec successfully finalized and testcases stored: ${title}`);
  }
}

// 3. Chatbot Feedback Rebuild Runner
async function executeFeedbackRebuildJob(payload, config, abortController) {
  const { title, feedback } = payload;
  const aiMdPath = path.join(AI_GENERATED_DIR, `${title}.md`);
  const aiPdfPath = path.join(AI_GENERATED_DIR, `${title}.pdf`);
  const currentMarkdown = fs.readFileSync(aiMdPath, 'utf-8');

  const prompt = `
  You are a QA Specification editor. Review the current system specification markdown and apply the user's feedback carefully.
  Keep the exact same structural markdown headings (Overview, Flow & Scenario, Functional Requirements, Constraints & Exceptions).
  Ensure all details are updated correctly and write the output in the same locale/language as the current specification.

  Current Specification:
  ${currentMarkdown}

  User Feedback to apply:
  ${feedback}

  Return the complete updated specification markdown. Do not include extra markdown code wraps or conversational lines outside the markdown spec.
  `;

  const taskConfig = { ...config, signal: abortController.signal };
  let updatedSpec = await generateText(prompt, {
    title,
    onProgress: (progressData) => {
      broadcastSpecUpdate('spec_generation_progress', {
        tempTitle: title,
        ...progressData
      });
    }
  }, taskConfig);
  
  updatedSpec = updatedSpec.trim();
  fs.writeFileSync(aiMdPath, updatedSpec, 'utf-8');

  console.log(`[LLM-JOB-QUEUE] Recompiling PDF spec for: ${title}`);
  await exportMarkdownToPdf(updatedSpec, aiPdfPath, `AI Generated Specification: ${title}`);

  const metadata = getMetadata();
  if (metadata[title]) {
    metadata[title].status = "draft";
    metadata[title].errorMsg = null;
    saveMetadata(metadata);
  }

  // Recompile Policy Review Report in background
  try {
    await runBackgroundReview(title, updatedSpec, config);
  } catch (e) {
    console.error("[LLM-JOB-QUEUE-POLICY] Policy review update failed:", e);
  }
}

// Global Failure handler
async function handleJobFailure(type, title, err) {
  const metadata = getMetadata();
  if (!metadata[title]) return;

  if (type === 'spec_review') {
    metadata[title].status = "review_error";
  } else if (type === 'finalize_testcase') {
    metadata[title].status = "finalize_error";
  } else if (type === 'feedback_rebuild') {
    metadata[title].status = "review_error"; // Fall back draft to review_error
  }
  metadata[title].errorMsg = err.message;
  saveMetadata(metadata);
}

// ==========================================
// 1. Upload Original PDF -> Queue Task (Returns instant 200 with UUID)
// ==========================================
app.post('/api/kb/upload', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).send("No file uploaded.");
  if (!req.file.originalname.toLowerCase().endsWith('.pdf')) {
    return res.status(400).send("Only PDF specifications are supported.");
  }

  const config = getLlmConfig(req);
  const originalName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');

  try {
    const tempUuid = Math.random().toString(36).substring(2, 10);
    // Remove extension and unsafe chars
    const cleanName = originalName.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9_가-힣]/g, '_');
    const tempTitle = `${cleanName}_${tempUuid}`;

    console.log(`[FILE-UPLOAD] Enqueuing original PDF: ${originalName} as temp: ${tempTitle}`);

    const tempPdfPath = path.join(ORIGINALS_DIR, `${tempTitle}.pdf`);
    
    // Save uploaded file immediately
    fs.writeFileSync(tempPdfPath, req.file.buffer);

    // Register reviewing metadata record immediately
    const metadata = getMetadata();
    metadata[tempTitle] = {
      status: "reviewing",
      version: 1,
      originalPdfUrl: `/api/kb/pdf/originals/${tempTitle}.pdf`,
      aiPdfUrl: "",
      aiMdPath: "",
      testcases: [],
      history: [],
      errorMsg: null,
      originalName: originalName
    };
    saveMetadata(metadata);

    // Enqueue background processing
    llmJobQueue.enqueue('spec_review', { tempTitle, originalPdfPath: tempPdfPath, originalName }, config);

    // Return instant success response
    res.json({
      success: true,
      title: tempTitle,
      status: "reviewing",
      version: 1,
      message: "File uploaded successfully. Specification AI generation is queued in background."
    });

  } catch (err) {
    console.error("[FILE-UPLOAD] Quick upload initiation failed:", err);
    res.status(500).send(err.message);
  }
});

// ==========================================
// 1-b. Retry Failed Spec Generation Task
// ==========================================
app.post('/api/kb/retry', async (req, res) => {
  const { title } = req.body;
  if (!title) return res.status(400).send("Spec title is required.");

  const config = getLlmConfig(req);
  const metadata = getMetadata();
  const spec = metadata[title];

  if (!spec) return res.status(404).send("Specification not found.");
  if (spec.status !== 'review_error' && spec.status !== 'finalize_error') {
    return res.status(400).send("Only failed generation tasks can be retried.");
  }

  try {
    const isFinalizeRetry = spec.status === 'finalize_error';
    spec.status = isFinalizeRetry ? 'generating_testcases' : 'reviewing';
    spec.errorMsg = null;
    saveMetadata(metadata);

    if (isFinalizeRetry) {
      llmJobQueue.enqueue('finalize_testcase', { title }, config);
    } else {
      const tempPdfPath = path.join(ORIGINALS_DIR, `${title}.pdf`);
      llmJobQueue.enqueue('spec_review', { tempTitle: title, originalPdfPath: tempPdfPath, originalName: spec.originalName || `${title}.pdf` }, config);
    }

    res.json({ success: true, title, status: spec.status });
    broadcastSpecUpdate('spec_updated', { tempTitle: title });
  } catch (err) {
    console.error("[FILE-RETRY] Failed to queue retry task:", err);
    res.status(500).send(err.message);
  }
});

// ==========================================
// 2. Chatbot Interactive Feedback (Auto-versioning if completed)
// ==========================================
app.post('/api/kb/feedback', async (req, res) => {
  const { title, feedback } = req.body;
  if (!title || !feedback) {
    return res.status(400).json({ error: "Title and feedback are required." });
  }

  const metadata = getMetadata();
  if (!metadata[title]) {
    return res.status(404).json({ error: "Specification metadata not found." });
  }

  const spec = metadata[title];
  const aiMdPath = path.join(AI_GENERATED_DIR, `${title}.md`);
  const aiPdfPath = path.join(AI_GENERATED_DIR, `${title}.pdf`);

  if (!fs.existsSync(aiMdPath)) {
    return res.status(404).json({ error: "Specification not found." });
  }

  const config = getLlmConfig(req);
  try {
    // A. Trigger Auto-Versioning if currently completed
    if (spec.status === 'completed') {
      const activeVersion = spec.version || 1;
      console.log(`[FEEDBACK] Spec is Completed. Backing up active version v${activeVersion} to archive...`);
      archiveVersion(title, activeVersion);

      // Add to history list
      if (!spec.history) spec.history = [];
      spec.history.push({
        version: activeVersion,
        timestamp: new Date().toISOString(),
        status: "completed"
      });

      // Advance version and return status to draft
      spec.version = activeVersion + 1;
      spec.status = "reviewing"; // Transition directly to reviewing while queue executes
      spec.testcases = []; // Reset testcases list for new draft
      saveMetadata(metadata);
    } else {
      // If currently draft/error, set to reviewing to block UI and show progress indicator
      spec.status = "reviewing";
      saveMetadata(metadata);
    }

    // Broadcast instant update to client list
    broadcastSpecUpdate('spec_updated', { tempTitle: title });

    // Enqueue feedback rebuild asynchronously
    llmJobQueue.enqueue('feedback_rebuild', { title, feedback }, config);

    res.json({
      success: true,
      title,
      status: "reviewing",
      message: "Feedback applied. Rebuilding spec in background queue."
    });

  } catch (error) {
    console.error("[FEEDBACK-ERROR] Applying feedback failed:", error);
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 3. Finalize Spec (Draft -> Completed)
// ==========================================
app.post('/api/kb/finalize', async (req, res) => {
  const { title } = req.body;
  if (!title) return res.status(400).json({ error: "Title is required." });

  const metadata = getMetadata();
  if (!metadata[title]) {
    return res.status(404).json({ error: "Specification metadata not found." });
  }

  const spec = metadata[title];
  const aiMdPath = path.join(AI_GENERATED_DIR, `${title}.md`);
  if (!fs.existsSync(aiMdPath)) {
    return res.status(404).json({ error: "Specification markdown not found." });
  }

  const config = getLlmConfig(req);

  try {
    console.log(`[FINALIZE] Transitioning status to generating_testcases for: ${title}`);

    // Update status to generating_testcases immediately
    spec.status = "generating_testcases";
    spec.errorMsg = null;
    saveMetadata(metadata);

    // Broadcast instant update so client re-renders to reviewing state with time indicator
    broadcastSpecUpdate('spec_updated', { tempTitle: title });

    // Enqueue the heavy job asynchronously
    llmJobQueue.enqueue('finalize_testcase', { title }, config);

    // Return instant 200 response to client
    res.json({
      success: true,
      title,
      status: "generating_testcases",
      message: "Specification finalization enqueued. Testcase generation is active in the background."
    });

  } catch (err) {
    console.error("[FINALIZE-ERROR] Enqueuing finalization task failed:", err);
    res.status(500).send(err.message);
  }
});

// ==========================================
// 4. Cancel Edit (Rollback current Draft to last Completed version)
// ==========================================
app.post('/api/kb/rollback', async (req, res) => {
  const { title } = req.body;
  if (!title) return res.status(400).json({ error: "Title is required." });

  const metadata = getMetadata();
  if (!metadata[title]) {
    return res.status(404).json({ error: "Specification metadata not found." });
  }

  const spec = metadata[title];
  if (spec.status !== 'draft') {
    return res.status(400).json({ error: "Only draft modifications can be rolled back." });
  }

  const lastCompletedVersion = spec.version - 1;
  const archiveDir = path.join(ARCHIVE_ROOT, title, `v${lastCompletedVersion}`);

  if (lastCompletedVersion < 1 || !fs.existsSync(archiveDir)) {
    return res.status(400).json({ error: "No previous completed version history was found." });
  }

  try {
    console.log(`[ROLLBACK] Restoring previous completed version v${lastCompletedVersion} for: ${title}`);
    
    // 1. Restore files physically
    const testcases = restoreVersion(title, lastCompletedVersion);

    // 2. Clear current temporary draft folder under archive if any exists
    const currentDraftDir = path.join(ARCHIVE_ROOT, title, `v${spec.version}`);
    if (fs.existsSync(currentDraftDir)) deleteFolderRecursive(currentDraftDir);

    // 3. Update active metadata properties back
    spec.status = "completed";
    spec.version = lastCompletedVersion;
    spec.testcases = testcases;
    
    // Remove last item from history array as it was activated again
    if (spec.history && spec.history.length > 0) {
      spec.history.pop();
    }
    saveMetadata(metadata);

    res.json({
      success: true,
      title,
      version: lastCompletedVersion,
      message: "Specification rolled back successfully."
    });

  } catch (err) {
    console.error("[ROLLBACK-ERROR] Rollback failed:", err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 5. Version History Time Machine (Switch completed version)
// ==========================================
app.post('/api/kb/switch-version', async (req, res) => {
  const { title, targetVersion } = req.body;
  if (!title || targetVersion === undefined) {
    return res.status(400).json({ error: "title and targetVersion are required." });
  }

  const metadata = getMetadata();
  if (!metadata[title]) {
    return res.status(404).json({ error: "Specification metadata not found." });
  }

  const spec = metadata[title];
  const targetArchiveDir = path.join(ARCHIVE_ROOT, title, `v${targetVersion}`);
  if (!fs.existsSync(targetArchiveDir)) {
    return res.status(404).json({ error: `Archived version v${targetVersion} not found.` });
  }

  try {
    const activeVersion = spec.version || 1;
    console.log(`[TIME-MACHINE] Switching active: ${title} / v${activeVersion} -> v${targetVersion}`);

    // A. Archive active version
    archiveVersion(title, activeVersion);

    // B. Restore target version
    const testcases = restoreVersion(title, targetVersion);

    // C. Re-compile history array mapping
    const historyIndex = spec.history.findIndex(h => h.version === Number(targetVersion));
    let targetHistoryItem = { version: targetVersion, timestamp: new Date().toISOString(), status: "completed" };
    if (historyIndex !== -1) {
      targetHistoryItem = spec.history[historyIndex];
      spec.history.splice(historyIndex, 1);
    }
    spec.history.push({
      version: activeVersion,
      timestamp: new Date().toISOString(),
      status: "completed"
    });

    // D. Update active metadata properties
    spec.version = Number(targetVersion);
    spec.status = "completed";
    spec.testcases = testcases;
    saveMetadata(metadata);

    res.json({
      success: true,
      title,
      version: targetVersion,
      message: "Specification version switched successfully."
    });

  } catch (err) {
    console.error("[TIME-MACHINE-ERROR] Switching crashed:", err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/kb/history', (req, res) => {
  const { title } = req.query;
  if (!title) return res.status(400).json({ error: "title is required." });

  const metadata = getMetadata();
  if (!metadata[title]) {
    return res.status(404).json({ error: "Specification not found." });
  }

  const spec = metadata[title];
  res.json({
    currentVersion: spec.version || 1,
    status: spec.status || "draft",
    history: spec.history || []
  });
});

// ==========================================
// 6. Run Single Testcase Scenario (Manual Regression Trigger)
// ==========================================
app.post('/api/kb/run-tc', async (req, res) => {
  const { title, testcaseId, targetUrl } = req.body;
  if (!title || !testcaseId) {
    return res.status(400).json({ error: "title and testcaseId are required." });
  }

  const metadata = getMetadata();
  if (!metadata[title] || !metadata[title].testcases) {
    return res.status(404).json({ error: "Testcases not found for this specification." });
  }

  const tc = metadata[title].testcases.find(t => t.id === testcaseId);
  if (!tc) {
    return res.status(404).json({ error: "Specific testcase not found." });
  }

  const config = getLlmConfig(req);
  const resolvedTargetUrl = targetUrl || 'http://localhost:3000';

  try {
    console.log(`[RUN-SINGLE-TC] Enqueueing TC: ${testcaseId} / Feature: ${tc.featureId || 'FEAT-SINGLE'}`);
    
    // Reset status to pending in metadata before Enqueue
    tc.status = "pending";
    tc.scriptPath = null;
    tc.rcaPath = null;
    saveMetadata(metadata);

    const jobId = queueManager.enqueueJob(resolvedTargetUrl, tc, tc.featureId || 'FEAT-SINGLE', config);

    res.json({
      success: true,
      jobId,
      testcaseId,
      message: "Testcase successfully enqueued."
    });
  } catch (err) {
    console.error("[RUN-SINGLE-TC-ERROR] Enqueue failed:", err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 6.1 Agent Autopilot Runner Endpoints
// ==========================================
app.post('/api/runner/run', async (req, res) => {
  const { url, targetUrl, testcaseId, title } = req.body;
  const resolvedUrl = url || targetUrl;
  if (!testcaseId) {
    return res.status(400).json({ error: "testcaseId is required." });
  }
  if (!resolvedUrl) {
    return res.status(400).json({ error: "url or targetUrl is required." });
  }

  const metadata = getMetadata();
  let tc = null;
  let specTitle = title;

  if (specTitle && metadata[specTitle] && metadata[specTitle].testcases) {
    tc = metadata[specTitle].testcases.find(t => t.id === testcaseId);
  }

  if (!tc) {
    for (const [tKey, meta] of Object.entries(metadata)) {
      if (meta && meta.testcases) {
        const found = meta.testcases.find(t => t.id === testcaseId);
        if (found) {
          tc = found;
          specTitle = tKey;
          break;
        }
      }
    }
  }

  if (!tc) {
    return res.status(404).json({ error: `Testcase [${testcaseId}] not found.` });
  }

  const config = getLlmConfig(req);

  try {
    console.log(`[RUNNER-RUN] Enqueueing TC: ${testcaseId} for URL: ${resolvedUrl}`);

    tc.status = "pending";
    tc.scriptPath = null;
    tc.rcaPath = null;
    saveMetadata(metadata);

    const jobId = queueManager.enqueueJob(resolvedUrl, tc, tc.featureId || 'FEAT-SINGLE', config);

    res.json({
      success: true,
      jobId,
      testcaseId,
      message: "Agent runner job successfully enqueued."
    });
  } catch (err) {
    console.error("[RUNNER-RUN-ERROR] Enqueue failed:", err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/runner/cancel', async (req, res) => {
  const { jobId, testcaseId, tcId } = req.body;
  const targetTcId = testcaseId || tcId;
  if (!jobId && !targetTcId) return res.status(400).json({ error: "jobId or testcaseId is required." });
  
  const success = await queueManager.cancelJob(jobId, targetTcId);
  res.json({ success });
});

// ==========================================
// 7. KB CRUD Utilities (Get List, Rename, Delete)
// ==========================================
app.get('/api/kb', (req, res) => {
  try {
    const metadata = getMetadata();
    const list = [];

    for (const title in metadata) {
      const item = metadata[title];
      const mdPath = path.join(AI_GENERATED_DIR, `${title}.md`);
      let content = "";
      if (fs.existsSync(mdPath)) {
        content = fs.readFileSync(mdPath, 'utf-8');
      }

      // Check for review report
      const reviewPath = path.join(REVIEWS_DIR, `${title}_review.md`);
      let reviewContent = "";
      if (fs.existsSync(reviewPath)) {
        reviewContent = fs.readFileSync(reviewPath, 'utf-8');
      }

      list.push({
        name: title,
        content,
        status: item.status || "draft",
        version: item.version || 1,
        originalPdfUrl: item.originalPdfUrl,
        aiPdfUrl: item.aiPdfUrl,
        reviewContent,
        testcases: item.testcases || [],
        startedAt: item.startedAt || null,
        isActive: llmJobQueue.isActive(title),
        isQueued: llmJobQueue.isQueued(title)
      });
    }

    // Sort KB items: Reviewing/Generating (Top) -> Errors -> Draft -> Completed (Bottom)
    function getStatusPriority(status) {
      if (status === 'reviewing' || status === 'generating_testcases') return 1;
      if (status === 'review_error' || status === 'finalize_error') return 2;
      if (status === 'draft') return 3;
      if (status === 'completed') return 4;
      return 5;
    }

    list.sort((a, b) => {
      const prioA = getStatusPriority(a.status);
      const prioB = getStatusPriority(b.status);
      if (prioA !== prioB) return prioA - prioB;
      const timeA = new Date(a.startedAt || 0).getTime();
      const timeB = new Date(b.startedAt || 0).getTime();
      return timeB - timeA;
    });

    res.json(list);
  } catch (err) {
    console.error("[KB-LIST-ERROR] Failed to list KB:", err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/kb/rename', (req, res) => {
  const { oldTitle, newTitle } = req.body;
  if (!oldTitle || !newTitle) {
    return res.status(400).json({ error: "oldTitle and newTitle are required." });
  }

  const cleanNewTitle = newTitle.replace(/[^a-zA-Z0-9_ㄱ-ㅎ가-힣]/g, '');
  if (!cleanNewTitle) {
    return res.status(400).json({ error: "New title must contain at least one valid character." });
  }
  const metadata = getMetadata();
  
  if (metadata[cleanNewTitle]) {
    return res.status(409).json({ error: "A specification with the same title already exists." });
  }

  try {
    // Rename Originals
    const oldOriginal = path.join(ORIGINALS_DIR, `${oldTitle}.pdf`);
    const newOriginal = path.join(ORIGINALS_DIR, `${cleanNewTitle}.pdf`);
    if (fs.existsSync(oldOriginal)) fs.renameSync(oldOriginal, newOriginal);

    // Rename Generated MD
    const oldMd = path.join(AI_GENERATED_DIR, `${oldTitle}.md`);
    const newMd = path.join(AI_GENERATED_DIR, `${cleanNewTitle}.md`);
    if (fs.existsSync(oldMd)) fs.renameSync(oldMd, newMd);

    // Rename Generated PDF
    const oldPdf = path.join(AI_GENERATED_DIR, `${oldTitle}.pdf`);
    const newPdf = path.join(AI_GENERATED_DIR, `${cleanNewTitle}.pdf`);
    if (fs.existsSync(oldPdf)) fs.renameSync(oldPdf, newPdf);

    // Rename Review MD
    const oldReview = path.join(REVIEWS_DIR, `${oldTitle}_review.md`);
    const newReview = path.join(REVIEWS_DIR, `${cleanNewTitle}_review.md`);
    if (fs.existsSync(oldReview)) fs.renameSync(oldReview, newReview);

    // Rename Archive directory
    const oldArchive = path.join(ARCHIVE_ROOT, oldTitle);
    const newArchive = path.join(ARCHIVE_ROOT, cleanNewTitle);
    if (fs.existsSync(oldArchive)) fs.renameSync(oldArchive, newArchive);

    // Update Metadata Object
    const oldMetadata = metadata[oldTitle] || {};
    delete metadata[oldTitle];

    // Rename associated automation files
    if (oldMetadata.testcases && Array.isArray(oldMetadata.testcases)) {
      oldMetadata.testcases.forEach(tc => {
        if (tc.scriptPath) {
          const oldScript = path.resolve(process.cwd(), 'data/testcases/exported_scripts', tc.scriptPath);
          const newScriptName = tc.scriptPath.replace(oldTitle, cleanNewTitle);
          const newScript = path.resolve(process.cwd(), 'data/testcases/exported_scripts', newScriptName);
          if (fs.existsSync(oldScript)) fs.renameSync(oldScript, newScript);
          tc.scriptPath = newScriptName;
        }
        if (tc.rcaPath) {
          const oldRca = path.resolve(process.cwd(), 'data/testcases/debug_reports', tc.rcaPath);
          const newRcaName = tc.rcaPath.replace(oldTitle, cleanNewTitle);
          const newRca = path.resolve(process.cwd(), 'data/testcases/debug_reports', newRcaName);
          if (fs.existsSync(oldRca)) fs.renameSync(oldRca, newRca);
          tc.rcaPath = newRcaName;
        }
      });
    }

    metadata[cleanNewTitle] = {
      ...oldMetadata,
      originalPdfUrl: `/api/kb/pdf/originals/${cleanNewTitle}.pdf`,
      aiPdfUrl: `/api/kb/pdf/ai_generated/${cleanNewTitle}.pdf`,
      aiMdPath: newMd
    };
    saveMetadata(metadata);

    // Trigger RAG indexing rebuild if completed
    const config = getLlmConfig(req);
    if (metadata[cleanNewTitle].status === "completed" && fs.existsSync(newMd)) {
      const content = fs.readFileSync(newMd, 'utf-8');
      buildIndexForFile(`${cleanNewTitle}.md`, content, config).catch(e => {
        console.error(`[RAG Reindex Error] Reindex failed for renamed ${cleanNewTitle}:`, e);
      });
    }

    res.json({ success: true, newTitle: cleanNewTitle });
  } catch (err) {
    console.error("[KB-RENAME-ERROR] Rename operation crashed:", err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/kb/delete', (req, res) => {
  const { title } = req.body;
  if (!title) return res.status(400).json({ error: "Title is required." });

  try {
    // 1. Cancel background processing if in queue or actively running
    llmJobQueue.cancel(title);

    const originalFile = path.join(ORIGINALS_DIR, `${title}.pdf`);
    const generatedMd = path.join(AI_GENERATED_DIR, `${title}.md`);
    const generatedPdf = path.join(AI_GENERATED_DIR, `${title}.pdf`);
    const reviewReport = path.join(REVIEWS_DIR, `${title}_review.md`);

    if (fs.existsSync(originalFile)) fs.unlinkSync(originalFile);
    if (fs.existsSync(generatedMd)) fs.unlinkSync(generatedMd);
    if (fs.existsSync(generatedPdf)) fs.unlinkSync(generatedPdf);
    if (fs.existsSync(reviewReport)) fs.unlinkSync(reviewReport);

    // Delete Archive directory
    const archiveDir = path.join(ARCHIVE_ROOT, title);
    if (fs.existsSync(archiveDir)) deleteFolderRecursive(archiveDir);

    // Delete associated Playwright scripts & RCA files
    const metadata = getMetadata();
    if (metadata[title] && metadata[title].testcases) {
      metadata[title].testcases.forEach(tc => {
        if (tc.scriptPath) {
          const scriptFile = path.resolve(process.cwd(), 'data/testcases/exported_scripts', tc.scriptPath);
          if (fs.existsSync(scriptFile)) fs.unlinkSync(scriptFile);
        }
        if (tc.rcaPath) {
          const rcaFile = path.resolve(process.cwd(), 'data/testcases/debug_reports', tc.rcaPath);
          if (fs.existsSync(rcaFile)) fs.unlinkSync(rcaFile);
        }
      });
    }

    delete metadata[title];
    saveMetadata(metadata);

    res.json({ success: true });
  } catch (err) {
    console.error("[KB-DELETE-ERROR] Delete operation crashed:", err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 8. Fallback API binds
// ==========================================
app.post('/api/review', async (req, res) => {
  const { title, content } = req.body;
  if (!content) return res.status(400).json({ error: "Content is required." });
  
  const config = getLlmConfig(req);
  try {
    const result = await reviewSpecification(content, title || 'unnamed_spec', config);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/generate-tc', async (req, res) => {
  const { specContent, featureId, title } = req.body;
  if (!specContent) return res.status(400).json({ error: "specContent is required." });
  
  const config = getLlmConfig(req);
  try {
    const result = await generateTestCases(specContent, featureId || 'FEAT-001', title || 'Feature', config);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/run-test', (req, res) => {
  const { initialUrl, testcase, featureId } = req.body;
  if (!initialUrl || !testcase || !featureId) {
    return res.status(400).json({ error: "initialUrl, testcase, and featureId are required." });
  }
  
  const config = getLlmConfig(req);
  const jobId = queueManager.enqueueJob(initialUrl, testcase, featureId, config);
  
  res.json({
    success: true,
    jobId,
    message: "Test execution enqueued."
  });
});

app.get('/api/queue', (req, res) => {
  res.json(queueManager.getJobs());
});

app.post('/api/queue/cancel', async (req, res) => {
  const { jobId, testcaseId, tcId } = req.body;
  const targetTcId = testcaseId || tcId;
  if (!jobId && !targetTcId) return res.status(400).json({ error: "jobId or testcaseId is required." });
  
  const success = await queueManager.cancelJob(jobId, targetTcId);
  res.json({ success });
});

app.post('/api/queue/clear', async (req, res) => {
  await queueManager.purgeStaleJobsAndMetadata();
  res.json({ success: true, message: "Queue and stale jobs purged successfully." });
});

// ==========================================
// Test Cases & Script Management APIs
// ==========================================
app.post('/api/kb/testcase/update', (req, res) => {
  const { title, testcase } = req.body;
  if (!title || !testcase || !testcase.id) {
    return res.status(400).json({ error: "title and testcase object with id are required." });
  }

  const metadata = getMetadata();
  if (!metadata[title] || !Array.isArray(metadata[title].testcases)) {
    return res.status(404).json({ error: "Specification not found or has no testcases." });
  }

  const index = metadata[title].testcases.findIndex(t => t.id === testcase.id);
  if (index === -1) {
    return res.status(404).json({ error: "Testcase ID not found." });
  }

  const existing = metadata[title].testcases[index];
  metadata[title].testcases[index] = {
    ...existing,
    summary: testcase.summary !== undefined ? testcase.summary : existing.summary,
    type: testcase.type !== undefined ? testcase.type : existing.type,
    scenario: {
      given: testcase.scenario?.given !== undefined ? testcase.scenario.given : (existing.scenario?.given || ''),
      when: testcase.scenario?.when !== undefined ? testcase.scenario.when : (existing.scenario?.when || ''),
      then: testcase.scenario?.then !== undefined ? testcase.scenario.then : (existing.scenario?.then || '')
    }
  };

  saveMetadata(metadata);
  broadcastSpecUpdate('spec_updated', { title, status: metadata[title].status });
  return res.json({ success: true, testcases: metadata[title].testcases });
});

app.post('/api/kb/testcase/add', (req, res) => {
  const { title, testcase } = req.body;
  if (!title || !testcase) {
    return res.status(400).json({ error: "title and testcase object are required." });
  }

  const metadata = getMetadata();
  if (!metadata[title]) {
    return res.status(404).json({ error: "Specification not found." });
  }

  if (!Array.isArray(metadata[title].testcases)) {
    metadata[title].testcases = [];
  }

  const tcCount = metadata[title].testcases.length + 1;
  const newId = testcase.id || `TC-${String(tcCount).padStart(3, '0')}`;
  
  const newTc = {
    id: newId,
    summary: testcase.summary || 'New Testcase',
    type: testcase.type || 'happy_path',
    scenario: {
      given: testcase.scenario?.given || '',
      when: testcase.scenario?.when || '',
      then: testcase.scenario?.then || ''
    },
    featureId: metadata[title].testcases[0]?.featureId || 'FEAT-001',
    status: 'idle',
    scriptPath: null,
    rcaPath: null
  };

  metadata[title].testcases.push(newTc);
  saveMetadata(metadata);
  broadcastSpecUpdate('spec_updated', { title, status: metadata[title].status });
  return res.json({ success: true, testcases: metadata[title].testcases });
});

app.delete('/api/kb/testcase/delete', (req, res) => {
  const { title, testcaseId } = req.body;
  if (!title || !testcaseId) {
    return res.status(400).json({ error: "title and testcaseId are required." });
  }

  const metadata = getMetadata();
  if (!metadata[title] || !Array.isArray(metadata[title].testcases)) {
    return res.status(404).json({ error: "Specification or testcases not found." });
  }

  metadata[title].testcases = metadata[title].testcases.filter(t => t.id !== testcaseId);
  saveMetadata(metadata);
  broadcastSpecUpdate('spec_updated', { title, status: metadata[title].status });
  return res.json({ success: true, testcases: metadata[title].testcases });
});

app.post('/api/reports/script/update', (req, res) => {
  const { fileName, scriptContent } = req.body;
  if (!fileName || scriptContent === undefined) {
    return res.status(400).json({ error: "fileName and scriptContent are required." });
  }

  const safeFileName = path.basename(fileName);
  const scriptsDir = path.resolve(process.cwd(), 'data/testcases/exported_scripts');
  if (!fs.existsSync(scriptsDir)) fs.mkdirSync(scriptsDir, { recursive: true });
  
  const filePath = path.join(scriptsDir, safeFileName);

  try {
    fs.writeFileSync(filePath, scriptContent, 'utf-8');
    return res.json({ success: true, message: `Script ${safeFileName} saved successfully.` });
  } catch (err) {
    return res.status(500).json({ error: `Failed to save script: ${err.message}` });
  }
});

// Run server binding
const server = app.listen(PORT, async () => {
  console.log(`========================================`);
  console.log(`[SERVER] TestPilot-AI server running on http://localhost:${PORT}`);
  console.log(`========================================`);
  
  await queueManager.init();
});

// WebSocket orchestration
const wss = new WebSocketServer({ server });
const clients = new Set();

wss.on('connection', (ws) => {
  clients.add(ws);
  console.log(`[WS] Client connected. Total: ${clients.size}`);
  
  ws.send(JSON.stringify({
    type: 'queue_status',
    jobs: queueManager.getJobs()
  }));
  
  ws.on('close', () => {
    clients.delete(ws);
    console.log(`[WS] Client disconnected. Total: ${clients.size}`);
  });
});

queueManager.registerWsBroadcaster((message) => {
  const payload = JSON.stringify(message);
  for (const client of clients) {
    if (client.readyState === 1) {
      client.send(payload);
    }
  }
});
