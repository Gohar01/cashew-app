package com.cashew.smssync

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters

class SmsSyncWorker(
    appContext: Context,
    params: WorkerParameters
) : Worker(appContext, params) {

    override fun doWork(): Result {
        val remaining = SmsReceiver.flushPendingQueue(applicationContext)
        return if (remaining > 0) Result.retry() else Result.success()
    }
}
