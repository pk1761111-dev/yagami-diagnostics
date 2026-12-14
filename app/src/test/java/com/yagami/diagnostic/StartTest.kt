package com.yagami.diagnostic

import android.content.Context
import android.os.Looper
import org.robolectric.RuntimeEnvironment
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StartTest {
    private fun start(name: String) {
        val c = Robolectric.buildActivity(MainActivity::class.java).setup()
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(3))
        val f = MainActivity::class.java.getDeclaredField("screen"); f.isAccessible = true
        println("START[$name] screen=" + f.get(c.get()))
        c.pause().stop().destroy()
    }
    private fun prefs() = RuntimeEnvironment.getApplication().getSharedPreferences("yagami", 0)

    @Test fun freshInstall() = start("fresh")
    @Test fun langChosenNotLoggedIn() { prefs().edit().putString("lang", "hi").commit(); start("hi-nologin") }
    @Test fun upgradedFromOld() { prefs().edit().putString("lang", "hinglish").putString("brand", "TVS").putString("model", "Apache RTR 160 4V").commit(); start("upgrade") }
    @Test fun loggedIn() {
        prefs().edit().putString("lang", "en").putString("auth_token", "x").putString("me_json", """{"user":{"name":"A","phone":"9"},"features":{}}""").putLong("me_ok_at", System.currentTimeMillis()).commit()
        start("loggedin")
    }

    @Test fun crashScreenShownAfterCrash() {
        java.io.File(RuntimeEnvironment.getApplication().filesDir, "last_crash.txt").writeText("TEST CRASH\njava.lang.RuntimeException: boom")
        val c = Robolectric.buildActivity(MainActivity::class.java).setup()
        shadowOf(Looper.getMainLooper()).idle()
        val root = c.get().window.decorView
        fun texts(v: android.view.View): List<String> = if (v is android.widget.TextView) listOf(v.text.toString())
            else if (v is android.view.ViewGroup) (0 until v.childCount).flatMap { texts(v.getChildAt(it)) } else emptyList()
        val all = texts(root)
        println("CRASHSCREEN " + all.take(3))
        org.junit.Assert.assertTrue(all.any { it.contains("boom") })
    }
}
