package com.yagami.diagnostic

import android.content.Context
import org.json.JSONObject

/**
 * Login with the YAGAMI server. The token stays on the phone; the server keeps only its hash.
 * The plan and the per-feature switches come from /api/me, so a paid plan can be turned on later from the admin page.
 */
object Auth {
    private const val GRACE_MS = 30L * 24 * 3600 * 1000      // works offline for 30 days after the last check

    private fun p(ctx: Context) = ctx.getSharedPreferences("yagami", Context.MODE_PRIVATE)
    fun token(ctx: Context): String = p(ctx).getString("auth_token", "").orEmpty()
    fun loggedIn(ctx: Context): Boolean = token(ctx).isNotBlank()
    private fun me(ctx: Context): JSONObject? = try { JSONObject(p(ctx).getString("me_json", "") ?: "") } catch (e: Exception) { null }

    fun name(ctx: Context) = me(ctx)?.optJSONObject("user")?.optString("name").orEmpty()
    fun phone(ctx: Context) = me(ctx)?.optJSONObject("user")?.optString("phone").orEmpty()
    fun plan(ctx: Context) = me(ctx)?.optJSONObject("user")?.optString("plan").orEmpty().ifBlank { "free" }
    fun priceText(ctx: Context) = me(ctx)?.optJSONObject("paywall")?.optString("price_text").orEmpty()
    fun upgradeWhatsapp(ctx: Context) = me(ctx)?.optJSONObject("paywall")?.optString("upgrade_whatsapp").orEmpty()

    /** Unknown feature or no info yet = allowed (the server decides; default is everything free). */
    fun allowed(ctx: Context, feature: String): Boolean = me(ctx)?.optJSONObject("features")?.optBoolean(feature, true) ?: true

    /** Logged in but not checked with the server for too long. */
    fun needsCheck(ctx: Context): Boolean = loggedIn(ctx) && System.currentTimeMillis() - p(ctx).getLong("me_ok_at", 0) > GRACE_MS

    private fun save(ctx: Context, o: JSONObject) {
        val e = p(ctx).edit()
        o.optString("token").takeIf { it.isNotBlank() }?.let { e.putString("auth_token", it) }
        o.remove("token")
        e.putString("me_json", o.toString()).putLong("me_ok_at", System.currentTimeMillis()).apply()
    }

    fun clear(ctx: Context) { p(ctx).edit().remove("auth_token").remove("me_json").remove("me_ok_at").apply() }

    private fun post(ctx: Context, path: String, body: JSONObject): Pair<Boolean, String> = try {
        val (code, resp) = Net.postJson(OnlineConfig.API + path, body.put("device", OnlineConfig.deviceId(ctx)).toString(), emptyMap(), timeoutMs = 75000)
        val o = try { JSONObject(resp) } catch (e: Exception) { JSONObject() }
        if (code == 200 && o.optBoolean("ok")) { save(ctx, o); true to "" }
        else false to o.optString("error").ifBlank { "Server se jawab nahi mila (HTTP $code). Thodi der baad try karein." }
    } catch (e: Exception) { false to "Internet se nahi mila: ${e.message ?: e.javaClass.simpleName}" }

    fun register(ctx: Context, name: String, phone: String, password: String) =
        post(ctx, "/api/auth/register", JSONObject().put("name", name).put("phone", phone).put("password", password))

    fun login(ctx: Context, phone: String, password: String) =
        post(ctx, "/api/auth/login", JSONObject().put("phone", phone).put("password", password))

    /** Refresh plan/features. Returns the HTTP code (0 = offline). 401/403 log the phone out. */
    fun refresh(ctx: Context): Int {
        if (!loggedIn(ctx)) return 401
        return try {
            val (code, body) = Net.get(OnlineConfig.API + "/api/me", mapOf("Authorization" to "Bearer " + token(ctx)), timeoutMs = 75000)
            if (code == 200) save(ctx, JSONObject(body))
            if (code == 401 || code == 403) { clear(ctx); if (code == 403) p(ctx).edit().putString("auth_msg", "Ye account band hai. YAGAMI se sampark karein.").apply() }
            code
        } catch (e: Exception) { 0 }
    }

    fun logout(ctx: Context) {
        val t = token(ctx)
        clear(ctx)
        if (t.isNotBlank()) try { Net.postJson(OnlineConfig.API + "/api/auth/logout", "{}", mapOf("Authorization" to "Bearer $t"), timeoutMs = 20000) } catch (e: Exception) {}
    }

    fun takeMessage(ctx: Context): String? = p(ctx).getString("auth_msg", null)?.also { p(ctx).edit().remove("auth_msg").apply() }
}
