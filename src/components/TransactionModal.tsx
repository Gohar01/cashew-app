import React, { useState, useEffect, useMemo } from 'react';
import { X, Check, ArrowRightLeft } from 'lucide-react';
import { Transaction, Category, Wallet, TransactionType } from '../types';
import {
  isDebtAccount,
  isDebtSettlementTx,
  getDebtTransferType,
  MEEZAN_COMPENSABLE_ENVELOPES,
  isEnvelopeCompensationTx,
  getArchivedZeroWalletIds,
  isAutoReviewPending,
} from '../utils/debt';
import { SearchableSelect, SearchableSelectOption } from './SearchableSelect';

interface TransactionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (tx: Partial<Transaction>) => void;
  editingTransaction?: Transaction | null;
  defaultWalletId?: string;
  categories: Category[];
  wallets: Wallet[];
  transactions?: Transaction[];
  currencySymbol: string;
}

export const TransactionModal: React.FC<TransactionModalProps> = ({
  isOpen,
  onClose,
  onSave,
  editingTransaction,
  defaultWalletId,
  categories,
  wallets,
  transactions = [],
  currencySymbol,
}) => {
  const [type, setType] = useState<TransactionType>('expense');
  const [title, setTitle] = useState('');
  const [showTitleSuggestions, setShowTitleSuggestions] = useState(false);
  const [highlightedSuggestionIdx, setHighlightedSuggestionIdx] = useState(-1);
  const [amount, setAmount] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [walletId, setWalletId] = useState('');
  const [toWalletId, setToWalletId] = useState('');
  const [isDebtSettlement, setIsDebtSettlement] = useState(false);
  const [date, setDate] = useState(new Date().toISOString().split('T')[0]);
  const [time, setTime] = useState(() => {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  });
  const [note, setNote] = useState('');
  const [budgetMonth, setBudgetMonth] = useState('');
  const [isBorrowed, setIsBorrowed] = useState(false);
  const [isEnvelopeComp, setIsEnvelopeComp] = useState(false);

  useEffect(() => {
    if (!isOpen) return;

    if (editingTransaction) {
      setType(editingTransaction.type);
      setTitle(editingTransaction.title);
      setAmount(editingTransaction.amount.toString());
      setCategoryId(editingTransaction.categoryId);
      setWalletId(editingTransaction.walletId);
      setToWalletId(editingTransaction.toWalletId || '');
      setIsDebtSettlement(isDebtSettlementTx(editingTransaction));
      setIsBorrowed(Boolean(editingTransaction.isBorrowedExpense || editingTransaction.note?.includes('[Paid on Credit]')));
      setIsEnvelopeComp(isEnvelopeCompensationTx(editingTransaction));
      setDate(editingTransaction.date);
      if (editingTransaction.time) {
        setTime(editingTransaction.time.slice(0, 5));
      } else if (editingTransaction.createdAt) {
        const d = new Date(editingTransaction.createdAt);
        setTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
      }
      setNote(editingTransaction.note || '');
      const bmMatch = (editingTransaction.note || '').match(/\[Budget:\s*(\d{4}-\d{2})\]/i);
      setBudgetMonth(bmMatch ? bmMatch[1] : '');
    } else {
      setType('expense');
      setTitle('');
      setAmount('');
      const defaultCat = categories.find((c) => c.type === 'expense');
      setCategoryId(defaultCat ? defaultCat.id : (categories[0]?.id || ''));
      const initialWalletId = defaultWalletId || wallets[0]?.id || '';
      setWalletId(initialWalletId);
      const otherWallet = wallets.find((w) => w.id !== initialWalletId);
      const initialToId = otherWallet?.id || wallets[1]?.id || '';
      setToWalletId(initialToId);
      setIsDebtSettlement(
        isDebtAccount(wallets.find((w) => w.id === initialWalletId)) ||
        isDebtAccount(otherWallet)
      );
      setIsBorrowed(false);
      setIsEnvelopeComp(false);
      setDate(new Date().toISOString().split('T')[0]);
      const now = new Date();
      setTime(`${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`);
      setNote('');
      setBudgetMonth('');
    }
  }, [isOpen, editingTransaction, defaultWalletId]);

  const fromWallet = wallets.find((w) => w.id === walletId);
  const toWallet = wallets.find((w) => w.id === toWalletId);
  const debtType = getDebtTransferType(fromWallet, toWallet);

  const filteredCategories = categories.filter(
    (c) => c.type === (type === 'income' ? 'income' : 'expense') || c.id === 'cat-balance-correction'
  );
  const selectedCategory = categories.find((c) => c.id === categoryId) || filteredCategories[0];

  const categoryOptions = useMemo<SearchableSelectOption[]>(() => {
    return filteredCategories.map((c) => ({
      value: c.id,
      label: c.name,
      icon: c.icon,
      color: c.color,
    }));
  }, [filteredCategories]);

  const archivedWalletIds = useMemo(
    () => getArchivedZeroWalletIds(wallets, transactions),
    [wallets, transactions]
  );

  const walletOptions = useMemo<SearchableSelectOption[]>(() => {
    return wallets.map((w) => {
      const isArchived = archivedWalletIds.has(w.id);
      const isEditedWallet =
        editingTransaction?.walletId === w.id || editingTransaction?.toWalletId === w.id;
      return {
        value: w.id,
        label: w.name,
        subLabel: isArchived
          ? `Archived · ${currencySymbol}0`
          : `${currencySymbol}${w.balance.toLocaleString('en-US', {
              minimumFractionDigits: 0,
              maximumFractionDigits: 0,
            })}`,
        icon: w.icon || 'Wallet',
        color: w.color,
        hiddenUntilSearch: isArchived && !isEditedWallet,
      };
    });
  }, [wallets, currencySymbol, archivedWalletIds, editingTransaction]);

  const toWalletOptions = useMemo<SearchableSelectOption[]>(() => {
    return walletOptions.map((opt) => ({
      ...opt,
      disabled: opt.value === walletId,
    }));
  }, [walletOptions, walletId]);

  const uniqueTitleEntries = useMemo(() => {
    const map = new Map<string, { title: string; count: number; types: Set<TransactionType>; lastDate: string }>();
    for (const t of transactions) {
      if (t.deletedAt) continue;
      const raw = (t.title || '').trim();
      if (!raw) continue;
      const key = raw.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
        existing.types.add(t.type);
        if ((t.date || '') >= existing.lastDate) {
          existing.title = raw;
          existing.lastDate = t.date || '';
        }
      } else {
        map.set(key, {
          title: raw,
          count: 1,
          types: new Set([t.type]),
          lastDate: t.date || '',
        });
      }
    }
    return Array.from(map.values());
  }, [transactions]);

  const titleSuggestions = useMemo(() => {
    const q = title.trim().toLowerCase();
    if (!q) return [];
    const words = q.split(/\s+/).filter(Boolean);
    return uniqueTitleEntries
      .filter((entry) => {
        const lower = entry.title.toLowerCase();
        if (lower === q) return false;
        return words.every((w) => lower.includes(w));
      })
      .sort((a, b) => {
        const aSameType = a.types.has(type) ? 1 : 0;
        const bSameType = b.types.has(type) ? 1 : 0;
        if (aSameType !== bSameType) return bSameType - aSameType;
        const aStarts = a.title.toLowerCase().startsWith(q) ? 1 : 0;
        const bStarts = b.title.toLowerCase().startsWith(q) ? 1 : 0;
        if (aStarts !== bStarts) return bStarts - aStarts;
        if (a.count !== b.count) return b.count - a.count;
        return b.lastDate.localeCompare(a.lastDate);
      })
      .slice(0, 8);
  }, [uniqueTitleEntries, title, type]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount <= 0) return;

    if (type === 'transfer') {
      if (!toWalletId || walletId === toWalletId) {
        alert('Please select two different accounts for the transfer (From and To).');
        return;
      }
    }

    let createdTimestamp = editingTransaction?.createdAt || Date.now();
    if (date && time) {
      const [h, m] = time.split(':');
      const dt = new Date(date);
      if (!isNaN(dt.getTime())) {
        dt.setHours(parseInt(h || '0', 10), parseInt(m || '0', 10), 0, 0);
        createdTimestamp = dt.getTime();
      }
    }

    const isCompensating = type === 'transfer' && MEEZAN_COMPENSABLE_ENVELOPES.has(toWalletId) && isEnvelopeComp;

    const transferCategory = categories.find((c) => c.id === 'cat-balance-correction') || categories[0];
    const activeCategory = type === 'transfer' ? transferCategory : selectedCategory;
    const defaultTitle = type === 'transfer'
      ? isCompensating
        ? `Compensate ${toWallet?.name || 'Envelope'}`
        : `${fromWallet?.name || 'Account'} → ${toWallet?.name || 'Account'}`
      : (selectedCategory?.name || 'Untitled');

    const finalTitle = title.trim() || defaultTitle;
    let finalNote = note.trim();
    if (type === 'transfer') {
      if (isCompensating) {
        const cleanNote = finalNote.replace(/\[Compensate Meezan\]\s*/g, '').trim();
        const defaultNote = `[Compensate Meezan]\nTransferred Balance\n${fromWallet?.name} → Meezan`;
        finalNote = cleanNote ? `[Compensate Meezan] ${cleanNote}` : defaultNote;
      } else {
        finalNote = finalNote.replace(/\[Compensate Meezan\]\s*/g, '').trim();
        if (debtType === 'loan') {
          const defaultNote = `[Loan Given]\nTransferred Balance\n${fromWallet?.name} → ${toWallet?.name}`;
          finalNote = finalNote ? (finalNote.includes('[Loan Given]') ? finalNote : `[Loan Given] ${finalNote}`) : defaultNote;
        } else if (debtType === 'repayment') {
          const defaultNote = `[Debt Settlement]\nTransferred Balance\n${fromWallet?.name} → ${toWallet?.name}`;
          finalNote = finalNote ? (finalNote.includes('[Debt Settlement]') ? finalNote : `[Debt Settlement] ${finalNote}`) : defaultNote;
        } else {
          const defaultNote = `Transferred Balance\n${fromWallet?.name} → ${toWallet?.name}`;
          finalNote = finalNote || defaultNote;
        }
      }
    }

    if (type === 'expense' && isBorrowed) {
      if (!finalNote.includes('[Paid on Credit]')) {
        finalNote = finalNote ? `[Paid on Credit] ${finalNote}` : `[Paid on Credit] Paid by ${fromWallet?.name || 'person'}`;
      }
    } else {
      finalNote = finalNote
        .replace(/\[Paid on Credit\]\s*/g, '')
        .replace(/^Paid by [^\r\n]+$/i, '')
        .trim();
    }

    if (editingTransaction && isAutoReviewPending(editingTransaction) && !finalNote.includes('[Reviewed]')) {
      finalNote = finalNote ? `${finalNote} [Reviewed]` : '[Reviewed]';
    }

    finalNote = finalNote.replace(/\s*\[Budget:\s*\d{4}-\d{2}\]/gi, '').trim();
    if (budgetMonth && budgetMonth !== date.slice(0, 7)) {
      finalNote = finalNote ? `${finalNote} [Budget: ${budgetMonth}]` : `[Budget: ${budgetMonth}]`;
    }

    onSave({
      id: editingTransaction ? editingTransaction.id : undefined,
      type,
      title: finalTitle,
      amount: numAmount,
      categoryId: activeCategory?.id || 'cat-balance-correction',
      walletId: walletId || wallets[0]?.id || 'wal-main',
      toWalletId: type === 'transfer' ? toWalletId : undefined,
      date,
      time,
      createdAt: createdTimestamp,
      note: finalNote,
      isDebtSettlement: type === 'transfer' ? (debtType !== 'standard') : false,
      isBorrowedExpense: type === 'expense' ? isBorrowed : false,
      isEnvelopeCompensation: isCompensating,
    });
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="bg-white rounded-3xl max-w-md w-full shadow-2xl border border-slate-100 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
          <h3 className="font-bold text-slate-900 text-base sm:text-lg">
            {editingTransaction ? 'Edit Transaction' : 'New Transaction'}
          </h3>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-600 rounded-full hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X size={20} />
          </button>
        </div>

        {/* Form Container */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
          {/* Scrollable Form Body */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-3.5">
            {/* Type Toggle Pills */}
            <div className="grid grid-cols-3 p-1 bg-slate-100 rounded-2xl text-xs font-bold gap-1">
            <button
              type="button"
              onClick={() => {
                setType('expense');
                const cat = categories.find((c) => c.type === 'expense');
                if (cat) setCategoryId(cat.id);
              }}
              className={`py-2 rounded-xl transition-all cursor-pointer ${
                type === 'expense'
                  ? 'bg-rose-500 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Expense
            </button>
            <button
              type="button"
              onClick={() => {
                setType('income');
                const cat = categories.find((c) => c.type === 'income');
                if (cat) setCategoryId(cat.id);
              }}
              className={`py-2 rounded-xl transition-all cursor-pointer ${
                type === 'income'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Income
            </button>
            <button
              type="button"
              onClick={() => {
                setType('transfer');
                if (!toWalletId || toWalletId === walletId) {
                  const otherWallet = wallets.find((w) => w.id !== walletId);
                  if (otherWallet) setToWalletId(otherWallet.id);
                }
              }}
              className={`py-2 rounded-xl transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                type === 'transfer'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ArrowRightLeft size={13} strokeWidth={2.5} />
              <span>Transfer</span>
            </button>
          </div>

          {/* Amount Input */}
          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
              {type === 'transfer' ? 'Transfer Amount' : 'Amount'} ({currencySymbol})
            </label>
            <div className="relative">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-xl font-bold text-slate-400">
                {currencySymbol}
              </span>
              <input
                type="number"
                step="0.01"
                required
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full text-2xl font-black pl-10 pr-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:outline-hidden focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500"
                autoFocus
              />
            </div>
          </div>

          {/* Account / Category Selection */}
          {type === 'transfer' ? (
            <div className="space-y-2.5 p-3.5 bg-indigo-50/70 border border-indigo-100 rounded-2xl">
              <div className="flex items-center justify-between text-[11px] font-black text-indigo-900 uppercase tracking-wider">
                <span>Transfer Routing</span>
                <span className="text-indigo-600 font-semibold normal-case">
                  {isDebtSettlement ? 'Debt / Lent Settlement' : 'Deducts from source, adds to destination'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <SearchableSelect
                  label="From Account"
                  options={walletOptions}
                  value={walletId}
                  onChange={(newFrom) => {
                    setWalletId(newFrom);
                    if (toWalletId === newFrom) {
                      const alt = wallets.find((w) => w.id !== newFrom);
                      if (alt) setToWalletId(alt.id);
                    }
                  }}
                  placeholder="Select source account..."
                  searchPlaceholder="Search account / wallet..."
                  buttonClassName="bg-white border-indigo-200"
                />

                <SearchableSelect
                  label="To Account"
                  options={toWalletOptions}
                  value={toWalletId}
                  onChange={setToWalletId}
                  placeholder="Select destination account..."
                  searchPlaceholder="Search account / wallet..."
                  buttonClassName="bg-white border-indigo-200"
                />
              </div>

              {/* Debt / Loan Routing Information Card */}
              <div
                className={`p-2.5 rounded-xl border transition-all ${
                  debtType === 'loan'
                    ? 'bg-purple-50/90 border-purple-200 text-purple-950'
                    : debtType === 'repayment'
                    ? 'bg-emerald-50/90 border-emerald-200 text-emerald-950'
                    : 'bg-white/80 border-indigo-100 text-slate-700'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-base shrink-0">
                    {debtType === 'loan' ? '💸' : debtType === 'repayment' ? '🤝' : '⇄'}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold">
                        {debtType === 'loan'
                          ? 'Giving Loan / Lending Money'
                          : debtType === 'repayment'
                          ? 'Loan Repayment Received'
                          : 'Account Transfer'}
                      </span>
                      {debtType !== 'standard' && (
                        <span
                          className={`text-[9px] text-white font-extrabold px-1.5 py-0.5 rounded-md uppercase tracking-wider ${
                            debtType === 'loan' ? 'bg-purple-600' : 'bg-emerald-600'
                          }`}
                        >
                          {debtType === 'loan' ? 'LOAN GIVEN' : 'SETTLEMENT'}
                        </span>
                      )}
                    </div>
                    <p className="text-[10px] text-slate-600 truncate mt-0.5">
                      {debtType === 'loan'
                        ? `Deducts from ${fromWallet?.name || 'Bank'} and increases ${toWallet?.name || 'Contact'}'s loan balance (more negative)`
                        : debtType === 'repayment'
                        ? `Receives into ${toWallet?.name || 'Account'} and settles ${fromWallet?.name || 'Contact'}'s debt towards Rs 0`
                        : `Transfers funds directly from ${fromWallet?.name || 'Source'} to ${toWallet?.name || 'Destination'}`}
                    </p>
                  </div>
                </div>
              </div>

              {/* Compensate Meezan Bank Toggle (for Meezan savings envelopes except Profit) */}
              {MEEZAN_COMPENSABLE_ENVELOPES.has(toWalletId) && (
                <div
                  className={`p-2.5 rounded-xl border transition-all ${
                    isEnvelopeComp
                      ? 'bg-emerald-50/95 border-emerald-300 text-emerald-950 shadow-2xs'
                      : 'bg-white/90 border-indigo-200 text-slate-700'
                  }`}
                >
                  <label className="flex items-start gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={isEnvelopeComp}
                      onChange={(e) => setIsEnvelopeComp(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded-md border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-bold text-slate-900">
                          Compensate Meezan Bank (reduce Meezan negative balance)
                        </span>
                        {isEnvelopeComp && (
                          <span className="text-[9px] bg-emerald-600 text-white font-black px-1.5 py-0.5 rounded-md uppercase tracking-wider">
                            MEEZAN +
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-slate-600 mt-0.5 leading-snug">
                        {isEnvelopeComp
                          ? `Deducts ${currencySymbol}${amount || '0'} from ${fromWallet?.name || 'Source'} and adds +${currencySymbol}${amount || '0'} to Meezan Bank. ${toWallet?.name || 'Envelope'} stays unchanged.`
                          : `Normal transfer: adds +${currencySymbol}${amount || '0'} to ${toWallet?.name || 'Envelope'}.`}
                      </p>
                    </div>
                  </label>
                </div>
              )}
            </div>
          ) : (
            /* Category & Wallet Dropdowns */
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <SearchableSelect
                label="Category"
                options={categoryOptions}
                value={categoryId}
                onChange={setCategoryId}
                placeholder="Select category..."
                searchPlaceholder="Search category..."
              />

              <SearchableSelect
                label="Account / Wallet"
                options={walletOptions}
                value={walletId}
                onChange={setWalletId}
                placeholder="Select account..."
                searchPlaceholder="Search account / wallet..."
              />
            </div>
          )}

          {/* Paid By Someone Else / Borrowed Expense Toggle */}
          {type === 'expense' && (
            <div
              className={`p-3 rounded-2xl border transition-all ${
                isBorrowed
                  ? 'bg-amber-50/90 border-amber-300 text-amber-950 shadow-xs'
                  : 'bg-slate-50 border-slate-200/80 text-slate-700'
              }`}
            >
              <label className="flex items-start gap-3 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={isBorrowed}
                  onChange={(e) => setIsBorrowed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded-md border-slate-300 text-amber-600 focus:ring-amber-500 cursor-pointer"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-bold text-slate-900">
                      Paid by {fromWallet?.name || 'them'} (I have to pay back later)
                    </span>
                    {isBorrowed && (
                      <span className="text-[9px] bg-amber-600 text-white font-black px-1.5 py-0.5 rounded-md uppercase tracking-wider">
                        DEBT INCREASES
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">
                    {isBorrowed
                      ? `Records expense under ${selectedCategory?.name || 'category'} AND increases what you owe ${fromWallet?.name || 'them'} (+${currencySymbol}${amount || '0'})`
                      : `Normal expense (deducts from ${fromWallet?.name || 'wallet'})`}
                  </p>
                </div>
              </label>
            </div>
          )}

          {/* Title Input */}
          <div className="relative">
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                Title / Description
              </label>
              <span className="text-[11px] font-semibold text-slate-400">
                Optional
              </span>
            </div>
            <input
              type="text"
              placeholder={
                type === 'transfer'
                  ? `e.g. ${fromWallet?.name || 'From'} → ${toWallet?.name || 'To'}`
                  : selectedCategory
                  ? `e.g. ${selectedCategory.name}`
                  : "e.g. Trader Joe's, Gas, Salary"
              }
              value={title}
              onFocus={() => setShowTitleSuggestions(true)}
              onBlur={() => setTimeout(() => setShowTitleSuggestions(false), 120)}
              onChange={(e) => {
                setTitle(e.target.value);
                setShowTitleSuggestions(true);
                setHighlightedSuggestionIdx(-1);
              }}
              onKeyDown={(e) => {
                if (!showTitleSuggestions || titleSuggestions.length === 0) return;
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setHighlightedSuggestionIdx((prev) => (prev + 1) % titleSuggestions.length);
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setHighlightedSuggestionIdx((prev) => (prev <= 0 ? titleSuggestions.length - 1 : prev - 1));
                } else if (e.key === 'Enter' && highlightedSuggestionIdx >= 0) {
                  e.preventDefault();
                  setTitle(titleSuggestions[highlightedSuggestionIdx].title);
                  setShowTitleSuggestions(false);
                  setHighlightedSuggestionIdx(-1);
                } else if (e.key === 'Escape') {
                  setShowTitleSuggestions(false);
                  setHighlightedSuggestionIdx(-1);
                }
              }}
              className="w-full text-sm font-semibold px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500"
              autoComplete="off"
            />

            {showTitleSuggestions && titleSuggestions.length > 0 && (
              <div className="absolute z-30 left-0 right-0 mt-1.5 bg-white border border-slate-200 rounded-xl shadow-lg max-h-52 overflow-y-auto py-1">
                {titleSuggestions.map((s, idx) => (
                  <button
                    key={s.title}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setTitle(s.title);
                      setShowTitleSuggestions(false);
                      setHighlightedSuggestionIdx(-1);
                    }}
                    className={`w-full text-left px-3.5 py-2 text-sm flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      idx === highlightedSuggestionIdx
                        ? 'bg-amber-50 text-amber-900 font-bold'
                        : 'text-slate-700 hover:bg-slate-50 font-medium'
                    }`}
                  >
                    <span className="truncate">{s.title}</span>
                    {s.count > 1 && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-500 shrink-0">
                        {s.count}x
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Date, Time & Budget Month */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                Date
              </label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full text-xs font-semibold px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden cursor-pointer"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                Time
              </label>
              <input
                type="time"
                required
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className="w-full text-xs font-semibold px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden cursor-pointer"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Budget Month
                </label>
                {budgetMonth && budgetMonth !== date.slice(0, 7) && (
                  <button
                    type="button"
                    onClick={() => setBudgetMonth('')}
                    className="text-[10px] font-bold text-indigo-600 hover:text-indigo-700 cursor-pointer"
                  >
                    Reset
                  </button>
                )}
              </div>
              <input
                type="month"
                value={budgetMonth || date.slice(0, 7)}
                onChange={(e) => setBudgetMonth(e.target.value)}
                className="w-full text-xs font-semibold px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden cursor-pointer"
              />
            </div>
          </div>

          {/* Optional Note (Multiline) */}
          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
              Optional Note
            </label>
            <textarea
              rows={3}
              placeholder="Add details, multiline notes, reference numbers..."
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full text-xs font-medium px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 resize-y"
            />
          </div>

          </div>

          {/* Sticky Docked Action Buttons */}
          <div className="p-3.5 sm:px-6 sm:py-3.5 border-t border-slate-100 bg-white/95 backdrop-blur-xs flex items-center justify-end gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl font-bold text-xs text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className={`flex items-center gap-1.5 px-5 py-2.5 rounded-xl font-bold text-xs text-white shadow-sm transition-all cursor-pointer ${
                type === 'transfer'
                  ? debtType === 'loan'
                    ? 'bg-purple-600 hover:bg-purple-700'
                    : debtType === 'repayment'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-indigo-600 hover:bg-indigo-700'
                  : 'bg-amber-500 hover:bg-amber-600'
              }`}
            >
              <Check size={16} strokeWidth={2.5} />
              <span>
                {editingTransaction
                  ? 'Update Entry'
                  : type === 'transfer'
                  ? debtType === 'loan'
                    ? 'Give Loan & Transfer'
                    : debtType === 'repayment'
                    ? 'Settle Debt & Transfer'
                    : 'Transfer Funds'
                  : 'Save Entry'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
