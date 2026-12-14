package com.yagami.diagnostic

import android.content.Context
import android.os.Build
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit

/** Saves the last crash so the next launch can show it (and the user can send it). */
object Crash {
    private fun file(ctx: Context) = File(ctx.filesDir, "last_crash.txt")

    fun install(ctx: Context) {
        val app = ctx.applicationContext
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            save(app, e, "thread ${t.name}")
            prev?.uncaughtException(t, e)
        }
    }

    fun save(ctx: Context, e: Throwable, where: String) {
        try {
            val sw = StringWriter(); e.printStackTrace(PrintWriter(sw))
            val v = try { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName } catch (x: Exception) { "?" }
            file(ctx).writeText("YAGAMI Diagnostics v$v · Android ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT}) · ${Build.MANUFACTURER} ${Build.MODEL}\n$where\n\n$sw".take(12000))
        } catch (x: Exception) {}
    }

    fun take(ctx: Context): String? = try { val f = file(ctx); if (f.exists()) f.readText().also { f.delete() } else null } catch (e: Exception) { null }

    /** Runs a block; a failure is saved instead of crashing the app. */
    inline fun <T> safe(ctx: Context, where: String, fallback: T, block: () -> T): T =
        try { block() } catch (e: Throwable) { save(ctx, e, where); fallback }

    /** Executor whose tasks can never crash the app. */
    fun guard(ctx: Context, inner: ExecutorService): ExecutorService = object : AbstractExecutorService() {
        override fun execute(command: Runnable) { inner.execute { try { command.run() } catch (e: Throwable) { save(ctx, e, "background task") } } }
        override fun shutdown() = inner.shutdown()
        override fun shutdownNow(): MutableList<Runnable> = inner.shutdownNow()
        override fun isShutdown() = inner.isShutdown
        override fun isTerminated() = inner.isTerminated
        override fun awaitTermination(t: Long, u: TimeUnit) = inner.awaitTermination(t, u)
    }
}
