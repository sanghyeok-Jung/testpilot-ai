# TestPilot-AI: QA Alignment & Consistency Guideline for AI Agents

This guide defines the strict alignment rules that all three AI Agents (Specification Analyzer, Test Case Generator, and Autonomous QA Pilot) must follow to maintain consistency across the entire pipeline: **Specs ➔ Test Cases ➔ Agent Runs ➔ Playwright Code Exports**.

---

## Rule 1: Traceability & ID Consistency

1. Every feature or specification unit is assigned a unique Feature ID, formatted as `FEAT-XXX` (e.g. `FEAT-102`).
2. Test cases derived from the spec must inherit the Feature ID as a prefix and use the format `TC-XXX-YY` (e.g. `TC-102-01`).
3. All output logs, screenshots, failure RCA reports, and generated Playwright spec files must contain these IDs in their filenames and suite names to allow bi-directional tracing.
   * Playwright Spec File: `FEAT-102_TC-102-01_script.spec.js`
   * Debug RCA Report: `rca_FEAT-102_TC-102-01.md`

---

## Rule 2: Given-When-Then Structure & Agent Action 1:1 Mapping

The logical sequence specified in the test case must map precisely to the browser automation actions taken by the AI Pilot and the exported codes.

| Scenario Step | QA Agent Action | Exported Playwright Code |
| :--- | :--- | :--- |
| **Given** (Prerequisites) | `NAVIGATE` | `await page.goto(url);` |
| **When** (User Actions) | `CLICK`, `TYPE` | `await page.getByRole().click();`, `await page.fill();` |
| **Then** (Assertions) | `VERIFY` | `await expect(page.getByText()).toBeVisible();` |

1. **Given**: The preconditions described in the Given clause (e.g. "User is on the login page") must correspond directly to the agent's first `NAVIGATE` action.
2. **When**: The action sequence described in the When clause (e.g. "User types id and password, then clicks login") must match the sequential `TYPE` and `CLICK` actions executed by the agent.
3. **Then**: The expected results in the Then clause (e.g. "User dashboard is displayed") must map to the final `VERIFY` action and trigger an `expect()` assertion in the exported Playwright code.

---

## Rule 3: Lexical & UI Label Alignment

1. UI element names specified in the system requirements (e.g. `"Add to Cart"` button, `"Email Address"` input field) must be preserved verbatim in the test case scenarios.
2. The QA Pilot must scan the page DOM and target elements using matching text attributes (`text`, `placeholder`, `aria-label`).
3. The exported Playwright code must prioritize accessibility locators using the same labels, e.g. `page.getByRole('button', { name: 'Add to Cart' })`.

---

## Rule 4: Edge Case Integrity

1. The Test Case Generator must design edge cases based on inconsistencies, ambiguity, or exception branches highlighted in the Spec Review Report.
2. The QA Pilot must bind the specific negative values (e.g. malformed email string, out-of-boundary length) to its `TYPE` action payload to ensure edge cases are executed correctly.
