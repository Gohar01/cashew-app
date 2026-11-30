import { Transaction } from '../types';

/**
 * Matches a transaction against a user search query across title, note, category, wallet, and amount
 * (supporting both plain numbers like "2000" and comma-formatted numbers like "2,000").
 */
export function matchesTransactionSearch(
  tx: Transaction,
  rawQuery: string,
  categoryName?: string,
  walletName?: string
): boolean {
  const term = rawQuery.trim().toLowerCase();
  if (!term) return true;

  if (tx.title.toLowerCase().includes(term)) return true;
  if (tx.note?.toLowerCase().includes(term)) return true;
  if (categoryName?.toLowerCase().includes(term)) return true;
  if (walletName?.toLowerCase().includes(term)) return true;

  const cleanNumericTerm = term.replace(/,/g, '');
  if (cleanNumericTerm) {
    const plainAmount = tx.amount.toString();
    const fixedAmount = tx.amount.toFixed(2);
    if (plainAmount.includes(cleanNumericTerm) || fixedAmount.includes(cleanNumericTerm)) {
      return true;
    }
  }

  return false;
}
