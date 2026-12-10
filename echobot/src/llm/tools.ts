import type { Tool, ToolCall } from "../providers/providers.js";

// The LLM never touches data. It can only *ask* for a tool; this file checks the
// request and runs it. Phase 1 swaps getClinicInfo's fixed data for the database.

const CLINIC = {
  hours: "Monday to Saturday, 10 am to 1 pm and 5 pm to 8 pm",
  address: "Jodhpur Cross Road, Satellite, Ahmedabad",
  doctors: "Dr. Mehta, general physician",
};
type Topic = keyof typeof CLINIC;
const TOPICS = Object.keys(CLINIC) as Topic[];

// What the model sees: name, when to use it, and a JSON Schema for the arguments.
export const TOOLS: Tool[] = [
  {
    type: "function",
    function: {
      name: "getClinicInfo",
      description:
        "Get the clinic's opening hours, address or doctors. Use for any question about these.",
      parameters: {
        type: "object",
        properties: { topic: { type: "string", enum: TOPICS } },
        required: ["topic"],
      },
    },
  },
];

// The schema above is only a hint: models still send wrong or broken arguments.
// Returns the topic, or an error text the model can read and correct itself from.
export function validateClinicArgs(args: unknown): Topic | string {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return "arguments must be a JSON object";
  }
  const topic = (args as Record<string, unknown>).topic;
  if (!TOPICS.includes(topic as Topic)) {
    return `topic must be one of ${TOPICS.join(", ")}, got ${JSON.stringify(topic)}`;
  }
  return topic as Topic;
}

// Runs one tool call. Never throws: every problem becomes {error}, sent back to the model.
// async: real tools (Phase 1) read a database.
export async function runToolCall(call: ToolCall): Promise<object> {
  let args: unknown;
  try {
    // arguments is a JSON *string*, and models sometimes send "" for "no arguments".
    args = JSON.parse(call.function.arguments || "{}");
  } catch {
    return { error: "arguments are not valid JSON" };
  }
  if (call.function.name === "getClinicInfo") {
    const topic = validateClinicArgs(args);
    if (!TOPICS.includes(topic as Topic)) {
      return { error: topic };
    }
    return { [topic]: CLINIC[topic as Topic] };
  }
  return { error: `unknown tool ${call.function.name}` };
}
