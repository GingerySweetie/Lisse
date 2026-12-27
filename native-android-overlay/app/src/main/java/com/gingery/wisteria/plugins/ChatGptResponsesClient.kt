package com.gingery.wisteria.plugins

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Official ChatGPT plan usage HTTP client: GET /v1/models and
 * POST /v1/responses with store:false, stream:true. Tokens never leave
 * native code except as the Authorization header on these requests.
 */
class ChatGptResponsesClient {
    fun interface StreamSink {
        fun onEvent(payload: JSONObject)
    }

    fun listModels(accessToken: String): JSONArray {
        val conn = (URL("$API_BASE/models").openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 20_000
            readTimeout = 20_000
            setRequestProperty("Authorization", "Bearer $accessToken")
            setRequestProperty("Accept", "application/json")
        }
        val code = conn.responseCode
        val text = readAll(conn, error = code !in 200..299)
        if (code !in 200..299) {
            throw ResponsesHttpException(code, ChatGptOAuthClient.redact(text), extractErrorCode(text), requestId(conn))
        }
        val json = JSONObject(text)
        val models = json.optJSONArray("models")
            ?: throw IllegalStateException("模型列表格式不是官方 ChatGPT plan 目录")
        val out = JSONArray()
        for (i in 0 until models.length()) {
            val row = models.optJSONObject(i) ?: continue
            if (row.optString("visibility") != "list") continue
            val slug = row.optString("slug")
            if (slug.isBlank()) continue
            out.put(
                JSONObject()
                    .put("slug", slug)
                    .put("displayName", row.optString("display_name").ifBlank { slug }),
            )
        }
        return out
    }

    class StreamSession {
        val cancelled = AtomicBoolean(false)
        val connection = AtomicReference<HttpURLConnection?>(null)

        fun cancel() {
            cancelled.set(true)
            val conn = connection.get()
            try {
                conn?.inputStream?.close()
            } catch (_: Exception) {
            }
            try {
                conn?.disconnect()
            } catch (_: Exception) {
            }
        }
    }

    fun streamResponses(
        accessToken: String,
        body: JSONObject,
        session: StreamSession,
        sink: StreamSink,
    ) {
        if (body.optBoolean("store", true) || !body.optBoolean("stream", false)) {
            throw IllegalStateException("订阅请求必须 store:false 且 stream:true")
        }
        val conn = (URL("$API_BASE/responses").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 20_000
            readTimeout = 180_000
            setRequestProperty("Authorization", "Bearer $accessToken")
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("Accept", "text/event-stream")
        }
        session.connection.set(conn)
        if (session.cancelled.get()) {
            conn.disconnect()
            throw InterruptedException("已停止")
        }
        OutputStreamWriter(conn.outputStream, StandardCharsets.UTF_8).use { it.write(body.toString()) }
        val code = try {
            conn.responseCode
        } catch (e: Exception) {
            if (session.cancelled.get()) throw InterruptedException("已停止")
            throw e
        }
        if (code !in 200..299) {
            val text = readAll(conn, error = true)
            throw ResponsesHttpException(
                code,
                ChatGptOAuthClient.redact(text),
                extractErrorCode(text),
                requestId(conn),
            )
        }
        val observed = JSONObject()
        for (name in listOf("primary","secondary")) {
            val pct = conn.getHeaderField("x-codex-$name-used-percent")?.toDoubleOrNull() ?: continue
            if (pct in 0.0..100.0) observed.put(name,100.0 - pct)
        }
        if (observed.length() > 0) quota = observed.put("at",System.currentTimeMillis())
        val reader = BufferedReader(InputStreamReader(conn.inputStream, StandardCharsets.UTF_8))
        val data = StringBuilder()
        try {
            while (!session.cancelled.get()) {
                val line = try {
                    reader.readLine()
                } catch (e: Exception) {
                    if (session.cancelled.get()) throw InterruptedException("已停止")
                    throw e
                } ?: break
                if (line.isEmpty()) {
                    if (data.isNotEmpty()) {
                        emitData(data.toString(), sink)
                        data.setLength(0)
                    }
                    continue
                }
                if (line.startsWith("data:")) {
                    if (data.isNotEmpty()) data.append('\n')
                    data.append(line.substring(5).trim())
                }
            }
            if (data.isNotEmpty() && !session.cancelled.get()) emitData(data.toString(), sink)
        } finally {
            try {
                reader.close()
            } catch (_: Exception) {
            }
            conn.disconnect()
            session.connection.compareAndSet(conn, null)
        }
        if (session.cancelled.get()) throw InterruptedException("已停止")
    }

    private fun emitData(raw: String, sink: StreamSink) {
        if (raw == "[DONE]") return
        val obj = try {
            JSONObject(raw)
        } catch (_: Exception) {
            return
        }
        sink.onEvent(obj)
    }

    private fun readAll(conn: HttpURLConnection, error: Boolean): String {
        val stream = if (error) conn.errorStream ?: conn.inputStream else conn.inputStream
        val text = stream?.let { BufferedReader(InputStreamReader(it, StandardCharsets.UTF_8)).readText() } ?: ""
        conn.disconnect()
        return text
    }

    private fun requestId(conn: HttpURLConnection): String? =
        conn.getHeaderField("x-request-id") ?: conn.getHeaderField("X-Request-Id")

    class ResponsesHttpException(
        val status: Int,
        val body: String,
        val errorCode: String?,
        val requestId: String?,
    ) : IllegalStateException("Responses HTTP $status ${errorCode ?: ""}".trim())

    companion object {
        @Volatile var quota: JSONObject? = null
        const val API_BASE = "https://api.openai.com/v1"

        fun extractErrorCode(body: String): String? {
            return try {
                val obj = JSONObject(body)
                obj.optJSONObject("error")?.optString("code")?.ifBlank { null }
                    ?: obj.optString("code").ifBlank { null }
            } catch (_: Exception) {
                null
            }
        }
    }
}
