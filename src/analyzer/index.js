import fs from 'fs';
import path from 'path';
import { generateText } from '../utils/llm.js';
import { retrieveRelevantContext } from '../utils/rag.js';

const KB_DIR = path.resolve(process.cwd(), 'data/knowledge_base/ai_generated');
const REVIEW_DIR = path.resolve(process.cwd(), 'data/spec_reviews');

// Ensure directories exist
if (!fs.existsSync(KB_DIR)) fs.mkdirSync(KB_DIR, { recursive: true });
if (!fs.existsSync(REVIEW_DIR)) fs.mkdirSync(REVIEW_DIR, { recursive: true });

/**
 * Loads all knowledge base specifications.
 * @returns {Array<{filename: string, content: string}>}
 */
export function loadKnowledgeBase() {
  const metadataPath = path.resolve(process.cwd(), 'data/knowledge_base/specs_metadata.json');
  let metadata = {};
  if (fs.existsSync(metadataPath)) {
    try {
      metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
    } catch (e) {
      console.error("[KB-LOAD] Failed to parse metadata:", e);
    }
  }

  if (!fs.existsSync(KB_DIR)) return [];
  const files = fs.readdirSync(KB_DIR);
  return files
    .filter(file => file.endsWith('.md'))
    .filter(file => {
      const title = file.replace('.md', '');
      return metadata[title] && metadata[title].status === 'completed';
    })
    .map(file => {
      const filePath = path.join(KB_DIR, file);
      const content = fs.readFileSync(filePath, 'utf-8');
      return { filename: file, content };
    });
}

/**
 * Performs cross-spec review on a new specification.
 * @param {string} newSpecContent - The content of the new feature specification.
 * @param {string} specTitle - The title or filename of the new specification.
 * @returns {Promise<{reportPath: string, reportContent: string}>}
 */
export async function reviewSpecification(newSpecContent, specTitle = 'new_feature_spec', config = {}) {
  // Use RAG similarity query for policy cross-referencing
  const kbContext = await retrieveRelevantContext(newSpecContent, config);

  const outputLanguage = (config.locale === 'ko') ? 'Korean' : 'English';

  let systemInstruction = `You are a Senior QA Engineer and Business Analyst (BA) in IT products.
When a new specification is input, you must examine it deeply against existing system policies (Knowledge Base) on the following points:

1. **Conflicts with Existing Policies**: Are there any policies that contradict or deviate from existing guidelines/behaviors?
2. **Deficiencies & Clarifications**: Is there anything unclear in the specification, or are exception handling (network failures, error states, permission checks) and edge cases missing? What questions should be raised to product managers for clear decision-making?
3. **Impact & Recommendations**: What existing features are affected by this new spec, and what supplementary designs are recommended to improve quality?

Write your final report in Markdown format in ${outputLanguage}.`;

  if (config.enableCot) {
    systemInstruction += `\n\nCRITICAL: Chain-of-Thought (Reasoning) is enabled. Before writing the final report sections, you must begin the Markdown response with a detailed, step-by-step thinking process under a "# 🤔 AI Reasoning & Self-Reflection" header. Inside this section, reason about potential gaps, explain how you cross-referenced the specifications, and outline edge cases before writing the main assessment.`;
  }

  let prompt = `
[Existing System Policies (Knowledge Base)]
${kbContext}

=========================================

[New Specification - ${specTitle}]
${newSpecContent}

=========================================

Based on the information above, please generate a cross-review report of the new specification.
`;

  if (config.enableCot) {
    prompt += `Since Chain-of-Thought is active, start your output with:
# 🤔 AI Reasoning & Self-Reflection
[Provide a comprehensive step-by-step analysis here]

Then proceed with:
`;
  }

  prompt += `# [Specification Cross-Review Report] ${specTitle}
- Summary (Overall assessment of specification completeness)
- 1. Policy Conflicts & Contradictions (Specify 'N/A' if none)
- 2. Missing Requirements & Clarifying Questions (Focusing on Edge Cases)
- 3. System Impact & Recommended Policy Adjustments
`;

  console.log(`Analyzing specification: ${specTitle}...`);
  const reportContent = await generateText(prompt, {
    systemInstruction,
    model: config.model || "gemini-2.5-pro", // Pro model for high reasoning as fallback
    temperature: 0.1,
    title: specTitle
  }, config);

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportFilename = `review_${specTitle.replace(/\s+/g, '_')}_${timestamp}.md`;
  const reportPath = path.join(REVIEW_DIR, reportFilename);
  
  fs.writeFileSync(reportPath, reportContent, 'utf-8');
  console.log(`Review report created at: ${reportPath}`);
  
  return { reportPath, reportContent };
}
