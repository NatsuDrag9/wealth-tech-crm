workspace "WealthTech CRM - Java Backend" "C4 architecture for WealthTech CRM Java Spring Boot backend, RAG pipeline, eCAS ingestion, and Agentic AI." {

  model {
    rm = person "Relationship Manager" "Wealth advisor managing client portfolios, eCAS statements, and AI-assisted proposals."
    admin = person "Platform Admin" "Configures users, roles, eligible funds, and RAG corpus ingestion."

    geminiApi = softwareSystem "Google Gemini API" "External LLM & embedding API with model fallback cascade." "External"
    s3 = softwareSystem "AWS S3 / LocalStack" "Object storage for eCAS statements and generated proposal PDFs." "External"

    crm = softwareSystem "WealthTech CRM" "Full-stack wealth advisory platform with RAG and Agentic AI." {
      webApp = container "React Frontend" "SPA for portfolio reviews, eCAS upload, RAG chat, and advisory diffing." "React / TypeScript"
      javaApi = container "Java Backend API" "Core CRM, eCAS parsing, hybrid RAG, and multi-strategy Agentic AI." "Java 17 / Spring Boot 4" {
        portfolioCtrl = component "PortfolioReviewController" "REST endpoints for eCAS upload, sample eCAS PDF, and reviews." "Spring WebMVC"
        ecasParser = component "EcasParserService" "Extracts ISIN holdings, units, NAV, and returns from eCAS PDFs." "Apache PDFBox 3"
        ecasSample = component "EcasSamplePdfService" "Generates randomized realistic eCAS PDFs for testing." "OpenPDF"
        reviewService = component "PortfolioReviewService" "Orchestrates async eCAS parsing and recommendation lifecycle." "Spring @Async"
        ragRetrieval = component "RagRetrievalService" "Resolves held ISINs + risk-matched ISINs and runs pgvector hybrid search." "Spring Data JPA"
        ragSynthesis = component "RagSynthesisService" "Injects PII-safe PortfolioReview context, refines queries, and synthesizes answers." "Spring Service"
        piiGateway = component "PiiProtectionGateway" "Bidirectional PII tokenization and rehydration before/after LLM calls." "Security Component"
        embeddingSvc = component "GeminiEmbeddingService" "Generates 768-dim vectors via local ONNX (bge-base-en-v1.5), Gemini, or SHA-256 fallback." "DJL ONNX Runtime"
        genSvc = component "GeminiGenerationService" "Grounded text generation and tool-calling with 429 model fallback cascade." "Java HttpClient"
        agentExec = component "Agent Strategies & Tools" "Vanilla, Spring AI, and MCP agent executors with Risk, RAG, and Staging tools." "Spring / MCP SDK"
      }
      db = container "PostgreSQL + pgvector" "Relational store for CRM entities, PortfolioReviews, and 768-dim fund embeddings." "PostgreSQL 16 + pgvector" "Database"
    }

    rm -> webApp "Uses"
    admin -> webApp "Administers"
    webApp -> portfolioCtrl "Calls REST API (eCAS, Reviews, Recommendations)" "HTTPS/JSON"
    webApp -> ragSynthesis "Queries RAG Copilot" "HTTPS/JSON"
    webApp -> agentExec "Runs Agentic AI workflows" "HTTPS/JSON"

    portfolioCtrl -> reviewService "Initiates async eCAS review"
    portfolioCtrl -> ecasSample "Generates sample eCAS PDF"
    portfolioCtrl -> s3 "Uploads raw eCAS PDF"
    reviewService -> ecasParser "Parses eCAS bytes (@Async)"
    reviewService -> db "Persists PortfolioReview & entries"

    ragSynthesis -> ragRetrieval "Retrieves candidate-constrained chunks"
    ragSynthesis -> piiGateway "Tokenizes queries & portfolio context"
    ragSynthesis -> genSvc "Generates grounded citations"
    ragSynthesis -> db "Reads latest PortfolioReview & turns"
    ragRetrieval -> embeddingSvc "Embeds query (768-dim)"
    ragRetrieval -> db "Queries pgvector + held ISINs"

    agentExec -> ragSynthesis "Calls research_funds_rag"
    agentExec -> reviewService "Stages recommendations"
    agentExec -> genSvc "Invokes tool-calling cascade"
    genSvc -> geminiApi "Calls generateContent (with cascade)" "HTTPS"
    embeddingSvc -> geminiApi "Optional Gemini embedContent" "HTTPS"
  }

  views {
    systemContext crm "SystemContext" {
      include *
      autoLayout
    }
    container crm "Containers" {
      include *
      autoLayout
    }
    component javaApi "JavaBackendComponents" {
      include *
      autoLayout
    }
  }
}
