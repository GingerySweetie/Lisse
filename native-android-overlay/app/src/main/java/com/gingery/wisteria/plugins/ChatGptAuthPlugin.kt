package com.gingery.wisteria.plugins

import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.browser.customtabs.CustomTabsIntent
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import java.net.SocketTimeoutException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native Sign in with ChatGPT + ChatGPT plan usage.
 * Tokens stay in Keystore-backed storage; JS only sees public status,
 * model slugs, and streamed text events.
 */
@CapacitorPlugin(name = "ChatGptAuth")
class ChatGptAuthPlugin : Plugin() {
    override fun load() {
        super.load()
        workshopTap(activity.intent)
    }

    override fun handleOnNewIntent(intent: Intent) {
        super.handleOnNewIntent(intent)
        workshopTap(intent)
    }

    private fun workshopTap(intent: Intent?) {
        val room = intent?.getStringExtra("workshopRoom") ?: return
        intent.removeExtra("workshopRoom")
        if (runCatching { java.util.UUID.fromString(room).toString() }.getOrNull() != room) return
        val data = JSObject()
        data.put("room",room)
        notifyListeners("workshopTap",data,true)
    }

    private val io = Executors.newCachedThreadPool()
    private val main = Handler(Looper.getMainLooper())
    private val store by lazy { ChatGptCredentialStore(context) }
    private val oauth = ChatGptOAuthClient()
    private val responses = ChatGptResponsesClient()
    private val loginBusy = AtomicBoolean(false)
    private val loginCancel = AtomicBoolean(false)
    private val loopback = ChatGptLoopbackServer()

    private val streams = ConcurrentHashMap<String, ChatGptResponsesClient.StreamSession>()

    @PluginMethod
    fun getStatus(call: PluginCall) {
        val rec = store.load()
        val ret = JSObject()
        ret.put("available", true)
        ret.put("hostId", store.hostId())
        if (rec == null || !rec.signedIn) {
            ret.put("signedIn", false)
            ret.put("planUsageEnabled", false)
            ret.put("email", "")
        } else {
            ret.put("signedIn", true)
            ret.put("planUsageEnabled", rec.planUsageEnabled)
            ret.put("email", rec.email)
            ret.put("expiresAtMs", rec.expiresAtMs)
        }
        call.resolve(ret)
    }

    @PluginMethod
    fun startLogin(call: PluginCall) {
        if (!loginBusy.compareAndSet(false, true)) {
            call.reject("登录已在进行中，请等待当前授权结束或先取消")
            return
        }
        loginCancel.set(false)
        val forceNew = call.getBoolean("forceNewAccount", false) ?: false
        val timeoutMs = (call.getInt("timeoutMs") ?: DEFAULT_TIMEOUT_MS).coerceIn(30_000, 10 * 60_000)
        io.execute {
            try {
                startLoginService()
                val discovery = oauth.discover()
                loopback.start()
                val pending = oauth.beginAuthorization(
                    discovery = discovery,
                    redirectUri = loopback.redirectUri,
                    hostId = store.hostId(),
                    saved = store.load(),
                    forceNewAccount = forceNew,
                )
                openSystemBrowser(pending.authorizeUrl)
                val callback = try {
                    loopback.awaitCallback(timeoutMs)
                } catch (e: SocketTimeoutException) {
                    throw IllegalStateException("登录超时，已关闭本机回调监听")
                }
                if (loginCancel.get()) throw InterruptedException("登录已取消")
                val query = callback.query
                val state = query["state"]
                if (state != pending.state) {
                    throw IllegalStateException("OAuth state 校验失败")
                }
                val error = query["error"]
                if (!error.isNullOrBlank()) {
                    throw IllegalStateException(
                        if (error == "access_denied") "已取消或未授予 ChatGPT 订阅权限"
                        else "授权失败: $error",
                    )
                }
                val code = query["code"] ?: throw IllegalStateException("回调缺少 authorization code")
                val issued = resolveIssuedClientId(pending, query["client_id"])
                val tokens = oauth.exchangeCode(discovery, pending, code, issued)
                if (tokens.idToken.isBlank()) throw IllegalStateException("token 响应缺少 id_token")
                val claims = oauth.validateIdToken(
                    discovery,
                    tokens.idToken,
                    issued,
                    pending.nonce,
                    pending.expectedSubject,
                )
                val email = claims.getStringClaim("email") ?: store.load()?.email.orEmpty()
                val record = ChatGptCredentialStore.CredentialRecord(
                    email = email,
                    issuer = discovery.issuer,
                    subject = claims.subject,
                    clientId = issued,
                    hostId = store.hostId(),
                    idToken = tokens.idToken,
                    accessToken = tokens.accessToken,
                    refreshToken = tokens.refreshToken.ifBlank { store.load()?.refreshToken.orEmpty() },
                    tokenType = tokens.tokenType,
                    expiresAtMs = System.currentTimeMillis() + tokens.expiresInSec * 1000,
                    scopes = tokens.scopes,
                    savedAtMs = System.currentTimeMillis(),
                )
                store.save(record)
                bringAppToFront()
                val ret = JSObject()
                ret.put("signedIn", true)
                ret.put("email", record.email)
                ret.put("planUsageEnabled", record.planUsageEnabled)
                resolveOnMain(call, ret)
            } catch (e: Exception) {
                val message = when (e) {
                    is InterruptedException -> e.message ?: "登录已取消"
                    else -> e.message ?: "登录失败"
                }
                Log.i(TAG, "login ended: ${ChatGptOAuthClient.redact(message)}")
                rejectOnMain(call, message)
            } finally {
                loopback.stop()
                stopLoginService()
                loginBusy.set(false)
            }
        }
    }

    @PluginMethod
    fun cancelLogin(call: PluginCall) {
        loginCancel.set(true)
        loopback.stop()
        stopLoginService()
        call.resolve()
    }

    @PluginMethod
    fun signOut(call: PluginCall) {
        WorkshopService.stop()
        ChatGptResponsesClient.quota = null
        io.execute {
            try {
                val rec = store.load()
                if (rec != null && rec.refreshToken.isNotBlank() && rec.clientId.isNotBlank()) {
                    try {
                        oauth.revoke(oauth.discover(), rec.clientId, rec.refreshToken)
                    } catch (e: Exception) {
                        Log.i(TAG, "revoke not confirmed: ${ChatGptOAuthClient.redact(e.message ?: "")}")
                    }
                }
                store.clearAll()
                resolveOnMain(call, JSObject().put("signedIn", false))
            } catch (e: Exception) {
                rejectOnMain(call, e.message ?: "退出失败")
            }
        }
    }

    @PluginMethod
    fun listModels(call: PluginCall) {
        io.execute {
            try {
                val token = requireAccessToken()
                val models = responses.listModels(token)
                val ret = JSObject()
                ret.put("models", models)
                resolveOnMain(call, ret)
            } catch (e: Exception) {
                rejectOnMain(call, mapNativeError(e))
            }
        }
    }

    @PluginMethod
    fun startResponseStream(call: PluginCall) {
        val streamId = call.getString("streamId")
        val bodyObj = call.getObject("body")
        if (streamId.isNullOrBlank() || bodyObj == null) {
            call.reject("streamId / body 不能空")
            return
        }
        val session = ChatGptResponsesClient.StreamSession()
        streams[streamId] = session
        call.setKeepAlive(true)
        io.execute {
            var completed = false
            try {
                val token = requireAccessToken()
                val body = JSONObject(bodyObj.toString())
                responses.streamResponses(token, body, session) { event ->
                    val type = event.optString("type")
                    if (type == "response.completed") completed = true
                    emitStream(streamId, "event", event)
                }
                if (session.cancelled.get()) {
                    emitStream(streamId, "cancelled", JSONObject())
                } else if (!completed) {
                    emitStream(
                        streamId,
                        "error",
                        JSONObject().put("message", "流结束但没有收到 response.completed"),
                    )
                } else {
                    emitStream(streamId, "done", JSONObject())
                }
            } catch (e: Exception) {
                if (session.cancelled.get() || e is InterruptedException) {
                    emitStream(streamId, "cancelled", JSONObject())
                } else {
                    emitStream(
                        streamId,
                        "error",
                        JSONObject().put("message", mapNativeError(e)),
                    )
                }
            } finally {
                streams.remove(streamId, session)
                main.post { call.resolve() }
            }
        }
    }

    @PluginMethod
    fun cancelResponseStream(call: PluginCall) {
        val streamId = call.getString("streamId")
        if (streamId.isNullOrBlank()) {
            call.reject("streamId 不能空")
            return
        }
        streams[streamId]?.cancel()
        emitStream(streamId, "cancelled", JSONObject())
        call.resolve()
    }

    @PluginMethod
    fun probeLoopback(call: PluginCall) {
        io.execute {
            val server = ChatGptLoopbackServer()
            try {
                val port = server.start()
                val bound = server.redirectUri
                val ret = JSObject()
                ret.put("ok", true)
                ret.put("port", port)
                ret.put("redirectUri", bound)
                ret.put("host", "127.0.0.1")
                resolveOnMain(call, ret)
            } catch (e: Exception) {
                rejectOnMain(call, e.message ?: "loopback 探测失败")
            } finally {
                server.stop()
            }
        }
    }

    private fun resolveIssuedClientId(pending: ChatGptOAuthClient.PendingAuth, callbackClientId: String?): String {
        val saved = pending.issuedClientIdHint
        if (!saved.isNullOrBlank()) {
            if (!callbackClientId.isNullOrBlank() && callbackClientId != saved) {
                throw IllegalStateException("回调 client_id 与已保存注册不一致")
            }
            return saved
        }
        if (callbackClientId.isNullOrBlank() || callbackClientId == ChatGptOAuthClient.DYNAMIC_CLIENT_ID) {
            throw IllegalStateException("首次注册回调缺少 issued client_id")
        }
        return callbackClientId
    }

    private fun requireAccessToken() = planAccessToken(store, oauth)

    @PluginMethod
    fun startWorkshop(call: PluginCall) {
        try {
            WorkshopService.launch(context, JSONObject(call.data.toString()))
            call.resolve()
        } catch (_: Exception) { call.reject("后台任务已存在或系统禁止启动，请在前台重试") }
    }

    @PluginMethod
    fun workshopStatus(call: PluginCall) {
        val state = WorkshopService.snapshot(context)
        state.put("quota", ChatGptResponsesClient.quota)
        call.resolve(state)
    }

    @PluginMethod
    fun workshopNote(call: PluginCall) {
        try {
            WorkshopService.add(call.getString("text") ?: "",call.getString("roomId") ?: "")
            call.resolve()
        } catch (_: Exception) { call.reject("补充未送达，请检查运行状态和字数") }
    }

    @PluginMethod
    fun workshopControl(call: PluginCall) {
        try {
            WorkshopService.control(context,call.getString("op") ?: "",call.getString("roomId") ?: "")
            call.resolve()
        } catch (_: Exception) { call.reject("操作未完成，请检查项目是否还在运行") }
    }

    @PluginMethod
    fun stopWorkshop(call: PluginCall) {
        WorkshopService.stop()
        call.resolve()
    }

    private fun mapNativeError(e: Exception): String {
        when (e) {
            is ChatGptResponsesClient.ResponsesHttpException -> {
                val code = e.errorCode
                val mapped = when (code) {
                    "subscription_sharing_usage_limit_exceeded" ->
                        "ChatGPT 订阅额度已用尽。请到 ChatGPT 设置 → Usage 查看，或手动切回原有 API。"
                    "subscription_sharing_usage_unavailable" ->
                        "暂时无法确认 ChatGPT 订阅额度，请稍后手动重试。"
                    "subscription_sharing_user_not_eligible" ->
                        "当前账号或工作区不能使用 ChatGPT 订阅用量。"
                    "subscription_sharing_unsupported_capability" ->
                        "当前订阅请求包含不受支持的参数或能力。"
                    "subscription_sharing_invalid_user",
                    "chatpass_v2_invalid_authorization_context",
                    "chatpass_v2_scope_not_authorized",
                    -> "ChatGPT 授权无效或已过期，请重新登录。"
                    "subscription_sharing_route_not_supported" ->
                        "订阅请求走了不受支持的接口。"
                    else -> null
                }
                if (mapped != null) return mapped
                if (e.status == 401) return "ChatGPT 授权无效或已过期，请重新登录。"
                if (e.status == 403) return "ChatGPT 订阅请求被拒绝（HTTP 403）。"
                if (e.status == 429) return "ChatGPT 订阅额度已用尽或请求过于频繁。请手动决定是否切回原有 API。"
                return "订阅请求失败 HTTP ${e.status}${if (e.requestId != null) " (${e.requestId})" else ""}"
            }
            is ChatGptOAuthClient.TokenHttpException -> {
                if (ChatGptOAuthClient.isTerminalRefreshError(e.errorCode) || e.status == 401) {
                    return "授权已过期，请重新登录 ChatGPT"
                }
                return "授权刷新失败 HTTP ${e.status}"
            }
            else -> return e.message ?: "订阅请求失败"
        }
    }

    private fun emitStream(streamId: String, kind: String, payload: JSONObject) {
        val data = JSObject()
        data.put("streamId", streamId)
        data.put("kind", kind)
        data.put("payload", JSObject.fromJSONObject(payload))
        main.post { notifyListeners("chatgptStream", data) }
    }

    private fun openSystemBrowser(url: String) {
        main.post {
            try {
                CustomTabsIntent.Builder().build().launchUrl(context, Uri.parse(url))
            } catch (_: Exception) {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
            }
        }
        // Give the UI thread a moment to launch the browser before blocking on accept.
        try {
            Thread.sleep(250)
        } catch (_: InterruptedException) {
        }
    }

    private fun bringAppToFront() {
        val intent = Intent(context, com.gingery.wisteria.MainActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT,
            )
        }
        context.startActivity(intent)
    }

    private fun startLoginService() {
        val intent = Intent(context, ChatGptLoginService::class.java)
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            context.startForegroundService(intent)
        } else {
            context.startService(intent)
        }
    }

    private fun stopLoginService() {
        context.stopService(Intent(context, ChatGptLoginService::class.java))
    }

    private fun resolveOnMain(call: PluginCall, ret: JSObject) {
        main.post { call.resolve(ret) }
    }

    private fun rejectOnMain(call: PluginCall, message: String) {
        main.post { call.reject(message) }
    }

    companion object {
        private const val TAG = "ChatGptAuth"
        private const val DEFAULT_TIMEOUT_MS = 5 * 60_000
    }
}

private val refreshLock = Any()
internal fun planAccessToken(store: ChatGptCredentialStore, oauth: ChatGptOAuthClient): String {
        synchronized(refreshLock) {
            val rec = store.load() ?: throw IllegalStateException("尚未登录 ChatGPT 订阅")
            if (!rec.planUsageEnabled) {
                throw IllegalStateException("当前登录未授予 ChatGPT 订阅用量权限")
            }
            val freshEnough = rec.accessToken.isNotBlank() &&
                rec.expiresAtMs - System.currentTimeMillis() > 60_000
            if (freshEnough) return rec.accessToken
            if (rec.refreshToken.isBlank() || rec.clientId.isBlank()) {
                throw IllegalStateException("授权已过期，请重新登录 ChatGPT")
            }
            return try {
                val tokens = oauth.refresh(oauth.discover(), rec.clientId, rec.refreshToken)
                val next = rec.copy(
                    accessToken = tokens.accessToken,
                    refreshToken = tokens.refreshToken.ifBlank { rec.refreshToken },
                    idToken = tokens.idToken.ifBlank { rec.idToken },
                    expiresAtMs = System.currentTimeMillis() + tokens.expiresInSec * 1000,
                    scopes = if (tokens.scopes.isNotEmpty()) tokens.scopes else rec.scopes,
                    savedAtMs = System.currentTimeMillis(),
                )
                store.save(next)
                next.accessToken
            } catch (e: ChatGptOAuthClient.TokenHttpException) {
                if (ChatGptOAuthClient.isTerminalRefreshError(e.errorCode)) {
                    store.clearTokens()
                    throw IllegalStateException("授权已过期，请重新登录 ChatGPT")
                }
                throw e
            }
        }
    }

