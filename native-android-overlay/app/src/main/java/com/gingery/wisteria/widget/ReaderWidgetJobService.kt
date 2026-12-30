package com.gingery.wisteria.widget

import android.app.job.JobParameters
import android.app.job.JobService

/** OS-backed drain so acknowledged clicks still run if the process is killed. */
class ReaderWidgetJobService : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        ReaderWidgetUpdater.runSerialized {
            try {
                ReaderWidgetUpdater.drainNow(applicationContext)
            } finally {
                jobFinished(params, false)
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean = true
}
