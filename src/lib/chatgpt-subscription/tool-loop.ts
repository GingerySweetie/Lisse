import type { streamChatGptResponses } from '../../api/chatgpt-responses';
import type { ChatTurn } from '../../api/types';
import type { ToolCallRecord } from '../../types';
import type { findTool, Tool, ToolContext } from '../tools';
import type { ToolLoopCallbacks, ToolLoopResult } from '../tools/loop';


/**
 * Subscription tool loop. Reuses the existing local tool handlers so a
 * successful remember/update/forget still suppresses background extraction.
 */
export async function runSubscriptionToolLoop(args: {
  stream: typeof streamChatGptResponses;
  lookupTool: typeof findTool;
  model: string;
  initialTurns: ChatTurn[];
  tools: Tool[];
  ctx: ToolContext;
  signal?: AbortSignal;
  maxRounds?: number;
  callbacks?: ToolLoopCallbacks;
}): Promise<ToolLoopResult> {
  const {
    model,
    initialTurns,
    tools,
    ctx,
    signal,
    maxRounds = 6,
    callbacks,
  } = args;
  const continuation: ChatTurn[] = [...initialTurns];
  let text = '';
  let thinkingAcc = '';
  let usage: ToolLoopResult['usage'];
  let errored = false;
  let errorMessage: string | undefined;
  const toolCalls: ToolCallRecord[] = [];

  outer: for (let round = 0; round <= maxRounds; round++) {
    const finalReplyOnly = round === maxRounds;
    let sawToolCall = false;
    let roundText = '';
    const active: Record<string, { name: string; argsBuf: string }> = {};
    const completed: { id: string; name: string; input: unknown }[] = [];

    try {
      for await (const evt of args.stream({
        model,
        messages: continuation,
        signal,
        tools: finalReplyOnly ? [] : tools.map((t) => t.def),
      })) {
        if (evt.type === 'delta' && evt.delta) {
          text += evt.delta;
          roundText += evt.delta;
          callbacks?.onTextDelta?.(evt.delta);
        } else if (evt.type === 'thinking_delta' && evt.thinkingDelta) {
          thinkingAcc += evt.thinkingDelta;
          callbacks?.onThinkingDelta?.(evt.thinkingDelta);
        } else if (evt.type === 'tool_call_start' && evt.toolCallStart) {
          if (finalReplyOnly) {
            errored = true;
            errorMessage = '已达到工具调用上限，未能生成最终回复。';
            break outer;
          }
          sawToolCall = true;
          active[evt.toolCallStart.id] = {
            name: evt.toolCallStart.name,
            argsBuf: '',
          };
        } else if (evt.type === 'tool_call_args_delta' && evt.toolCallArgsDelta) {
          const current = active[evt.toolCallArgsDelta.id];
          if (current) current.argsBuf += evt.toolCallArgsDelta.chunk;
        } else if (evt.type === 'tool_call_end' && evt.toolCallEnd) {
          const current = active[evt.toolCallEnd.id];
          if (current) {
            let input: unknown = {};
            try {
              input = current.argsBuf ? JSON.parse(current.argsBuf) : {};
            } catch {
              input = { _rawArgs: current.argsBuf };
            }
            completed.push({
              id: evt.toolCallEnd.id,
              name: current.name,
              input,
            });
          }
        } else if (evt.type === 'error') {
          errored = true;
          errorMessage = evt.errorMessage;
          break outer;
        } else if (evt.type === 'done') {
          usage = evt.usage;
        }
      }
    } catch (err) {
      errored = true;
      errorMessage = err instanceof Error ? err.message : String(err);
      break;
    }

    if (!sawToolCall) {
      if (finalReplyOnly && !roundText.trim()) {
        errored = true;
        errorMessage = '工具调用已结束，但没有收到最终回复。';
      }
      break;
    }
    if (completed.length === 0) {
      errored = true;
      errorMessage = '工具调用未完成。';
      break;
    }

    const toolResultTurns: ChatTurn[] = [];
    for (const call of completed) {
      const tool =
        args.lookupTool(tools, call.name) ??
        args.lookupTool(tools, call.name.split('.').pop() ?? call.name);
      let result: unknown;
      let error: string | undefined;
      if (!tool) {
        error = `unknown tool: ${call.name}`;
      } else {
        try {
          result = await tool.handler(call.input, ctx);
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        }
      }
      const record: ToolCallRecord = {
        id: call.id,
        name: call.name,
        input: call.input,
        result,
        error,
      };
      toolCalls.push(record);
      await callbacks?.onToolCallResolved?.(record);
      toolResultTurns.push({
        role: 'tool',
        toolCallId: call.id,
        content: JSON.stringify(error ? { error } : (result ?? null)),
      });
    }

    continuation.push({
      role: 'assistant',
      content: roundText,
      toolCalls: completed,
    });
    for (const turn of toolResultTurns) continuation.push(turn);
  }

  return {
    text,
    thinking: thinkingAcc,
    toolCalls,
    usage,
    errored,
    errorMessage,
  };
}
