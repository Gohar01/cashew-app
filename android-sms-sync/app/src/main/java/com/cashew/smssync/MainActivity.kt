package com.cashew.smssync

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    private lateinit var statusView: TextView
    private val smsPermissions = arrayOf(
        Manifest.permission.RECEIVE_SMS,
        Manifest.permission.READ_SMS
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 48, 48, 48)
        }

        val title = TextView(this).apply {
            text = "Cashew Private SMS Sync"
            textSize = 20f
            setPadding(0, 0, 0, 24)
        }

        statusView = TextView(this).apply {
            textSize = 14f
            setPadding(0, 0, 0, 32)
        }

        val grantBtn = Button(this).apply {
            text = "Grant SMS Permission"
            setOnClickListener {
                ActivityCompat.requestPermissions(this@MainActivity, smsPermissions, 101)
            }
        }

        val syncYesterdayBtn = Button(this).apply {
            text = "Sync SMS Since Yesterday"
            setOnClickListener {
                if (!hasSmsPermissions()) {
                    ActivityCompat.requestPermissions(this@MainActivity, smsPermissions, 101)
                    return@setOnClickListener
                }
                isEnabled = false
                text = "Syncing..."
                SmsReceiver.syncRecentSms(this@MainActivity, 1) { summary ->
                    runOnUiThread {
                        isEnabled = true
                        text = "Sync SMS Since Yesterday"
                        updateStatus(summary)
                    }
                }
            }
        }

        val refreshBtn = Button(this).apply {
            text = "Refresh Status"
            setOnClickListener { updateStatus() }
        }

        layout.addView(title)
        layout.addView(statusView)
        layout.addView(grantBtn)
        layout.addView(syncYesterdayBtn)
        layout.addView(refreshBtn)
        setContentView(layout)

        if (!hasSmsPermissions()) {
            ActivityCompat.requestPermissions(this, smsPermissions, 101)
        }
        updateStatus()
    }

    override fun onResume() {
        super.onResume()
        updateStatus()
    }

    private fun hasSmsPermissions(): Boolean {
        return smsPermissions.all {
            ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
        }
    }

    private fun updateStatus(syncNote: String? = null) {
        val permText = if (hasSmsPermissions()) "GRANTED (Listening for bank SMS)" else "NOT GRANTED"
        val last = getSharedPreferences("cashew_sms_prefs", Context.MODE_PRIVATE)
            .getString("last_status", "No bank SMS forwarded yet.")
        val syncLine = if (syncNote != null) "\nManual Sync:\n$syncNote\n" else ""
        statusView.text =
            "SMS Permission: $permText\n\n" +
            "OTP Protection: Enabled (OTPs/PINs/logins are ignored on-device)\n" +
            "Supported Banks: Meezan, HabibMetro, NayaPay, EasyPaisa, PSO\n\n" +
            "Last Sync:\n$last\n$syncLine\n" +
            "Note (Android 13+): If SMS permission is greyed out, open App Info -> 3-dots -> Allow restricted settings."
    }
}
