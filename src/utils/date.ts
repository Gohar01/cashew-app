import { Transaction } from '../types';

/**
 * Date and Time formatters & sorters for Cashew Pro
 */

export function formatTransactionTime(createdAt?: number, timeStr?: string): string {
  if (timeStr) return timeStr;
  if (!createdAt) return '';
  const d = new Date(createdAt);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatTransactionDate(dateStr: string): string {
  if (!dateStr) return '';
  return dateStr.split(' ')[0].split('T')[0];
}

function normalizeTime24(timeStr?: string, createdAt?: number): string {
  if (timeStr) {
    const trimmed = timeStr.trim();
    const ampmMatch = trimmed.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (ampmMatch) {
      let hours = parseInt(ampmMatch[1], 10);
      const mins = ampmMatch[2];
      const period = ampmMatch[3].toUpperCase();
      if (period === 'PM' && hours < 12) hours += 12;
      if (period === 'AM' && hours === 12) hours = 0;
      return `${String(hours).padStart(2, '0')}:${mins}`;
    }
    const h24Match = trimmed.match(/^(\d{1,2}):(\d{2})/);
    if (h24Match) {
      return `${h24Match[1].padStart(2, '0')}:${h24Match[2]}`;
    }
  }
  if (createdAt) {
    const d = new Date(createdAt);
    if (!isNaN(d.getTime())) {
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
  }
  return '';
}

/**
 * Sort transactions newest-first by Date, then Time, then createdAt timestamp.
 */
export function compareTransactionsDesc(a: Transaction, b: Transaction): number {
  const dateA = formatTransactionDate(a.date);
  const dateB = formatTransactionDate(b.date);
  if (dateA !== dateB) {
    return dateB.localeCompare(dateA);
  }

  const timeA = normalizeTime24(a.time, a.createdAt);
  const timeB = normalizeTime24(b.time, b.createdAt);
  if (timeA !== timeB) {
    return timeB.localeCompare(timeA);
  }

  return (b.createdAt || 0) - (a.createdAt || 0);
}
