package com.gingery.wisteria.plugins

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class GrokRelayTest {
    private val sha = "a".repeat(40)
    private val room = JSONObject().put("goal","test").put("lines",JSONArray()).put("notes",JSONArray())
    private val speakers = mutableListOf<String>()
    private val contexts = mutableListOf<JSONObject>()
    private var headReads = 0
    private val edit = """{"action":"edit","message":"edit","edits":[{"path":"new.ts","before":"","after":"export {}"}]}"""
    private val reviewDone = """{"action":"approve","message":"verified","tasks":[{"title":"fix","owner":"Codex","status":"done"}]}"""
    private val approve = """{"action":"approve","message":"reviewed"}"""
    private val discuss = """{"action":"discuss","message":"question","tasks":[{"title":"fix","owner":"Codex","status":"doing"}]}"""

    private fun runRoom(vararg replies: String, pauseAfter: Int = -1) {
        val responses = replies.iterator()
        fun next(who:String, input:JSONObject):String {
            contexts.add(input)
            speakers.add(who)
            if (speakers.size > 1) assertTrue(input.getJSONArray("messages").length() > 0)
            return responses.next()
        }
        GrokRelay(
            model="grok-test",
            get={ path -> when {
                path.startsWith("/git/ref/") -> {
                    headReads++
                    """{"object":{"sha":"$sha"}}"""
                }
                path.startsWith("/git/commits/") -> """{"tree":{"sha":"$sha"}}"""
                path.startsWith("/git/trees/") -> """{"tree":[{"path":"index.ts","sha":"$sha","mode":"100644"}]}"""
                else -> error("unexpected URL $path")
            } },
            post=postMock@{ body ->
                val input = JSONObject(body.getJSONArray("messages").getJSONObject(1).getString("content"))
                assertTrue(body.getBoolean("stream"))
                assertEquals("required",body.getString("tool_choice"))
                assertFalse(body.getBoolean("parallel_tool_calls"))
                val fn = body.getJSONArray("tools").getJSONObject(0).getJSONObject("function")
                assertEquals("workshop_reply",fn.getString("name"))
                val raw = next("Grok",input)
                if (raw.startsWith("envelope:")) return@postMock raw.removePrefix("envelope:")
                val msg = JSONObject().put("content",raw)
                val choice = JSONObject().put("message",msg).put("finish_reason","stop")
                JSONObject().put("choices",JSONArray().put(choice)).toString()
            },
            ask={ _,data -> next("Codex",data) },
            snapshot={ JSONObject(room.toString()) },
            checkpoint={ delta,_,terminal ->
                val msg = delta.optJSONObject("message")
                if (msg != null) {
                    room.getJSONArray("lines").put(msg)
                    room.remove("direct")
                }
                for (key in delta.keys()) room.put(key,delta.get(key))
                terminal || (msg != null && speakers.size == pauseAfter)
            },
            guard={}
        ).run("main")
    }

    @Test fun codexCanEditAndGrokReviews() {
        runRoom(edit,approve)
        assertEquals(listOf("Codex","Grok"),speakers)
        assertTrue(room.getBoolean("approved"))
        assertEquals("new.ts",room.getJSONArray("staged").getJSONObject(0).getString("path"))
    }

    @Test fun resumeUsesPinnedRevisionAndSharedTaskList() {
        runRoom(discuss,edit,pauseAfter=2)
        assertFalse(room.optBoolean("approved"))
        runRoom(reviewDone)
        assertEquals(1,headReads)
        assertEquals(listOf("Codex","Grok","Codex"),speakers)
        assertEquals("Grok",room.getString("editor"))
        assertEquals("fix",room.getJSONArray("tasks").getJSONObject(0).getString("title"))
        assertTrue(room.getBoolean("approved"))
    }

    @Test fun mentionChangesSpeakerButDoesNotPermitSelfApproval() {
        room.put("direct","Grok")
        runRoom(edit,pauseAfter=1)
        room.put("direct","Grok")
        runRoom(approve,approve)
        assertEquals(listOf("Grok","Grok","Codex"),speakers)
        assertTrue(room.getBoolean("approved"))
    }

    @Test fun noPatchCannotPassAndQuestionStops() {
        runRoom(approve,"""{"action":"ask_user","message":"need input"}""")
        assertTrue(room.getBoolean("waiting"))
        assertFalse(room.optBoolean("approved"))
    }

    @Test fun unfinishedChecklistBlocksEarlyApproval() {
        runRoom(discuss, edit, approve, reviewDone)
        assertEquals(4,speakers.size)
        assertTrue(room.getBoolean("approved"))
    }

    @Test fun workingBeyondBothOldLimitsReachesReview() {
        room.put("next","Grok")
        val edits = Array(26) { edit.replace("new.ts","file$it.ts") }
        runRoom(*edits,approve)
        assertEquals(14,room.getInt("grokCalls"))
        assertEquals(13,room.getInt("codexCalls"))
        assertTrue(room.getBoolean("approved"))
        assertEquals(26,room.getJSONArray("staged").length())
    }

    @Test fun restoredRoomKeepsBothBatchesAndStagedFilesVisible() {
        val staged = JSONArray()
        for (i in 1..11) staged.put(JSONObject().put("path","f$i.ts").put("content","v$i"))
        room.put("staged",staged).put("next","Grok")
        fun read(start:Int) = JSONObject().put("action","read").put("message","read")
            .put("read",JSONArray((start until start+4).map { "f$it.ts" })).toString()
        runRoom(read(1),read(5),pauseAfter=2)
        runRoom(edit,pauseAfter=1)
        for (input in contexts) assertEquals(11,input.getJSONObject("files").length())
        assertEquals(12,room.getJSONArray("staged").length())
    }

    @Test fun repeatedReadsAutomaticallyHandOffAndFinish() {
        room.put("next","Grok").put("staged",JSONArray().put(JSONObject().put("path","a.ts").put("content","ok")))
        val read = """{"action":"read","message":"again","read":["a.ts"]}"""
        runRoom(*Array(8) { read },edit,approve)
        assertEquals("Codex",speakers[8])
        assertEquals("Grok",speakers[9])
        assertTrue(room.getBoolean("approved"))
        assertEquals(2,room.getJSONArray("staged").length())
    }

    @Test fun stalledDiscussionStops() {
        runRoom(*Array(12) { discuss })
        assertEquals(12,speakers.size)
        assertTrue(room.getBoolean("stalled"))
        assertFalse(room.optBoolean("approved"))
    }

    @Test fun splitArgumentsAndUsage() {
        val data = """
            : ping

            data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"workshop_reply","arguments":"{"}}]}}]}

            data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"}"}}]},"finish_reason":"tool_calls"}]}

            data: {"choices":[],"usage":{"total_tokens":42}}

            data: [DONE]
        """.trimIndent()
        val envelope = RelayReplies.stream(data.reader().buffered()) {}
        var tokens = 0L
        assertEquals("{}",RelayReplies.grokEnvelope(envelope) { tokens = it })
        assertEquals(42L,tokens)
        failsWith("提前断开") { RelayReplies.stream(data.substringBefore("[DONE]").trimEnd().removeSuffix("data:").reader().buffered()) {} }
        failsWith("格式异常") { RelayReplies.stream(data.replace("\"index\":0","\"index\":1").reader().buffered()) {} }
    }

    @Test fun grokCanKeepEditingBeforeIndependentReview() {
        room.put("next","Grok")
        runRoom(edit.replace("\"action\"","\"continueWork\":true,\"action\""),edit.replace("new.ts","second.ts"),approve)
        assertEquals(listOf("Grok","Grok","Codex"),speakers)
        assertTrue(room.getBoolean("approved"))
    }

    private fun failsWith(part:String, call:()->Unit) {
        try { call(); fail("expected failure") }
        catch (e: RelayProblem) { assertTrue(e.message.orEmpty().contains(part)) }
    }

    @Test fun longCompleteCodexReplyIsAccepted() {
        val raw = edit.replace("export {}", "a".repeat(19000))
        assertEquals(raw,RelayReplies.completed(raw,true))
        runRoom(raw,approve)
        assertTrue(room.getBoolean("approved"))
        assertEquals(19000,room.getJSONArray("staged").getJSONObject(0).getString("content").length)
    }

    @Test fun codexStreamFailuresAreDistinct() {
        failsWith("完成标记"){RelayReplies.completed("partial",false)}
        failsWith("没有返回文本"){RelayReplies.completed(" ",true)}
        failsWith("超过"){RelayReplies.completed("x".repeat(RelayReplies.LIMIT + 1),true)}
    }

    @Test fun grokTruncationKeepsReportedUsage() {
        var used = 0L
        failsWith("截断") {
            RelayReplies.grokEnvelope("""{"choices":[{"finish_reason":"length"}],"usage":{"total_tokens":321}}"""){used=it}
        }
        assertEquals(321L,used)
    }

    @Test fun invalidActionsNeverDiscardStagedEdits() {
        runRoom(edit,pauseAfter=1)
        val before = room.getJSONArray("staged").toString()
        failsWith("JSON"){ runRoom("{","{") }
        failsWith("协议"){ runRoom("{","""{"action":"edit","message":"x","edits":[{}]}""") }
        assertEquals(before,room.getJSONArray("staged").toString())
        runRoom(approve)
        assertTrue(room.getBoolean("approved"))
    }

    @Test fun interruptKeepsDoneTasksAndDrafts() {
        val tasks = JSONArray("""[{"status":"doing"},{"status":"done"}]""")
        room.put("tasks",tasks).put("running",true).put("processing","Grok").put("staged",JSONArray().put("a"))
        RelayReplies.interrupted(room)
        assertFalse(room.getBoolean("running"))
        assertFalse(room.has("processing"))
        assertEquals("todo",tasks.getJSONObject(0).getString("status"))
        assertEquals("done",tasks.getJSONObject(1).getString("status"))
        assertEquals("a",room.getJSONArray("staged").getString(0))
    }

    private fun tool(raw: String, name: String = "workshop_reply"): String {
        val fn = JSONObject().put("name",name).put("arguments",raw)
        val msg = JSONObject().put("tool_calls",JSONArray().put(JSONObject().put("function",fn)))
        val choice = JSONObject().put("message",msg).put("finish_reason","tool_calls")
        return "envelope:" + JSONObject().put("choices",JSONArray().put(choice)).toString()
    }

    @Test fun structuredGrokEditAndReview() {
        runRoom(discuss,tool(edit),reviewDone)
        assertEquals("Grok",room.getString("editor"))
        assertTrue(room.getBoolean("approved"))
    }

    @Test fun onlyGrokRetriesAfterTruncation() {
        runRoom(edit,"""envelope:{"choices":[{"finish_reason":"length"}],"usage":{"total_tokens":19}}""",tool(approve))
        assertEquals(listOf("Codex","Grok","Grok"),speakers)
        assertEquals(19L,room.getLong("tokens"))
        assertEquals(1,room.getJSONArray("staged").length())
        assertTrue(room.getBoolean("approved"))
    }

    @Test fun malformedThenFixedDoesNotReplayPatch() {
        runRoom(discuss,tool("{"),tool(edit),reviewDone)
        assertEquals(2,room.getInt("grokCalls"))
        assertEquals(1,room.getJSONArray("staged").length())
    }

    @Test fun foreignToolsAreNeverExecutedOrRetried() {
        failsWith("名称"){ runRoom(edit,tool(approve,"shell")) }
        assertEquals(2,speakers.size)
        assertFalse(room.optBoolean("approved"))
    }

    @Test fun refusalDoesNotRetry() {
        failsWith("过滤"){ runRoom(edit,"""envelope:{"choices":[{"finish_reason":"content_filter"}]}""") }
        assertEquals(2,speakers.size)
    }
}
