import {
  useMemo,
  useRef,
  useState,
  useEffect,
  type ChangeEvent,
  type ReactElement,
} from 'react';
import {
  Briefcase,
  Sparkles,
  Upload,
  FileDown,
  Loader2,
} from 'lucide-react';
import { StandardTable } from '@/components/tables';
import { MainButton } from '@/components/buttons';
import {
  useCreateSampleReviewMutation,
  useUploadEcasMutation,
} from '@/services/api/portfolioApi';
import { useAppSelector } from '@/store';
import { getActiveBaseUrl } from '@/config/backendConfig';
import { ENDPOINTS } from '@/constants/endpoints';
import { showSuccessToast, showErrorToast } from '@/utils/toastUtils';
import type { PortfolioEntry } from '@/definitions/portfolioTypes';
import { createHoldingsColumns } from './holdingsColumns';
import type { HoldingsTabProps } from './types';
import './HoldingsTab.scss';

export function HoldingsTab({
  review,
  isLoading,
  clientId,
  onSampleCreated,
}: HoldingsTabProps): ReactElement {
  const [createSampleReview, { isLoading: isCreatingSample }] = useCreateSampleReviewMutation();
  const [uploadEcas, { isLoading: isUploadingEcas }] = useUploadEcasMutation();
  const [isDownloadingSample, setIsDownloadingSample] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const accessToken = useAppSelector((state) => state.auth.accessToken);
  const columns = useMemo(() => createHoldingsColumns(), []);

  const isPendingReview = review?.status === 'PENDING';

  useEffect(() => {
    if (!isPendingReview) return undefined;
    const timer = setInterval(() => {
      onSampleCreated();
    }, 2000);
    return () => clearInterval(timer);
  }, [isPendingReview, onSampleCreated]);

  async function handleCreateSample() {
    if (!clientId) return;
    try {
      await createSampleReview(clientId).unwrap();
      onSampleCreated();
    } catch {
      // Error handled by RTK Query
    }
  }

  async function handleGenerateSampleEcas() {
    setIsDownloadingSample(true);
    try {
      const response = await fetch(
        `${getActiveBaseUrl()}/${ENDPOINTS.PORTFOLIO_ECAS_GENERATE_SAMPLE}`,
        {
          method: 'GET',
          credentials: 'include',
          headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
        },
      );
      if (!response.ok) {
        throw new Error('Failed to generate sample eCAS PDF');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `sample_ecas_${Date.now()}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      showSuccessToast('Sample eCAS PDF downloaded');
    } catch {
      showErrorToast('Failed to generate sample eCAS PDF');
    } finally {
      setIsDownloadingSample(false);
    }
  }

  async function handleEcasFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    if (!file || !clientId) return;

    try {
      await uploadEcas({ clientId, file }).unwrap();
      showSuccessToast('eCAS uploaded. Parsing holdings & embeddings in background...');
      onSampleCreated();
    } catch {
      showErrorToast('Failed to upload eCAS PDF');
    }
  }

  function renderEcasActions(): ReactElement {
    return (
      <div className="holdings-tab__actions">
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,application/pdf"
          style={{ display: 'none' }}
          onChange={handleEcasFileChange}
        />
        <MainButton
          label="Generate Sample eCAS"
          variant="secondary"
          size="md"
          icon={<FileDown size={16} />}
          iconPosition="left"
          onClick={handleGenerateSampleEcas}
          isLoading={isDownloadingSample}
        />
        <MainButton
          label="Upload eCAS PDF"
          variant="primary"
          size="md"
          icon={<Upload size={16} />}
          iconPosition="left"
          onClick={() => fileInputRef.current?.click()}
          isLoading={isUploadingEcas}
        />
      </div>
    );
  }

  const entries = useMemo(() => review?.entries ?? [], [review]);
  const hasEntries = entries.length > 0;

  if (isLoading) {
    return (
      <div className="holdings-tab">
        <div className="holdings-tab__empty-card">
          <p className="holdings-tab__empty-desc">Loading portfolio holdings...</p>
        </div>
      </div>
    );
  }

  if (isPendingReview) {
    return (
      <div className="holdings-tab">
        <div className="holdings-tab__empty-card">
          <div className="holdings-tab__empty-icon">
            <Loader2 size={28} className="animate-spin" />
          </div>
          <h2 className="holdings-tab__empty-title">
            Processing eCAS Statement...
          </h2>
          <p className="holdings-tab__empty-desc">
            Parsing mutual fund holdings from your uploaded eCAS PDF and generating portfolio
            embeddings in the background. This view will refresh automatically.
          </p>
        </div>
      </div>
    );
  }

  if (!hasEntries) {
    return (
      <div className="holdings-tab">
        <div className="holdings-tab__empty-card">
          <div className="holdings-tab__empty-icon">
            <Briefcase size={28} />
          </div>
          <h2 className="holdings-tab__empty-title">
            No Portfolio Holdings on Record
          </h2>
          <p className="holdings-tab__empty-desc">
            {review?.status === 'FAILED' && review.note
              ? review.note
              : 'Upload an eCAS PDF statement (or generate a sample eCAS PDF) to parse holdings and enable client portfolio RAG queries.'}
          </p>

          <div className="holdings-tab__empty-actions">
            {renderEcasActions()}
            <MainButton
              label="Quick Sample Portfolio"
              variant="secondary"
              size="md"
              icon={<Sparkles size={16} />}
              iconPosition="left"
              onClick={handleCreateSample}
              isLoading={isCreatingSample}
            />
          </div>
        </div>
      </div>
    );
  }

  const totalInvested = review?.totalInvested ?? 0;
  const currentValue = review?.totalCurrentValue ?? 0;
  const totalGain = review?.totalGain ?? 0;
  const gainPct = review?.gainPercentage ?? 0;
  const cagr = review?.cagr ?? 0;
  const isGainPositive = totalGain >= 0;

  return (
    <div className="holdings-tab">
      <div className="holdings-tab__toolbar">
        <span className="holdings-tab__toolbar-note">
          {review?.note || 'Parsed eCAS holdings & RAG portfolio embeddings active'}
        </span>
        {renderEcasActions()}
      </div>
      {/* Top Metrics Stat Cards */}
      <div className="holdings-tab__metrics-grid">
        <div className="holdings-tab__metric-card">
          <span className="holdings-tab__metric-label">Total Invested</span>
          <span className="holdings-tab__metric-value">
            {`₹${totalInvested.toLocaleString('en-IN')}`}
          </span>
          <span className="holdings-tab__metric-subtext">Original capital cost</span>
        </div>

        <div className="holdings-tab__metric-card">
          <span className="holdings-tab__metric-label">Current Valuation</span>
          <span className="holdings-tab__metric-value holdings-tab__metric-value--primary">
            {`₹${currentValue.toLocaleString('en-IN')}`}
          </span>
          <span className="holdings-tab__metric-subtext">Latest market value</span>
        </div>

        <div className="holdings-tab__metric-card">
          <span className="holdings-tab__metric-label">Total Return</span>
          <span
            className={`holdings-tab__metric-value ${
              isGainPositive
                ? 'holdings-tab__metric-value--positive'
                : 'holdings-tab__metric-value--negative'
            }`}
          >
            {`${isGainPositive ? '+' : ''}₹${totalGain.toLocaleString('en-IN')}`}
          </span>
          <span className="holdings-tab__metric-subtext">
            {`${isGainPositive ? '+' : ''}${gainPct.toFixed(2)}% Absolute Return`}
          </span>
        </div>

        <div className="holdings-tab__metric-card">
          <span className="holdings-tab__metric-label">Portfolio CAGR</span>
          <span className="holdings-tab__metric-value holdings-tab__metric-value--positive">
            {cagr > 0 ? `+${cagr.toFixed(1)}%` : `${cagr.toFixed(1)}%`}
          </span>
          <span className="holdings-tab__metric-subtext">Annualized compound growth</span>
        </div>
      </div>

      {/* Holdings Table */}
      <div className="holdings-tab__table-wrapper">
        <StandardTable<PortfolioEntry>
          columns={columns}
          data={entries}
          rowKey="id"
          isLoading={isLoading}
          emptyMessage="No portfolio holdings found."
        />
      </div>
    </div>
  );
}
