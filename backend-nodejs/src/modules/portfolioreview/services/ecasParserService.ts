import { Types } from 'mongoose';
import { EntryAction } from '../enums/portfolioEnums';
import { IPortfolioEntry } from '../models/PortfolioReview';
import { pdfDocumentParserService } from './pdfDocumentParserService';

export interface ParsedEcasResult {
  entries: IPortfolioEntry[];
  totalInvested: number;
  totalCurrentValue: number;
  totalGain: number;
  gainPercentage: number;
  cagr: number;
}

const ISIN_REGEX = /\b(IN[EF][A-Z0-9]{9})\b/;

const parseNumber = (raw: string | undefined): number => {
  if (!raw) return 0;
  const cleaned = raw.replace(/[₹,\s%]/g, '');
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? num : 0;
};

const extractLabeledNumber = (block: string, labels: string[]): number => {
  for (const label of labels) {
    const regex = new RegExp(`${label}\\s*[:=-]?\\s*(?:Rs\\.?|INR|₹)?\\s*(-?[\\d,]+(?:\\.\\d+)?)`, 'i');
    const match = block.match(regex);
    if (match) {
      return parseNumber(match[1]);
    }
  }
  return 0;
};

/**
 * Parses extracted eCAS PDF/text pages into structured mutual fund portfolio entries.
 * Supports standard CAMS/KFintech/NSDL eCAS text blocks containing ISIN codes and holding metrics.
 */
export class EcasParserService {
  public parse(fileBuffer: Buffer): ParsedEcasResult {
    const pages = pdfDocumentParserService.extractPages(fileBuffer);
    const fullText = pages.map((p) => p.text).join('\n');

    if (!fullText.trim()) {
      return {
        entries: [],
        totalInvested: 0,
        totalCurrentValue: 0,
        totalGain: 0,
        gainPercentage: 0,
        cagr: 0,
      };
    }

    const lines = fullText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const entries: IPortfolioEntry[] = [];
    const seenIsins = new Set<string>();

    for (let i = 0; i < lines.length; i++) {
      const isinMatch = lines[i].match(ISIN_REGEX);
      if (!isinMatch) continue;

      const isin = isinMatch[1].toUpperCase();
      if (seenIsins.has(isin)) continue;
      seenIsins.add(isin);

      // Gather surrounding context lines for this holding block
      const prevLine = i > 0 ? lines[i - 1] : '';
      const windowLines = lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 8));
      const block = windowLines.join('\n');

      const fundName = this.inferFundName(lines[i], prevLine, isin);
      let units = extractLabeledNumber(block, [
        'Closing Unit Balance',
        'Unit Balance',
        'Units',
        'Balance Units',
      ]);
      let investedAmount = extractLabeledNumber(block, [
        'Total Cost Value',
        'Cost Value',
        'Invested Amount',
        'Invested',
        'Purchase Value',
      ]);
      let currentValue = extractLabeledNumber(block, [
        'Market Value',
        'Current Value',
        'Valuation',
        'Value as on',
      ]);
      let currentNav = extractLabeledNumber(block, ['Current NAV', 'NAV', 'Closing NAV']);
      let purchaseNav = extractLabeledNumber(block, ['Purchase NAV', 'Avg Cost', 'Cost NAV']);
      let cagrPct = extractLabeledNumber(block, ['CAGR', 'XIRR']);
      const holdingDays = extractLabeledNumber(block, ['Holding Days', 'Days']) || 365;

      // Positional numeric fallback for tabular eCAS rows on the same line
      if (units === 0 && currentValue === 0) {
        const trailingNumbers = lines[i]
          .slice(lines[i].indexOf(isin) + isin.length)
          .match(/-?[\d,]+(?:\.\d+)?/g);
        if (trailingNumbers && trailingNumbers.length >= 2) {
          units = parseNumber(trailingNumbers[0]);
          if (trailingNumbers.length >= 4) {
            purchaseNav = purchaseNav || parseNumber(trailingNumbers[1]);
            currentNav = currentNav || parseNumber(trailingNumbers[2]);
            currentValue = parseNumber(trailingNumbers[3]);
          } else {
            currentValue = parseNumber(trailingNumbers[trailingNumbers.length - 1]);
          }
        }
      }

      if (currentNav === 0 && units > 0 && currentValue > 0) {
        currentNav = parseFloat((currentValue / units).toFixed(4));
      }
      if (investedAmount === 0 && units > 0 && purchaseNav > 0) {
        investedAmount = parseFloat((units * purchaseNav).toFixed(2));
      }
      if (purchaseNav === 0 && units > 0 && investedAmount > 0) {
        purchaseNav = parseFloat((investedAmount / units).toFixed(4));
      }
      if (currentValue === 0 && units > 0 && currentNav > 0) {
        currentValue = parseFloat((units * currentNav).toFixed(2));
      }

      const gain = parseFloat((currentValue - investedAmount).toFixed(2));
      const absReturnPct =
        investedAmount > 0 ? parseFloat(((gain / investedAmount) * 100).toFixed(2)) : 0;
      if (cagrPct === 0) {
        cagrPct = absReturnPct;
      }

      const action = absReturnPct < 0 ? EntryAction.SELL : EntryAction.HOLD;

      entries.push({
        _id: new Types.ObjectId(),
        fundName,
        isin,
        units,
        purchaseNav,
        currentNav,
        investedAmount,
        currentValue,
        absReturnPct,
        gain,
        cagrPct,
        holdingDays,
        action,
      });
    }

    const totalInvested = parseFloat(
      entries.reduce((sum, e) => sum + e.investedAmount, 0).toFixed(2)
    );
    const totalCurrentValue = parseFloat(
      entries.reduce((sum, e) => sum + e.currentValue, 0).toFixed(2)
    );
    const totalGain = parseFloat((totalCurrentValue - totalInvested).toFixed(2));
    const gainPercentage =
      totalInvested > 0 ? parseFloat(((totalGain / totalInvested) * 100).toFixed(2)) : 0;
    const cagr =
      entries.length > 0
        ? parseFloat(
            (entries.reduce((sum, e) => sum + e.cagrPct, 0) / entries.length).toFixed(2)
          )
        : 0;

    return {
      entries,
      totalInvested,
      totalCurrentValue,
      totalGain,
      gainPercentage,
      cagr,
    };
  }

  private inferFundName(currentLine: string, prevLine: string, isin: string): string {
    const beforeIsin = currentLine
      .split(isin)[0]
      .replace(/ISIN\s*[:=-]?/i, '')
      .replace(/^[\d.\s-]+/, '')
      .replace(/[-:|\s]+$/, '')
      .trim();

    if (beforeIsin.length >= 4 && !/^(folio|isin|scheme)/i.test(beforeIsin)) {
      return beforeIsin;
    }

    const cleanedPrev = prevLine
      .replace(/Folio\s*(?:No\.?)?\s*[:=-]?\s*[\w/]+/i, '')
      .replace(/^[\d.\s-]+/, '')
      .trim();

    if (cleanedPrev.length >= 4) {
      return cleanedPrev;
    }

    return `Mutual Fund Scheme (${isin})`;
  }
}

export const ecasParserService = new EcasParserService();
