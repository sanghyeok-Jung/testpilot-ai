import { chromium } from 'playwright';
import { generateText } from '../utils/llm.js';
import { scanInteractiveElements } from './dom_parser.js';
import { getSavedElement, saveElement, findBestMatch } from './self_healing.js';
import { AGENT_SYSTEM_INSTRUCTION } from './prompts/agent_prompts.js';
import { generateDebugReport } from './rca.js';
import fs from 'fs';
import path from 'path';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'data/testcases/screenshots');

// Ensure screenshot directory exists
if (!fs.existsSync(SCREENSHOT_DIR)) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

/**
 * Runs a single test scenario autonomously using the AI Agent.
 * @param {string} initialUrl - Starting web URL.
 * @param {object} testcase - The testcase object ({ id, summary, scenario })
 * @param {string} featureId - Feature ID for namespacing Elements Vault
 * @param {object} config - Custom LLM configuration
 * @param {function} onProgress - Callback for real-time progress events
 * @param {function} onBrowserLaunch - Callback returning browser instance pointer
 * @returns {Promise<{success: boolean, logs: Array<object>, error?: string}>}
 */
export async function runAutonomousTest(initialUrl, testcase, featureId, config = {}, onProgress = null, onBrowserLaunch = null) {
  const isHeadless = process.env.PLAYWRIGHT_HEADLESS === 'true' || config.headless === true;
  const slowMoSpeed = isHeadless ? 0 : 500;
  const browserlessUrl = process.env.BROWSERLESS_URL;

  let browser;
  if (browserlessUrl) {
    console.log(`[AGENT] Connecting to remote browserless instance at ${browserlessUrl}...`);
    browser = await chromium.connectOverCDP(browserlessUrl);
  } else {
    browser = await chromium.launch({ headless: isHeadless, slowMo: slowMoSpeed });
  }

  if (onBrowserLaunch) onBrowserLaunch(browser);
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 }
  });
  const page = await context.newPage();
  
  const consoleErrors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(`[${msg.type().toUpperCase()}] ${msg.text()}`);
    }
  });

  // Auto-handle OS file chooser popup during autonomous agent test runs
  const SAMPLE_FILES_DIR = path.resolve(process.cwd(), 'data/knowledge_base/originals');
  let samplePdfPath = null;
  if (fs.existsSync(SAMPLE_FILES_DIR)) {
    const files = fs.readdirSync(SAMPLE_FILES_DIR).filter(f => f.endsWith('.pdf'));
    if (files.length > 0) {
      samplePdfPath = path.join(SAMPLE_FILES_DIR, files[0]);
    }
  }

  page.on('filechooser', async (fileChooser) => {
    console.log(`[AGENT-FILECHOOSER] File chooser popup detected!`);
    if (samplePdfPath && fs.existsSync(samplePdfPath)) {
      console.log(`[AGENT-FILECHOOSER] Injecting sample PDF file: ${samplePdfPath}`);
      await fileChooser.setFiles(samplePdfPath);
    } else {
      console.warn(`[AGENT-FILECHOOSER] No sample PDF found in data/knowledge_base/originals to inject!`);
    }
  });
  
  const logs = [];
  let currentStep = 0;
  let success = false;
  let errorMsg = '';
  let rcaReportPath = null;
  
  const scenarioText = `Given: ${testcase.scenario.given}\nWhen: ${testcase.scenario.when}\nThen: ${testcase.scenario.then}`;
  const stepId = testcase.id;

  try {
    console.log(`\n========================================`);
    console.log(`[RUNNER] Starting autonomous test: ${testcase.id} - ${testcase.summary}`);
    console.log(`[RUNNER] Initial URL: ${initialUrl}`);
    console.log(`========================================\n`);
    
    await page.goto(initialUrl);
    await page.waitForLoadState('networkidle');

    while (currentStep < 15) {
      if (page.isClosed()) {
        console.log("[AGENT] Page closed during test execution. Halting runner loop.");
        break;
      }
      currentStep++;
      const currentUrl = page.url();
      
      // Extract interactive elements from screen
      const elements = await scanInteractiveElements(page);
      
      const elementsText = JSON.stringify(
        elements.map(el => ({
          tpId: el.tpId,
          tagName: el.tagName,
          text: el.text,
          placeholder: el.placeholder || undefined,
          role: el.role || undefined,
          type: el.type || undefined
        })), 
        null, 
        2
      );

      const prompt = `
[목표 시나리오]
${scenarioText}

=========================================

[현재 브라우저 상태]
- URL: ${currentUrl}
- 스텝 수: ${currentStep}/15
- 화면 내 상호작용 가능한 요소 목록:
${elementsText}
`;

      const outputLanguage = (config.locale === 'ko') ? 'Korean' : 'English';
      let customSystemInstruction = `${AGENT_SYSTEM_INSTRUCTION}\n\nIMPORTANT: You must write all human-readable fields in the JSON response (such as "thought" and "explanation") in ${outputLanguage}.`;

      if (config.enableCot) {
        customSystemInstruction += `\n\nCRITICAL: Chain-of-Thought (Reasoning) is active. Before generating the JSON response, you must write a detailed, step-by-step thinking process (evaluating browser state, looking at element text/roles, checking the next step of the target scenario) inside <thinking>...</thinking> tags. Do NOT use curly braces {} inside the thinking process to avoid breaking the JSON parser.`;
      }

      console.log(`[Step ${currentStep}] Thinking with LLM...`);
      const responseText = await generateText(prompt, {
        title: `${testcase.id}: ${testcase.summary}`,
        systemInstruction: customSystemInstruction,
        responseMimeType: "application/json",
        temperature: 0.1
      }, config);

      let decision;
      try {
        decision = JSON.parse(responseText);
      } catch (e) {
        const jsonMatch = responseText.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          decision = JSON.parse(jsonMatch[0]);
        } else {
          throw new Error("LLM returned non-JSON format: " + responseText);
        }
      }

      console.log(`[Step ${currentStep} Thought]: ${decision.thought}`);
      console.log(`[Step ${currentStep} Action]: ${decision.action} (Target ID: ${decision.tpId || 'N/A'})`);

      // Capture screenshot for this step safely
      const screenshotFilename = `${featureId}_${stepId}_step_${currentStep}.png`;
      const screenshotPath = path.join(SCREENSHOT_DIR, screenshotFilename);
      let screenshotUrl = null;
      try {
        if (!page.isClosed()) {
          await page.screenshot({ path: screenshotPath });
          screenshotUrl = `/screenshots/${screenshotFilename}`;
        }
      } catch (e) {
        console.warn(`[AGENT] Step ${currentStep} screenshot skipped (page closed): ${e.message}`);
      }

      logs.push({
        step: currentStep,
        thought: decision.thought,
        action: decision.action,
        tpId: decision.tpId,
        value: decision.value,
        explanation: decision.explanation,
        screenshot: screenshotUrl,
        url: currentUrl
      });

      if (onProgress) {
        onProgress(logs[logs.length - 1]);
      }

      if (decision.action === 'VERIFY') {
        success = true;
        console.log(`[SUCCESS] Test Verified: ${decision.value}`);
        break;
      }

      if (decision.action === 'FAIL') {
        success = false;
        errorMsg = decision.value;
        console.log(`[FAIL] Test Failed by Agent: ${decision.value}`);
        break;
      }

      if (decision.action === 'NAVIGATE') {
        const navUrl = (decision.value || '').trim();
        if (!navUrl || (!navUrl.startsWith('http://') && !navUrl.startsWith('https://'))) {
          console.warn(`[AGENT] Invalid NAVIGATE URL: "${decision.value}". Skipping navigation to avoid infinite reload loop.`);
        } else if (navUrl === currentUrl) {
          console.warn(`[AGENT] NAVIGATE URL is already current page (${currentUrl}). Skipping duplicate navigation.`);
        } else {
          await page.goto(navUrl);
          await page.waitForLoadState('networkidle');
        }

        // Loop protection against repetitive NAVIGATE actions
        const recentNavs = logs.slice(-3).filter(l => l.action === 'NAVIGATE');
        if (recentNavs.length >= 3) {
          throw new Error("Agent stuck in a repetitive NAVIGATE loop without interacting with page elements.");
        }
        continue;
      }

      // Handle CLICK or TYPE
      if (decision.action === 'CLICK' || decision.action === 'TYPE') {
        const targetTpId = decision.tpId;
        if (!targetTpId) throw new Error("CLICK or TYPE action requires 'tpId'.");

        let targetEl = elements.find(el => el.tpId === targetTpId);
        let usedSelfHealing = false;

        // If selector/element is missing from scanned DOM, activate Self-Healing
        if (!targetEl) {
          console.warn(`[Self-Healing] Element not found directly by ID: ${targetTpId}. Fetching vault...`);
          const savedMeta = getSavedElement(featureId, `${stepId}_${currentStep}`);
          if (savedMeta) {
            targetEl = findBestMatch(elements, savedMeta);
            if (targetEl) {
              usedSelfHealing = true;
              console.log(`[Self-Healing] Recovered target element!`);
            }
          }
        }

        if (!targetEl) {
          throw new Error(`Target element with tpId: ${targetTpId} was not found on the page and Self-Healing could not recover it.`);
        }

        // Record selector to log for script exporting
        logs[logs.length - 1].selector = targetEl.cssSelector;
        logs[logs.length - 1].elementMeta = {
          tagName: targetEl.tagName,
          text: targetEl.text,
          placeholder: targetEl.placeholder,
          role: targetEl.role,
          type: targetEl.type,
          name: targetEl.name
        };

        try {
          // Playwright Action
          if (decision.action === 'CLICK') {
            await page.click(`[data-tp-id="${targetEl.tpId}"]`, { timeout: 5000 });
          } else if (decision.action === 'TYPE') {
            await page.fill(`[data-tp-id="${targetEl.tpId}"]`, decision.value || '', { timeout: 5000 });
          }
          
          // Save metadata to Elements Vault on success for future Self-Healing
          saveElement(featureId, `${stepId}_${currentStep}`, {
            tagName: targetEl.tagName,
            text: targetEl.text,
            placeholder: targetEl.placeholder,
            name: targetEl.name,
            attributes: targetEl.attributes
          });

        } catch (actionError) {
          console.error(`[RUNNER ERROR] Action failed on default selector. Attempting Self-Healing fallback...`);
          
          const savedMeta = getSavedElement(featureId, `${stepId}_${currentStep}`);
          const healedEl = findBestMatch(elements, savedMeta);
          
          if (healedEl && healedEl.tpId !== targetEl.tpId) {
            console.log(`[Self-Healing] Re-executing action using healed element [data-tp-id="${healedEl.tpId}"]`);
            if (decision.action === 'CLICK') {
              await page.click(`[data-tp-id="${healedEl.tpId}"]`, { timeout: 5000 });
            } else {
              await page.fill(`[data-tp-id="${healedEl.tpId}"]`, decision.value || '', { timeout: 5000 });
            }
            
            // Update logs with healed selector details
            logs[logs.length - 1].selector = healedEl.cssSelector;
            logs[logs.length - 1].healed = true;
            logs[logs.length - 1].elementMeta = {
              tagName: healedEl.tagName,
              text: healedEl.text,
              placeholder: healedEl.placeholder,
              role: healedEl.role,
              type: healedEl.type,
              name: healedEl.name
            };

            saveElement(featureId, `${stepId}_${currentStep}`, {
              tagName: healedEl.tagName,
              text: healedEl.text,
              placeholder: healedEl.placeholder,
              name: healedEl.name,
              attributes: healedEl.attributes
            });
          } else {
            throw actionError;
          }
        }

        if (onProgress) {
          onProgress(logs[logs.length - 1]);
        }

        // Short sleep for dynamic rendering / transitions
        await page.waitForTimeout(1000);
      }
    }

    if (currentStep >= 15 && !success) {
      throw new Error("Test timed out after maximum steps (15).");
    }

  } catch (err) {
    console.error("[RUNNER FATAL] Test execution crashed:", err);
    success = false;
    errorMsg = err.message;
    
    let failureShotUrl = null;
    const failureScreenshot = `fail_${featureId}_${testcase.id}_${Date.now()}.png`;
    try {
      if (page && !page.isClosed()) {
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, failureScreenshot) });
        failureShotUrl = `/screenshots/${failureScreenshot}`;
      }
    } catch (e) {
      console.warn("Crash screenshot skipped:", e.message);
    }
    
    const finalUrl = (page && !page.isClosed()) ? (function() { try { return page.url(); } catch(e) { return initialUrl; } })() : initialUrl;

    logs.push({
      step: currentStep + 1,
      thought: "Test execution aborted due to crash or exception.",
      action: "FAIL",
      explanation: err.message,
      screenshot: failureShotUrl,
      url: finalUrl
    });

    // Run AI Root Cause Analysis (RCA) on failure
    try {
      const rcaPath = await generateDebugReport({
        featureId,
        stepId,
        step: currentStep,
        errorMessage: err.message,
        consoleErrors,
        actionHistory: logs,
        finalUrl: page.url()
      }, config);
      rcaReportPath = path.basename(rcaPath);
    } catch (rcaErr) {
      console.error("Failed to run AI RCA:", rcaErr);
    }
  } finally {
    await browser.close();
  }

  return { success, logs, error: errorMsg, rcaReportPath };
}
