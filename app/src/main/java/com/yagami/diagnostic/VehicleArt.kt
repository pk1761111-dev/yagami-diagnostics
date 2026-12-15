package com.yagami.diagnostic

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.os.SystemClock
import android.view.View
import kotlin.math.cos
import kotlin.math.sin

/** Body style of a model, used to pick its animated drawing. */
enum class VehicleKind { SCOOTER, SPORT, STREET, CLASSIC, ADVENTURE, COMMUTER }

object VehicleKinds {
    private val scooter = listOf("activa", "dio", "jupiter", "ntorq", "access", "burgman", "avenis", "fascino", "rayzr", "aerox",
        "maestro", "destini", "pleasure", "chetak", "iqube", "scooty", "pep", "zest", "grazia", "vida")
    private val sport = listOf("rr 310", "rc ", "ninja", "r15", "gixxer sf", "rs200", "220f", "cbr", "karizma", "200s")
    private val adventure = listOf("himalayan", "scram", "xpulse", "adventure", "scrambler", "v-strom")
    private val classic = listOf("classic", "bullet", "meteor", "hunter", "interceptor", "continental", "jawa", "perak", "roadster",
        "avenger", "intruder", "cb350", "h'ness", "w175", "x440", "harley")
    private val street = listOf("duke", "mt-15", "ns160", "ns200", "n160", "n250", "apache rtr", "dominar", "xtreme", "hornet",
        "fz", "z650", "gixxer", "cb300r", "raider", "sp 160", "unicorn")

    fun of(model: String): VehicleKind {
        val m = "${model.lowercase()} "
        return when {
            scooter.any { m.contains(it) } -> VehicleKind.SCOOTER
            sport.any { m.contains(it) } -> VehicleKind.SPORT
            adventure.any { m.contains(it) } -> VehicleKind.ADVENTURE
            classic.any { m.contains(it) } -> VehicleKind.CLASSIC
            street.any { m.contains(it) } -> VehicleKind.STREET
            else -> VehicleKind.COMMUTER
        }
    }
}

/**
 * Original animated drawing of a two-wheeler: wheels turn, the road rushes past, the body rides the
 * suspension and the headlight pulses. Each [VehicleKind] has its own silhouette and pace.
 */
class VehicleArtView(context: Context, private val tint: Int, private val kind: VehicleKind, private val animated: Boolean = true) : View(context) {
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val start = SystemClock.uptimeMillis() - (Math.random() * 900).toLong()

    private val speed = when (kind) { VehicleKind.SPORT -> 1.7f; VehicleKind.STREET -> 1.35f; VehicleKind.SCOOTER -> 0.85f; VehicleKind.CLASSIC -> 0.9f; else -> 1f }
    private val wheelR = when (kind) { VehicleKind.SCOOTER -> 10f; VehicleKind.ADVENTURE, VehicleKind.CLASSIC -> 14f; else -> 13f }
    private val wheelY = 59f - wheelR
    private val rearX = if (kind == VehicleKind.SCOOTER) 30f else 26f
    private val frontX = when (kind) { VehicleKind.SCOOTER -> 90f; VehicleKind.ADVENTURE -> 96f; else -> 94f }
    private val headlight = when (kind) {
        VehicleKind.SCOOTER -> floatArrayOf(97f, 22f); VehicleKind.SPORT -> floatArrayOf(102f, 30f)
        VehicleKind.CLASSIC -> floatArrayOf(100f, 24f); VehicleKind.ADVENTURE -> floatArrayOf(103f, 22f)
        else -> floatArrayOf(100f, 25f)
    }

    private fun c(hex: String) = Color.parseColor(hex)
    private fun dark(col: Int, f: Float = 0.55f) = Color.rgb((Color.red(col) * f).toInt(), (Color.green(col) * f).toInt(), (Color.blue(col) * f).toInt())
    private fun body(top: Float, bottom: Float) { fill.shader = LinearGradient(0f, top, 0f, bottom, tint, dark(tint), Shader.TileMode.CLAMP) }
    private fun path(vararg p: Float, close: Boolean = true) = Path().apply {
        moveTo(p[0], p[1]); var i = 2
        while (i < p.size) { lineTo(p[i], p[i + 1]); i += 2 }
        if (close) close()
    }

    private fun wheel(cv: Canvas, cx: Float, spin: Float) {
        val r = wheelR
        stroke.color = c("#26262B"); stroke.strokeWidth = r * 0.42f; cv.drawCircle(cx, wheelY, r, stroke)
        stroke.color = c("#8E8D95"); stroke.strokeWidth = 1.4f; cv.drawCircle(cx, wheelY, r * 0.56f, stroke)
        val spokes = if (kind == VehicleKind.CLASSIC) 8 else if (kind == VehicleKind.SCOOTER) 5 else 3
        stroke.strokeWidth = if (spokes == 8) 0.7f else 1.2f
        for (k in 0 until spokes) {
            val a = spin + k * (Math.PI * 2 / spokes).toFloat()
            cv.drawLine(cx, wheelY, cx + r * 0.72f * cos(a), wheelY + r * 0.72f * sin(a), stroke)
        }
        fill.color = c("#C9C8CF"); cv.drawCircle(cx, wheelY, 2.2f, fill)
    }

    override fun onDraw(cv: Canvas) {
        val t = if (animated) (SystemClock.uptimeMillis() - start) / 1000f else 0f
        val s = minOf(width / 120f, height / 64f)
        cv.save(); cv.translate((width - 120 * s) / 2f, (height - 64 * s) / 2f); cv.scale(s, s)

        fill.color = Color.argb(90, 0, 0, 0); cv.drawOval(RectF(14f, 58f, 106f, 63f), fill)
        if (animated) {
            stroke.color = Color.argb(60, 255, 255, 255); stroke.strokeWidth = 1.4f
            for (k in 0 until 3) { val x = 120f - ((t * 90f * speed + k * 50f) % 150f); cv.drawLine(x, 61.5f, x + 14f, 61.5f, stroke) }
            stroke.color = Color.argb(110, Color.red(tint), Color.green(tint), Color.blue(tint)); stroke.strokeWidth = 1.6f
            for (k in 0 until 3) {
                val ph = (t * 2.2f * speed + k * 0.33f) % 1f
                val len = 11f * (1f - ph); val x = 14f - ph * 12f
                cv.drawLine(x - len, 20f + k * 8f, x, 20f + k * 8f, stroke)
            }
        }
        val spin = t * 14f * speed
        wheel(cv, rearX, spin); wheel(cv, frontX, spin)

        cv.save()
        val bob = if (animated) sin(t * 9f * speed) * (if (kind == VehicleKind.ADVENTURE) 1.0f else 0.7f) else 0f
        cv.translate(0f, bob)
        when (kind) {
            VehicleKind.SCOOTER -> scooter(cv)
            VehicleKind.SPORT -> sport(cv)
            VehicleKind.STREET -> street(cv)
            VehicleKind.CLASSIC -> classic(cv)
            VehicleKind.ADVENTURE -> adventure(cv)
            VehicleKind.COMMUTER -> commuter(cv)
        }
        fill.shader = null
        // headlight + pulsing beam
        val hx = headlight[0]; val hy = headlight[1]
        fill.color = c("#FFE8A3"); cv.drawOval(RectF(hx - 2.6f, hy - 2.6f, hx + 2.6f, hy + 2.6f), fill)
        if (animated) {
            val a = (70 + 50 * sin(t * 4f)).toInt()
            fill.shader = LinearGradient(hx, hy, 120f, hy, Color.argb(a, 255, 232, 163), Color.TRANSPARENT, Shader.TileMode.CLAMP)
            cv.drawPath(path(hx, hy - 2f, 120f, hy - 8f, 120f, hy + 8f, hx, hy + 2f), fill)
            fill.shader = null
        }
        cv.restore()
        cv.restore()
        if (animated && isShown) postInvalidateOnAnimation()
    }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); if (animated) postInvalidateOnAnimation() }

    // ---- silhouettes (120 x 64 grid, facing right) ----

    private fun engine(cv: Canvas, l: Float, tp: Float, r: Float, b: Float) {
        fill.shader = null; fill.color = c("#3A3A40"); cv.drawRoundRect(RectF(l, tp, r, b), 3f, 3f, fill)
        stroke.color = c("#6A6A72"); stroke.strokeWidth = 1.1f
        var y = tp + 3f; while (y < b - 1.5f) { cv.drawLine(l + 3f, y, r - 3f, y, stroke); y += 3.2f }
    }

    private fun commuter(cv: Canvas) {
        stroke.color = c("#5A5A62"); stroke.strokeWidth = 3f
        cv.drawLine(rearX, wheelY, 54f, 40f, stroke); cv.drawLine(frontX, wheelY, 86f, 18f, stroke)
        stroke.color = c("#4A4A52"); stroke.strokeWidth = 2.6f; cv.drawLine(50f, 36f, 84f, 22f, stroke)
        engine(cv, 46f, 33f, 66f, 47f)
        stroke.color = c("#B8B7BE"); stroke.strokeWidth = 3f; cv.drawPath(Path().apply { moveTo(56f, 46f); quadTo(46f, 52f, 22f, 50f) }, stroke)
        body(18f, 32f)
        cv.drawPath(Path().apply { moveTo(60f, 22f); cubicTo(64f, 16f, 78f, 16f, 84f, 21f); lineTo(80f, 30f); lineTo(62f, 30f); close() }, fill)
        cv.drawPath(path(40f, 30f, 56f, 30f, 54f, 40f, 42f, 38f), fill)                         // side panel
        cv.drawPath(Path().apply { moveTo(84f, 38f); quadTo(94f, 30f, 104f, 38f); lineTo(102f, 40f); quadTo(94f, 34f, 86f, 40f); close() }, fill)
        fill.shader = null; fill.color = c("#1B1B1F")
        cv.drawRoundRect(RectF(24f, 21f, 62f, 26f), 2.5f, 2.5f, fill)                              // long flat seat
        stroke.color = c("#9A9AA2"); stroke.strokeWidth = 1.6f; cv.drawLine(20f, 24f, 28f, 22f, stroke) // grab rail
        stroke.color = c("#2C2C31"); stroke.strokeWidth = 2.4f; cv.drawLine(82f, 14f, 92f, 13f, stroke)
        fill.color = c("#4A4A52"); cv.drawCircle(99f, 25f, 4.2f, fill)
    }

    private fun street(cv: Canvas) {
        stroke.color = c("#5A5A62"); stroke.strokeWidth = 3f
        cv.drawLine(rearX, wheelY, 52f, 38f, stroke); cv.drawLine(frontX, wheelY, 84f, 18f, stroke)
        stroke.color = c("#4A4A52"); stroke.strokeWidth = 2.6f; cv.drawLine(52f, 38f, 82f, 22f, stroke)
        engine(cv, 46f, 32f, 70f, 48f)
        stroke.color = c("#B8B7BE"); stroke.strokeWidth = 3.2f; cv.drawPath(Path().apply { moveTo(58f, 48f); quadTo(54f, 54f, 40f, 52f) }, stroke)
        body(14f, 36f)
        cv.drawPath(Path().apply { moveTo(50f, 26f); cubicTo(54f, 16f, 70f, 14f, 80f, 18f); lineTo(84f, 22f); lineTo(76f, 31f); cubicTo(66f, 33f, 56f, 33f, 50f, 30f); close() }, fill)
        cv.drawPath(Path().apply { moveTo(84f, 16f); cubicTo(92f, 18f, 98f, 24f, 99f, 30f); lineTo(88f, 30f); lineTo(82f, 22f); close() }, fill)
        cv.drawPath(path(48f, 27f, 20f, 18f, 19f, 21f, 46f, 32f), fill)                          // sharp up-swept tail
        fill.shader = null; fill.color = c("#1B1B1F"); cv.drawRoundRect(RectF(30f, 19f, 52f, 25f), 3f, 3f, fill)
        stroke.color = Color.argb(120, 255, 255, 255); stroke.strokeWidth = 1.4f; cv.drawLine(58f, 20f, 74f, 18f, stroke)
        stroke.color = c("#2C2C31"); stroke.strokeWidth = 2.4f; cv.drawLine(80f, 13f, 90f, 10f, stroke)
    }

    private fun sport(cv: Canvas) {
        stroke.color = c("#5A5A62"); stroke.strokeWidth = 3f
        cv.drawLine(rearX, wheelY, 50f, 40f, stroke); cv.drawLine(frontX, wheelY, 88f, 22f, stroke)
        stroke.color = c("#B8B7BE"); stroke.strokeWidth = 3.4f; cv.drawLine(40f, 44f, 30f, 38f, stroke)   // short underslung can
        body(10f, 48f)
        // full fairing from nose to belly pan
        cv.drawPath(Path().apply {
            moveTo(104f, 33f); cubicTo(102f, 24f, 96f, 18f, 88f, 16f); lineTo(70f, 16f); cubicTo(64f, 16f, 58f, 20f, 54f, 22f)
            lineTo(48f, 46f); cubicTo(60f, 50f, 78f, 50f, 90f, 42f); cubicTo(96f, 40f, 101f, 37f, 104f, 33f); close()
        }, fill)
        cv.drawPath(path(54f, 22f, 16f, 14f, 15f, 17f, 44f, 30f), fill)                         // sharp tail
        fill.shader = null
        fill.color = Color.argb(200, 20, 24, 30); cv.drawPath(path(88f, 16f, 96f, 10f, 99f, 13f, 94f, 20f), fill) // windscreen
        fill.color = c("#1B1B1F"); cv.drawRoundRect(RectF(36f, 17f, 54f, 22f), 2.5f, 2.5f, fill)
        stroke.color = Color.argb(150, 255, 255, 255); stroke.strokeWidth = 1.3f
        cv.drawLine(60f, 30f, 92f, 28f, stroke); cv.drawLine(58f, 38f, 84f, 40f, stroke)         // racing stripes
        fill.color = c("#2C2C31"); cv.drawRoundRect(RectF(62f, 36f, 80f, 44f), 2f, 2f, fill)      // vent
    }

    private fun classic(cv: Canvas) {
        stroke.color = c("#5A5A62"); stroke.strokeWidth = 3f
        cv.drawLine(rearX, wheelY, 52f, 40f, stroke); cv.drawLine(frontX, wheelY, 88f, 20f, stroke)
        stroke.color = c("#4A4A52"); stroke.strokeWidth = 2.6f; cv.drawLine(50f, 38f, 86f, 22f, stroke)
        engine(cv, 46f, 30f, 68f, 48f)
        stroke.color = c("#C9C8CF"); stroke.strokeWidth = 3.4f; cv.drawLine(60f, 48f, 12f, 46f, stroke)   // long chrome peashooter
        body(16f, 34f)
        cv.drawPath(Path().apply { moveTo(56f, 27f); cubicTo(58f, 15f, 80f, 13f, 86f, 21f); cubicTo(86f, 28f, 80f, 31f, 70f, 31f); cubicTo(62f, 31f, 56f, 30f, 56f, 27f); close() }, fill)
        // deep fenders over both wheels
        stroke.shader = LinearGradient(0f, 28f, 0f, 46f, tint, dark(tint), Shader.TileMode.CLAMP); stroke.strokeWidth = 3.4f
        cv.drawArc(RectF(rearX - wheelR - 2f, wheelY - wheelR - 3f, rearX + wheelR + 2f, wheelY + wheelR), 190f, 130f, false, stroke)
        cv.drawArc(RectF(frontX - wheelR - 2f, wheelY - wheelR - 3f, frontX + wheelR + 2f, wheelY + wheelR), 200f, 120f, false, stroke)
        stroke.shader = null; fill.shader = null
        stroke.color = c("#E6D9A8"); stroke.strokeWidth = 1.2f; cv.drawLine(64f, 20f, 80f, 19f, stroke)    // pinstripe
        fill.color = c("#1B1B1F"); cv.drawRoundRect(RectF(34f, 21f, 56f, 27f), 3f, 3f, fill)                 // seat
        stroke.color = c("#9A9AA2"); stroke.strokeWidth = 1.2f; cv.drawLine(40f, 27f, 40f, 31f, stroke); cv.drawLine(50f, 27f, 50f, 31f, stroke)
        stroke.color = c("#2C2C31"); stroke.strokeWidth = 2.4f; cv.drawLine(84f, 14f, 94f, 15f, stroke)
        stroke.color = c("#C9C8CF"); stroke.strokeWidth = 1.4f; cv.drawCircle(100f, 24f, 4.6f, stroke)      // chrome headlamp ring
    }

    private fun adventure(cv: Canvas) {
        stroke.color = c("#5A5A62"); stroke.strokeWidth = 3f
        cv.drawLine(rearX, wheelY, 52f, 38f, stroke); cv.drawLine(frontX, wheelY, 88f, 14f, stroke)
        stroke.color = c("#4A4A52"); stroke.strokeWidth = 2.6f; cv.drawLine(50f, 36f, 86f, 18f, stroke)
        engine(cv, 46f, 30f, 68f, 46f)
        fill.color = c("#55555C"); cv.drawRect(RectF(48f, 47f, 70f, 50f), fill)                                // bash plate
        stroke.color = c("#B8B7BE"); stroke.strokeWidth = 3.2f; cv.drawPath(Path().apply { moveTo(58f, 44f); quadTo(40f, 40f, 24f, 22f) }, stroke) // high pipe
        body(10f, 34f)
        cv.drawPath(path(52f, 24f, 60f, 12f, 82f, 12f, 88f, 18f, 82f, 32f, 56f, 32f), fill)                    // big angular tank
        cv.drawPath(path(92f, 30f, 108f, 32f, 104f, 35f, 92f, 34f), fill)                                       // beak
        cv.drawPath(path(50f, 22f, 26f, 16f, 22f, 19f, 48f, 28f), fill)
        fill.shader = null
        fill.color = Color.argb(200, 20, 24, 30); cv.drawPath(path(92f, 14f, 98f, 2f, 102f, 4f, 98f, 18f), fill) // tall screen
        fill.color = c("#1B1B1F"); cv.drawRoundRect(RectF(28f, 15f, 56f, 21f), 3f, 3f, fill)
        stroke.color = c("#8E8D95"); stroke.strokeWidth = 1.6f; cv.drawRect(RectF(14f, 12f, 28f, 16f), stroke)  // luggage rack
        stroke.color = c("#2C2C31"); stroke.strokeWidth = 2.4f; cv.drawLine(84f, 8f, 94f, 7f, stroke)
    }

    private fun scooter(cv: Canvas) {
        val yW = wheelY
        // rear body bulging over the rear wheel, step-through floor, front apron
        body(12f, 50f)
        cv.drawPath(Path().apply {
            moveTo(14f, 34f); cubicTo(14f, 22f, 30f, 18f, 58f, 22f); lineTo(60f, 42f); lineTo(80f, 42f)
            lineTo(84f, 22f); cubicTo(86f, 14f, 92f, 10f, 96f, 12f); cubicTo(100f, 20f, 100f, 34f, 94f, yW - 4f)
            cubicTo(90f, yW - 10f, 86f, yW - 6f, 84f, yW + 2f); lineTo(46f, yW + 2f)
            cubicTo(44f, 40f, 20f, 40f, 16f, yW - 6f); close()
        }, fill)
        fill.shader = null
        fill.color = c("#2A2A2F"); cv.drawRect(RectF(58f, 42f, 82f, 46f), fill)                               // floorboard mat
        fill.color = c("#1B1B1F"); cv.drawPath(Path().apply { moveTo(22f, 22f); cubicTo(30f, 16f, 50f, 16f, 58f, 20f); lineTo(58f, 23f); cubicTo(46f, 21f, 30f, 21f, 22f, 25f); close() }, fill) // seat
        stroke.color = Color.argb(130, 255, 255, 255); stroke.strokeWidth = 1.3f
        cv.drawPath(Path().apply { moveTo(20f, 30f); cubicTo(28f, 26f, 44f, 26f, 54f, 28f) }, stroke)           // body crease
        stroke.color = c("#2C2C31"); stroke.strokeWidth = 2.4f; cv.drawLine(90f, 12f, 100f, 11f, stroke)        // handlebar
        fill.color = c("#FF5A4E"); cv.drawRoundRect(RectF(13f, 28f, 17f, 32f), 1f, 1f, fill)                    // tail lamp
    }
}
