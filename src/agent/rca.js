import fs from 'fs';
import path from 'path';
import { generateText } from '../utils/llm.js';

const REPORT_DIR = path.resolve(process.cwd(), 'data/testcases/debug_reports');

// Ensure reports directory exists
if (!fs.existsSync(REPORT_DIR)) {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
}

/**
 * Generates an AI Root Cause Analysis report for a failed test scenario.
 * @param {object} errorData - { featureId, stepId, step, errorMessage, consoleErrors, actionHistory, finalUrl }
 * @param {object} config - LLM configuration
 * @returns {Promise<string>} Path to the created markdown report.
 */
export async function generateDebugReport(errorData, config = {}) {
  const { featureId, stepId, step, errorMessage, consoleErrors, actionHistory, finalUrl } = errorData;
  
  const historyText = actionHistory.map(h => 
    `Step ${h.step}: [${h.action}] (Reason: ${h.thought})`
  ).join('\n');

  const consoleText = consoleErrors.length > 0 
    ? consoleErrors.join('\n') 
    : '(No console error logs collected)';

  const outputLanguage = (config.locale === 'ko') ? 'Korean' : 'English';

  const systemInstruction = `You are a Senior Fullstack QA Debugger with exceptional skills in web application frontend and backend debugging.
You must analyze the error logs and circumstances from autonomous test runs and construct a clear, friendly, and precise 'Root Cause Analysis Report' so that developers can fix code issues directly.

Write the report in Markdown format in ${outputLanguage}.`;

  const prompt = `
[Test Failure Context]
- Feature ID: ${featureId}
- Testcase ID: ${stepId}
- Step Count at Failure: ${step}
- Final Web URL: ${finalUrl}
- Exception message: ${errorMessage}

[Browser Console Error Logs]
${consoleText}

[Execution Action History]
${historyText}

=========================================

Based on the failure details above, generate a Root Cause Analysis report.
The report must follow this layout structure:
# 🚨 AI Root Cause Analysis (Failure Debugging Guide) - ${featureId} (${stepId})
- **Issue Summary**: Briefly describe at what step and with what error the execution stopped.
- **Hypothesis & Root Cause**: Provide a detailed analysis of why the failure occurred using the console logs and action sequence. (e.g. network latency, selector changes, backend API 500 crashes, invalid input constraints)
- **Developer Remediation Guide**: Suggest practical recommendations, code locations, or configuration changes to fix the error.
`;

  console.log(`[AI RCA] Analyzing failure root cause for ${featureId}:${stepId}...`);
  
  const reportContent = await generateText(prompt, {
    systemInstruction,
    model: "gemini-2.5-pro", // Pro model for debugging reasoning
    temperature: 0.1
  }, config);

  const filename = `rca_${featureId}_${stepId}.md`;
  const filePath = path.join(REPORT_DIR, filename);
  
  fs.writeFileSync(filePath, reportContent, 'utf-8');
  console.log(`[AI RCA] Debug report created successfully at: ${filePath}`);
  
  return filePath;
}
