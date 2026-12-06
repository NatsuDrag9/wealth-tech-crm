package com.wealthtech.crm.modules.portfolioreview.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

/**
 * Response returned after uploading an eCAS electronic statement.
 * Contains the S3 object key, pre-signed URL, and asynchronously created PortfolioReview ID.
 */
public record EcasUploadResponse(
        String status,
        String message,
        @JsonProperty("client_id") Long clientId,
        String filename,
        @JsonProperty("s3_key") String s3Key,
        @JsonProperty("file_url") String fileUrl,
        Long portfolioReviewId
) {}
