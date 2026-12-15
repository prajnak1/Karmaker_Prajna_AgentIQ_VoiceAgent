import { createServer } from "node:http";
import { appendFile, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

function loadEnv() {
  const path = join(root, ".env");
  if (!existsSync(path)) return;
  for (const line of requireText(path).split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || match[1] in process.env) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[match[1]] = value;
  }
}

function requireText(path) {
  // Synchronous read keeps environment loading ahead of server startup.
  return readFileSync(path, "utf8");
}

import { readFileSync } from "node:fs";
loadEnv();

const port = Number(process.env.PORT || 3000);
const apiKey = process.env.OPENAI_API_KEY;
const textModel = process.env.OPENAI_TEXT_MODEL || "gpt-5.4-mini";
const maxBodyBytes = 18 * 1024 * 1024;
const promptPath = join(root, "agent-prompt.txt");
const calendarPath = join(root, "data", "mock-calendar.json");
const recordsPath = join(root, "data", "records.jsonl");
const outputSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    reply: { type: "string" },
    record: {
      type: "object",
      additionalProperties: false,
      properties: {
        record_type: { type: "string", enum: ["booking_request", "callback", "none"] },
        status: { type: "string", enum: ["requested", "captured", "none"] },
        service: { type: ["string", "null"] },
        slot: { type: ["string", "null"] },
        caller_name: { type: ["string", "null"] },
        mobile: { type: ["string", "null"] },
        urgency: { type: ["string", "null"], enum: ["normal", "URGENT", null] },
        notes: { type: ["string", "null"] },
        reason: { type: ["string", "null"] },
      },
      required: ["record_type", "status", "service", "slot", "caller_name", "mobile", "urgency", "notes", "reason"],
    },
  },
  required: ["reply", "record"],
};

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBodyBytes) throw Object.assign(new Error("Recording is too large. Try a shorter turn."), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

let recordWriteQueue = Promise.resolve();
let calendarWriteQueue = Promise.resolve();
async function saveRecord(record) {
  const savedRecord = { saved_at: new Date().toISOString(), record };
  recordWriteQueue = recordWriteQueue.catch(() => {}).then(() =>
    appendFile(recordsPath, `${JSON.stringify(savedRecord)}\n`, "utf8"),
  );
  await recordWriteQueue;
}

async function getSavedRecords() {
  let contents;
  try {
    contents = await readFile(recordsPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return contents.split(/\r?\n/).filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  }).reverse();
}

function timeKey(value) {
  const match = String(value || "").match(/\b(1[0-2]|0?[1-9])(?:[:.](\d{2}))?\s*([ap])\.?\s*m\.?/i);
  if (!match) return null;
  return `${String(Number(match[1])).padStart(2, "0")}:${match[2] || "00"}${match[3].toLowerCase()}`;
}

async function holdRequestedSlot(record, sessionId) {
  if (record.record_type !== "booking_request" || !record.slot || !record.service || !sessionId) return false;
  let held = false;
  calendarWriteQueue = calendarWriteQueue.catch(() => {}).then(async () => {
    const calendar = JSON.parse(await readFile(calendarPath, "utf8"));
    const requestedText = String(record.slot).toLowerCase();
    const requestedDay = requestedText.match(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/)?.[1];
    const requestedTime = timeKey(record.slot);
    if (!requestedDay || !requestedTime) return;

    const match = calendar.slots.find((slot) =>
      (slot.status === "available" || ((slot.status === "requested" || slot.status === "booked") && slot.session_id === sessionId)) &&
      slot.day.toLowerCase() === requestedDay &&
      timeKey(slot.time) === requestedTime &&
      slot.service.trim().toLowerCase() === String(record.service).trim().toLowerCase(),
    );
    if (!match) return;

    if (match.status === "available") {
      match.status = "requested";
      match.requested_at = new Date().toISOString();
      match.session_id = sessionId;
      const pendingPath = `${calendarPath}.tmp`;
      await writeFile(pendingPath, `${JSON.stringify(calendar, null, 2)}\n`, "utf8");
      await rename(pendingPath, calendarPath);
    }
    record.slot = `${match.day}, ${match.time}`;
    record.service = match.service;
    held = true;
  });
  await calendarWriteQueue;
  return held;
}

async function openAiRequest(path, options) {
  const response = await fetch(`https://api.openai.com/v1/${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${apiKey}`, ...options.headers },
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.error?.message || `OpenAI request failed (${response.status}).`);
  }
  return response;
}

async function generateAgentTurn(input) {
  const rolePrompt = (await readFile(promptPath, "utf8")).trim();
  const calendar = JSON.parse(await readFile(calendarPath, "utf8"));
  const availableSlots = Array.isArray(calendar.slots)
    ? calendar.slots.filter((slot) => slot.status === "available")
    : [];
  const services = [...new Set((calendar.slots || []).map((slot) => slot.service))];
  const availableByService = services.map((service) => {
    const slots = availableSlots.filter((slot) => slot.service === service);
    return `- ${service}: ${slots.length ? slots.map((slot) => `${slot.day}, ${slot.time}`).join("; ") : "no available times"}`;
  });
  const unavailableSlots = (calendar.slots || []).filter((slot) => slot.status !== "available");
  const unavailableContext = unavailableSlots.length
    ? `Slots on hold or booked (do not offer):\n${unavailableSlots.map((slot) => `- ${slot.day}, ${slot.time}: ${slot.service} (${slot.status})`).join("\n")}`
    : "There are no held or booked slots.";
  const calendarContext = `Authoritative mock-calendar availability, grouped by service. When asked about one service, list all its available times, not just one day. When asked generally about appointments, list all available slots grouped by service. Do not say only Wednesday unless the calendar entries below support that.\n${availableByService.join("\n") || "- No services have available slots"}\n\n${unavailableContext}`;
  const instructions = `${rolePrompt}\n\n${calendarContext}\n\nFor general questions about office hours, use the office hours in the role prompt; appointment slots are a separate calendar. Return a JSON object containing a spoken "reply" and a "record" matching the required schema. Keep the reply short and natural for speech. The record represents the caller's current request; use known facts from the conversation and null for unknown fields. Never invent details. For a booking request, use record_type "booking_request" and status "requested". For a callback, use record_type "callback" and status "captured", and include a brief reason plus urgency. Use urgency "normal" for routine callbacks and exactly "URGENT" for emergency callbacks. If there is no booking or callback request yet, use record_type and status "none" and null for all other record fields. A booking request is only for the office to confirm, never a completed booking.`;
  const response = await openAiRequest("responses", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: textModel,
      instructions,
      input,
      text: {
        format: {
          type: "json_schema",
          name: "dental_office_turn",
          strict: true,
          schema: outputSchema,
        },
      },
      store: false,
    }),
  });
  const result = await response.json();
  const structuredText = result.output_text || result.output?.flatMap((item) => item.content || []).find((item) => item.type === "output_text")?.text;
  if (!structuredText) throw new Error("The assistant returned no structured response. Please try again.");
  let structured;
  try {
    structured = JSON.parse(structuredText);
  } catch {
    throw new Error("The assistant returned invalid JSON. Please try again.");
  }
  if (typeof structured.reply !== "string" || !structured.record || typeof structured.record !== "object") {
    throw new Error("The assistant response did not include a reply and record.");
  }
  const record = structured.record;
  if (record.record_type === "booking_request") {
    record.status = "requested";
    record.urgency = record.urgency === "URGENT" ? "URGENT" : "normal";
  } else if (record.record_type === "callback") {
    record.status = "captured";
    record.urgency = record.urgency === "URGENT" ? "URGENT" : "normal";
  } else {
    record.record_type = "none";
    record.status = "none";
    for (const key of ["service", "slot", "caller_name", "mobile", "urgency", "notes", "reason"]) record[key] = null;
  }
  return { reply: structured.reply, record };
}

async function handleTurn(req, res) {
  if (!apiKey) return sendJson(res, 503, { error: "Add your OpenAI API key to .env, then restart the app." });
  const body = JSON.parse((await readBody(req)).toString("utf8"));
  if (typeof body.audio !== "string" || !body.audio) return sendJson(res, 400, { error: "No audio recording was received." });
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.slice(0, 100) : "";
  if (!sessionId) return sendJson(res, 400, { error: "Refresh the page to start a call with the latest session support." });
  const audioBuffer = Buffer.from(body.audio, "base64");
  if (!audioBuffer.length) return sendJson(res, 400, { error: "The audio recording was empty." });

  const mime = typeof body.mimeType === "string" ? body.mimeType : "audio/webm";
  const extension = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
  const form = new FormData();
  form.append("file", new Blob([audioBuffer], { type: mime }), `turn.${extension}`);
  form.append("model", "gpt-transcribe");
  const transcriptResponse = await openAiRequest("audio/transcriptions", { method: "POST", body: form });
  const { text: transcript } = await transcriptResponse.json();
  if (!transcript?.trim()) return sendJson(res, 422, { error: "I couldn't make out that recording. Try speaking a little closer to the microphone." });

  const history = Array.isArray(body.history) ? body.history.slice(-16) : [];
  const input = history
    .filter((item) => item && ["user", "assistant"].includes(item.role) && typeof item.content === "string")
    .map((item) => ({ role: item.role, content: item.content.slice(0, 4000) }));
  input.push({ role: "user", content: transcript.slice(0, 4000) });
  const response = await generateAgentTurn(input);
  if (response.record.record_type === "booking_request" && response.record.slot) {
    const held = await holdRequestedSlot(response.record, sessionId);
    if (!held) {
      response.record.notes = [response.record.notes, "Requested time was unavailable or not held; office must confirm an alternative."].filter(Boolean).join(" ");
      response.record.slot = null;
      response.reply = "That time is no longer available. I can note your request, and the office will contact you to confirm an alternative.";
    }
  }
  if (response.record.record_type !== "none") await saveRecord(response.record);
  return sendJson(res, 200, { transcript, ...response });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (req.method === "GET" && url.pathname === "/api/records") {
    try {
      await sendJson(res, 200, { records: await getSavedRecords() });
    } catch (error) {
      await sendJson(res, 500, { error: error.message || "Could not load saved records." });
    }
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/turn") {
    try {
      await handleTurn(req, res);
    } catch (error) {
      const status = error.status || 500;
      await sendJson(res, status, { error: status === 500 ? error.message || "Something went wrong." : error.message });
    }
    return;
  }
  if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." });

  const requestedPath = url.pathname === "/" ? "/index.html" : url.pathname === "/staff" ? "/staff.html" : decodeURIComponent(url.pathname);
  const filePath = normalize(join(root, "public", requestedPath));
  if (!filePath.startsWith(join(root, "public"))) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  try {
    const file = await readFile(filePath);
    res.writeHead(200, { "Content-Type": contentTypes[extname(filePath)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(file);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
});

server.listen(port, "127.0.0.1", () => console.log(`Voice agent ready at http://localhost:${port}`));
