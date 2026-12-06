package com.wealthtech.crm.modules.portfolioreview.service;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.springframework.stereotype.Service;

import com.wealthtech.crm.modules.portfolioreview.dto.ExtractedPdfPage;
import com.wealthtech.crm.modules.portfolioreview.entity.PortfolioEntry;
import com.wealthtech.crm.modules.portfolioreview.enums.EntryAction;

import lombok.RequiredArgsConstructor;

/**
 * Parses extracted eCAS PDF pages into structured mutual fund portfolio entries.
 * Supports standard CAMS/KFintech/NSDL eCAS text blocks containing ISIN codes and holding metrics.
 */
@Service
@RequiredArgsConstructor
public class EcasParserService {

    private static final Pattern ISIN_PATTERN = Pattern.compile("\\b(IN[EF][A-Z0-9]{9})\\b");
    private static final Pattern NUMBER_TOKEN_PATTERN = Pattern.compile("-?[\\d,]+(?:\\.\\d+)?");

    private final PdfDocumentParserService pdfDocumentParserService;

    public record ParsedEcasResult(
            List<PortfolioEntry> entries,
            BigDecimal totalInvested,
            BigDecimal totalCurrentValue,
            BigDecimal totalGain,
            double gainPercentage,
            double cagr
    ) {}

    public ParsedEcasResult parse(byte[] pdfBytes) {
        List<ExtractedPdfPage> pages = pdfDocumentParserService.extractPages(pdfBytes, "ecas.pdf");
        StringBuilder fullTextBuilder = new StringBuilder();
        for (ExtractedPdfPage page : pages) {
            if (fullTextBuilder.length() > 0) fullTextBuilder.append('\n');
            fullTextBuilder.append(page.text());
        }
        String fullText = fullTextBuilder.toString().trim();
        if (fullText.isEmpty()) {
            return new ParsedEcasResult(Collections.emptyList(), BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.ZERO, 0.0, 0.0);
        }

        List<String> lines = Arrays.stream(fullText.split("\\r?\\n"))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toList();

        List<PortfolioEntry> entries = new ArrayList<>();
        Set<String> seenIsins = new HashSet<>();

        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            Matcher isinMatcher = ISIN_PATTERN.matcher(line);
            if (!isinMatcher.find()) continue;

            String isin = isinMatcher.group(1).toUpperCase();
            if (!seenIsins.add(isin)) continue;

            String prevLine = i > 0 ? lines.get(i - 1) : "";
            int start = Math.max(0, i - 1);
            int end = Math.min(lines.size(), i + 8);
            String block = String.join("\n", lines.subList(start, end));

            String fundName = inferFundName(line, prevLine, isin);
            double units = extractLabeledNumber(block, List.of("Closing Unit Balance", "Unit Balance", "Units", "Balance Units"));
            double investedAmount = extractLabeledNumber(block, List.of("Total Cost Value", "Cost Value", "Invested Amount", "Invested", "Purchase Value"));
            double currentValue = extractLabeledNumber(block, List.of("Market Value", "Current Value", "Valuation", "Value as on"));
            double currentNav = extractLabeledNumber(block, List.of("Current NAV", "NAV", "Closing NAV"));
            double purchaseNav = extractLabeledNumber(block, List.of("Purchase NAV", "Avg Cost", "Cost NAV"));
            double cagrPct = extractLabeledNumber(block, List.of("CAGR", "XIRR"));
            int holdingDays = (int) Math.round(extractLabeledNumber(block, List.of("Holding Days", "Days")));
            if (holdingDays <= 0) holdingDays = 365;

            if (units == 0.0 && currentValue == 0.0) {
                int idx = line.indexOf(isin);
                String trailing = idx >= 0 ? line.substring(idx + isin.length()) : "";
                List<Double> nums = extractNumbers(trailing);
                if (nums.size() >= 2) {
                    units = nums.get(0);
                    if (nums.size() >= 4) {
                        if (purchaseNav == 0.0) purchaseNav = nums.get(1);
                        if (currentNav == 0.0) currentNav = nums.get(2);
                        currentValue = nums.get(3);
                    } else {
                        currentValue = nums.get(nums.size() - 1);
                    }
                }
            }

            if (currentNav == 0.0 && units > 0 && currentValue > 0) {
                currentNav = round(currentValue / units, 4);
            }
            if (investedAmount == 0.0 && units > 0 && purchaseNav > 0) {
                investedAmount = round(units * purchaseNav, 2);
            }
            if (purchaseNav == 0.0 && units > 0 && investedAmount > 0) {
                purchaseNav = round(investedAmount / units, 4);
            }
            if (currentValue == 0.0 && units > 0 && currentNav > 0) {
                currentValue = round(units * currentNav, 2);
            }

            double gain = round(currentValue - investedAmount, 2);
            double absReturnPct = investedAmount > 0 ? round((gain / investedAmount) * 100.0, 2) : 0.0;
            if (cagrPct == 0.0) {
                cagrPct = absReturnPct;
            }

            EntryAction action = absReturnPct < 0 ? EntryAction.SELL : EntryAction.HOLD;

            entries.add(PortfolioEntry.builder()
                    .fundName(fundName)
                    .isin(isin)
                    .units(BigDecimal.valueOf(round(units, 4)))
                    .purchaseNav(BigDecimal.valueOf(round(purchaseNav, 4)))
                    .currentNav(BigDecimal.valueOf(round(currentNav, 4)))
                    .investedAmount(BigDecimal.valueOf(round(investedAmount, 2)))
                    .currentValue(BigDecimal.valueOf(round(currentValue, 2)))
                    .gain(BigDecimal.valueOf(gain))
                    .absReturnPct(absReturnPct)
                    .cagrPct(round(cagrPct, 2))
                    .holdingDays(holdingDays)
                    .action(action)
                    .build());
        }

        double totalInvestedVal = round(entries.stream().mapToDouble(e -> e.getInvestedAmount().doubleValue()).sum(), 2);
        double totalCurrentVal = round(entries.stream().mapToDouble(e -> e.getCurrentValue().doubleValue()).sum(), 2);
        double totalGainVal = round(totalCurrentVal - totalInvestedVal, 2);
        double gainPct = totalInvestedVal > 0 ? round((totalGainVal / totalInvestedVal) * 100.0, 2) : 0.0;
        double avgCagr = entries.isEmpty() ? 0.0
                : round(entries.stream().mapToDouble(e -> e.getCagrPct() != null ? e.getCagrPct() : 0.0).average().orElse(0.0), 2);

        return new ParsedEcasResult(
                entries,
                BigDecimal.valueOf(totalInvestedVal),
                BigDecimal.valueOf(totalCurrentVal),
                BigDecimal.valueOf(totalGainVal),
                gainPct,
                avgCagr
        );
    }

    private double extractLabeledNumber(String block, List<String> labels) {
        for (String label : labels) {
            Pattern pattern = Pattern.compile(
                    Pattern.quote(label) + "\\s*[:=-]?\\s*(?:Rs\\.?|INR|₹)?\\s*(-?[\\d,]+(?:\\.\\d+)?)",
                    Pattern.CASE_INSENSITIVE
            );
            Matcher matcher = pattern.matcher(block);
            if (matcher.find()) {
                return parseNumber(matcher.group(1));
            }
        }
        return 0.0;
    }

    private List<Double> extractNumbers(String text) {
        List<Double> nums = new ArrayList<>();
        Matcher matcher = NUMBER_TOKEN_PATTERN.matcher(text);
        while (matcher.find()) {
            nums.add(parseNumber(matcher.group()));
        }
        return nums;
    }

    private double parseNumber(String raw) {
        if (raw == null || raw.isBlank()) return 0.0;
        String cleaned = raw.replaceAll("[₹,\\s%]", "");
        try {
            double val = Double.parseDouble(cleaned);
            return Double.isFinite(val) ? val : 0.0;
        } catch (NumberFormatException e) {
            return 0.0;
        }
    }

    private String inferFundName(String currentLine, String prevLine, String isin) {
        int idx = currentLine.indexOf(isin);
        String beforeIsin = (idx >= 0 ? currentLine.substring(0, idx) : currentLine)
                .replaceAll("(?i)ISIN\\s*[:=-]?", "")
                .replaceAll("^[\\d.\\s-]+", "")
                .replaceAll("[-:|\\s]+$", "")
                .trim();

        if (beforeIsin.length() >= 4 && !beforeIsin.matches("(?i)^(folio|isin|scheme).*")) {
            return beforeIsin;
        }

        String cleanedPrev = prevLine
                .replaceAll("(?i)Folio\\s*(?:No\\.?)?\\s*[:=-]?\\s*[\\w/]+", "")
                .replaceAll("^[\\d.\\s-]+", "")
                .trim();

        if (cleanedPrev.length() >= 4) {
            return cleanedPrev;
        }

        return "Mutual Fund Scheme (" + isin + ")";
    }

    private double round(double value, int scale) {
        if (!Double.isFinite(value)) return 0.0;
        return BigDecimal.valueOf(value).setScale(scale, RoundingMode.HALF_UP).doubleValue();
    }
}
