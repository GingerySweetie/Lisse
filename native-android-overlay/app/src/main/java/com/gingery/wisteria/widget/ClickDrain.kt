package com.gingery.wisteria.widget

/**
 * Apply queued clicks in order. A retryable failure stops the pass so the
 * OS job can back off; an exhausted click is acked and later clicks still run.
 */
object ClickDrain {
    fun run(
        peek: () -> PendingClick?,
        owned: (Int) -> Boolean,
        plan: (PendingClick) -> PendingClick,
        save: (PendingClick) -> Unit,
        commit: (PendingClick) -> String?,
        ack: (Long) -> Unit,
        scheduleRetry: (Int) -> Unit,
        touched: (widgetId: Int, bookId: String?) -> Unit,
    ) {
        while (true) {
            val click = peek() ?: break
            try {
                if (!owned(click.widgetId)) {
                    ack(click.seq)
                    continue
                }
                val planned = if (click.hasTarget) click else plan(click)
                if (!planned.hasTarget) {
                    ack(click.seq)
                    continue
                }
                if (!click.hasTarget) save(planned)
                val bookId = commit(planned)
                touched(click.widgetId, bookId)
            } catch (_: Exception) {
                val nextRetries = click.retries + 1
                if (RetryPolicy.shouldRetry(nextRetries)) {
                    save(click.copy(retries = nextRetries))
                    scheduleRetry(nextRetries)
                    break
                }
                ack(click.seq)
            }
        }
    }
}
