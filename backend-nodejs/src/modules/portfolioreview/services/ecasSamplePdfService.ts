import PDFDocument from 'pdfkit';

interface SampleFundTemplate {
  fundName: string;
  isin: string;
  baseNav: number;
}

const SAMPLE_FUND_POOL: SampleFundTemplate[] = [
  { fundName: 'Parag Parikh Flexi Cap Fund - Direct Plan - Growth', isin: 'INF879O01019', baseNav: 78.5 },
  { fundName: 'HDFC Top 100 Fund - Direct Plan - Growth', isin: 'INF179K01BE2', baseNav: 980.0 },
  { fundName: 'Axis Bluechip Fund - Direct Plan - Growth', isin: 'INF846K01164', baseNav: 58.2 },
  { fundName: 'Mirae Asset Large Cap Fund - Direct Plan - Growth', isin: 'INF769K01LC2', baseNav: 108.4 },
  { fundName: 'SBI Conservative Hybrid Fund - Direct Plan - Growth', isin: 'INF200K01CH3', baseNav: 69.0 },
  { fundName: 'Kotak Emerging Equity Fund - Direct Plan - Growth', isin: 'INF174K01EE7', baseNav: 124.6 },
  { fundName: 'Nippon India Small Cap Fund - Direct Plan - Growth', isin: 'INF204K01SC8', baseNav: 162.3 },
  { fundName: 'HDFC Balanced Advantage Fund - Direct Plan - Growth', isin: 'INF179K01BA9', baseNav: 485.0 },
];

const DUMMY_INVESTORS = [
  { name: 'Aarav Mehta', pan: 'ABCDE1234F', email: 'aarav.mehta@example.com' },
  { name: 'Priya Nair', pan: 'FGHIJ5678K', email: 'priya.nair@example.com' },
  { name: 'Rohan Kulkarni', pan: 'KLMNO9012L', email: 'rohan.kulkarni@example.com' },
  { name: 'Ananya Sharma', pan: 'PQRST3456M', email: 'ananya.sharma@example.com' },
];

const randomBetween = (min: number, max: number): number =>
  Math.random() * (max - min) + min;

/**
 * Generates a realistic, dynamically randomized Consolidated Account Statement (eCAS) PDF
 * for testing eCAS upload, parsing, and per-client RAG embeddings.
 */
export class EcasSamplePdfService {
  public async generateSampleEcasPdf(): Promise<{ buffer: Buffer; filename: string }> {
    const investor = DUMMY_INVESTORS[Math.floor(Math.random() * DUMMY_INVESTORS.length)];
    const shuffled = [...SAMPLE_FUND_POOL].sort(() => Math.random() - 0.5);
    const holdingCount = Math.floor(randomBetween(4, 7)); // 4 to 6 funds
    const selectedFunds = shuffled.slice(0, holdingCount);

    const holdings = selectedFunds.map((fund, idx) => {
      const units = parseFloat(randomBetween(150, 1400).toFixed(3));
      const purchaseNav = parseFloat((fund.baseNav * randomBetween(0.75, 1.08)).toFixed(2));
      // Ensure at least one underperforming fund and mostly positive returns
      const returnFactor = idx === selectedFunds.length - 1
        ? randomBetween(0.86, 0.96)
        : randomBetween(1.06, 1.42);
      const currentNav = parseFloat((purchaseNav * returnFactor).toFixed(2));
      const costValue = parseFloat((units * purchaseNav).toFixed(2));
      const marketValue = parseFloat((units * currentNav).toFixed(2));
      const holdingDays = Math.floor(randomBetween(260, 1150));
      const years = Math.max(0.5, holdingDays / 365);
      const cagr = parseFloat(((Math.pow(marketValue / costValue, 1 / years) - 1) * 100).toFixed(2));
      const folioNo = `${Math.floor(randomBetween(1000000, 9999999))}/${Math.floor(randomBetween(10, 99))}`;

      return {
        folioNo,
        fundName: fund.fundName,
        isin: fund.isin,
        units,
        purchaseNav,
        currentNav,
        costValue,
        marketValue,
        holdingDays,
        cagr,
      };
    });

    const totalCost = holdings.reduce((sum, h) => sum + h.costValue, 0);
    const totalMarket = holdings.reduce((sum, h) => sum + h.marketValue, 0);
    const statementDate = new Date().toISOString().split('T')[0];
    const filename = `sample_ecas_${Date.now()}.pdf`;

    const buffer = await new Promise<Buffer>((resolve, reject) => {
      const doc = new PDFDocument({ margin: 45, size: 'A4' });
      const chunks: Buffer[] = [];

      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      doc.fontSize(15).font('Helvetica-Bold').text('CONSOLIDATED ACCOUNT STATEMENT (eCAS)');
      doc.moveDown(0.3);
      doc.fontSize(9).font('Helvetica').fillColor('#475569')
        .text(`Statement Date: ${statementDate}   |   Investor: ${investor.name}   |   PAN: ${investor.pan}`);
      doc.text(`Portfolio Summary - Total Cost Value: ${totalCost.toFixed(2)}   |   Total Market Value: ${totalMarket.toFixed(2)}`);
      doc.moveDown(0.8);
      doc.fillColor('#0f172a');

      for (const h of holdings) {
        doc.fontSize(10).font('Helvetica-Bold').text(`Folio No: ${h.folioNo}`);
        doc.fontSize(10).font('Helvetica-Bold').text(`${h.fundName} - ISIN: ${h.isin}`);
        doc.fontSize(9).font('Helvetica')
          .text(`Closing Unit Balance: ${h.units} | Purchase NAV: ${h.purchaseNav} | Current NAV: ${h.currentNav}`);
        doc.fontSize(9).font('Helvetica')
          .text(`Cost Value: ${h.costValue} | Market Value: ${h.marketValue} | CAGR: ${h.cagr}% | Holding Days: ${h.holdingDays}`);
        doc.moveDown(0.7);
      }

      doc.end();
    });

    return { buffer, filename };
  }
}

export const ecasSamplePdfService = new EcasSamplePdfService();
