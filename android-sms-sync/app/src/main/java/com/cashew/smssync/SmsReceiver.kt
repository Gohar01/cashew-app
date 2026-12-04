package com.cashew.smssync

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class SmsReceiver : BroadcastReceiver() {

    companion object {
        const val WEBHOOK_URL =
            "https://script.google.com/macros/s/AKfycbwcyRUf9-iLPQlXMDgP68JHaOI9kF-j5o7yKfg-2axb8CSqGBM6qbv7OTbCyPTXMvje-Q/exec"
        const val WEBHOOK_SECRET = "cashew-sms-2026"

        private val OTP_REGEX = Regex(
            """\b(otp|one\s*time\s*password|verification\s*code|passcode|pin|logged\s*in|login\s*alert)\b""",
            RegexOption.IGNORE_CASE
        )
        private val AMOUNT_REGEX = Regex("""(?:PKR\.?|Rs\.?)\s*:?\s*[\d,]+(?:\.\d+)?""", RegexOption.IGNORE_CASE)
        private val ALLOWED_SENDER_REGEX = Regex(
            """^(?:\+?92)?(8079|9355|3737)$|meezan|habib|hmb|nayapay|easypaisa|pso""",
            RegexOption.IGNORE_CASE
        )

        private val executor = Executors.newSingleThreadExecutor()

        fun isBankTransactionSms(sender: String, body: String): Boolean {
            if (!ALLOWED_SENDER_REGEX.containsMatchIn(sender.trim())) return false
            if (OTP_REGEX.containsMatchIn(body)) return false
            return AMOUNT_REGEX.containsMatchIn(body)
        }

        fun postToWebhook(context: Context, sender: String, body: String, timestamp: Long, onDone: ((String) -> Unit)? = null) {
            executor.execute {
                val statusMsg = sendPayload(context, sender, body, timestamp)
                onDone?.invoke(statusMsg)
            }
        }

        fun syncFromDec3(context: Context, onDone: (String) -> Unit) {
            executor.execute {
                val cal = java.util.Calendar.getInstance().apply {
                    set(2026, java.util.Calendar.DECEMBER, 3, 0, 0, 0)
                    set(java.util.Calendar.MILLISECOND, 0)
                }
                val sinceMillis = cal.timeInMillis
                val prefs = context.getSharedPreferences("cashew_sms_prefs", Context.MODE_PRIVATE)
                val syncedIds = prefs.getStringSet("synced_sms_ids_v3", emptySet())?.toMutableSet() ?: mutableSetOf()

                var totalChecked = 0
                var matched = 0
                var sent = 0
                var skipped = 0
                var failed = 0

                try {
                    val projection = arrayOf(
                        Telephony.Sms._ID,
                        Telephony.Sms.ADDRESS,
                        Telephony.Sms.BODY,
                        Telephony.Sms.DATE
                    )
                    context.contentResolver.query(
                        Telephony.Sms.Inbox.CONTENT_URI,
                        projection,
                        "${Telephony.Sms.DATE} >= ?",
                        arrayOf(sinceMillis.toString()),
                        "${Telephony.Sms.DATE} ASC"
                    )?.use { cursor ->
                        val idIdx = cursor.getColumnIndexOrThrow(Telephony.Sms._ID)
                        val addrIdx = cursor.getColumnIndexOrThrow(Telephony.Sms.ADDRESS)
                        val bodyIdx = cursor.getColumnIndexOrThrow(Telephony.Sms.BODY)
                        val dateIdx = cursor.getColumnIndexOrThrow(Telephony.Sms.DATE)

                        while (cursor.moveToNext()) {
                            totalChecked++
                            val smsId = cursor.getString(idIdx) ?: continue
                            val sender = cursor.getString(addrIdx) ?: ""
                            val body = cursor.getString(bodyIdx) ?: ""
                            val timestamp = cursor.getLong(dateIdx)

                            if (!isBankTransactionSms(sender, body)) continue
                            matched++

                            if (syncedIds.contains(smsId)) {
                                skipped++
                                continue
                            }

                            val status = sendPayload(context, sender, body, timestamp)
                            if (status.startsWith("HTTP 2") && !status.contains("Unrecognized SMS format")) {
                                syncedIds.add(smsId)
                                sent++
                            } else if (status.startsWith("HTTP 2")) {
                                failed++
                            } else {
                                failed++
                            }
                        }
                    }
                    prefs.edit()
                        .putStringSet("synced_sms_ids_v3", syncedIds)
                        .putBoolean("initial_sync_done", true)
                        .putString("initial_sync_summary", "Checked $totalChecked SMS since Dec 3, 2026 12:00 AM: $matched bank SMS ($sent synced, $skipped already synced, $failed failed).")
                        .apply()
                    onDone("Checked $totalChecked SMS since Dec 3, 2026 12:00 AM: $matched bank SMS ($sent synced, $skipped already synced, $failed failed).")
                } catch (e: Exception) {
                    onDone("Sync failed: ${e.message}")
                }
            }
        }

        private fun sendPayload(context: Context, sender: String, body: String, timestamp: Long): String {
            val statusMsg = try {
                val payload = JSONObject().apply {
                    put("secret", WEBHOOK_SECRET)
                    put("sender", sender)
                    put("message", body)
                    put("timestamp", timestamp)
                }.toString()

                val conn = (URL(WEBHOOK_URL).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    instanceFollowRedirects = true
                    doOutput = true
                    connectTimeout = 15000
                    readTimeout = 15000
                    setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                }
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(payload) }
                val code = conn.responseCode
                val respText = try {
                    (if (code in 200..299) conn.inputStream else conn.errorStream)
                        ?.bufferedReader()?.readText() ?: ""
                } catch (_: Exception) {
                    ""
                }
                conn.disconnect()
                "HTTP $code: $respText"
            } catch (e: Exception) {
                "Error: ${e.message}"
            }

            context.getSharedPreferences("cashew_sms_prefs", Context.MODE_PRIVATE)
                .edit()
                .putString("last_status", "$sender -> $statusMsg")
                .apply()
            return statusMsg
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent)
        if (messages.isNullOrEmpty()) return

        val sender = messages[0].displayOriginatingAddress ?: ""
        val fullBody = messages.joinToString("") { it.displayMessageBody ?: "" }.trim()
        val timestamp = messages[0].timestampMillis

        if (!isBankTransactionSms(sender, fullBody)) return

        val pendingResult = goAsync()
        postToWebhook(context, sender, fullBody, timestamp) {
            pendingResult.finish()
        }
    }
}
