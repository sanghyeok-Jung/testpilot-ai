import fs from 'fs';
import path from 'path';

const VAULT_PATH = path.resolve(process.cwd(), 'data/elements_vault/elements_vault.json');

// Ensure vault file exists
if (!fs.existsSync(path.dirname(VAULT_PATH))) {
  fs.mkdirSync(path.dirname(VAULT_PATH), { recursive: true });
}
if (!fs.existsSync(VAULT_PATH)) {
  fs.writeFileSync(VAULT_PATH, '{}', 'utf-8');
}

/**
 * Loads stored metadata for a specific step's element.
 * @param {string} featureId 
 * @param {string} stepId 
 * @returns {object|null}
 */
export function getSavedElement(featureId, stepId) {
  try {
    const vault = JSON.parse(fs.readFileSync(VAULT_PATH, 'utf-8'));
    return vault[`${featureId}:${stepId}`] || null;
  } catch (e) {
    return null;
  }
}

/**
 * Saves element metadata for self-healing context.
 * @param {string} featureId 
 * @param {string} stepId 
 * @param {object} elementMetadata 
 */
export function saveElement(featureId, stepId, elementMetadata) {
  try {
    const vault = JSON.parse(fs.readFileSync(VAULT_PATH, 'utf-8'));
    vault[`${featureId}:${stepId}`] = elementMetadata;
    fs.writeFileSync(VAULT_PATH, JSON.stringify(vault, null, 2), 'utf-8');
  } catch (e) {
    console.error("Failed to save element to vault:", e);
  }
}

/**
 * Finds the best match on the page using saved metadata when original selector fails.
 * @param {Array<object>} currentElements - Currently scanned elements on the page.
 * @param {object} savedMeta - Previously saved element metadata.
 * @returns {object|null} The best matching element object, or null.
 */
export function findBestMatch(currentElements, savedMeta) {
  if (!savedMeta) return null;
  
  let bestMatch = null;
  let highestScore = 0;
  
  for (const el of currentElements) {
    let score = 0;
    
    // Tag matching (Base)
    if (el.tagName === savedMeta.tagName) {
      score += 0.3;
    } else {
      continue; // Skip if tag names do not match
    }
    
    // Text matching (Very important for buttons/links)
    if (el.text && savedMeta.text && el.text === savedMeta.text) {
      score += 0.4;
    } else if (el.text && savedMeta.text && el.text.includes(savedMeta.text)) {
      score += 0.2;
    }
    
    // Attributes matching
    if (el.name && savedMeta.name && el.name === savedMeta.name) {
      score += 0.2;
    }
    if (el.placeholder && savedMeta.placeholder && el.placeholder === savedMeta.placeholder) {
      score += 0.2;
    }
    
    // Class name similarity (simple overlap check)
    const currentClasses = el.attributes.class ? String(el.attributes.class).split(/\s+/) : [];
    const savedClasses = savedMeta.attributes.class ? String(savedMeta.attributes.class).split(/\s+/) : [];
    const intersection = currentClasses.filter(c => savedClasses.includes(c));
    if (savedClasses.length > 0) {
      score += (intersection.length / savedClasses.length) * 0.1;
    }
    
    // Threshold 0.5 for a valid match
    if (score > highestScore && score >= 0.5) {
      highestScore = score;
      bestMatch = el;
    }
  }
  
  if (bestMatch) {
    console.log(`[Self-Healing] Element repaired. Score: ${highestScore.toFixed(2)}, New Selector: ${bestMatch.cssSelector}`);
  }
  
  return bestMatch;
}
