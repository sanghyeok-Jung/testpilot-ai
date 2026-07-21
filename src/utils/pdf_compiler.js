import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';

// Safe Korean Font Path search on macOS
const fontPaths = [
  '/System/Library/Fonts/Supplemental/AppleGothic.ttf',
  '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
  '/System/Library/Fonts/Supplemental/Trebuchet MS.ttf' // Fallback
];

let selectedFont = null;
for (const fp of fontPaths) {
  if (fs.existsSync(fp)) {
    selectedFont = fp;
    break;
  }
}

/**
 * Compiles a markdown content string into a clean layout PDF document.
 * @param {string} mdContent - Raw markdown text
 * @param {string} pdfOutputPath - Output destination path
 * @param {string} docTitle - Title displayed on the first page
 * @returns {Promise<void>}
 */
export async function exportMarkdownToPdf(mdContent, pdfOutputPath, docTitle = "Specification Report") {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        margin: 50,
        size: 'A4'
      });

      // Ensure directory path exists
      const dir = path.dirname(pdfOutputPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

      const writeStream = fs.createWriteStream(pdfOutputPath);
      doc.pipe(writeStream);

      // Font Configuration
      if (selectedFont) {
        doc.registerFont('KoreanFont', selectedFont);
        doc.font('KoreanFont');
      } else {
        doc.font('Helvetica');
      }

      // Title header
      doc.fontSize(22).fillColor('#0f172a').text(docTitle, { align: 'center' });
      doc.moveDown(1.5);

      const lines = mdContent.split('\n');
      for (let line of lines) {
        line = line.trim();

        if (line === '') {
          doc.moveDown(0.4);
          continue;
        }

        // Title/Header H1
        if (line.startsWith('# ')) {
          const text = line.substring(2);
          doc.fontSize(18).fillColor('#1e1b4b').text(text, { underline: true });
          doc.moveDown(0.7);
        }
        // Header H2
        else if (line.startsWith('## ')) {
          const text = line.substring(3);
          doc.fontSize(14).fillColor('#3b0764').text(text);
          doc.moveDown(0.5);
        }
        // Header H3
        else if (line.startsWith('### ')) {
          const text = line.substring(4);
          doc.fontSize(11).fillColor('#0369a1').text(text);
          doc.moveDown(0.4);
        }
        // Bullet list
        else if (line.startsWith('* ') || line.startsWith('- ')) {
          const text = line.substring(2).replace(/\*\*/g, '');
          doc.fontSize(9.5).fillColor('#334155').text(`•  ${text}`, { indent: 15 });
          doc.moveDown(0.25);
        }
        // Numbered list
        else if (/^\d+\.\s/.test(line)) {
          const text = line.replace(/^\d+\.\s+/, '').replace(/\*\*/g, '');
          const number = line.match(/^\d+/)[0];
          doc.fontSize(9.5).fillColor('#334155').text(`${number}.  ${text}`, { indent: 15 });
          doc.moveDown(0.25);
        }
        // Paragraph text
        else {
          const cleanText = line.replace(/\*\*/g, '');
          doc.fontSize(9.5).fillColor('#334155').text(cleanText, { align: 'justify', lineGap: 1.5 });
          doc.moveDown(0.35);
        }
      }

      doc.end();

      writeStream.on('finish', () => {
        resolve();
      });

      writeStream.on('error', (err) => {
        reject(err);
      });

    } catch (err) {
      reject(err);
    }
  });
}
