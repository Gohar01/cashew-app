/**
 * Cashew Pro — Gmail Bank Alert Auto-Sync (Google Apps Script)
 *
 * Automatically parses transaction alert emails from:
 *  - Meezan Bank (no-reply@meezanbank.com) -> wal-meezan
 *  - Habib Metropolitan Bank (eService@habibmetro.com) -> wal-habib-metropolitan
 *  - NayaPay (service@nayapay.com) -> wal-nayapay
 *  - EasyPaisa (e.statement@telenorbank.pk) -> wal-easypaisa
 *  - PSO Fuel Card (cardalerts@psofuelink.com, .xlsx attachment) -> wal-pso-fuel-card
 *
 * Setup:
 *  1. Open https://script.google.com and create a New Project.
 *  2. Paste this entire file into Code.gs and Save.
 *  3. Run `syncBankEmails()` once to grant Gmail + UrlFetch permissions.
 *  4. Click Triggers (clock icon) -> Add Trigger:
 *     - Function: syncBankEmails
 *     - Event source: Time-driven
 *     - Type: Minutes timer -> Every 5 minutes (or 10 minutes)
 */

const SUPABASE_URL = 'https://cngomgzuejxjxuqwlset.supabase.co';
const SUPABASE_KEY = 'sb_publishable_HQgfABLoFk0hQY3ZI_pHzw_Di-jbEI8';
const SYNCED_LABEL_NAME = 'Cashew-Synced';
const SMS_WEBHOOK_SECRET = 'cashew-sms-2026';

// Only process emails on or after this date so old November/earlier emails are skipped
const MIN_SYNC_DATE = '2026-12-01';

function syncBankEmails() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const label = getOrCreateLabel_(SYNCED_LABEL_NAME);
    const query =
      '(from:no-reply@meezanbank.com OR from:eService@habibmetro.com OR from:service@nayapay.com OR from:e.statement@telenorbank.pk OR from:cardalerts@psofuelink.com OR from:noreply@almeezangroup.com) ' +
      '-label:' + SYNCED_LABEL_NAME + ' ' +
      '-subject:"Login Alert" -subject:"Log In Alert" after:' + MIN_SYNC_DATE;

    const threads = GmailApp.search(query, 0, 50);
    if (threads.length === 0) return;

    const seenInRun = {};
    for (let i = threads.length - 1; i >= 0; i--) {
      const thread = threads[i];
      const messages = thread.getMessages();

      let syncedAny = false;
      for (const msg of messages) {
        const parsedRaw = parseBankEmail_(msg);
        if (!parsedRaw) {
          continue;
        }

        const items = Array.isArray(parsedRaw) ? parsedRaw : [parsedRaw];
        for (const parsed of items) {
          const txId = 'tx-gmail-' + msg.getId() + (parsed.subId ? '-' + parsed.subId : '');
          const runKey = parsed.walletId + '|' + parsed.amount + '|' + parsed.date + '|' + parsed.time;
          if (seenInRun[runKey] || txExistsInSupabase_(txId)) {
            syncedAny = true;
            continue;
          }

          if (parsed.date < MIN_SYNC_DATE) {
            continue;
          }

          // If this is the credit side of a self-transfer already recorded from the sending bank, skip duplicate
          if (parsed.skipIfSelfTransferCredit && hasRecentSelfTransfer_(parsed)) {
            syncedAny = true;
            continue;
          }

          if (hasDuplicateTx_(parsed)) {
            syncedAny = true;
            continue;
          }

          insertTransactionAndUpdateBalance_(txId, parsed);
          seenInRun[runKey] = true;
          syncedAny = true;
        }
      }

      if (syncedAny) {
        thread.addLabel(label);
      }
    }
  } finally {
    lock.releaseLock();
  }
}

function parseBankEmail_(msg) {
  const from = (msg.getFrom() || '').toLowerCase();
  const subject = msg.getSubject() || '';
  const body = stripHtml_(msg.getBody() || msg.getPlainBody() || '');
  const msgDate = msg.getDate();

  if (from.includes('meezanbank.com')) {
    return parseMeezan_(subject, body, msgDate);
  }
  if (from.includes('habibmetro.com')) {
    return parseHabibMetro_(subject, body, msgDate);
  }
  if (from.includes('nayapay.com')) {
    return parseNayaPay_(subject, body, msgDate);
  }
  if (from.includes('telenorbank.pk') || from.includes('easypaisa')) {
    return parseEasyPaisa_(subject, body, msgDate);
  }
  if (from.includes('psofuelink.com')) {
    return parsePsoRows_(msg);
  }
  if (from.includes('almeezangroup.com')) {
    return parseAlMeezan_(subject, body, msgDate);
  }
  return null;
}

function parseAlMeezan_(subject, body, msgDate) {
  if (!/funds\s+transfer/i.test(subject) && !/Transaction Amount/i.test(body)) return null;
  const amtMatch = body.match(/Transaction Amount\s*(?:PKR\s*)?([\d,]+(?:\.\d+)?)/i) || body.match(/PKR\s*([\d,]+(?:\.\d+)?)/i);
  if (!amtMatch) return null;
  const amount = parseFloat(amtMatch[1].replace(/,/g, ''));
  if (!amount || isNaN(amount)) return null;

  const dateStr = formatDateYmd_(msgDate);
  const timeStr = formatTimeHm_(msgDate);
  const createdAt = parseKarachiTimestamp_(dateStr, timeStr, msgDate.getTime());

  const toHabib = /Habib\s*Metropoli/i.test(body);
  const toMeezan = /Meezan\s*Bank/i.test(body);
  const toWalletId = toHabib ? 'wal-habib-metropolitan' : toMeezan ? 'wal-meezan' : null;
  const toName = toHabib ? 'Habib Metropolitan' : toMeezan ? 'Meezan' : '';

  return {
    type: toWalletId ? 'transfer' : 'expense',
    amount,
    walletId: 'wal-mutual-funds',
    toWalletId,
    title: toWalletId ? 'Mutual Funds → ' + toName : 'Al Meezan Transfer',
    categoryId: 'cat-balance-correction',
    date: dateStr,
    time: timeStr,
    note: toWalletId ? '[Auto Gmail · Al Meezan]\nTransferred Balance\nMutual Funds → ' + toName : '[Auto Gmail · Al Meezan]',
    createdAt,
    skipIfSelfTransferCredit: false,
  };
}

function buildAtmWithdrawalTx_(walletId, noteTag, amount, dateStr, timeStr, createdAt) {
  const has1LinkFee = amount > 500 && amount % 500 === 35;
  const cashAmount = has1LinkFee ? amount - 35 : amount;
  return {
    type: 'transfer',
    amount: cashAmount,
    walletId,
    toWalletId: 'wal-cash',
    title: 'ATM Withdrawal',
    categoryId: 'cat-balance-correction',
    date: dateStr,
    time: timeStr,
    note: noteTag,
    createdAt,
    skipIfSelfTransferCredit: false,
    feeTx: has1LinkFee
      ? {
          type: 'expense',
          amount: 35,
          walletId,
          toWalletId: null,
          title: '1Link Off-Us ATM Fee',
          categoryId: 'cat-balance-correction',
          date: dateStr,
          time: timeStr,
          note: noteTag,
          createdAt,
        }
      : null,
  };
}

function parseMeezan_(subject, body, msgDate) {
  const subjLower = subject.toLowerCase();
  if (subjLower.includes('login')) return null;

  const amtMatch = body.match(/PKR\s*([\d,]+(?:\.\d+)?)/i);
  if (!amtMatch) return null;
  const amount = parseFloat(amtMatch[1].replace(/,/g, ''));
  if (!amount || isNaN(amount)) return null;

  const isCredit = subjLower.includes('credit') || /has been received/i.test(body);
  const isDebit = subjLower.includes('debit') || /is debited/i.test(body);
  if (!isCredit && !isDebit) return null;

  const dateMatch = body.match(/Transaction Date\s*:\s*(\d{2}-[A-Za-z]{3}-\d{4})/i);
  const timeMatch = body.match(/Transaction Time\s*:\s*(\d{2}:\d{2})/i);
  const dateStr = dateMatch ? parseDmyDate_(dateMatch[1]) : formatDateYmd_(msgDate);
  const timeStr = timeMatch ? timeMatch[1] : formatTimeHm_(msgDate);

  let title = subject;
  if (isDebit) {
    const merch = body.match(/Merchant Name\s*:\s*([^\r\n]+)/i);
    if (merch) {
      title = cleanMerchant_(merch[1]);
    } else {
      title = 'Meezan Debit';
    }
  } else {
    const senderMatch = body.match(/received from\s+([^\r\n(]+)/i);
    title = senderMatch ? 'Received from ' + cleanMerchant_(senderMatch[1]) : 'Received in Meezan';
  }

  const isSelfCredit = isCredit && /GOHAR\s+REHMAN/i.test(body);

  return {
    type: isCredit ? 'income' : 'expense',
    amount,
    walletId: 'wal-meezan',
    toWalletId: null,
    title,
    categoryId: guessCategory_(title, isCredit ? 'income' : 'expense', 'wal-meezan'),
    date: dateStr,
    time: timeStr,
    note: '[Auto Gmail · Meezan]',
    createdAt: msgDate.getTime(),
    skipIfSelfTransferCredit: isSelfCredit,
  };
}

function parseHabibMetro_(subject, body, msgDate) {
  const subjLower = subject.toLowerCase();
  if (subjLower.includes('log in') || subjLower.includes('login')) return null;

  const amtMatch = body.match(/PKR\s*([\d,]+(?:\.\d+)?)/i);
  if (!amtMatch) return null;
  const amount = parseFloat(amtMatch[1].replace(/,/g, ''));
  if (!amount || isNaN(amount)) return null;

  const isBillPayment = /bill\s+payment/i.test(subject) || /Amount\s+Paid\s*:/i.test(body);
  const isSent = isBillPayment || /\bsent to\b/i.test(body) || /debited/i.test(body);
  const isReceived = /\breceived from\b/i.test(body) || /credited/i.test(body);
  if (!isSent && !isReceived) return null;

  const dtYmdMatch = body.match(/Date\s*&\s*Time\s*:\s*(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/i);
  const dtDmyMatch = body.match(/\bon\s+(\d{2}-[A-Za-z]{3}-\d{4})\s+(\d{2}:\d{2})/i);
  const dtMdyMatch = body.match(/Date\s*&\s*Time\s*:\s*([A-Za-z]{3}\s+\d{1,2}\s+\d{4})\s+(\d{2}:\d{2})/i);
  const dateStr = dtYmdMatch
    ? dtYmdMatch[1]
    : dtDmyMatch
    ? parseDmyDate_(dtDmyMatch[1])
    : dtMdyMatch
    ? parseMdyDate_(dtMdyMatch[1])
    : formatDateYmd_(msgDate);
  const timeStr = dtYmdMatch
    ? dtYmdMatch[2]
    : dtDmyMatch
    ? dtDmyMatch[2]
    : dtMdyMatch
    ? dtMdyMatch[2]
    : formatTimeHm_(msgDate);

  const txCreatedAt = parseKarachiTimestamp_(dateStr, timeStr, msgDate.getTime());

  // Detect self-transfer: HabibMetro -> Meezan
  if (isSent && /GOHAR\s+REHMAN/i.test(body) && /Meezan Bank/i.test(body)) {
    return {
      type: 'transfer',
      amount,
      walletId: 'wal-habib-metropolitan',
      toWalletId: 'wal-meezan',
      title: 'Habib Metropolitan → Meezan',
      categoryId: 'cat-balance-correction',
      date: dateStr,
      time: timeStr,
      note: '[Auto Gmail · HabibMetro]\nTransferred Balance\nHabib Metropolitan → Meezan',
      createdAt: txCreatedAt,
      skipIfSelfTransferCredit: false,
    };
  }

  // Detect self-transfer: HabibMetro -> NayaPay
  if (isSent && /GOHAR\s+REHMAN/i.test(body) && /NayaPay/i.test(body)) {
    return {
      type: 'transfer',
      amount,
      walletId: 'wal-habib-metropolitan',
      toWalletId: 'wal-nayapay',
      title: 'Habib Metropolitan → NayaPay',
      categoryId: 'cat-balance-correction',
      date: dateStr,
      time: timeStr,
      note: '[Auto Gmail · HabibMetro]\nTransferred Balance\nHabib Metropolitan → NayaPay',
      createdAt: txCreatedAt,
      skipIfSelfTransferCredit: false,
      upgradeSelfCreditTo: 'wal-nayapay',
    };
  }

  // Detect Mutual Funds purchase via CDC Aggregator (e.g. "MISF - GOHAR REHMAN Central Depository Company")
  if (isSent && /Central Depository Company/i.test(body)) {
    const fundMatch = body.match(/sent to\s+([A-Z0-9-]+)\s*-\s*GOHAR/i);
    const fundCode = fundMatch ? fundMatch[1].trim() : 'Mutual Fund';
    return {
      type: 'transfer',
      amount,
      walletId: 'wal-habib-metropolitan',
      toWalletId: 'wal-mutual-funds',
      title: 'Buy ' + fundCode,
      categoryId: 'cat-balance-correction',
      date: dateStr,
      time: timeStr,
      note: '[Auto Gmail · HabibMetro]\nTransferred Balance\nHabib Metropolitan → Mutual Funds',
      createdAt: txCreatedAt,
      skipIfSelfTransferCredit: false,
    };
  }

  if (isBillPayment) {
    const companyMatch = body.match(/Utility\s+Company\s*:\s*([^\r\n]+)/i);
    const consumerMatch = body.match(/Consumer\s+Name\s*:\s*([^\r\n]+)/i);
    const company = companyMatch ? cleanMerchant_(companyMatch[1]) : '';
    const consumer = consumerMatch ? cleanMerchant_(consumerMatch[1]) : '';
    const billTitle = (company ? company + ' Bill' : 'Bill Payment') + (consumer ? ' (' + consumer + ')' : '');
    return {
      type: 'expense',
      amount,
      walletId: 'wal-habib-metropolitan',
      toWalletId: null,
      title: billTitle,
      categoryId: 'cat-bills---fees',
      date: dateStr,
      time: timeStr,
      note: '[Auto Gmail · HabibMetro]',
      createdAt: txCreatedAt,
      skipIfSelfTransferCredit: false,
    };
  }

  let title = subject;
  if (isSent) {
    const toMatch = body.match(/sent to\s+([^\r\n]+?)\s+from your HMB/i);
    title = toMatch ? 'Sent to ' + cleanMerchant_(toMatch[1]) : 'HabibMetro Transfer';
  } else {
    const fromMatch = body.match(/received from\s+([^\r\n]+?)\s+in your HMB/i);
    title = fromMatch ? 'Received from ' + cleanMerchant_(fromMatch[1]) : 'HabibMetro Received';
  }

  if (isReceived && /GOHAR\s+REHMAN/i.test(body) && /Meezan/i.test(body)) {
    return {
      type: 'transfer',
      amount,
      walletId: 'wal-meezan',
      toWalletId: 'wal-habib-metropolitan',
      title: 'Meezan → Habib Metropolitan',
      categoryId: 'cat-balance-correction',
      date: dateStr,
      time: timeStr,
      note: '[Auto Gmail · HabibMetro]\nTransferred Balance\nMeezan → Habib Metropolitan',
      createdAt: txCreatedAt,
      skipIfSelfTransferCredit: false,
      upgradeSelfDebitFrom: 'wal-meezan',
    };
  }

  const isSelfCredit = isReceived && /GOHAR\s+REHMAN/i.test(body);

  return {
    type: isReceived ? 'income' : 'expense',
    amount,
    walletId: 'wal-habib-metropolitan',
    toWalletId: null,
    title,
    categoryId: guessCategory_(title, isReceived ? 'income' : 'expense', 'wal-habib-metropolitan'),
    date: dateStr,
    time: timeStr,
    note: '[Auto Gmail · HabibMetro]',
    createdAt: txCreatedAt,
    skipIfSelfTransferCredit: isSelfCredit,
  };
}

function parseNayaPay_(subject, body, msgDate) {
  const dateStr = formatDateYmd_(msgDate);
  const timeStr = formatTimeHm_(msgDate);

  // "You paid your NADRA (National Identification System) bill for the month ✅"
  const paidBillMatch = subject.match(/You paid your\s+(.+?)\s+bill\b/i);
  if (paidBillMatch) {
    const amtMatch =
      body.match(/(?:Total\s+Amount|Amount\s+Paid|Amount)\s*:?\s*(?:PKR|Rs\.?)\s*([\d,]+(?:\.\d+)?)/i) ||
      body.match(/(?:PKR|Rs\.?)\s*([\d,]+(?:\.\d+)?)/i);
    if (!amtMatch) return null;
    const amount = parseFloat(amtMatch[1].replace(/,/g, ''));
    if (!amount || isNaN(amount)) return null;
    const biller = cleanMerchant_(paidBillMatch[1]);
    return {
      type: 'expense',
      amount,
      walletId: 'wal-nayapay',
      toWalletId: null,
      title: biller + ' Bill',
      categoryId: 'cat-bills---fees',
      date: dateStr,
      time: timeStr,
      note: '[Auto Gmail · NayaPay]',
      createdAt: msgDate.getTime(),
      skipIfSelfTransferCredit: false,
    };
  }

  // "You spent Rs. 290.66 at Etsy*Monthly Bill Dublin 1 IE 💳"
  const spentMatch = subject.match(/You spent Rs\.?\s*([\d,]+(?:\.\d+)?)\s+at\s+(.+)/i);
  if (spentMatch) {
    const amount = parseFloat(spentMatch[1].replace(/,/g, ''));
    const merchant = cleanMerchant_(spentMatch[2]);
    return {
      type: 'expense',
      amount,
      walletId: 'wal-nayapay',
      toWalletId: null,
      title: merchant,
      categoryId: guessCategory_(merchant, 'expense', 'wal-nayapay'),
      date: dateStr,
      time: timeStr,
      note: '[Auto Gmail · NayaPay]',
      createdAt: msgDate.getTime(),
      skipIfSelfTransferCredit: false,
    };
  }

  // "You sent Rs. 7,000 to Gohar Rehman (Asaan Ac) 💸"
  const sentMatch = subject.match(/You sent Rs\.?\s*([\d,]+(?:\.\d+)?)\s+to\s+(.+)/i);
  if (sentMatch) {
    const amount = parseFloat(sentMatch[1].replace(/,/g, ''));
    const recipient = cleanMerchant_(sentMatch[2]);
    const isToMeezan = /GOHAR\s+REHMAN/i.test(recipient) && /ASAAN/i.test(recipient);
    if (isToMeezan) {
      return {
        type: 'transfer',
        amount,
        walletId: 'wal-nayapay',
        toWalletId: 'wal-meezan',
        title: 'NayaPay → Meezan',
        categoryId: 'cat-balance-correction',
        date: dateStr,
        time: timeStr,
        note: '[Auto Gmail · NayaPay]\nTransferred Balance\nNayaPay → Meezan',
        createdAt: msgDate.getTime(),
        skipIfSelfTransferCredit: false,
      };
    }
    return {
      type: 'expense',
      amount,
      walletId: 'wal-nayapay',
      toWalletId: null,
      title: recipient,
      categoryId: guessCategory_(recipient, 'expense', 'wal-nayapay'),
      date: dateStr,
      time: timeStr,
      note: '[Auto Gmail · NayaPay]',
      createdAt: msgDate.getTime(),
      skipIfSelfTransferCredit: false,
    };
  }

  // "You got Rs. 4,727 from Gohar Rehman 🎉"
  const gotMatch = subject.match(/You got Rs\.?\s*([\d,]+(?:\.\d+)?)\s+from\s+(.+)/i);
  if (gotMatch) {
    const amount = parseFloat(gotMatch[1].replace(/,/g, ''));
    const sender = cleanMerchant_(gotMatch[2]);
    return {
      type: 'income',
      amount,
      walletId: 'wal-nayapay',
      toWalletId: null,
      title: 'Received from ' + sender,
      categoryId: 'cat-balance-correction',
      date: dateStr,
      time: timeStr,
      note: '[Auto Gmail · NayaPay]',
      createdAt: msgDate.getTime(),
      skipIfSelfTransferCredit: /GOHAR\s+REHMAN/i.test(sender),
    };
  }

  return null;
}

function buildAtmWithdrawalTx_(walletId, noteTag, amount, dateStr, timeStr, createdAt) {
  const has1LinkFee = amount > 500 && amount % 500 === 35;
  const cashAmount = has1LinkFee ? amount - 35 : amount;
  return {
    type: 'transfer',
    amount: cashAmount,
    walletId,
    toWalletId: 'wal-cash',
    title: 'ATM Withdrawal',
    categoryId: 'cat-balance-correction',
    date: dateStr,
    time: timeStr,
    note: noteTag,
    createdAt,
    skipIfSelfTransferCredit: false,
    feeTx: has1LinkFee
      ? {
          type: 'expense',
          amount: 35,
          walletId,
          toWalletId: null,
          title: '1Link Off-Us ATM Fee',
          categoryId: 'cat-balance-correction',
          date: dateStr,
          time: timeStr,
          note: noteTag,
          createdAt,
        }
      : null,
  };
}

function parseEasyPaisa_(subject, body, msgDate) {
  if (!/Transaction Successful/i.test(body) && !/Receipt/i.test(subject)) return null;

  const totalMatch = body.match(/Total\s+Rs\.?\s*([\d,]+(?:\.\d+)?)/i) || body.match(/Rs\.?\s*([\d,]+(?:\.\d+)?)/i);
  if (!totalMatch) return null;
  const amount = parseFloat(totalMatch[1].replace(/,/g, ''));
  if (!amount || isNaN(amount)) return null;

  const dtMatch = body.match(/Date\s*&\s*Time\s+(\d{2}-[A-Za-z]{3}-\d{4})\s+(\d{2}:\d{2})/i);
  const dateStr = dtMatch ? parseDmyDate_(dtMatch[1]) : formatDateYmd_(msgDate);
  const timeStr = dtMatch ? dtMatch[2] : formatTimeHm_(msgDate);

  const txTypeMatch = body.match(/Transaction Type\s+([^\r\n]+)/i);
  const txTypeLabel = txTypeMatch ? cleanMerchant_(txTypeMatch[1]) : '';
  const senderMatch = body.match(/Sender Name\s+([^\r\n]+)/i);
  const senderNumMatch = body.match(/Sender Number\s+([^\r\n]+)/i);
  const receiverMatch = body.match(/Receiver Name\s+([^\r\n]+)/i);
  const pkgMatch = body.match(/(.+?)\s+for\s+(03\d{9})\s+on\s+\d{2}-[A-Za-z]{3}-\d{4}/i);

  const senderNum = senderNumMatch ? senderNumMatch[1].trim() : '';
  const senderName = senderMatch ? cleanMerchant_(senderMatch[1]) : '';
  const isOutgoing =
    senderNum === '03155972494' ||
    /GOHAR\s+REHMAN/i.test(senderName) ||
    /Mobile Package/i.test(txTypeLabel) ||
    /Mobile Bundle/i.test(subject);

  if (isBillPayment) {
    const companyMatch = body.match(/Utility\s+Company\s*:\s*([^\r\n]+)/i);
    const consumerMatch = body.match(/Consumer\s+Name\s*:\s*([^\r\n]+)/i);
    const company = companyMatch ? cleanMerchant_(companyMatch[1]) : '';
    const consumer = consumerMatch ? cleanMerchant_(consumerMatch[1]) : '';
    const billTitle = (company ? company + ' Bill' : 'Bill Payment') + (consumer ? ' (' + consumer + ')' : '');
    return {
      type: 'expense',
      amount,
      walletId: 'wal-habib-metropolitan',
      toWalletId: null,
      title: billTitle,
      categoryId: 'cat-bills---fees',
      date: dateStr,
      time: timeStr,
      note: '[Auto Gmail · HabibMetro]',
      createdAt: txCreatedAt,
      skipIfSelfTransferCredit: false,
    };
  }

  let title = subject;
  if (pkgMatch) {
    title = cleanMerchant_(pkgMatch[1]) + ' (' + pkgMatch[2] + ')';
  } else if (isOutgoing && receiverMatch) {
    title = cleanMerchant_(receiverMatch[1]);
  } else if (!isOutgoing && senderName) {
    title = 'Received from ' + senderName;
  } else if (txTypeLabel) {
    title = txTypeLabel;
  }

  return {
    type: isOutgoing ? 'expense' : 'income',
    amount,
    walletId: 'wal-easypaisa',
    toWalletId: null,
    title,
    categoryId: guessCategory_(title, isOutgoing ? 'expense' : 'income', 'wal-easypaisa'),
    date: dateStr,
    time: timeStr,
    note: '[Auto Gmail · EasyPaisa]',
    createdAt: msgDate.getTime(),
    skipIfSelfTransferCredit: false,
  };
}

function parsePsoRows_(msg) {
  const attachments = msg.getAttachments();
  const xlsx = attachments.find((a) => (a.getName() || '').toLowerCase().endsWith('.xlsx'));
  if (!xlsx) return null;

  const entries = Utilities.unzip(xlsx.copyBlob().setContentType('application/zip'));
  let sharedXml = null;
  let sheetXml = null;
  for (const e of entries) {
    const name = e.getName();
    if (name === 'xl/sharedStrings.xml') sharedXml = e.getDataAsString();
    if (name === 'xl/worksheets/sheet.xml' || name === 'xl/worksheets/sheet1.xml') sheetXml = e.getDataAsString();
  }
  if (!sheetXml) return null;

  const ssNs = XmlService.getNamespace('http://schemas.openxmlformats.org/spreadsheetml/2006/main');
  const sharedStrings = [];
  if (sharedXml) {
    const ssDoc = XmlService.parse(sharedXml);
    const sis = ssDoc.getRootElement().getChildren('si', ssNs);
    for (const si of sis) {
      const tEl = si.getChild('t', ssNs);
      if (tEl) {
        sharedStrings.push(tEl.getText());
      } else {
        const runs = si.getChildren('r', ssNs);
        sharedStrings.push(runs.map((r) => (r.getChild('t', ssNs) ? r.getChild('t', ssNs).getText() : '')).join(''));
      }
    }
  }

  const sheetDoc = XmlService.parse(sheetXml);
  const sheetData = sheetDoc.getRootElement().getChild('sheetData', ssNs);
  if (!sheetData) return null;
  const rows = sheetData.getChildren('row', ssNs);
  if (rows.length < 2) return null;

  const extractRow = (rowEl) =>
    rowEl.getChildren('c', ssNs).map((c) => {
      const t = c.getAttribute('t') ? c.getAttribute('t').getValue() : '';
      const vEl = c.getChild('v', ssNs);
      if (vEl) {
        const raw = vEl.getText();
        return t === 's' ? (sharedStrings[parseInt(raw, 10)] || '') : raw;
      }
      const isEl = c.getChild('is', ssNs);
      if (isEl && isEl.getChild('t', ssNs)) return isEl.getChild('t', ssNs).getText();
      return '';
    });

  const headers = extractRow(rows[0]).map((h) => h.trim().toLowerCase());
  const idx = (name) => headers.indexOf(name.toLowerCase());
  const iRrn = idx('rrn');
  const iOutlet = idx('retail outlet');
  const iCity = idx('city');
  const iDate = idx('date');
  const iTime = idx('time');
  const iProduct = idx('product');
  const iQty = idx('quantity');
  const iAmt = idx('amount');
  const iType = idx('txn type');

  const results = [];
  for (let r = 1; r < rows.length; r++) {
    const cols = extractRow(rows[r]);
    const amtRaw = iAmt >= 0 ? cols[iAmt] : '';
    const amount = parseFloat(String(amtRaw).replace(/,/g, ''));
    if (!amount || isNaN(amount)) continue;

    const rrn = iRrn >= 0 ? String(cols[iRrn] || '').trim() : String(r);
    const outlet = iOutlet >= 0 ? cleanMerchant_(cols[iOutlet] || '') : 'PSO Pump';
    const city = iCity >= 0 ? cleanMerchant_(cols[iCity] || '') : '';
    const product = iProduct >= 0 ? cleanMerchant_(cols[iProduct] || '') : 'Fuel';
    const qty = iQty >= 0 ? String(cols[iQty] || '').trim() : '';
    const txnType = iType >= 0 ? String(cols[iType] || '').trim() : '';

    const rawDate = iDate >= 0 ? String(cols[iDate] || '').trim() : '';
    const dmY = rawDate.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    const dateStr = dmY ? dmY[3] + '-' + dmY[2] + '-' + dmY[1] : formatDateYmd_(msg.getDate());

    const rawTime = iTime >= 0 ? String(cols[iTime] || '').trim() : '';
    const timeStr = rawTime ? rawTime.slice(0, 5) : formatTimeHm_(msg.getDate());

    const isCredit = /topup|reload|credit|reversal|refund/i.test(txnType);
    const isFuel = /premier|petrol|euro|hi-octane|diesel|hsd/i.test(product);

    results.push({
      subId: rrn,
      type: isCredit ? 'income' : 'expense',
      amount,
      walletId: 'wal-pso-fuel-card',
      toWalletId: null,
      title: isCredit ? 'Top Up' : isFuel ? 'Bike Fuel' : product + ' from PSO',
      categoryId: isCredit ? 'cat-balance-correction' : isFuel ? 'cat-fuel' : 'cat-bike-maintenance',
      date: dateStr,
      time: timeStr,
      note:
        '[Auto Gmail · PSO] ' +
        outlet +
        (city ? ' (' + city + ')' : '') +
        (qty ? ' · ' + qty + 'L ' + product : ' · ' + product) +
        (rrn ? ' · RRN ' + rrn : ''),
      createdAt: parseKarachiTimestamp_(dateStr, rawTime || timeStr, msg.getDate().getTime() + r),
      skipIfSelfTransferCredit: false,
    });
  }

  return results.length > 0 ? results : null;
}

function guessCategory_(title, type, walletId) {
  if (type === 'income') return 'cat-balance-correction';
  const t = title.toLowerCase();
  if (walletId === 'wal-nayapay' && /(etsy|meta|railway|claude|openai|domain|namecheap|vercel|github)/i.test(t)) {
    return 'cat-business';
  }
  if (/(pizza|burger|broast|biryani|chai|cafe|restaurant|dinner|lunch|food|kabab|tikka)/i.test(t)) {
    return 'cat-outside-food';
  }
  if (/(imtiaz|mart|grocery|groceries|naheed|chase|bin hashim)/i.test(t)) {
    return 'cat-groceries';
  }
  if (/(zakat)/i.test(t)) return 'cat-zakat';
  if (/(charity|sadqa)/i.test(t)) return 'cat-charity';
  return 'cat-balance-correction';
}

function supabaseHeaders_() {
  return {
    apikey: SUPABASE_KEY,
    Authorization: 'Bearer ' + SUPABASE_KEY,
    'Content-Type': 'application/json',
  };
}

function txExistsInSupabase_(txId) {
  const url = SUPABASE_URL + '/rest/v1/transactions?select=id&id=eq.' + encodeURIComponent(txId);
  const res = UrlFetchApp.fetch(url, { method: 'get', headers: supabaseHeaders_(), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return false;
  const arr = JSON.parse(res.getContentText());
  return Array.isArray(arr) && arr.length > 0;
}

function hasRecentSelfTransfer_(parsed) {
  const toFilter =
    parsed.walletId === 'wal-meezan'
      ? '&to_wallet_id=in.(wal-meezan,wal-charity)'
      : '&to_wallet_id=eq.' + encodeURIComponent(parsed.walletId);
  const url =
    SUPABASE_URL +
    '/rest/v1/transactions?select=id&type=eq.transfer' +
    toFilter +
    '&amount=eq.' +
    parsed.amount +
    '&date=eq.' +
    parsed.date +
    '&deleted_at=is.null';
  const res = UrlFetchApp.fetch(url, { method: 'get', headers: supabaseHeaders_(), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return false;
  const arr = JSON.parse(res.getContentText());
  return Array.isArray(arr) && arr.length > 0;
}

function insertTransactionAndUpdateBalance_(txId, tx) {
  if (tx.upgradeSelfDebitFrom) {
    upgradeExistingSelfLeg_(tx, tx.upgradeSelfDebitFrom, 'expense', tx.amount);
  }
  if (tx.upgradeSelfCreditTo) {
    upgradeExistingSelfLeg_(tx, tx.upgradeSelfCreditTo, 'income', -tx.amount);
  }
  const payload = {
    id: txId,
    title: tx.title,
    amount: tx.amount,
    type: tx.type,
    category_id: tx.categoryId,
    wallet_id: tx.walletId,
    to_wallet_id: tx.toWalletId,
    date: tx.date,
    time: tx.time,
    note: tx.note,
    created_at: tx.createdAt,
    deleted_at: null,
    is_borrowed_expense: false,
  };

  const res = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/transactions', {
    method: 'post',
    headers: Object.assign({}, supabaseHeaders_(), { Prefer: 'return=minimal' }),
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });

  if (res.getResponseCode() < 200 || res.getResponseCode() >= 300) {
    throw new Error('Failed to insert tx ' + txId + ': ' + res.getContentText());
  }

  if (tx.type === 'transfer' && tx.toWalletId) {
    adjustWalletBalance_(tx.walletId, -tx.amount);
    adjustWalletBalance_(tx.toWalletId, tx.amount);
  } else if (tx.type === 'income') {
    adjustWalletBalance_(tx.walletId, tx.amount);
  } else {
    adjustWalletBalance_(tx.walletId, -tx.amount);
  }
}

function adjustWalletBalance_(walletId, delta) {
  const url = SUPABASE_URL + '/rest/v1/wallets?select=balance&id=eq.' + encodeURIComponent(walletId);
  const res = UrlFetchApp.fetch(url, { method: 'get', headers: supabaseHeaders_() });
  const arr = JSON.parse(res.getContentText());
  if (!arr || arr.length === 0) return;
  const nextBal = Math.round((Number(arr[0].balance) + delta) * 100) / 100;

  UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/wallets?id=eq.' + encodeURIComponent(walletId), {
    method: 'patch',
    headers: supabaseHeaders_(),
    payload: JSON.stringify({ balance: nextBal }),
  });
}

function getOrCreateLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

function stripHtml_(html) {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s+/g, '\n')
    .trim();
}

function cleanMerchant_(s) {
  return s
    .replace(/[\u{1F300}-\u{1FAFF}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDmyDate_(dmy) {
  const months = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
  const parts = dmy.split('-');
  if (parts.length !== 3) return '';
  return parts[2] + '-' + (months[parts[1].toLowerCase()] || '01') + '-' + parts[0].padStart(2, '0');
}

function parseMdyDate_(mdy) {
  const months = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
  const parts = mdy.trim().split(/\s+/);
  if (parts.length !== 3) return '';
  return parts[2] + '-' + (months[parts[0].toLowerCase()] || '01') + '-' + parts[1].padStart(2, '0');
}

function formatDateYmd_(d) {
  return Utilities.formatDate(d, 'Asia/Karachi', 'yyyy-MM-dd');
}

function formatTimeHm_(d) {
  return Utilities.formatDate(d, 'Asia/Karachi', 'HH:mm');
}

function parseKarachiTimestamp_(dateStr, timeStr, fallbackMs) {
  if (!dateStr || !timeStr) return fallbackMs;
  const parts = timeStr.split(':');
  const hh = (parts[0] || '00').padStart(2, '0');
  const mm = (parts[1] || '00').padStart(2, '0');
  const ss = (parts[2] || '00').padStart(2, '0');
  const d = new Date(dateStr + 'T' + hh + ':' + mm + ':' + ss + '+05:00');
  return isNaN(d.getTime()) ? fallbackMs : d.getTime();
}

function reprocessHabibMetroDec() {
  const label = getOrCreateLabel_(SYNCED_LABEL_NAME);
  const threads = GmailApp.search('from:eService@habibmetro.com -subject:"Log In Alert" after:2026-12-01', 0, 10);
  for (const t of threads) {
    t.removeLabel(label);
  }
  syncBankEmails();
}

/**
 * Android SMS Webhook (MacroDroid / Tasker -> HTTP POST)
 * Accepts JSON: { secret, sender, message, timestamp } or form params.
 */
function doPost(e) {
  try {
    let payload = {};
    if (e && e.postData && e.postData.contents) {
      try {
        payload = JSON.parse(e.postData.contents);
      } catch (_err) {
        payload = e.parameter || {};
      }
    } else if (e && e.parameter) {
      payload = e.parameter;
    }

    const secret = payload.secret || (e && e.parameter && e.parameter.secret) || '';
    if (secret !== SMS_WEBHOOK_SECRET) {
      return jsonResponse_({ ok: false, error: 'Unauthorized' });
    }

    const sender = String(payload.sender || payload.from || '').trim();
    const message = String(payload.message || payload.text || payload.body || '').trim();
    if (!message) {
      return jsonResponse_({ ok: false, error: 'Empty SMS message' });
    }

    const msgDate = payload.timestamp ? new Date(Number(payload.timestamp) || payload.timestamp) : new Date();
    const parsed = parseSms_(sender, message, isNaN(msgDate.getTime()) ? new Date() : msgDate);
    if (!parsed) {
      return jsonResponse_({ ok: true, skipped: true, reason: 'Unrecognized SMS format' });
    }

    if (parsed.skipIfSelfTransferCredit && hasRecentSelfTransfer_(parsed)) {
      return jsonResponse_({ ok: true, skipped: true, reason: 'Self-transfer credit already recorded' });
    }

    if (hasDuplicateTx_(parsed, 'tx-gmail-')) {
      return jsonResponse_({ ok: true, skipped: true, reason: 'Duplicate transaction already exists' });
    }

    const txId = 'tx-sms-' + Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, sender + '|' + message + '|' + parsed.date + '|' + parsed.time)
      .map((b) => ('0' + (b & 0xff).toString(16)).slice(-2))
      .join('')
      .slice(0, 16);

    if (txExistsInSupabase_(txId)) {
      return jsonResponse_({ ok: true, skipped: true, reason: 'Already synced' });
    }

    insertTransactionAndUpdateBalance_(txId, parsed);
    if (parsed.feeTx && !txExistsInSupabase_(txId + '-fee')) {
      insertTransactionAndUpdateBalance_(txId + '-fee', parsed.feeTx);
    }
    return jsonResponse_({ ok: true, id: txId, title: parsed.title, amount: parsed.amount, walletId: parsed.walletId });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err) });
  }
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function parseSms_(sender, text, msgDate) {
  const s = (sender || '').toLowerCase();
  const body = cleanMerchant_(text);

  // Skip OTP / login alerts
  if (/\b(otp|one time password|verification code|pin|logged in|login alert)\b/i.test(body)) {
    return null;
  }

  // Extract amount (PKR 1,000.00, Rs. 1,000, Amt 20,035.00, or 1,000 PKR)
  const amtMatch =
    body.match(/(?:PKR\.?|Rs\.?|Amt\.?|Amount)\s*:?\s*([\d,]+(?:\.\d+)?)/i) ||
    body.match(/([\d,]+(?:\.\d+)?)\s*(?:PKR|Rs\.?)/i);
  if (!amtMatch) return null;
  const amount = parseFloat(amtMatch[1].replace(/,/g, ''));
  if (!amount || isNaN(amount)) return null;

  const dateStr = formatDateYmd_(msgDate);
  const timeStr = formatTimeHm_(msgDate);
  const createdAt = parseKarachiTimestamp_(dateStr, timeStr, msgDate.getTime());

  // 1. Habib Metropolitan (sender 9355 / HMB / habib)
  if (s === '9355' || s.includes('hmb') || s.includes('habib') || /\bHMB\b|habibmetro|\*4406\b/i.test(body)) {
    const isSent = /\b(sent to|debited|transferred|paid|withdrawn|withdrawal|spent|purchased|charged)\b/i.test(body);
    const isReceived = /\b(received|credited|deposited)\b/i.test(body);
    if (!isSent && !isReceived) return null;

    if (isSent && /GOHAR\s+REHMAN/i.test(body) && /Meezan/i.test(body)) {
      return {
        type: 'transfer',
        amount,
        walletId: 'wal-habib-metropolitan',
        toWalletId: 'wal-meezan',
        title: 'Habib Metropolitan → Meezan',
        categoryId: 'cat-balance-correction',
        date: dateStr,
        time: timeStr,
        note: '[Auto SMS · HabibMetro]\nTransferred Balance\nHabib Metropolitan → Meezan',
        createdAt,
        skipIfSelfTransferCredit: false,
      };
    }

    if (isSent && /GOHAR\s+REHMAN/i.test(body) && /NayaPay/i.test(body)) {
      return {
        type: 'transfer',
        amount,
        walletId: 'wal-habib-metropolitan',
        toWalletId: 'wal-nayapay',
        title: 'Habib Metropolitan → NayaPay',
        categoryId: 'cat-balance-correction',
        date: dateStr,
        time: timeStr,
        note: '[Auto SMS · HabibMetro]\nTransferred Balance\nHabib Metropolitan → NayaPay',
        createdAt,
        skipIfSelfTransferCredit: false,
        upgradeSelfCreditTo: 'wal-nayapay',
      };
    }

    if (isSent && /Central Depository Company/i.test(body)) {
      const fundMatch = body.match(/sent to\s+([A-Z0-9-]+)\s*-\s*GOHAR/i);
      const fundCode = fundMatch ? fundMatch[1].trim() : 'Mutual Fund';
      return {
        type: 'transfer',
        amount,
        walletId: 'wal-habib-metropolitan',
        toWalletId: 'wal-mutual-funds',
        title: 'Buy ' + fundCode,
        categoryId: 'cat-balance-correction',
        date: dateStr,
        time: timeStr,
        note: '[Auto SMS · HabibMetro]\nTransferred Balance\nHabib Metropolitan → Mutual Funds',
        createdAt,
        skipIfSelfTransferCredit: false,
      };
    }

    if (isSent && /\b(switch\s+withdrawal|atm\s+withdrawal|cash\s+withdrawal)\b/i.test(body)) {
      return buildAtmWithdrawalTx_('wal-habib-metropolitan', '[Auto SMS · HabibMetro]', amount, dateStr, timeStr, createdAt);
    }

    const toMatch = body.match(/(?:sent to|paid to)\s+([^\.\r\n]+?)(?:\s+from|\s+on|\s+via|$)/i);
    const fromMatch = body.match(/(?:received from)\s+([^\.\r\n]+?)(?:\s+in|\s+on|\s+via|$)/i);
    const is1LinkReversal =
      isReceived &&
      (/\b(1\s*link|off[\s-]*us|atm\s*(?:fee|charge|reversal|refund)|fee\s*reversal)\b/i.test(body) ||
        (!fromMatch && amount > 0 && amount <= 350 && amount % 35 === 0));
    if (is1LinkReversal) {
      return {
        type: 'income',
        amount,
        walletId: 'wal-habib-metropolitan',
        toWalletId: null,
        title: '1Link Off-Us ATM Fee Reversal',
        categoryId: 'cat-balance-correction',
        date: dateStr,
        time: timeStr,
        note: '[Auto SMS · HabibMetro]',
        createdAt,
        skipIfSelfTransferCredit: false,
      };
    }

    if (isReceived && /\b(reversal|refund)\b/i.test(body)) {
      return {
        type: 'income',
        amount,
        walletId: 'wal-habib-metropolitan',
        toWalletId: null,
        title: 'Transaction Reversal',
        categoryId: 'cat-balance-correction',
        date: dateStr,
        time: timeStr,
        note: '[Auto SMS · HabibMetro]',
        createdAt,
        skipIfSelfTransferCredit: false,
      };
    }

    if (isReceived && /GOHAR\s+REHMAN/i.test(body) && /Meezan/i.test(body)) {
      return {
        type: 'transfer',
        amount,
        walletId: 'wal-meezan',
        toWalletId: 'wal-habib-metropolitan',
        title: 'Meezan → Habib Metropolitan',
        categoryId: 'cat-balance-correction',
        date: dateStr,
        time: timeStr,
        note: '[Auto SMS · HabibMetro]\nTransferred Balance\nMeezan → Habib Metropolitan',
        createdAt,
        skipIfSelfTransferCredit: false,
        upgradeSelfDebitFrom: 'wal-meezan',
      };
    }

    const debitedMatch = body.match(/\bdebited\s*\/?\s*([^\r\n]+)/i);
    const title = isSent
      ? (toMatch
          ? 'Sent to ' + cleanMerchant_(toMatch[1])
          : debitedMatch
            ? cleanMerchant_(debitedMatch[1])
            : 'HabibMetro Debit')
      : (fromMatch ? 'Received from ' + cleanMerchant_(fromMatch[1]) : 'HabibMetro Credit');

    return {
      type: isReceived ? 'income' : 'expense',
      amount,
      walletId: 'wal-habib-metropolitan',
      toWalletId: null,
      title,
      categoryId: guessCategory_(title, isReceived ? 'income' : 'expense', 'wal-habib-metropolitan'),
      date: dateStr,
      time: timeStr,
      note: '[Auto SMS · HabibMetro]',
      createdAt,
      skipIfSelfTransferCredit: isReceived,
    };
  }

  // 2. Meezan Bank (sender 8079 / MBL / meezan)
  if (s === '8079' || s.includes('meezan') || s.includes('mbl') || /\bMBL\b|meezan|xxx1213/i.test(body)) {
    const isReceived = /\b(credited|received|deposited)\b/i.test(body);
    const isSent = /\b(debited|spent|withdrawn|sent|paid|purchased|charged)\b/i.test(body);
    if (!isSent && !isReceived) return null;

    if (isSent && /GOHAR\s+REHMAN/i.test(body) && /(habib|hmb|\*4406)/i.test(body)) {
      return {
        type: 'transfer',
        amount,
        walletId: 'wal-meezan',
        toWalletId: 'wal-habib-metropolitan',
        title: 'Meezan → Habib Metropolitan',
        categoryId: 'cat-balance-correction',
        date: dateStr,
        time: timeStr,
        note: '[Auto SMS · Meezan]\nTransferred Balance\nMeezan → Habib Metropolitan',
        createdAt,
        skipIfSelfTransferCredit: false,
      };
    }

    if (isSent && /\b(switch\s+withdrawal|atm\s+withdrawal|cash\s+withdrawal|withdrawn\b.*\batm|atm\b.*\bwithdrawn)\b/i.test(body)) {
      return buildAtmWithdrawalTx_('wal-meezan', '[Auto SMS · Meezan]', amount, dateStr, timeStr, createdAt);
    }

    const atMatch = body.match(/\b(?:at|to|from)\s+([^\.\r\n]+?)(?:\s+for\s+card|\s+from\s+A\/C|\s+on|\s+via|\s+ref|\s+TID|$)/i);
    const title = isReceived
      ? (atMatch ? 'Received from ' + cleanMerchant_(atMatch[1]) : 'Received in Meezan')
      : (atMatch ? cleanMerchant_(atMatch[1]) : 'Meezan Debit');

    return {
      type: isReceived ? 'income' : 'expense',
      amount,
      walletId: 'wal-meezan',
      toWalletId: null,
      title,
      categoryId: guessCategory_(title, isReceived ? 'income' : 'expense', 'wal-meezan'),
      date: dateStr,
      time: timeStr,
      note: '[Auto SMS · Meezan]',
      createdAt,
      skipIfSelfTransferCredit: isReceived,
    };
  }

  // 3. NayaPay
  if (s.includes('nayapay') || /nayapay/i.test(body)) {
    const isReceived = /\b(got|received|credited)\b/i.test(body);
    const isToMeezan = !isReceived && /GOHAR\s+REHMAN/i.test(body) && /ASAAN/i.test(body);
    if (isToMeezan) {
      return {
        type: 'transfer',
        amount,
        walletId: 'wal-nayapay',
        toWalletId: 'wal-meezan',
        title: 'NayaPay → Meezan',
        categoryId: 'cat-balance-correction',
        date: dateStr,
        time: timeStr,
        note: '[Auto SMS · NayaPay]\nTransferred Balance\nNayaPay → Meezan',
        createdAt,
        skipIfSelfTransferCredit: false,
      };
    }

    const atMatch = body.match(/\b(?:at|to|from)\s+([^\.\r\n]+?)(?:\s+on|\s+via|$)/i);
    const title = isReceived
      ? (atMatch ? 'Received from ' + cleanMerchant_(atMatch[1]) : 'NayaPay Received')
      : (atMatch ? cleanMerchant_(atMatch[1]) : 'NayaPay Spend');

    return {
      type: isReceived ? 'income' : 'expense',
      amount,
      walletId: 'wal-nayapay',
      toWalletId: null,
      title,
      categoryId: guessCategory_(title, isReceived ? 'income' : 'expense', 'wal-nayapay'),
      date: dateStr,
      time: timeStr,
      note: '[Auto SMS · NayaPay]',
      createdAt,
      skipIfSelfTransferCredit: false,
    };
  }

  // 4. EasyPaisa
  if (s.includes('easypaisa') || s === '3737' || /easypaisa/i.test(body)) {
    const isReceived = /\b(received|credited)\b/i.test(body);
    const atMatch = body.match(/\b(?:to|from|for)\s+([^\.\r\n]+?)(?:\s+on|\s+TID|$)/i);
    const title = isReceived
      ? (atMatch ? 'Received from ' + cleanMerchant_(atMatch[1]) : 'EasyPaisa Received')
      : (atMatch ? cleanMerchant_(atMatch[1]) : 'EasyPaisa Payment');

    return {
      type: isReceived ? 'income' : 'expense',
      amount,
      walletId: 'wal-easypaisa',
      toWalletId: null,
      title,
      categoryId: guessCategory_(title, isReceived ? 'income' : 'expense', 'wal-easypaisa'),
      date: dateStr,
      time: timeStr,
      note: '[Auto SMS · EasyPaisa]',
      createdAt,
      skipIfSelfTransferCredit: false,
    };
  }

  // 5. PSO Fuel Card
  if (s.includes('pso') || /\bPSO\b|HDC-025|0035/i.test(body)) {
    return {
      type: 'expense',
      amount,
      walletId: 'wal-pso-fuel-card',
      toWalletId: null,
      title: 'Bike Fuel',
      categoryId: 'cat-fuel',
      date: dateStr,
      time: timeStr,
      note: '[Auto SMS · PSO]',
      createdAt,
      skipIfSelfTransferCredit: false,
    };
  }

  return null;
}

function buildAtmWithdrawalTx_(walletId, noteTag, amount, dateStr, timeStr, createdAt) {
  const has1LinkFee = amount > 500 && amount % 500 === 35;
  const cashAmount = has1LinkFee ? amount - 35 : amount;
  return {
    type: 'transfer',
    amount: cashAmount,
    walletId,
    toWalletId: 'wal-cash',
    title: 'ATM Withdrawal',
    categoryId: 'cat-balance-correction',
    date: dateStr,
    time: timeStr,
    note: noteTag,
    createdAt,
    skipIfSelfTransferCredit: false,
    feeTx: has1LinkFee
      ? {
          type: 'expense',
          amount: 35,
          walletId,
          toWalletId: null,
          title: '1Link Off-Us ATM Fee',
          categoryId: 'cat-balance-correction',
          date: dateStr,
          time: timeStr,
          note: noteTag,
          createdAt,
        }
      : null,
  };
}

function upgradeExistingSelfLeg_(tx, walletId, txType, revertDelta) {
  const url =
    SUPABASE_URL +
    '/rest/v1/transactions?select=id,created_at&wallet_id=eq.' +
    encodeURIComponent(walletId) +
    '&type=eq.' +
    encodeURIComponent(txType) +
    '&amount=eq.' +
    tx.amount +
    '&date=eq.' +
    tx.date +
    '&deleted_at=is.null';
  const res = UrlFetchApp.fetch(url, { method: 'get', headers: supabaseHeaders_(), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return;
  const rows = JSON.parse(res.getContentText());
  if (!Array.isArray(rows) || rows.length === 0) return;
  const targetMs = tx.createdAt || 0;
  for (const r of rows) {
    if (targetMs && r.created_at && Math.abs(Number(r.created_at) - targetMs) > 15 * 60 * 1000) continue;
    UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/transactions?id=eq.' + encodeURIComponent(r.id), {
      method: 'delete',
      headers: supabaseHeaders_(),
      muteHttpExceptions: true,
    });
    adjustWalletBalance_(walletId, revertDelta);
    break;
  }
}

function hasDuplicateTx_(parsed, idPrefix) {
  let url =
    SUPABASE_URL +
    '/rest/v1/transactions?select=id,time,created_at&wallet_id=eq.' +
    encodeURIComponent(parsed.walletId) +
    '&type=eq.' +
    encodeURIComponent(parsed.type) +
    '&amount=eq.' +
    parsed.amount +
    '&date=eq.' +
    parsed.date +
    '&deleted_at=is.null';
  if (idPrefix) {
    url += '&id=like.' + encodeURIComponent(idPrefix + '*');
  }
  const res = UrlFetchApp.fetch(url, { method: 'get', headers: supabaseHeaders_(), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return false;
  const rows = JSON.parse(res.getContentText());
  if (!Array.isArray(rows) || rows.length === 0) return false;

  // Match within ±15 minutes if both have time/created_at
  const targetMs = parsed.createdAt || 0;
  for (const r of rows) {
    if (!targetMs || !r.created_at) return true;
    if (Math.abs(Number(r.created_at) - targetMs) <= 15 * 60 * 1000) {
      return true;
    }
  }
  return false;
}
