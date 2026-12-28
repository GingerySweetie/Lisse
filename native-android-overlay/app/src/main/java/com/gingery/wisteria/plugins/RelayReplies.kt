package com.gingery.wisteria.plugins

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/** Only locally generated diagnostics may be copied to project history. */
internal class RelayProblem(message: String, val retryFormat: Boolean = false) : Exception(message)

internal object RelayReplies {
    const val LIMIT = 128000
    const val TOOL = "workshop_reply"

    // Buffer one action until both the finish reason and SSE terminator arrive.
    fun stream(reader: java.io.BufferedReader, guard: () -> Unit): String {
        val args = StringBuilder()
        val content = StringBuilder()
        var name = ""
        var id = ""
        var finish = ""
        var usage: JSONObject? = null
        var size = 0
        var tool = false
        fun invalid(): Nothing = throw RelayProblem("Grok 流格式异常，本轮未执行")
        while (true) {
            guard()
            val line = reader.readLine() ?: throw RelayProblem("Grok 流提前断开，未应用本轮修改，未自动重发")
            size += line.length + 1
            if (size > 8000000) throw RelayProblem("Grok 流过大，本轮未执行")
            if (!line.startsWith("data:")) continue
            val data = line.substring(5).trim()
            if (data == "[DONE]") break
            val frame = try { JSONObject(data) } catch (_: org.json.JSONException) { invalid() }
            if (frame.has("error") && !frame.isNull("error")) throw RelayProblem("Grok 流返回错误，本轮未执行")
            frame.optJSONObject("usage")?.let { usage = it }
            val choices = frame.optJSONArray("choices") ?: invalid()
            if (choices.length() == 0) continue
            val choice = choices.optJSONObject(0) ?: invalid()
            if (choices.length() != 1 || choice.optInt("index",0) != 0 || finish.isNotEmpty()) invalid()
            val delta = choice.optJSONObject("delta") ?: JSONObject()
            if (!delta.isNull("refusal") && delta.optString("refusal").isNotBlank()) invalid()
            if (!delta.isNull("content")) content.append(delta.optString("content"))
            val calls = delta.optJSONArray("tool_calls")
            if (calls != null && calls.length() > 0) {
                val call = calls.optJSONObject(0) ?: invalid()
                if (calls.length() != 1 || call.optInt("index",0) != 0) invalid()
                tool = true
                if (!call.isNull("id")) {
                    val value = call.optString("id")
                    if (id.isNotEmpty() && value != id) invalid()
                    id = value
                }
                val fn = call.optJSONObject("function") ?: invalid()
                if (!fn.isNull("name")) name += fn.optString("name")
                if (!fn.isNull("arguments")) args.append(fn.optString("arguments"))
            }
            if (args.length + content.length > 2000000) invalid()
            if (!choice.isNull("finish_reason")) finish = choice.optString("finish_reason")
        }
        if (finish.isBlank()) invalid()
        val message = JSONObject().put("content",content.toString())
        if (tool) {
            val fn = JSONObject().put("name",name).put("arguments",args.toString())
            message.put("tool_calls",JSONArray().put(JSONObject().put("function",fn)))
        }
        val choice = JSONObject().put("message",message).put("finish_reason",finish)
        return JSONObject().put("choices",JSONArray().put(choice)).put("usage",usage).toString()
    }

    // Data only. Never execute a model-selected function.
    fun grokTool(): JSONObject = JSONObject("""
{
  "type": "function",
  "function": {
    "name": "workshop_reply",
    "description": "提交一次工房群聊动作。没有用到的数组传空数组。",
    "parameters": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "action",
        "message",
        "tasks",
        "read",
        "edits"
      ],
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "discuss",
            "read",
            "edit",
            "approve",
            "ask_user"
          ]
        },
        "continueWork": {"type":"boolean","description":"edit 后仍需自己继续工作时设为 true"},
        "message": {
          "type": "string"
        },
        "tasks": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "title",
              "owner",
              "status"
            ],
            "properties": {
              "title": {
                "type": "string"
              },
              "owner": {
                "type": "string",
                "enum": [
                  "Codex",
                  "Grok"
                ]
              },
              "status": {
                "type": "string",
                "enum": [
                  "todo",
                  "doing",
                  "done"
                ]
              }
            }
          }
        },
        "read": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "edits": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "path",
              "before",
              "after"
            ],
            "properties": {
              "path": {
                "type": "string"
              },
              "before": {
                "type": "string"
              },
              "after": {
                "type": "string"
              }
            }
          }
        }
      }
    }
  }
}
    """)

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
            "stop","tool_calls" -> Unit
            "length","max_tokens" -> throw RelayProblem("Grok 回复被截断，请把修改拆成小块",true)
            "content_filter" -> throw RelayProblem("Grok 回复被过滤")
            else -> throw RelayProblem("Grok 未正常结束回复")
        }
        val message = choice.optJSONObject("message") ?: throw RelayProblem("Grok 接口缺少 message")
        val calls = message.optJSONArray("tool_calls")
        if (calls != null && calls.length() > 0) {
            if (calls.length() != 1) throw RelayProblem("Grok 返回多个动作，本轮未执行",true)
            val fn = calls.optJSONObject(0)?.optJSONObject("function")
            if (fn == null || fn.optString("name") != TOOL) throw RelayProblem("Grok 动作名称不匹配，本轮未执行")
            return when (val args = fn.opt("arguments")) {
                is String -> args
                is JSONObject -> args.toString()
                else -> throw RelayProblem("Grok 动作缺少参数",true)
            }
        }
        if (choice.optString("finish_reason") == "tool_calls") throw RelayProblem("Grok 返回空动作",true)
        if (message.optString("refusal","").isNotBlank() && !message.isNull("refusal")) throw RelayProblem("Grok 未接受请求")
        return message.opt("content") as? String ?: throw RelayProblem("Grok 接口缺少回复正文")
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
