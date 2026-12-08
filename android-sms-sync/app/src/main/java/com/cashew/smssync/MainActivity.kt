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
    private var initialSyncInProgress = false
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

        val refreshBtn = Button(this).apply {
            text = "Refresh Status"
            setOnClickListener { updateStatus() }
        }

        layout.addView(title)
        layout.addView(statusView)
        layout.addView(grantBtn)
        layout.addView(refreshBtn)
        setContentView(layout)

        if (!hasSmsPermissions()) {
            ActivityCompat.requestPermissions(this, smsPermissions, 101)
        } else {
            maybeRunInitialSync()
        }
        updateStatus()
    }

    override fun onResume() {
        super.onResume()
        maybeRunInitialSync()
        if (SmsReceiver.getPendingCount(this) > 0) {
            SmsReceiver.flushPendingQueueAsync(this) {
                runOnUiThread { updateStatus() }
            }
        }
        updateStatus()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        maybeRunInitialSync()
        updateStatus()
    }

    private fun maybeRunInitialSync() {
        if (!hasSmsPermissions() || initialSyncInProgress) return
        val prefs = getSharedPreferences("cashew_sms_prefs", Context.MODE_PRIVATE)
        if (prefs.getBoolean("initial_sync_done", false)) return

        initialSyncInProgress = true
        updateStatus("Running first sync from Dec 3, 2026 12:00 AM...")
        SmsReceiver.syncFromDec3(this) { summary ->
            runOnUiThread {
                initialSyncInProgress = false
                updateStatus(summary)
            }
        }
    }

    private fun hasSmsPermissions(): Boolean {
        return smsPermissions.all {
            ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
        }
    }

    private fun updateStatus(syncNote: String? = null) {
        val permText = if (hasSmsPermissions()) "GRANTED (Listening for 8079 & 9355)" else "NOT GRANTED"
        val prefs = getSharedPreferences("cashew_sms_prefs", Context.MODE_PRIVATE)
        val last = prefs.getString("last_status", "No bank SMS forwarded yet.")
        val initialSummary = syncNote ?: prefs.getString("initial_sync_summary", "Pending SMS permission...")
        val pendingCount = SmsReceiver.getPendingCount(this)
        val pendingLine = if (pendingCount > 0) "\nPending Offline Retry Queue: $pendingCount SMS (auto-syncs when online)\n" else ""
        statusView.text =
            "SMS Permission: $permText\n\n" +
            "OTP Protection: Enabled (OTPs/PINs/logins are ignored on-device)\n" +
            "Allowed Senders: Strictly 8079 & 9355 only\n\n" +
            "First Sync (since Dec 3, 2026 12:00 AM):\n$initialSummary\n\n" +
            "Last Sync:\n$last\n$pendingLine\n" +
            "Note (Android 13+): If SMS permission is greyed out, open App Info -> 3-dots -> Allow restricted settings."
    }
}
