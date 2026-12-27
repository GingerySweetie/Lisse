package com.gingery.wisteria.plugins

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class GrokRelayTest {
    private val sha = "a".repeat(40)
    private val room = JSONObject().put("goal","test").put("lines",JSONArray()).put("notes",JSONArray())
    private val speakers = mutableListOf<String>()
    private var headReads = 0
    private val edit = """{"action":"edit","message":"edit","edits":[{"path":"new.ts","before":"","after":"export {}"}]}"""
    private val approve = """{"action":"approve","message":"reviewed"}"""
    private val discuss = """{"action":"discuss","message":"question","tasks":[{"title":"fix","owner":"Codex","status":"doing"}]}"""

    private fun runRoom(vararg replies: String, pauseAfter: Int = -1) {
        val responses = replies.iterator()
        fun next(who:String, input:JSONObject):String {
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
            post={ body ->
                val input = JSONObject(body.getJSONArray("messages").getJSONObject(1).getString("content"))
                val msg = JSONObject().put("content",next("Grok",input))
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
        runRoom(approve)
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

    @Test fun budgetStopsDiscussion() {
        runRoom(*Array(8) { discuss })
        assertEquals(8,speakers.size)
        assertTrue(room.getString("phase").contains("上限"))
    }
}
