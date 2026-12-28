package com.gingery.wisteria.plugins

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/** Only locally generated diagnostics may be copied to project history. */
internal class RelayProblem(message: String) : Exception(message)

internal object RelayReplies {
    const val LIMIT = 128000

    fun completed(text: String, done: Boolean): String {
        if (!done) throw RelayProblem("Codex 响应流提前结束，未收到完成标记")
        if (text.isBlank()) throw RelayProblem("Codex 已完成，但没有返回文本")
        if (text.length > LIMIT) throw RelayProblem("Codex 回复超过 $LIMIT 字符，请拆分修改")
        return text.trim()
    }

    private fun json(raw: String, source: String): JSONObject {
        val text = raw.trim().removePrefix("\uFEFF").trim()
        if (text.isBlank()) throw RelayProblem("$source 返回空文本")
        val body = if (text.startsWith("```") && text.endsWith("```") && text.length >= 6)
            text.substring(3,text.length-3).trim().removePrefix("json").removePrefix("JSON").trim()
        else text
        return try {
            val reader = JSONTokener(body)
            val result = reader.nextValue()
            if (result !is JSONObject || reader.nextClean() != '\u0000') throw RelayProblem("$source 需要单个 JSON 对象")
            result
        } catch (_: org.json.JSONException) {
            throw RelayProblem("$source JSON 解析失败（${text.length} 字符），未应用本轮修改")
        }
    }

    fun grokEnvelope(raw: String, usage: (Long) -> Unit): String {
        val envelope = json(raw,"Grok 接口")
        envelope.optJSONObject("usage")?.optLong("total_tokens")?.takeIf { it > 0 }?.let(usage)
        val choice = envelope.optJSONArray("choices")?.optJSONObject(0)
            ?: throw RelayProblem("Grok 接口缺少 choices，未取得回复")
        when (choice.optString("finish_reason")) {
            "stop" -> Unit
            "length","max_tokens" -> throw RelayProblem("Grok 回复被截断，请把修改拆成小块")
            "content_filter" -> throw RelayProblem("Grok 回复被过滤")
            else -> throw RelayProblem("Grok 未正常结束回复")
        }
        return choice.optJSONObject("message")?.opt("content") as? String
            ?: throw RelayProblem("Grok 接口缺少回复正文")
    }

    fun action(raw: String, who: String): JSONObject {
        if (raw.length > LIMIT) throw RelayProblem("$who 回复超过 $LIMIT 字符，请拆分修改")
        val obj = json(raw,who)
        fun invalid(field: String): Nothing = throw RelayProblem("$who 协议校验失败：请检查 $field")
        val action = obj.optString("action")
        if (action !in listOf("discuss","read","edit","approve","ask_user")) invalid("action")
        if ((obj.opt("message") as? String).isNullOrBlank()) invalid("message")
        if (action == "read") {
            val paths = obj.optJSONArray("read") ?: invalid("read")
            if (paths.length() == 0 || (0 until paths.length()).any { paths.opt(it) !is String }) invalid("read")
        }
        if (action == "edit") {
            val edits = obj.optJSONArray("edits") ?: invalid("edits")
            if (edits.length() !in 1..60) invalid("edits 数量")
            for (i in 0 until edits.length()) {
                val e = edits.optJSONObject(i) ?: invalid("edits[$i]")
                for (k in listOf("path","before","after")) if (e.opt(k) !is String) invalid("edits[$i].$k")
            }
        } else if (obj.optJSONArray("edits")?.length()?.let { it > 0 } == true) invalid("action 和 edits 不匹配")
        return obj
    }

    fun interrupted(state: JSONObject) {
        val tasks = state.optJSONArray("tasks") ?: JSONArray()
        for (i in 0 until tasks.length()) {
            val item = tasks.optJSONObject(i) ?: continue
            if (item.optString("status") == "doing") item.put("status","todo")
        }
        state.put("running",false).put("pausing",false)
        state.remove("processing")
        state.remove("requestStart")
    }
}
