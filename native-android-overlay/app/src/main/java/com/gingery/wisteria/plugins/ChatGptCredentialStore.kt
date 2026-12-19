package com.gingery.wisteria.plugins

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/**
 * ChatGPT OAuth credentials live only in EncryptedSharedPreferences
 * backed by Android Keystore. Nothing here is written to IndexedDB,
 * logs, or Wisteria backups.
 */
class ChatGptCredentialStore(context: Context) {
    private val app = context.applicationContext
    private val prefs: SharedPreferences by lazy { openEncryptedPrefs(app) }
    private val hostPrefs: SharedPreferences by lazy {
        app.getSharedPreferences(HOST_PREFS, Context.MODE_PRIVATE)
    }

    fun hostId(): String {
        val existing = hostPrefs.getString(KEY_HOST_ID, null)
        if (!existing.isNullOrBlank()) return existing
        val created = "urn:uuid:${UUID.randomUUID()}"
        hostPrefs.edit().putString(KEY_HOST_ID, created).apply()
        return created
    }

    fun save(record: CredentialRecord) {
        prefs.edit().putString(KEY_RECORD, record.toJson().toString()).apply()
    }

    fun load(): CredentialRecord? {
        val raw = prefs.getString(KEY_RECORD, null) ?: return null
        return try {
            CredentialRecord.fromJson(JSONObject(raw))
        } catch (_: Exception) {
            null
        }
    }

    fun clearTokens() {
        val current = load() ?: return
        save(
            current.copy(
                idToken = "",
                accessToken = "",
                refreshToken = "",
                expiresAtMs = 0L,
                scopes = emptyList(),
            ),
        )
    }

    fun clearAll() {
        prefs.edit().remove(KEY_RECORD).apply()
    }

    private fun openEncryptedPrefs(context: Context): SharedPreferences {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        return EncryptedSharedPreferences.create(
            context,
            PREFS_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    data class CredentialRecord(
        val email: String,
        val issuer: String,
        val subject: String,
        val clientId: String,
        val hostId: String,
        val idToken: String,
        val accessToken: String,
        val refreshToken: String,
        val tokenType: String,
        val expiresAtMs: Long,
        val scopes: List<String>,
        val savedAtMs: Long,
    ) {
        val signedIn: Boolean
            get() = clientId.isNotBlank() && subject.isNotBlank() &&
                (accessToken.isNotBlank() || refreshToken.isNotBlank())

        val planUsageEnabled: Boolean
            get() = scopes.any { it == PLAN_SCOPE }

        fun toPublicJson(): JSONObject = JSONObject()
            .put("signedIn", signedIn)
            .put("email", email)
            .put("planUsageEnabled", planUsageEnabled)
            .put("expiresAtMs", expiresAtMs)
            .put("hasRefreshToken", refreshToken.isNotBlank())

        fun toJson(): JSONObject = JSONObject()
            .put("email", email)
            .put("issuer", issuer)
            .put("subject", subject)
            .put("client_id", clientId)
            .put("ext_agent_host_id", hostId)
            .put("id_token", idToken)
            .put("access_token", accessToken)
            .put("refresh_token", refreshToken)
            .put("token_type", tokenType)
            .put("expires_at_ms", expiresAtMs)
            .put("scopes", JSONArray(scopes))
            .put("saved_at_ms", savedAtMs)

        companion object {
            fun fromJson(obj: JSONObject): CredentialRecord {
                val scopes = mutableListOf<String>()
                val arr = obj.optJSONArray("scopes")
                if (arr != null) {
                    for (i in 0 until arr.length()) scopes.add(arr.optString(i))
                }
                return CredentialRecord(
                    email = obj.optString("email"),
                    issuer = obj.optString("issuer"),
                    subject = obj.optString("subject"),
                    clientId = obj.optString("client_id"),
                    hostId = obj.optString("ext_agent_host_id"),
                    idToken = obj.optString("id_token"),
                    accessToken = obj.optString("access_token"),
                    refreshToken = obj.optString("refresh_token"),
                    tokenType = obj.optString("token_type", "Bearer"),
                    expiresAtMs = obj.optLong("expires_at_ms"),
                    scopes = scopes,
                    savedAtMs = obj.optLong("saved_at_ms"),
                )
            }
        }
    }

    companion object {
        const val PLAN_SCOPE = "chatgpt.tokens.use.direct"
        private const val PREFS_NAME = "wisteria_chatgpt_oauth"
        private const val HOST_PREFS = "wisteria_chatgpt_host"
        private const val KEY_RECORD = "credential_record"
        private const val KEY_HOST_ID = "ext_agent_host_id"
    }
}
