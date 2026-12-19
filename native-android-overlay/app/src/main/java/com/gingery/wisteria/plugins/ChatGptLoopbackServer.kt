package com.gingery.wisteria.plugins

import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Temporary HTTP loopback listener for Sign in with ChatGPT.
 * Binds only 127.0.0.1 (never localhost / 0.0.0.0) and accepts
 * GET /auth/callback. Closed after success, cancel, timeout, or error.
 */
class ChatGptLoopbackServer {
    data class Callback(
        val query: Map<String, String>,
        val rawPath: String,
    )

    private val running = AtomicBoolean(false)
    @Volatile private var server: ServerSocket? = null
    @Volatile var port: Int = 0
        private set

    val redirectUri: String
        get() = "http://127.0.0.1:$port$CALLBACK_PATH"

    fun start(preferredPort: Int = PREFERRED_PORT): Int {
        stop()
        val bindAddr = InetAddress.getByName("127.0.0.1")
        val socket = tryBind(bindAddr, preferredPort) ?: tryBind(bindAddr, 0)
            ?: throw IllegalStateException("无法在 127.0.0.1 上打开回调监听")
        server = socket
        port = socket.localPort
        running.set(true)
        return port
    }

    fun awaitCallback(timeoutMs: Int): Callback {
        val socket = server ?: throw IllegalStateException("回调监听尚未启动")
        socket.soTimeout = timeoutMs
        while (running.get()) {
            val client = try {
                socket.accept()
            } catch (e: SocketException) {
                if (!running.get()) throw InterruptedException("登录已取消")
                throw e
            }
            client.soTimeout = 8_000
            try {
                val parsed = readRequest(client) ?: continue
                if (parsed.rawPath != CALLBACK_PATH) {
                    writeResponse(client, 404, "Not found")
                    continue
                }
                writeResponse(
                    client,
                    200,
                    "<!doctype html><meta charset=utf-8><title>Wisteria</title>" +
                        "<p>授权已返回紫藤，可以关闭此页并回到应用。</p>",
                )
                return parsed
            } finally {
                try {
                    client.close()
                } catch (_: Exception) {
                }
            }
        }
        throw InterruptedException("登录已取消")
    }

    fun stop() {
        running.set(false)
        try {
            server?.close()
        } catch (_: Exception) {
        }
        server = null
        port = 0
    }

    fun isRunning(): Boolean = running.get() && server?.isClosed == false

    private fun tryBind(addr: InetAddress, port: Int): ServerSocket? {
        return try {
            ServerSocket(port, 1, addr).also { it.reuseAddress = true }
        } catch (_: Exception) {
            null
        }
    }

    private fun readRequest(client: Socket): Callback? {
        val reader = BufferedReader(InputStreamReader(client.getInputStream(), StandardCharsets.US_ASCII))
        val requestLine = reader.readLine() ?: return null
        // Drain headers so the browser can finish the request.
        while (true) {
            val line = reader.readLine() ?: break
            if (line.isEmpty()) break
        }
        val parts = requestLine.split(' ')
        if (parts.size < 2 || parts[0] != "GET") return null
        val uri = URI(parts[1])
        val path = uri.path ?: return null
        return Callback(parseQuery(uri.rawQuery), path)
    }

    private fun writeResponse(client: Socket, status: Int, body: String) {
        val bytes = body.toByteArray(StandardCharsets.UTF_8)
        val reason = if (status == 200) "OK" else "Not Found"
        val header = "HTTP/1.1 $status $reason\r\n" +
            "Content-Type: text/html; charset=utf-8\r\n" +
            "Content-Length: ${bytes.size}\r\n" +
            "Connection: close\r\n\r\n"
        val out = client.getOutputStream()
        out.write(header.toByteArray(StandardCharsets.US_ASCII))
        out.write(bytes)
        out.flush()
    }

    companion object {
        const val CALLBACK_PATH = "/auth/callback"
        const val PREFERRED_PORT = 1455

        fun parseQuery(raw: String?): Map<String, String> {
            if (raw.isNullOrEmpty()) return emptyMap()
            val out = linkedMapOf<String, String>()
            for (pair in raw.split('&')) {
                if (pair.isEmpty()) continue
                val idx = pair.indexOf('=')
                val key = urlDecode(if (idx >= 0) pair.substring(0, idx) else pair)
                val value = if (idx >= 0) urlDecode(pair.substring(idx + 1)) else ""
                if (key.isNotEmpty()) out[key] = value
            }
            return out
        }

        private fun urlDecode(value: String): String =
            URLDecoder.decode(value, StandardCharsets.UTF_8.name())
    }
}
