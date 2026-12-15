package com.yagami.diagnostic

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Shader
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.view.View

/** Line icons drawn on a 24x24 grid (same look as the Shipping Control nav icons). */
class IconView(context: Context, private val kind: String, var color: Int) : View(context) {
    private val p = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND
    }

    override fun onDraw(c: Canvas) {
        val s = minOf(width, height) / 24f
        c.save()
        c.translate((width - 24 * s) / 2f, (height - 24 * s) / 2f)
        c.scale(s, s)
        p.color = color; p.strokeWidth = 1.8f; p.style = Paint.Style.STROKE
        val path = Path()
        when (kind) {
            "home" -> { path.moveTo(3f, 11f); path.lineTo(12f, 3.5f); path.lineTo(21f, 11f)
                path.moveTo(5.5f, 9.5f); path.lineTo(5.5f, 20f); path.lineTo(18.5f, 20f); path.lineTo(18.5f, 9.5f)
                path.moveTo(10f, 20f); path.lineTo(10f, 14f); path.lineTo(14f, 14f); path.lineTo(14f, 20f) }
            "scan" -> { c.drawCircle(10.5f, 10.5f, 6.5f, p); path.moveTo(15.5f, 15.5f); path.lineTo(20.5f, 20.5f) }
            "live" -> { path.moveTo(2.5f, 12f); path.lineTo(7f, 12f); path.lineTo(9.5f, 6f); path.lineTo(13.5f, 18f); path.lineTo(16f, 12f); path.lineTo(21.5f, 12f) }
            "report" -> { path.moveTo(6f, 3f); path.lineTo(14.5f, 3f); path.lineTo(19f, 7.5f); path.lineTo(19f, 21f); path.lineTo(6f, 21f); path.close()
                path.moveTo(14.5f, 3f); path.lineTo(14.5f, 7.5f); path.lineTo(19f, 7.5f)
                path.moveTo(9f, 12f); path.lineTo(16f, 12f); path.moveTo(9f, 16f); path.lineTo(14f, 16f) }
            "connect" -> { // bluetooth rune
                path.moveTo(7f, 7.5f); path.lineTo(16.5f, 16f); path.lineTo(12f, 20.5f); path.lineTo(12f, 3.5f); path.lineTo(16.5f, 8f); path.lineTo(7f, 16.5f) }
            "bell" -> { path.moveTo(6f, 16.5f); path.lineTo(6f, 11f); path.cubicTo(6f, 7.5f, 8.5f, 5f, 12f, 5f); path.cubicTo(15.5f, 5f, 18f, 7.5f, 18f, 11f)
                path.lineTo(18f, 16.5f); path.lineTo(19.5f, 18f); path.lineTo(4.5f, 18f); path.close()
                path.moveTo(10f, 20.5f); path.lineTo(14f, 20.5f); path.moveTo(12f, 3f); path.lineTo(12f, 5f) }
            "back" -> { path.moveTo(19f, 12f); path.lineTo(5f, 12f); path.moveTo(11f, 6f); path.lineTo(5f, 12f); path.lineTo(11f, 18f) }
            "warn" -> { path.moveTo(12f, 3.5f); path.lineTo(21.5f, 20f); path.lineTo(2.5f, 20f); path.close(); path.moveTo(12f, 10f); path.lineTo(12f, 14f); path.moveTo(12f, 17f); path.lineTo(12f, 17.2f) }
            "snow" -> { for (k in 0 until 3) { c.save(); c.rotate(k * 60f, 12f, 12f); c.drawLine(12f, 3f, 12f, 21f, p); c.drawLine(9.5f, 5f, 12f, 7f, p); c.drawLine(14.5f, 5f, 12f, 7f, p); c.drawLine(9.5f, 19f, 12f, 17f, p); c.drawLine(14.5f, 19f, 12f, 17f, p); c.restore() } }
            "chip" -> { c.drawRoundRect(RectF(6f, 6f, 18f, 18f), 2f, 2f, p); c.drawRect(RectF(9.5f, 9.5f, 14.5f, 14.5f), p)
                for (k in listOf(9f, 12f, 15f)) { c.drawLine(k, 3f, k, 6f, p); c.drawLine(k, 18f, k, 21f, p); c.drawLine(3f, k, 6f, k, p); c.drawLine(18f, k, 21f, k, p) } }
            "gear" -> { c.drawCircle(12f, 12f, 3.2f, p); c.drawCircle(12f, 12f, 7f, p)
                for (k in 0 until 8) { c.save(); c.rotate(k * 45f, 12f, 12f); c.drawLine(12f, 2.5f, 12f, 5f, p); c.restore() } }
            "abs" -> { c.drawCircle(12f, 12f, 6.5f, p); path.addArc(RectF(2.5f, 2.5f, 21.5f, 21.5f), 130f, 100f); path.addArc(RectF(2.5f, 2.5f, 21.5f, 21.5f), -50f, 100f) }
            "clear" -> { path.moveTo(4f, 7f); path.lineTo(20f, 7f); path.moveTo(9f, 7f); path.lineTo(9f, 4f); path.lineTo(15f, 4f); path.lineTo(15f, 7f)
                path.moveTo(6f, 7f); path.lineTo(7f, 20.5f); path.lineTo(17f, 20.5f); path.lineTo(18f, 7f); path.moveTo(10f, 11f); path.lineTo(10f, 17f); path.moveTo(14f, 11f); path.lineTo(14f, 17f) }
            "ai" -> { path.moveTo(12f, 3f); path.cubicTo(12.6f, 8.2f, 15.8f, 11.4f, 21f, 12f); path.cubicTo(15.8f, 12.6f, 12.6f, 15.8f, 12f, 21f)
                path.cubicTo(11.4f, 15.8f, 8.2f, 12.6f, 3f, 12f); path.cubicTo(8.2f, 11.4f, 11.4f, 8.2f, 12f, 3f); path.close()
                path.moveTo(19f, 3f); path.lineTo(19f, 6f); path.moveTo(17.5f, 4.5f); path.lineTo(20.5f, 4.5f) }
            "bike" -> { c.drawCircle(5.5f, 16f, 3.5f, p); c.drawCircle(18.5f, 16f, 3.5f, p)
                path.moveTo(5.5f, 16f); path.lineTo(9.5f, 10f); path.lineTo(14.5f, 10f); path.lineTo(18.5f, 16f)
                path.moveTo(9.5f, 10f); path.lineTo(12f, 16f); path.lineTo(14.5f, 10f)
                path.moveTo(14.5f, 10f); path.lineTo(13.5f, 6.5f); path.lineTo(16f, 6.5f) }
            "bag" -> { path.moveTo(4.5f, 8f); path.lineTo(19.5f, 8f); path.lineTo(18.5f, 20.5f); path.lineTo(5.5f, 20.5f); path.close()
                path.moveTo(8.5f, 10.5f); path.lineTo(8.5f, 7f); path.cubicTo(8.5f, 4.8f, 10f, 3.5f, 12f, 3.5f); path.cubicTo(14f, 3.5f, 15.5f, 4.8f, 15.5f, 7f); path.lineTo(15.5f, 10.5f) }
            "share" -> { c.drawCircle(18f, 5.5f, 2.5f, p); c.drawCircle(6f, 12f, 2.5f, p); c.drawCircle(18f, 18.5f, 2.5f, p)
                path.moveTo(8.2f, 10.8f); path.lineTo(15.8f, 6.7f); path.moveTo(8.2f, 13.2f); path.lineTo(15.8f, 17.3f) }
        }
        c.drawPath(path, p)
        c.restore()
    }
}

/** Yellow hexagon with a "Y" inside: the YAGAMI mark used on the Shipping Control header. */
class HexLogo(context: Context) : View(context) {
    private val p = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE; color = T.yellow; strokeJoin = Paint.Join.ROUND; strokeCap = Paint.Cap.ROUND
    }

    override fun onDraw(c: Canvas) {
        val s = minOf(width, height).toFloat()
        val cx = width / 2f; val cy = height / 2f; val r = s * 0.44f
        p.strokeWidth = s * 0.075f
        val hex = Path()
        for (k in 0 until 6) {
            val a = Math.toRadians((60.0 * k) - 90.0)
            val x = cx + r * Math.cos(a).toFloat(); val y = cy + r * Math.sin(a).toFloat()
            if (k == 0) hex.moveTo(x, y) else hex.lineTo(x, y)
        }
        hex.close()
        c.drawPath(hex, p)
        p.strokeWidth = s * 0.085f
        val y = Path()
        y.moveTo(cx - r * 0.42f, cy - r * 0.42f); y.lineTo(cx, cy + r * 0.02f); y.lineTo(cx + r * 0.42f, cy - r * 0.42f)
        y.moveTo(cx, cy + r * 0.02f); y.lineTo(cx, cy + r * 0.5f)
        c.drawPath(y, p)
    }
}

/** Ring progress with a big centre value and a small caption (the "12% RTO rate" ring). */
class RingView(context: Context) : View(context) {
    var frac = 0f; var value = "—"; var caption = ""; var ringColor = T.yellow
    private val track = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; color = T.s3; strokeCap = Paint.Cap.ROUND }
    private val arc = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND }
    private val big = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = T.white; textAlign = Paint.Align.CENTER; typeface = android.graphics.Typeface.DEFAULT_BOLD }
    private val small = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = T.muted; textAlign = Paint.Align.CENTER }

    override fun onDraw(c: Canvas) {
        val s = minOf(width, height).toFloat(); val sw = s * 0.09f
        track.strokeWidth = sw; arc.strokeWidth = sw; arc.color = ringColor
        val r = RectF(sw, sw, s - sw, s - sw)
        c.drawArc(r, 0f, 360f, false, track)
        c.drawArc(r, -90f, 360f * frac.coerceIn(0f, 1f), false, arc)
        big.textSize = s * 0.2f; small.textSize = s * 0.1f
        c.drawText(value, s / 2f, s / 2f + s * 0.04f, big)
        c.drawText(caption, s / 2f, s / 2f + s * 0.2f, small)
    }
}

/** Original side-view motorcycle drawing (generic, no real model), tank and fairing tinted with the brand colour. */
class BikeArtView(context: Context, private val tint: Int, private val animated: Boolean = false) : View(context) {
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val start = android.os.SystemClock.uptimeMillis() + (Math.random() * 900).toLong()

    private fun wheel(c: Canvas, cx: Float, spin: Float) {
        stroke.color = Color.parseColor("#2C2C31"); stroke.strokeWidth = 6f; c.drawCircle(cx, 46f, 13f, stroke)
        stroke.color = Color.parseColor("#8E8D95"); stroke.strokeWidth = 1.6f; c.drawCircle(cx, 46f, 7f, stroke)
        if (animated) {
            stroke.strokeWidth = 1.2f
            for (k in 0 until 3) {
                val a = spin + k * (Math.PI * 2 / 3).toFloat()
                c.drawLine(cx, 46f, cx + 9.5f * kotlin.math.cos(a), 46f + 9.5f * kotlin.math.sin(a), stroke)
            }
        }
        fill.color = Color.parseColor("#C9C8CF"); c.drawCircle(cx, 46f, 2.4f, fill)
    }

    override fun onDraw(c: Canvas) {
        val t = if (animated) (android.os.SystemClock.uptimeMillis() - start) / 1000f else 0f
        // drawn on a 120 x 64 grid, centred and scaled to fit
        val s = minOf(width / 120f, height / 64f)
        c.save(); c.translate((width - 120 * s) / 2f, (height - 64 * s) / 2f); c.scale(s, s)
        // ground shadow
        fill.color = alpha(Color.BLACK, 90); c.drawOval(RectF(14f, 58f, 106f, 63f), fill)
        if (animated) {
            // road lines rushing past
            stroke.color = alpha(Color.WHITE, 60); stroke.strokeWidth = 1.4f
            for (k in 0 until 3) {
                val x = 120f - ((t * 90f + k * 45f) % 150f)
                c.drawLine(x, 61f, x + 14f, 61f, stroke)
            }
            // speed streaks behind the bike
            stroke.color = alpha(tint, 110); stroke.strokeWidth = 1.6f
            for (k in 0 until 3) {
                val ph = (t * 2.2f + k * 0.33f) % 1f
                val len = 10f * (1f - ph)
                val x = 14f - ph * 12f
                c.drawLine(x - len, 22f + k * 7f, x, 22f + k * 7f, stroke)
            }
        }
        // wheels (spokes spin when animated)
        val spin = t * 14f
        wheel(c, 26f, spin); wheel(c, 94f, spin)
        // body bobs gently on the suspension
        val bob = if (animated) kotlin.math.sin(t * 9f) * 0.7f else 0f
        c.translate(0f, bob)
        // swingarm + fork
        stroke.color = Color.parseColor("#5A5A62"); stroke.strokeWidth = 3f
        c.drawLine(26f, 46f, 52f, 38f, stroke); c.drawLine(94f, 46f, 84f, 18f, stroke)
        // engine block
        fill.color = Color.parseColor("#3A3A40")
        c.drawRoundRect(RectF(46f, 32f, 70f, 48f), 3f, 3f, fill)
        stroke.color = Color.parseColor("#6A6A72"); stroke.strokeWidth = 1.2f
        for (k in 0 until 4) c.drawLine(49f, 35f + k * 3.2f, 67f, 35f + k * 3.2f, stroke)
        // exhaust
        stroke.color = Color.parseColor("#B8B7BE"); stroke.strokeWidth = 3.2f
        val ex = Path().apply { moveTo(56f, 47f); quadTo(48f, 54f, 30f, 52f) }
        c.drawPath(ex, stroke)
        // frame
        stroke.color = Color.parseColor("#4A4A52"); stroke.strokeWidth = 2.6f
        c.drawLine(52f, 38f, 82f, 22f, stroke)
        // tank + fairing (brand colour)
        val shade = LinearGradient(0f, 14f, 0f, 36f, tint, darker(tint), Shader.TileMode.CLAMP)
        fill.shader = shade
        val tank = Path().apply {
            moveTo(50f, 26f); cubicTo(54f, 16f, 70f, 14f, 80f, 18f); lineTo(84f, 22f); lineTo(76f, 31f); cubicTo(66f, 33f, 56f, 33f, 50f, 30f); close()
        }
        c.drawPath(tank, fill)
        val nose = Path().apply { moveTo(84f, 16f); cubicTo(92f, 18f, 98f, 24f, 99f, 30f); lineTo(88f, 30f); lineTo(82f, 22f); close() }
        c.drawPath(nose, fill)
        val tail = Path().apply { moveTo(48f, 27f); lineTo(22f, 22f); lineTo(20f, 25f); lineTo(46f, 32f); close() }
        c.drawPath(tail, fill)
        fill.shader = null
        // seat
        fill.color = Color.parseColor("#1B1B1F")
        c.drawRoundRect(RectF(30f, 20f, 52f, 26f), 3f, 3f, fill)
        // tank highlight
        stroke.color = alpha(Color.WHITE, 120); stroke.strokeWidth = 1.4f
        c.drawLine(58f, 20f, 74f, 18f, stroke)
        // handlebar + headlight + mirror
        stroke.color = Color.parseColor("#2C2C31"); stroke.strokeWidth = 2.4f
        c.drawLine(80f, 13f, 88f, 11f, stroke)
        fill.color = Color.parseColor("#FFE8A3"); c.drawOval(RectF(96f, 23f, 101f, 28f), fill)
        if (animated) {
            // headlight beam pulses
            val beamA = (70 + 50 * kotlin.math.sin(t * 4f)).toInt()
            fill.shader = LinearGradient(100f, 25f, 120f, 25f, alpha(Color.parseColor("#FFE8A3"), beamA), Color.TRANSPARENT, Shader.TileMode.CLAMP)
            c.drawPath(Path().apply { moveTo(100f, 24f); lineTo(120f, 18f); lineTo(120f, 34f); lineTo(100f, 27f); close() }, fill)
            fill.shader = null
        }
        c.restore()
        if (animated && isShown) postInvalidateOnAnimation()
    }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); if (animated) postInvalidateOnAnimation() }

    private fun darker(c: Int): Int = Color.rgb((Color.red(c) * 0.55f).toInt(), (Color.green(c) * 0.55f).toInt(), (Color.blue(c) * 0.55f).toInt())
}
