import fs from 'fs';
import { execFileSync } from 'child_process';
import { logger } from '../../../common/utils/logger';

export interface ExtractedPdfPage {
  pageNumber: number;
  text: string;
}

/**
 * Service for extracting structured page-level text from mutual fund regulatory documents
 * (factsheets, SIDs, riskometers, and expense disclosures).
 */
export class PdfDocumentParserService {
  /**
   * Extracts text page-by-page from a PDF file path or memory buffer.
   */
  public extractPages(fileSource: string | Buffer): ExtractedPdfPage[] {
    try {
      let buffer: Buffer;
      if (typeof fileSource === 'string') {
        if (!fs.existsSync(fileSource)) {
          logger.warn({ fileSource }, 'Cannot extract PDF text: file does not exist');
          return [];
        }
        buffer = fs.readFileSync(fileSource);
      } else {
        buffer = fileSource;
      }

      const isPdf = buffer.subarray(0, 5).toString('ascii') === '%PDF-';

      // For plain text / markdown files or test buffers, return as single cleaned page
      if (!isPdf) {
        const cleaned = this.cleanExtractedText(buffer.toString('utf8'));
        return cleaned ? [{ pageNumber: 1, text: cleaned }] : [];
      }

      // Extract real text from compressed PDF streams using poppler's pdftotext
      const rawText =
        typeof fileSource === 'string'
          ? execFileSync('pdftotext', [fileSource, '-'], {
              encoding: 'utf8',
              maxBuffer: 50 * 1024 * 1024,
            })
          : execFileSync('pdftotext', ['-', '-'], {
              input: buffer,
              encoding: 'utf8',
              maxBuffer: 50 * 1024 * 1024,
            });

      const pages: ExtractedPdfPage[] = [];
      const rawPages = rawText.split('\f');

      for (let i = 0; i < rawPages.length; i++) {
        const cleaned = this.cleanExtractedText(rawPages[i]);
        if (cleaned.length > 0) {
          pages.push({ pageNumber: i + 1, text: cleaned });
        }
      }

      return pages;
    } catch (error: unknown) {
      logger.error({ err: error }, 'Failed to parse PDF document text');
      return [];
    }
  }

  private cleanExtractedText(raw: string): string {
    return raw
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n\s*\n\s*\n+/g, '\n\n')
      .trim();
  }
}

export const pdfDocumentParserService = new PdfDocumentParserService();
