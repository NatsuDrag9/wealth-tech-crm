import {
  useState,
  useMemo,
  type ReactElement,
} from 'react';
import {
  FilePlus,
  Compass,
  Bot,
  Layers,
  FileText,
  CheckCircle2,
  Clock,
  Loader2,
  History,
} from 'lucide-react';
import { StandardTable } from '@/components/tables';
import { MainButton } from '@/components/buttons';
import { useGetRecommendationsByClientQuery } from '@/services/api/portfolioApi';
import { useRunAgentMutation } from '@/services/api/agentApi';
import {
  getActiveAgentMode,
  setActiveAgentMode,
  type AgentMode,
} from '@/config/agentConfig';
import type { PortfolioRecommendation } from '@/definitions/portfolioTypes';
import type { AgentExecutionResult } from '@/definitions/agentTypes';
import { createProposalColumns } from '../ProposalDetailDrawer/proposalColumns';
import { ProposalDrawer } from '../ProposalDrawer/ProposalDrawer';
import { ProposalDetailDrawer } from '../ProposalDetailDrawer/ProposalDetailDrawer';
import { RecommendationDiffModal } from '../RecommendationDiffModal/RecommendationDiffModal';
import { AgentModeDropdown } from '../AgentModeDropdown/AgentModeDropdown';
import { useAppDispatch } from '@/store';
import { setLatestAgentResult } from '@/store/slices/agentSlice';
import type { AdvisoryTabProps } from './types';
import './AdvisoryTab.scss';

export function AdvisoryTab({
  clientId,
  latestReview,
}: AdvisoryTabProps): ReactElement {
  const dispatch = useAppDispatch();
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [selectedProposal, setSelectedProposal] = useState<PortfolioRecommendation | null>(null);
  const [proposalToEdit, setProposalToEdit] = useState<PortfolioRecommendation | null>(null);
  const [isDiffModalOpen, setIsDiffModalOpen] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [agentMode, setAgentMode] = useState<AgentMode>(() => getActiveAgentMode());
  const [agentResult, setAgentResult] = useState<AgentExecutionResult | null>(null);

  const [runAgent, { isLoading: isRunningAgent }] = useRunAgentMutation();

  const {
    data: proposals = [],
    isLoading,
    refetch,
  } = useGetRecommendationsByClientQuery(clientId, {
    skip: !clientId,
  });

  const latestProposal = useMemo(
    () => (proposals.length > 0 ? proposals[0] : null),
    [proposals],
  );

  const totalAmount = useMemo(
    () => (latestProposal?.funds || []).reduce((sum, f) => sum + (f.amount || 0), 0),
    [latestProposal],
  );

  const columns = useMemo(
    () => createProposalColumns((proposal) => setSelectedProposal(proposal)),
    [],
  );

  const hasProposals = Boolean(latestProposal);

  async function handlePerformWithAi() {
    try {
      const reviewId = latestReview?.id ? String(latestReview.id) : null;
      const result = await runAgent({
        clientId,
        portfolioReviewId: reviewId,
        flowType: 'REPLACE_FUNDS',
        agentMode,
      }).unwrap();

      setAgentResult(result);
      dispatch(setLatestAgentResult(result));
      setIsCreateOpen(true);
    } catch {
      // Handled by RTK Query
    }
  }

  function handleModeChange(mode: AgentMode) {
    setAgentMode(mode);
    setActiveAgentMode(mode);
  }

  return (
    <div className="advisory-tab">
      {/* Action Toolbar */}
      <div className="advisory-tab__toolbar">
        <div className="advisory-tab__heading">
          <h2 className="advisory-tab__title">Investment Recommendation Proposal</h2>
          <p className="advisory-tab__subtitle">
            Active strategic fund allocations, compliance validation, and branded SEBI proposals.
          </p>
        </div>

        <div className="advisory-tab__actions">
          <div className="advisory-tab__agent-controls">
            <AgentModeDropdown
              value={agentMode}
              onChange={handleModeChange}
              disabled={isRunningAgent}
              compact
            />

            <MainButton
              label={isRunningAgent ? 'Executing AI...' : 'Perform with AI'}
              variant="secondary"
              size="md"
              icon={<Bot size={16} />}
              iconPosition="left"
              onClick={handlePerformWithAi}
              disabled={isRunningAgent}
              isLoading={isRunningAgent}
            />
          </div>

          <MainButton
            label="New Recommendation"
            variant="primary"
            size="md"
            icon={<FilePlus size={16} />}
            iconPosition="left"
            onClick={() => {
              setAgentResult(null);
              setIsCreateOpen(true);
            }}
          />
        </div>
      </div>

      {/* Proposals View: Empty State vs Latest Proposal Card */}
      {!hasProposals && !isLoading ? (
        <div className="advisory-tab__empty-card">
          <div className="advisory-tab__empty-icon">
            <Compass size={28} />
          </div>
          <h3 className="advisory-tab__empty-title">
            No Recommendations Generated Yet
          </h3>
          <p className="advisory-tab__empty-desc">
            No forward-looking investment proposals have been constructed for this client yet.
            Launch the proposal builder to replace underperforming holdings or allocate
            fresh capital.
          </p>

          <MainButton
            label="Create Recommendation Proposal"
            variant="primary"
            size="md"
            icon={<FilePlus size={16} />}
            iconPosition="left"
            onClick={() => setIsCreateOpen(true)}
          />
        </div>
      ) : latestProposal ? (
        <div className="advisory-tab__active-proposal-card">
          <div className="advisory-tab__proposal-card-header">
            <div className="advisory-tab__proposal-meta">
              <div className="advisory-tab__proposal-ref">
                <span className="advisory-tab__active-tag">Active Recommendation</span>
                <strong className="advisory-tab__proposal-id">
                  {`#${latestProposal.id.toString().slice(-8).toUpperCase()}`}
                </strong>
              </div>
              <div className="advisory-tab__proposal-subtext">
                <span className="advisory-tab__flow-tag">
                  {latestProposal.flowType === 'REPLACE_FUNDS' ? 'Replace Funds Flow' : 'New Portfolio Flow'}
                </span>
                <span>•</span>
                <span>
                  {`Created on ${new Date(latestProposal.createdAt).toLocaleDateString('en-IN', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                  })}`}
                </span>
              </div>
            </div>

            {/* Status Pill */}
            <div className="advisory-tab__status-wrapper">
              {latestProposal.status === 'PDF_GENERATED' ? (
                <span className="advisory-tab__status-badge advisory-tab__status-badge--ready">
                  <CheckCircle2 size={14} />
                  <span>Approved • PDF Ready</span>
                </span>
              ) : latestProposal.status === 'GENERATING' ? (
                <span className="advisory-tab__status-badge advisory-tab__status-badge--generating">
                  <Loader2 size={14} className="crm-spin" />
                  <span>Generating PDF...</span>
                </span>
              ) : (
                <span className="advisory-tab__status-badge advisory-tab__status-badge--saved">
                  <Clock size={14} />
                  <span>Unapproved Draft (Pending RM Sign-Off)</span>
                </span>
              )}
            </div>
          </div>

          {/* Metric Summary Cards */}
          <div className="advisory-tab__metrics-row">
            <div className="advisory-tab__metric-item">
              <span className="advisory-tab__metric-label">Recommended Capital</span>
              <span className="advisory-tab__metric-val">{`₹${totalAmount.toLocaleString('en-IN')}`}</span>
              <span className="advisory-tab__metric-sub">Total reallocation amount</span>
            </div>
            <div className="advisory-tab__metric-item">
              <span className="advisory-tab__metric-label">Target Schemes</span>
              <span className="advisory-tab__metric-val">{`${latestProposal.funds.length} Funds`}</span>
              <span className="advisory-tab__metric-sub">SEBI-approved replacements</span>
            </div>
            <div className="advisory-tab__metric-item">
              <span className="advisory-tab__metric-label">Suitability Category</span>
              <span className="advisory-tab__metric-val advisory-tab__metric-val--primary">
                {latestProposal.investorCategory || 'MODERATE'}
              </span>
              <span className="advisory-tab__metric-sub">Client risk match</span>
            </div>
          </div>

          {/* Allocation Breakdown */}
          <div className="advisory-tab__funds-preview">
            <h4 className="advisory-tab__funds-title">
              {`Proposed Scheme Allocations (${latestProposal.funds.length})`}
            </h4>
            <div className="advisory-tab__funds-list">
              {latestProposal.funds.map((f, idx) => (
                <div key={f.id || idx} className="advisory-tab__fund-row">
                  <div className="advisory-tab__fund-details">
                    <span className="advisory-tab__fund-name">
                      {f.eligibleFund?.fundName || 'Mutual Fund Scheme'}
                    </span>
                    <span className="advisory-tab__fund-sub">
                      {`ISIN: ${f.eligibleFund?.isin || 'N/A'}${
                        f.replacesEntryId ? ' • Replaces sold holding' : ''
                      }`}
                    </span>
                  </div>
                  <span className="advisory-tab__fund-amount">
                    {`₹${Number(f.amount).toLocaleString('en-IN')}`}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Actions Bar */}
          <div className="advisory-tab__card-actions">
            <MainButton
              label="Compare Allocation Diff"
              variant="secondary"
              size="md"
              icon={<Layers size={16} />}
              iconPosition="left"
              onClick={() => setIsDiffModalOpen(true)}
            />
            <MainButton
              label="Review & Generate PDF"
              variant="primary"
              size="md"
              icon={<FileText size={16} />}
              iconPosition="left"
              onClick={() => setSelectedProposal(latestProposal)}
            />
          </div>

          {/* Optional Proposal History Drawer Link (if older ones exist) */}
          {proposals.length > 1 ? (
            <div className="advisory-tab__history-section">
              <button
                type="button"
                className="advisory-tab__history-btn"
                onClick={() => setShowHistory((prev) => !prev)}
              >
                <History size={14} />
                <span>
                  {showHistory
                    ? 'Hide Proposal History'
                    : `View Previous Proposals (${proposals.length - 1} archived)`}
                </span>
              </button>

              {showHistory ? (
                <div className="advisory-tab__history-table">
                  <StandardTable<PortfolioRecommendation>
                    columns={columns}
                    data={proposals.slice(1)}
                    rowKey="id"
                    isLoading={isLoading}
                    emptyMessage="No previous proposals."
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Slide-over Drawers & Modals */}
      <ProposalDrawer
        isOpen={isCreateOpen}
        onClose={() => {
          setIsCreateOpen(false);
          setAgentResult(null);
          setProposalToEdit(null);
        }}
        clientId={clientId}
        latestReview={latestReview}
        onSuccess={() => refetch()}
        stagedRecommendation={agentResult?.stagedRecommendation ?? proposalToEdit}
        recommendationDraft={agentResult?.recommendationDraft}
      />

      <ProposalDetailDrawer
        isOpen={Boolean(selectedProposal)}
        onClose={() => setSelectedProposal(null)}
        proposalId={selectedProposal?.id ?? null}
        clientId={clientId}
        latestReview={latestReview}
      />

      <RecommendationDiffModal
        isOpen={isDiffModalOpen}
        onClose={() => setIsDiffModalOpen(false)}
        clientId={clientId}
        proposal={latestProposal}
        latestReview={latestReview}
        onEditProposal={
          latestProposal && latestProposal.status !== 'PDF_GENERATED'
            ? () => {
              setIsDiffModalOpen(false);
              setProposalToEdit(latestProposal);
              setIsCreateOpen(true);
            }
            : undefined
        }
      />
    </div>
  );
}
