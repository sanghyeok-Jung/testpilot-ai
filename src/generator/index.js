import fs from 'fs';
import path from 'path';
import { generateText } from '../utils/llm.js';

const TC_DIR = path.resolve(process.cwd(), 'data/testcases');

// Ensure TC_DIR exists
if (!fs.existsSync(TC_DIR)) fs.mkdirSync(TC_DIR, { recursive: true });

/**
 * Generates unified testcases from refined specification.
 * @param {string} specContent - Refined spec description.
 * @param {string} featureId - Feature ID (e.g. FEAT-001)
 * @param {string} featureTitle - Title of the feature.
 * @returns {Promise<object>} - JSON object containing feature and generated testcases.
 */
export async function generateTestCases(specContent, featureId = 'FEAT-001', featureTitle = 'New Feature', config = {}) {
  const outputLanguage = (config.locale === 'ko') ? 'Korean' : 'English';

  let systemInstruction = `You are a Senior QA Engineer and Test Design Automation Expert.
Based on the specification content and feature descriptions, you must construct precise test scenarios including Happy Paths as well as complex exceptions, boundary values, multi-input errors, and other edge cases.

You must write all text fields in the JSON response (such as description, summary, given, when, then) in ${outputLanguage}.`;

  if (config.enableCot) {
    systemInstruction += `\n\nCRITICAL: Chain-of-Thought (Reasoning) is active. Before generating the JSON block, write a detailed step-by-step thinking process analyzing the specification requirements and planning edge case coverage. You must enclose your thinking process inside <thinking>...</thinking> tags. Do NOT use curly braces {} inside the thinking process to avoid breaking the JSON parser.`;
  }

  systemInstruction += `\n\nYour output must be formatted as raw JSON, adhering to this schema:
{
  "feature_id": "Feature ID",
  "title": "Feature Name",
  "description": "Feature Description",
  "testcases": [
    {
      "id": "TC-ID (e.g. TC-001-01)",
      "type": "happy_path | edge_case",
      "summary": "Test Summary",
      "scenario": {
        "given": "Pre-conditions (user status, initial page/state, etc.)",
        "when": "Test steps (core user actions like clicking, typing, navigating)",
        "then": "Expected results and verification conditions (page updates, alerts, etc.)"
      }
    }
  ]
}`;

  let prompt = `
[Specification Information]
Feature ID: ${featureId}
Feature Name: ${featureTitle}
Detail Description:
${specContent}

=========================================

Analyze the specification above thoroughly and generate testcases in JSON format.
Ensure you include at least 3 edge cases (e.g., input validation errors, permission denials, boundary values, interactions with legacy policies) in addition to Happy Paths.
`;

  if (config.enableCot) {
    prompt += `\nWrite your step-by-step thinking process inside <thinking>...</thinking> tags (no curly braces {} inside) first, then output the final JSON block within markdown code blocks (\`\`\`json ...).`;
  } else {
    prompt += `\nStrictly adhere to the JSON format and return it enclosed within markdown code blocks (\`\`\`json ...).`;
  }

  console.log(`Generating testcases for ${featureTitle}...`);
  const responseText = await generateText(prompt, {
    systemInstruction,
    model: config.model || "gemini-2.5-pro",
    responseMimeType: "application/json",
    temperature: 0.1,
    title: featureTitle
  }, config);

  let tcData;
  try {
    tcData = JSON.parse(responseText);
  } catch (e) {
    const jsonMatch = responseText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      tcData = JSON.parse(jsonMatch[0]);
    } else {
      throw new Error("Failed to parse LLM response as JSON: " + responseText);
    }
  }

  // Save JSON
  const tcPath = path.join(TC_DIR, `${featureId}_tc.json`);
  fs.writeFileSync(tcPath, JSON.stringify(tcData, null, 2), 'utf-8');
  console.log(`Test cases JSON saved at: ${tcPath}`);

  // Markdown representation also generated for user visibility
  const mdPath = path.join(TC_DIR, `${featureId}_tc.md`);
  let mdContent = `# [Test Cases] ${tcData.title} (${tcData.feature_id})\n\n`;
  mdContent += `> ${tcData.description}\n\n`;
  mdContent += `## Test Cases List\n\n`;
  
  tcData.testcases.forEach(tc => {
    mdContent += `### [${tc.type.toUpperCase()}] ${tc.id}: ${tc.summary}\n`;
    mdContent += `- **Given**: ${tc.scenario.given}\n`;
    mdContent += `- **When**: ${tc.scenario.when}\n`;
    mdContent += `- **Then**: ${tc.scenario.then}\n\n`;
  });
  
  fs.writeFileSync(mdPath, mdContent, 'utf-8');
  console.log(`Test cases Markdown saved at: ${mdPath}`);

  return tcData;
}
