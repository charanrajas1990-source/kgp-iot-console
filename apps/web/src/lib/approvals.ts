import { useNavigate } from 'react-router';
import type { ApprovalDto } from '@kgp/shared';
import { t } from './strings.ts';

/** When the server answered "waiting for approval", opens that request and returns true. */
export function useApprovalSent() {
  const go = useNavigate();
  return (r: { approval?: ApprovalDto } | undefined | null): boolean => {
    if (!r?.approval) return false;
    go(`/approvals/${r.approval.id}`, { state: { flash: t('apprSent') } });
    return true;
  };
}
