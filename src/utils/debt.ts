import { Wallet, Transaction } from '../types';

export const KNOWN_DEBT_ACCOUNTS = new Set([
  'wal-mom',
  'wal-wife',
  'wal-wife-mom',
  'wal-rizwan-bhai',
  'wal-abdul-rehman-hdc',
  'wal-waheed-build',
  'wal-samad-czn',
  'wal-shahrukh-hdc',
  'wal-jawad-hdc',
  'wal-mulla-waqas',
  'wal-tanveer-sf',
  'wal-abdul-mannan-wb',
  'wal-hassan-bhai',
  'wal-sajid-gali',
  'wal-farhan-gali',
  'wal-fareed-chowkidar',
  'wal-shahzad',
  'wal-bilal-build-plaza',
  'wal-bilal-build',
  'wal-k-khala',
  'wal-saifullah',
  'wal-billo-chacha',
  'wal-bilal-czn',
  'wal-rahib-hdc',
  'wal-shabu-bona',
  'wal-mubeen-build',
  'wal-rehan-build',
  'wal-s-cousn',
  'wal-ali',
  'wal-sherry',
  'wal-mohsin-hdc',
  'wal-khalid-pan-wala',
  'wal-asad-pathan',
  'wal-shahid-hdc',
  'wal-s--phuppi',
  'wal-anum-u',
  'wal-affan-hdc',
  'wal-javaid-ncm',
  'wal-aman-hdc',
  'wal-rabiya-tps',
]);

/**
 * Returns true if the wallet represents a person or lent/debt contact account.
 */
export function isDebtAccount(wallet?: Wallet | null): boolean {
  if (!wallet) return false;
  if (wallet.isDebt === true) return true;
  if (KNOWN_DEBT_ACCOUNTS.has(wallet.id)) return true;
  // If it's classified as 'other' and has a negative balance or is a contact (excluding Charity)
  if (wallet.type === 'other' && wallet.id !== 'wal-charity' && (wallet.balance < 0 || KNOWN_DEBT_ACCOUNTS.has(wallet.id))) {
    return true;
  }
  return false;
}

/**
 * Returns the nature of the transfer between two wallets.
 */
export function getDebtTransferType(
  fromWallet?: Wallet | null,
  toWallet?: Wallet | null
): 'repayment' | 'loan' | 'standard' {
  const sourceIsDebt = isDebtAccount(fromWallet);
  const destIsDebt = isDebtAccount(toWallet);

  if (sourceIsDebt && !destIsDebt) return 'repayment'; // Person pays back -> Cash/Bank
  if (!sourceIsDebt && destIsDebt) return 'loan';      // Bank/Cash -> Person (Loan Given)
  return 'standard';
}

/**
 * Returns true if a transaction represents a debt / lent settlement or loan given.
 */
export function isDebtSettlementTx(tx: Transaction, wallets?: Wallet[]): boolean {
  if (tx.isDebtSettlement === true) return true;
  if (
    tx.note &&
    (tx.note.includes('[Debt Settlement]') ||
      tx.note.includes('[Loan Given]') ||
      tx.note.includes('Debt Repaid') ||
      tx.note.includes('Settled Debt') ||
      tx.note.includes('Loan'))
  ) {
    return true;
  }

  // Automatic detection based on wallet ids
  if (tx.type === 'transfer' && tx.toWalletId) {
    const fromW = wallets?.find((w) => w.id === tx.walletId);
    const toW = wallets?.find((w) => w.id === tx.toWalletId);
    const sourceIsDebt = wallets ? isDebtAccount(fromW) : KNOWN_DEBT_ACCOUNTS.has(tx.walletId);
    const destIsDebt = wallets ? isDebtAccount(toW) : KNOWN_DEBT_ACCOUNTS.has(tx.toWalletId || '');
    if (sourceIsDebt || destIsDebt) {
      return true;
    }
  }

  return false;
}

/**
 * Returns true if this expense was paid by someone else on credit (borrowed).
 */
export function isBorrowedExpenseTx(tx: Transaction): boolean {
  if (tx.isBorrowedExpense === true) return true;
  if (tx.note && (tx.note.includes('[Paid on Credit]') || tx.note.includes('[Paid by Person]'))) {
    return true;
  }
  return false;
}

/**
 * Meezan savings envelopes that can be compensated into Meezan Bank
 * (all Meezan savings envelopes except Profit).
 */
export const MEEZAN_COMPENSABLE_ENVELOPES = new Set([
  'wal-emergency-fund--mcf-',
  'wal-tbi-in-haier-tender--miacf-',
  'wal-tbi-in-dao-proptech--mfpf-',
  'wal-tbi-in-candyland-tender--kmif-',
  'wal-tbi-in-mahana-gold-fund--mgsf-',
]);

/**
 * Returns true if a transfer to a Meezan savings envelope is a compensation
 * entry that should credit Meezan Bank (wal-meezan) without increasing the envelope.
 */
export function isEnvelopeCompensationTx(tx: Transaction): boolean {
  if (tx.isEnvelopeCompensation === true) return true;
  if (tx.note && tx.note.includes('[Compensate Meezan]')) return true;
  return false;
}

/**
 * Calculates the exact balance delta this transaction has on a target wallet.
 * Positive return value means wallet balance increases.
 * Negative return value means wallet balance decreases.
 */
export function getTxBalanceDelta(
  tx: Transaction,
  targetWalletId: string,
  wallets?: Wallet[]
): number {
  const isTransfer = tx.type === 'transfer' && Boolean(tx.toWalletId);

  if (isTransfer) {
    // Compensation transfer to a Meezan savings envelope (except Profit):
    // Deducts from source (e.g. Habib Metro), credits Meezan Bank (wal-meezan) to reduce negative balance,
    // and leaves the destination envelope balance unchanged.
    if (
      isEnvelopeCompensationTx(tx) &&
      tx.toWalletId &&
      MEEZAN_COMPENSABLE_ENVELOPES.has(tx.toWalletId)
    ) {
      if (targetWalletId === tx.walletId) return -tx.amount;
      if (targetWalletId === 'wal-meezan') return tx.amount;
      return 0;
    }

    const fromW = wallets?.find((w) => w.id === tx.walletId);
    const toW = wallets?.find((w) => w.id === tx.toWalletId);
    const sourceIsDebt = wallets ? isDebtAccount(fromW) : KNOWN_DEBT_ACCOUNTS.has(tx.walletId);
    const destIsDebt = wallets ? isDebtAccount(toW) : KNOWN_DEBT_ACCOUNTS.has(tx.toWalletId || '');

    // Case A: Debt Repayment (Debtor pays back into Cash/Bank)
    // e.g. From: Mom (Debt), To: Cash (Asset)
    if (sourceIsDebt && !destIsDebt) {
      if (targetWalletId === tx.walletId) {
        // Debt is cleared towards 0 (+amount)
        return tx.amount;
      }
      if (targetWalletId === tx.toWalletId) {
        // Cash is received (+amount)
        return tx.amount;
      }
      return 0;
    }

    // Case B: Lending Money / Paying on behalf of person / Giving Loan
    // e.g. From: Meezan (Asset/Bank), To: Waheed Build (Debt/Person)
    if (!sourceIsDebt && destIsDebt) {
      if (targetWalletId === tx.walletId) {
        // Bank funds spent (-amount)
        return -tx.amount;
      }
      if (targetWalletId === tx.toWalletId) {
        // Loan balance INCREASES into negative (-amount)
        return -tx.amount;
      }
      return 0;
    }

    // Case C: Standard transfer between normal accounts (e.g. Meezan -> Cash)
    if (targetWalletId === tx.walletId) {
      return -tx.amount;
    }
    if (targetWalletId === tx.toWalletId) {
      return tx.amount;
    }
    return 0;
  }

  // Regular Income or Expense
  if (targetWalletId === tx.walletId) {
    if (tx.type === 'expense' && isBorrowedExpenseTx(tx)) {
      // Someone paid for me on credit: increases what I owe them (+amount)
      return tx.amount;
    }
    return tx.type === 'income' ? tx.amount : -tx.amount;
  }

  return 0;
}

/**
 * Returns the set of wallet IDs that have a zero balance and have not had any
 * non-deleted transaction in the last 6 months (preserving historical transactions).
 * Excludes Zakat tracker and linked parent bank accounts.
 */
export function getArchivedZeroWalletIds(
  wallets: Wallet[],
  transactions: Transaction[],
  monthsInactive = 6
): Set<string> {
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - monthsInactive);
  const cutoffStr = cutoff.toISOString().split('T')[0];

  const lastDateByWallet = new Map<string, string>();
  for (const t of transactions) {
    if (t.deletedAt || !t.date) continue;
    const prev1 = lastDateByWallet.get(t.walletId);
    if (!prev1 || t.date > prev1) lastDateByWallet.set(t.walletId, t.date);
    if (t.toWalletId) {
      const prev2 = lastDateByWallet.get(t.toWalletId);
      if (!prev2 || t.date > prev2) lastDateByWallet.set(t.toWalletId, t.date);
    }
  }

  const archived = new Set<string>();
  for (const w of wallets) {
    if (w.id === 'wal-zakat' || w.name.trim().toLowerCase() === 'zakat') continue;
    if (w.linkedAccountIds && w.linkedAccountIds.length > 0) continue;
    if (Math.abs(w.balance) >= 0.01) continue;
    const lastDate = lastDateByWallet.get(w.id);
    if (!lastDate || lastDate < cutoffStr) {
      archived.add(w.id);
    }
  }
  return archived;
}

/**
 * Returns true if a transaction was auto-imported (e.g. from Gmail Apps Script)
 * and has not yet been reviewed/saved by the user.
 */
export function isAutoReviewPending(tx: Transaction): boolean {
  const note = tx.note || '';
  if (note.includes('[Reviewed]')) return false;
  return (
    tx.id.startsWith('tx-gmail-') ||
    tx.id.startsWith('tx-sms-') ||
    note.includes('[Auto Gmail') ||
    note.includes('[Auto SMS')
  );
}

/**
 * Returns the YYYY-MM budget month for a transaction (from `[Budget: YYYY-MM]` in note,
 * falling back to the transaction's own `date` month).
 */
export function getBudgetMonth(tx: Transaction): string {
  const m = (tx.note || '').match(/\[Budget:\s*(\d{4}-\d{2})\]/i);
  if (m) return m[1];
  return (tx.date || '').slice(0, 7);
}

/**
 * Formats YYYY-MM as e.g. "Nov 2026".
 */
export function formatBudgetMonthLabel(ym: string): string {
  const [y, m] = ym.split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const idx = parseInt(m, 10) - 1;
  if (isNaN(idx) || idx < 0 || idx > 11) return ym;
  return `${months[idx]} ${y}`;
}
