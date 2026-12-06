package com.wealthtech.crm.modules.portfolioreview.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import com.wealthtech.crm.infrastructure.ai.GeminiEmbeddingService;
import com.wealthtech.crm.infrastructure.ai.GeminiGenerationService;
import com.wealthtech.crm.infrastructure.ai.security.PiiProtectionGateway;
import com.wealthtech.crm.infrastructure.ai.security.PiiTokenizationResult;
import com.wealthtech.crm.modules.customer.repository.ClientRepository;
import com.wealthtech.crm.modules.portfolioreview.dto.RagQueryRequest;
import com.wealthtech.crm.modules.portfolioreview.dto.RagQueryResponse;
import com.wealthtech.crm.modules.portfolioreview.dto.RagRetrievalRequest;
import com.wealthtech.crm.modules.portfolioreview.dto.RagRetrievalResponse;
import com.wealthtech.crm.modules.portfolioreview.entity.EligibleFund;
import com.wealthtech.crm.modules.portfolioreview.entity.PortfolioEntry;
import com.wealthtech.crm.modules.portfolioreview.entity.PortfolioReview;
import com.wealthtech.crm.modules.portfolioreview.enums.EntryAction;
import com.wealthtech.crm.modules.portfolioreview.enums.ReviewStatus;
import com.wealthtech.crm.modules.portfolioreview.repository.EligibleFundRepository;
import com.wealthtech.crm.modules.portfolioreview.repository.FundDocumentEmbeddingRepository;
import com.wealthtech.crm.modules.portfolioreview.repository.PortfolioReviewRepository;
import com.wealthtech.crm.modules.portfolioreview.repository.RagConversationTurnRepository;
import com.wealthtech.crm.modules.riskappetite.repository.RaRepository;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;

@ExtendWith(MockitoExtension.class)
class RagClientPortfolioContextTest {

    @Mock private FundDocumentEmbeddingRepository embeddingRepository;
    @Mock private EligibleFundRepository eligibleFundRepository;
    @Mock private RaRepository raRepository;
    @Mock private PortfolioReviewRepository portfolioReviewRepository;
    @Mock private GeminiEmbeddingService embeddingService;

    @Mock private RagRetrievalService mockRetrievalService;
    @Mock private RagQueryRefinerService queryRefinerService;
    @Mock private GeminiGenerationService generationService;
    @Mock private PiiProtectionGateway piiProtectionGateway;
    @Mock private ClientRepository clientRepository;
    @Mock private RagConversationTurnRepository turnRepository;

    @Test
    @SuppressWarnings("unchecked")
    void retrievalIncludesHeldIsinsFromLatestPortfolioReview() {
        RagRetrievalService retrievalService = new RagRetrievalService(
                embeddingRepository, eligibleFundRepository, raRepository, portfolioReviewRepository,
                embeddingService, new SimpleMeterRegistry(), 0.65
        );

        PortfolioEntry entry = PortfolioEntry.builder()
                .fundName("Parag Parikh Flexi Cap Fund")
                .isin("INF879O01019")
                .build();
        PortfolioReview review = PortfolioReview.builder()
                .id(10L)
                .clientId(7L)
                .entries(List.of(entry))
                .build();

        when(portfolioReviewRepository.findTopByClientIdOrderByCreatedAtDesc(7L)).thenReturn(Optional.of(review));
        when(raRepository.findTopByClientIdAndStatusOrderByCompletedAtDesc(eq(7L), any())).thenReturn(Optional.empty());
        EligibleFund masterFund = new EligibleFund();
        masterFund.setIsin("INF179K01BE2");
        masterFund.setIsActive(true);
        when(eligibleFundRepository.findAll()).thenReturn(List.of(masterFund));
        when(embeddingService.getEmbedding(anyString())).thenReturn(new float[768]);
        when(embeddingRepository.findTopKRelevantEvidence(anyList(), anyString(), anyString(), anyInt()))
                .thenReturn(List.of());

        retrievalService.retrieveEvidence(new RagRetrievalRequest("How is my fund doing?", 7L, null, null, 5, 0.65));

        ArgumentCaptor<List<String>> isinCaptor = ArgumentCaptor.forClass(List.class);
        verify(embeddingRepository).findTopKRelevantEvidence(isinCaptor.capture(), anyString(), anyString(), anyInt());
        assertThat(isinCaptor.getValue()).containsExactly("INF879O01019", "INF179K01BE2");
    }

    @Test
    void synthesisInjectsPiiSafePortfolioChunkForClientQueries() {
        RagSynthesisService synthesisService = new RagSynthesisService(
                mockRetrievalService, queryRefinerService, generationService, piiProtectionGateway,
                clientRepository, turnRepository, portfolioReviewRepository,
                new SimpleMeterRegistry(), 5, 0.65, 0.1, 3
        );

        PortfolioEntry entry = PortfolioEntry.builder()
                .fundName("Parag Parikh Flexi Cap Fund")
                .isin("INF879O01019")
                .units(new BigDecimal("100.5"))
                .purchaseNav(new BigDecimal("50.00"))
                .currentNav(new BigDecimal("78.50"))
                .investedAmount(new BigDecimal("5025.00"))
                .currentValue(new BigDecimal("7889.25"))
                .gain(new BigDecimal("2864.25"))
                .absReturnPct(57.0)
                .cagrPct(18.5)
                .holdingDays(720)
                .action(EntryAction.HOLD)
                .build();
        PortfolioReview review = PortfolioReview.builder()
                .id(10L)
                .clientId(7L)
                .status(ReviewStatus.COMPLETED)
                .totalInvested(new BigDecimal("5025.00"))
                .totalCurrentValue(new BigDecimal("7889.25"))
                .totalGain(new BigDecimal("2864.25"))
                .gainPercentage(57.0)
                .cagr(18.5)
                .entries(List.of(entry))
                .build();

        when(clientRepository.findByIdWithRelations(7L)).thenReturn(Optional.empty());
        when(piiProtectionGateway.tokenize(anyString(), any(), any()))
                .thenAnswer(inv -> new PiiTokenizationResult(inv.getArgument(0), Map.of()));
        when(mockRetrievalService.retrieveEvidence(any()))
                .thenReturn(new RagRetrievalResponse("query", false, 0.0, 0.0, List.of(), List.of(), 5L, "Insufficient"));
        when(queryRefinerService.refineQuery(anyString()))
                .thenReturn(new RagQueryRefinerService.RefinedQueryResult("query", "query", false, ""));
        when(portfolioReviewRepository.findTopByClientIdOrderByCreatedAtDesc(7L)).thenReturn(Optional.of(review));
        when(generationService.generateGroundedResponse(anyString(), anyString(), anyDouble()))
                .thenReturn("Your Parag Parikh Flexi Cap Fund holding is up 57% [Source 1].");

        RagQueryResponse response = synthesisService.queryAndSynthesize(
                new RagQueryRequest("What is my portfolio return?", null, 7L, null, 5, 0.65, 0.1)
        );

        assertThat(response.isGrounded()).isTrue();
        assertThat(response.evidenceChunks()).hasSize(1);
        assertThat(response.evidenceChunks().get(0).documentType()).isEqualTo("CLIENT_PORTFOLIO");
        assertThat(response.evidenceChunks().get(0).isin()).isEqualTo("PORTFOLIO");
        assertThat(response.evidenceChunks().get(0).chunkText()).contains("INF879O01019");
    }
}
