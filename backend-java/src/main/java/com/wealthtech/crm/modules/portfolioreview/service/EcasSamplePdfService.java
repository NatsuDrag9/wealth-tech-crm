package com.wealthtech.crm.modules.portfolioreview.service;

import java.awt.Color;
import java.io.ByteArrayOutputStream;
import java.time.LocalDate;
import java.util.*;
import java.util.concurrent.ThreadLocalRandom;

import org.springframework.stereotype.Service;

import com.lowagie.text.Document;
import com.lowagie.text.Font;
import com.lowagie.text.PageSize;
import com.lowagie.text.Paragraph;
import com.lowagie.text.pdf.PdfWriter;

/**
 * Generates a realistic, dynamically randomized Consolidated Account Statement (eCAS) PDF
 * using OpenPDF for testing eCAS upload, parsing, and per-client RAG embeddings.
 */
@Service
public class EcasSamplePdfService {

    private record SampleFundTemplate(String fundName, String isin, double baseNav) {}
    private record DummyInvestor(String name, String pan) {}

    private static final List<SampleFundTemplate> SAMPLE_FUND_POOL = List.of(
            new SampleFundTemplate("Parag Parikh Flexi Cap Fund - Direct Plan - Growth", "INF879O01019", 78.5),
            new SampleFundTemplate("HDFC Top 100 Fund - Direct Plan - Growth", "INF179K01BE2", 980.0),
            new SampleFundTemplate("Axis Bluechip Fund - Direct Plan - Growth", "INF846K01164", 58.2),
            new SampleFundTemplate("Mirae Asset Large Cap Fund - Direct Plan - Growth", "INF769K01LC2", 108.4),
            new SampleFundTemplate("SBI Conservative Hybrid Fund - Direct Plan - Growth", "INF200K01CH3", 69.0),
            new SampleFundTemplate("Kotak Emerging Equity Fund - Direct Plan - Growth", "INF174K01EE7", 124.6),
            new SampleFundTemplate("Nippon India Small Cap Fund - Direct Plan - Growth", "INF204K01SC8", 162.3),
            new SampleFundTemplate("HDFC Balanced Advantage Fund - Direct Plan - Growth", "INF179K01BA9", 485.0)
    );

    private static final List<DummyInvestor> DUMMY_INVESTORS = List.of(
            new DummyInvestor("Aarav Mehta", "ABCDE1234F"),
            new DummyInvestor("Priya Nair", "FGHIJ5678K"),
            new DummyInvestor("Rohan Kulkarni", "KLMNO9012L"),
            new DummyInvestor("Ananya Sharma", "PQRST3456M")
    );

    public record GeneratedSampleEcas(byte[] pdfBytes, String filename) {}

    public GeneratedSampleEcas generateSampleEcasPdf() {
        ThreadLocalRandom random = ThreadLocalRandom.current();
        DummyInvestor investor = DUMMY_INVESTORS.get(random.nextInt(DUMMY_INVESTORS.size()));

        List<SampleFundTemplate> shuffled = new ArrayList<>(SAMPLE_FUND_POOL);
        Collections.shuffle(shuffled, random);
        int holdingCount = random.nextInt(4, 7);
        List<SampleFundTemplate> selectedFunds = shuffled.subList(0, holdingCount);

        double totalCost = 0.0;
        double totalMarket = 0.0;

        record HoldingLine(String folioNo, String fundName, String isin, double units,
                           double purchaseNav, double currentNav, double costValue,
                           double marketValue, int holdingDays, double cagr) {}

        List<HoldingLine> holdings = new ArrayList<>();
        for (int i = 0; i < selectedFunds.size(); i++) {
            SampleFundTemplate fund = selectedFunds.get(i);
            double units = Math.round(random.nextDouble(150.0, 1400.0) * 1000.0) / 1000.0;
            double purchaseNav = Math.round(fund.baseNav() * random.nextDouble(0.75, 1.08) * 100.0) / 100.0;
            double returnFactor = (i == selectedFunds.size() - 1)
                    ? random.nextDouble(0.86, 0.96)
                    : random.nextDouble(1.06, 1.42);
            double currentNav = Math.round(purchaseNav * returnFactor * 100.0) / 100.0;
            double costValue = Math.round(units * purchaseNav * 100.0) / 100.0;
            double marketValue = Math.round(units * currentNav * 100.0) / 100.0;
            int holdingDays = random.nextInt(260, 1150);
            double years = Math.max(0.5, holdingDays / 365.0);
            double cagr = Math.round((Math.pow(marketValue / costValue, 1.0 / years) - 1.0) * 10000.0) / 100.0;
            String folioNo = random.nextInt(1000000, 9999999) + "/" + random.nextInt(10, 99);

            totalCost += costValue;
            totalMarket += marketValue;
            holdings.add(new HoldingLine(folioNo, fund.fundName(), fund.isin(), units,
                    purchaseNav, currentNav, costValue, marketValue, holdingDays, cagr));
        }

        String statementDate = LocalDate.now().toString();
        String filename = "sample_ecas_" + System.currentTimeMillis() + ".pdf";

        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        Document doc = new Document(PageSize.A4, 45, 45, 45, 45);
        PdfWriter.getInstance(doc, baos);
        doc.open();

        Font titleFont = new Font(Font.HELVETICA, 15, Font.BOLD, new Color(15, 23, 42));
        Font subFont = new Font(Font.HELVETICA, 9, Font.NORMAL, new Color(71, 85, 105));
        Font boldFont = new Font(Font.HELVETICA, 10, Font.BOLD, new Color(15, 23, 42));
        Font bodyFont = new Font(Font.HELVETICA, 9, Font.NORMAL, new Color(15, 23, 42));

        doc.add(new Paragraph("CONSOLIDATED ACCOUNT STATEMENT (eCAS)", titleFont));
        doc.add(new Paragraph(String.format("Statement Date: %s   |   Investor: %s   |   PAN: %s",
                statementDate, investor.name(), investor.pan()), subFont));
        Paragraph summary = new Paragraph(String.format(
                "Portfolio Summary - Total Cost Value: %.2f   |   Total Market Value: %.2f",
                totalCost, totalMarket), subFont);
        summary.setSpacingAfter(12f);
        doc.add(summary);

        for (HoldingLine h : holdings) {
            doc.add(new Paragraph("Folio No: " + h.folioNo(), boldFont));
            doc.add(new Paragraph(h.fundName() + " - ISIN: " + h.isin(), boldFont));
            doc.add(new Paragraph(String.format(
                    "Closing Unit Balance: %.3f | Purchase NAV: %.2f | Current NAV: %.2f",
                    h.units(), h.purchaseNav(), h.currentNav()), bodyFont));
            Paragraph metrics = new Paragraph(String.format(
                    "Cost Value: %.2f | Market Value: %.2f | CAGR: %.2f%% | Holding Days: %d",
                    h.costValue(), h.marketValue(), h.cagr(), h.holdingDays()), bodyFont);
            metrics.setSpacingAfter(10f);
            doc.add(metrics);
        }

        doc.close();
        return new GeneratedSampleEcas(baos.toByteArray(), filename);
    }
}
