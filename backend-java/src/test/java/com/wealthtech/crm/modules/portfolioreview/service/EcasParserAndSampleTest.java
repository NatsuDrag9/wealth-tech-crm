package com.wealthtech.crm.modules.portfolioreview.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.math.BigDecimal;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

class EcasParserAndSampleTest {

    private final PdfDocumentParserService pdfParser = new PdfDocumentParserService();
    private final EcasParserService ecasParser = new EcasParserService(pdfParser);
    private final EcasSamplePdfService samplePdfService = new EcasSamplePdfService();

    @Test
    @DisplayName("Should generate a valid sample eCAS PDF and parse 4-6 ISIN holdings with totals")
    void testSampleEcasRoundTrip() {
        EcasSamplePdfService.GeneratedSampleEcas sample = samplePdfService.generateSampleEcasPdf();

        assertThat(sample.filename()).startsWith("sample_ecas_").endsWith(".pdf");
        assertThat(sample.pdfBytes()).isNotEmpty();

        EcasParserService.ParsedEcasResult parsed = ecasParser.parse(sample.pdfBytes());

        assertThat(parsed.entries()).hasSizeBetween(4, 6);
        assertThat(parsed.totalInvested()).isGreaterThan(BigDecimal.ZERO);
        assertThat(parsed.totalCurrentValue()).isGreaterThan(BigDecimal.ZERO);
        assertThat(parsed.entries()).allSatisfy(entry -> {
            assertThat(entry.getIsin()).matches("IN[EF][A-Z0-9]{9}");
            assertThat(entry.getFundName()).isNotBlank();
            assertThat(entry.getUnits()).isGreaterThan(BigDecimal.ZERO);
            assertThat(entry.getAction()).isNotNull();
        });
    }
}
