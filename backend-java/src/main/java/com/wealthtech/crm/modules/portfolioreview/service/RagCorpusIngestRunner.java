package com.wealthtech.crm.modules.portfolioreview.service;

import org.springframework.boot.CommandLineRunner;
import org.springframework.boot.SpringApplication;
import org.springframework.context.ApplicationContext;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import com.wealthtech.crm.modules.portfolioreview.dto.IngestionSummary;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * One-time CLI runner for ingesting the RAG PDF corpus into pgvector.
 * Activate with: --spring.profiles.active=ingest
 */
@Component
@Profile("ingest")
@RequiredArgsConstructor
@Slf4j
public class RagCorpusIngestRunner implements CommandLineRunner {

    private final FundDocumentIngestionService ingestionService;
    private final ApplicationContext applicationContext;

    @Override
    public void run(String... args) {
        log.info("Starting one-time RAG corpus ingestion...");
        IngestionSummary summary = ingestionService.ingestAllSources();
        log.info("One-time RAG corpus ingestion finished: status={}, files={}, chunks={}",
                summary.status(), summary.totalFilesProcessed(), summary.totalChunksIngested());

        int exitCode = summary.status() != null && summary.status().startsWith("FAILED") ? 1 : 0;
        SpringApplication.exit(applicationContext, () -> exitCode);
    }
}
