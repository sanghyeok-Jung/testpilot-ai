/**
 * Scans the active page for interactive elements.
 * Runs inside the browser context using Playwright.
 * @param {import('playwright').Page} page 
 * @returns {Promise<Array<object>>}
 */
export async function scanInteractiveElements(page) {
  return await page.evaluate(() => {
    const interactiveSelectors = [
      'button', 'a[href]', 'input', 'select', 'textarea',
      '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]',
      '[onclick]', '.btn', '.button'
    ];

    const elements = [];
    let idCounter = 1;

    // Remove previous markers if any
    document.querySelectorAll('[data-tp-id]').forEach(el => el.removeAttribute('data-tp-id'));

    const seen = new Set();

    interactiveSelectors.forEach(selector => {
      document.querySelectorAll(selector).forEach(el => {
        // Basic visibility check
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          return;
        }

        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
          return;
        }

        if (seen.has(el)) return;
        seen.add(el);

        const tpId = String(idCounter++);
        el.setAttribute('data-tp-id', tpId);

        // Get selector path helper
        const getCssSelector = (element) => {
          if (element.id) return `#${element.id}`;
          let path = [];
          while (element && element.nodeType === Node.ELEMENT_NODE) {
            let selector = element.nodeName.toLowerCase();
            if (element.className) {
              // Exclude testpilot internal ID from classes
              const classes = Array.from(element.classList)
                .filter(c => !c.startsWith('data-tp-id'))
                .join('.');
              if (classes) selector += `.${classes}`;
            }
            path.unshift(selector);
            element = element.parentNode;
          }
          return path.join(' > ');
        };

        elements.push({
          tpId,
          tagName: el.tagName.toLowerCase(),
          text: el.innerText?.trim() || el.value?.trim() || el.getAttribute('aria-label')?.trim() || '',
          placeholder: el.getAttribute('placeholder') || '',
          type: el.getAttribute('type') || '',
          name: el.getAttribute('name') || '',
          role: el.getAttribute('role') || '',
          cssSelector: getCssSelector(el),
          attributes: {
            id: el.id || undefined,
            class: el.className || undefined,
            ariaLabel: el.getAttribute('aria-label') || undefined
          }
        });
      });
    });

    return elements;
  });
}
