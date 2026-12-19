package com.gingery.wisteria.plugins

import android.net.Uri
import android.util.Base64
import com.nimbusds.jose.JWSAlgorithm
import com.nimbusds.jose.jwk.source.JWKSourceBuilder
import com.nimbusds.jose.proc.JWSVerificationKeySelector
import com.nimbusds.jose.proc.SecurityContext
import com.nimbusds.jwt.JWTClaimsSet
import com.nimbusds.jwt.proc.DefaultJWTProcessor
import net.openid.appauth.AuthorizationRequest
import net.openid.appauth.AuthorizationServiceConfiguration
import net.openid.appauth.CodeVerifierUtil
import net.openid.appauth.ResponseTypeValues
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.security.SecureRandom

/**
 * Official Sign in with ChatGPT (open-source / ChatGPT plan usage) client.
 * Uses AppAuth for PKCE + authorization request construction, then validates
 * the ID token against OpenAI JWKS. No private ChatGPT backend-api routes.
 */
class ChatGptOAuthClient {
    data class Discovery(
        val issuer: String,
        val authorizationEndpoint: String,
        val tokenEndpoint: String,
        val jwksUri: String,
        val revocationEndpoint: String?,
    )

    data class PendingAuth(
        val state: String,
        val nonce: String,
        val codeVerifier: String,
        val redirectUri: String,
        val clientIdForAuthorize: String,
        val issuedClientIdHint: String?,
        val authorizeUrl: String,
        val expectedSubject: String?,
    )

    data class TokenSet(
        val accessToken: String,
        val refreshToken: String,
        val idToken: String,
        val tokenType: String,
        val expiresInSec: Long,
        val scopes: List<String>,
    )

    fun discover(): Discovery {
        val json = getJson(DISCOVERY_URL)
        val issuer = json.getString("issuer")
        if (issuer != ISSUER) {
            throw IllegalStateException("OIDC issuer 不匹配: $issuer")
        }
        return Discovery(
            issuer = issuer,
            authorizationEndpoint = json.getString("authorization_endpoint"),
            tokenEndpoint = json.getString("token_endpoint"),
            jwksUri = json.getString("jwks_uri"),
            revocationEndpoint = json.optString("revocation_endpoint").ifBlank { null },
        )
    }

    fun beginAuthorization(
        discovery: Discovery,
        redirectUri: String,
        hostId: String,
        saved: ChatGptCredentialStore.CredentialRecord?,
        forceNewAccount: Boolean,
    ): PendingAuth {
        val random = SecureRandom()
        val state = randomUrlToken(random, 24)
        val nonce = randomUrlToken(random, 24)
        val verifier = CodeVerifierUtil.generateRandomCodeVerifier()
        val challenge = CodeVerifierUtil.deriveCodeVerifierChallenge(verifier)
        val reuse = !forceNewAccount && saved != null && saved.clientId.isNotBlank() &&
            saved.clientId != DYNAMIC_CLIENT_ID
        val clientId = if (reuse) saved!!.clientId else DYNAMIC_CLIENT_ID

        val service = AuthorizationServiceConfiguration(
            Uri.parse(discovery.authorizationEndpoint),
            Uri.parse(discovery.tokenEndpoint),
        )
        val extras = linkedMapOf(
            "resource" to RESOURCE,
            "ext_agent_host_id" to hostId,
        )
        if (!reuse) {
            extras["agent_name_hint"] = AGENT_NAME
        } else {
            if (saved!!.idToken.isNotBlank()) extras["id_token_hint"] = saved.idToken
            if (saved.email.isNotBlank()) extras["login_hint"] = saved.email
        }

        val request = AuthorizationRequest.Builder(
            service,
            clientId,
            ResponseTypeValues.CODE,
            Uri.parse(redirectUri),
        )
            .setScope(SCOPES)
            .setState(state)
            .setNonce(nonce)
            .setCodeVerifier(verifier, challenge, "S256")
            .setAdditionalParameters(extras)
            .build()

        return PendingAuth(
            state = state,
            nonce = nonce,
            codeVerifier = verifier,
            redirectUri = redirectUri,
            clientIdForAuthorize = clientId,
            issuedClientIdHint = if (reuse) saved!!.clientId else null,
            authorizeUrl = request.toUri().toString(),
            expectedSubject = if (reuse) saved!!.subject else null,
        )
    }

    fun exchangeCode(
        discovery: Discovery,
        pending: PendingAuth,
        code: String,
        issuedClientId: String,
    ): TokenSet {
        val body = form(
            mapOf(
                "grant_type" to "authorization_code",
                "client_id" to issuedClientId,
                "code" to code,
                "code_verifier" to pending.codeVerifier,
                "redirect_uri" to pending.redirectUri,
                "resource" to RESOURCE,
            ),
        )
        return parseTokenResponse(postForm(discovery.tokenEndpoint, body))
    }

    fun refresh(discovery: Discovery, clientId: String, refreshToken: String): TokenSet {
        val body = form(
            mapOf(
                "grant_type" to "refresh_token",
                "client_id" to clientId,
                "refresh_token" to refreshToken,
                "resource" to RESOURCE,
            ),
        )
        return parseTokenResponse(postForm(discovery.tokenEndpoint, body))
    }

    fun revoke(discovery: Discovery, clientId: String, refreshToken: String) {
        val endpoint = discovery.revocationEndpoint ?: return
        val body = form(
            mapOf(
                "token" to refreshToken,
                "token_type_hint" to "refresh_token",
                "client_id" to clientId,
            ),
        )
        postFormAllowEmpty(endpoint, body)
    }

    fun validateIdToken(
        discovery: Discovery,
        idToken: String,
        issuedClientId: String,
        nonce: String,
        expectedSubject: String?,
    ): JWTClaimsSet {
        val jwkSource = JWKSourceBuilder.create<SecurityContext>(URI(discovery.jwksUri).toURL()).build()
        val processor = DefaultJWTProcessor<SecurityContext>()
        processor.jwsKeySelector = JWSVerificationKeySelector(JWSAlgorithm.RS256, jwkSource)
        val claims = processor.process(idToken, null)
        if (claims.issuer != discovery.issuer) {
            throw IllegalStateException("ID token issuer 无效")
        }
        val audiences = claims.audience ?: emptyList()
        if (!audiences.contains(issuedClientId)) {
            throw IllegalStateException("ID token audience 与 issued client_id 不符")
        }
        val exp = claims.expirationTime?.time ?: 0L
        if (exp + 5_000 < System.currentTimeMillis()) {
            throw IllegalStateException("ID token 已过期")
        }
        val tokenNonce = claims.getStringClaim("nonce")
        if (tokenNonce != nonce) {
            throw IllegalStateException("ID token nonce 不匹配")
        }
        val sub = claims.subject
        if (sub.isNullOrBlank()) {
            throw IllegalStateException("ID token 缺少 sub")
        }
        if (!expectedSubject.isNullOrBlank() && expectedSubject != sub) {
            throw IllegalStateException("返回的 ChatGPT 账号与当前选择不一致")
        }
        return claims
    }

    private fun parseTokenResponse(json: JSONObject): TokenSet {
        val access = json.optString("access_token")
        if (access.isBlank()) throw IllegalStateException("token 响应缺少 access_token")
        val scope = json.optString("scope")
        val scopes = if (scope.isBlank()) emptyList() else scope.split(Regex("\\s+")).filter { it.isNotBlank() }
        return TokenSet(
            accessToken = access,
            refreshToken = json.optString("refresh_token"),
            idToken = json.optString("id_token"),
            tokenType = json.optString("token_type", "Bearer"),
            expiresInSec = json.optLong("expires_in", 3600L),
            scopes = scopes,
        )
    }

    private fun getJson(url: String): JSONObject {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 15_000
            readTimeout = 15_000
            setRequestProperty("Accept", "application/json")
        }
        return readJson(conn)
    }

    private fun postForm(url: String, body: String): JSONObject {
        val conn = openFormPost(url, body)
        return readJson(conn)
    }

    private fun postFormAllowEmpty(url: String, body: String) {
        val conn = openFormPost(url, body)
        val code = conn.responseCode
        if (code !in 200..299) {
            val err = readBody(conn, error = true)
            throw IllegalStateException("撤销会话失败 HTTP $code ${redact(err)}")
        }
        conn.disconnect()
    }

    private fun openFormPost(url: String, body: String): HttpURLConnection {
        return (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 20_000
            readTimeout = 20_000
            setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            setRequestProperty("Accept", "application/json")
            OutputStreamWriter(outputStream, StandardCharsets.UTF_8).use { it.write(body) }
        }
    }

    private fun readJson(conn: HttpURLConnection): JSONObject {
        val code = conn.responseCode
        val text = readBody(conn, error = code !in 200..299)
        if (code !in 200..299) {
            throw TokenHttpException(code, redact(text), parseErrorCode(text))
        }
        return JSONObject(text)
    }

    private fun readBody(conn: HttpURLConnection, error: Boolean): String {
        val stream = if (error) conn.errorStream ?: conn.inputStream else conn.inputStream
        val text = stream?.let { BufferedReader(InputStreamReader(it, StandardCharsets.UTF_8)).readText() } ?: ""
        conn.disconnect()
        return text
    }

    class TokenHttpException(
        val status: Int,
        val body: String,
        val errorCode: String?,
    ) : IllegalStateException("OAuth HTTP $status ${errorCode ?: ""}".trim())

    companion object {
        const val ISSUER = "https://auth.openai.com"
        const val DISCOVERY_URL = "https://auth.openai.com/.well-known/openid-configuration"
        const val RESOURCE = "https://api.openai.com/v1"
        const val DYNAMIC_CLIENT_ID = "dynamic_agent_client"
        const val AGENT_NAME = "Wisteria"
        const val SCOPES =
            "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"

        fun randomUrlToken(random: SecureRandom, bytes: Int): String {
            val buf = ByteArray(bytes)
            random.nextBytes(buf)
            return Base64.encodeToString(buf, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        }

        fun form(fields: Map<String, String>): String =
            fields.entries.joinToString("&") { (k, v) ->
                URLEncoder.encode(k, "UTF-8") + "=" + URLEncoder.encode(v, "UTF-8")
            }

        fun parseErrorCode(body: String): String? {
            return try {
                val obj = JSONObject(body)
                obj.optString("error").ifBlank { obj.optJSONObject("error")?.optString("code") }
                    ?.ifBlank { null }
            } catch (_: Exception) {
                null
            }
        }

        fun redact(text: String): String {
            return text
                .replace(Regex("(?i)(access_token|refresh_token|id_token|code_verifier)=([^&\\s]+)"), "$1=<redacted>")
                .replace(Regex("eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+"), "<jwt>")
                .take(400)
        }

        fun isTerminalRefreshError(code: String?): Boolean {
            val c = code?.lowercase() ?: return false
            return c in setOf(
                "invalid_grant",
                "invalid_refresh_token",
                "token_expired",
                "refresh_token_expired",
                "refresh_token_invalidated",
                "refresh_token_reused",
            )
        }
    }
}
