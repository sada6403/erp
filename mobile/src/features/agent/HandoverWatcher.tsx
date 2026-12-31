import React, { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { cashApi } from '@/api/endpoints';
import { buildHandoverVoucherText } from '@/features/agent/receipt';
import { ReceiptModal } from '@/features/agent/components';
import { HandoverSuccessModal } from '@/features/agent/CashParts';
import { useAgentCash } from '@/features/agent/cashHooks';
import { useCompany } from '@/features/common/hooks';
import { qk } from '@/query/keys';
import { useHandoverSeen } from '@/store/handoverSeenStore';
import type { HandoverDetailDto } from '@contracts/cash';

/**
 * Mounted once in the agent layout. While a request waits for the manager the cash query polls; the moment the manager accepts, "Handover successful"
 * pops up wherever the agent is (once per handover: the last one shown is remembered on the phone). The first time ever it only remembers the newest
 * accepted handover, so old history never pops up.
 */
export function HandoverWatcher() {
  const cash = useAgentCash();
  const company = useCompany();
  const qc = useQueryClient();
  const seen = useHandoverSeen();
  const [shown, setShown] = useState<HandoverDetailDto | null>(null);
  const [voucher, setVoucher] = useState(false);
  const busy = useRef(false);
  const latest = cash.data?.last_accepted_id ?? null;

  useEffect(() => {
    if (!cash.data) return;
    if (seen.lastId === undefined) { seen.set(latest); return; } // first run on this phone: nothing to announce
    if (!latest || latest === seen.lastId || busy.current) return;
    busy.current = true;
    void qc.fetchQuery({ queryKey: qk.agent.handover(latest), queryFn: () => cashApi.detail(latest) })
      .then((d) => { setShown(d); seen.set(latest); })
      .catch(() => undefined)
      .finally(() => { busy.current = false; });
  }, [cash.data, latest, seen, qc]);

  if (!shown) return null;
  return (
    <>
      <HandoverSuccessModal visible={!voucher} amount={shown.amount} manager={shown.decided_by_name ?? ''} voucher={shown.voucher_no ?? ''} onVoucher={() => setVoucher(true)} onClose={() => setShown(null)} />
      {shown.voucher ? <ReceiptModal visible={voucher} text={buildHandoverVoucherText(shown.voucher, company)} onClose={() => { setVoucher(false); setShown(null); }} /> : null}
    </>
  );
}
