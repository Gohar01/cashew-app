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
        private val AMOUNT_REGEX = Regex("""(?:PKR|Rs\.?)\s*[\d,]+(?:\.\d+)?""", RegexOption.IGNORE_CASE)
        private val BANK_REGEX = Regex(
            """meezan|mbl|xxx1213|hmb|habib|\*4406|nayapay|easypaisa|3737|pso|hdc-025""",
            RegexOption.IGNORE_CASE
        )

        private val executor = Executors.newSingleThreadExecutor()

        fun isBankTransactionSms(sender: String, body: String): Boolean {
            if (OTP_REGEX.containsMatchIn(body)) return false
            if (!AMOUNT_REGEX.containsMatchIn(body)) return false
            return BANK_REGEX.containsMatchIn(sender) || BANK_REGEX.containsMatchIn(body)
        }

        fun postToWebhook(context: Context, sender: String, body: String, timestamp: Long, onDone: ((String) -> Unit)? = null) {
            executor.execute {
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
                onDone?.invoke(statusMsg)
            }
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
