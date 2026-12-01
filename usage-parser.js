import { upstreamCode } from './request-log.js'

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function tokenCount(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function reportedUsage(body) {
  if (!isRecord(body) || !isRecord(body.usage)) return null;
  const input = tokenCount(body.usage.input_tokens) ?? tokenCount(body.usage.prompt_tokens);
  const output = tokenCount(body.usage.output_tokens) ?? tokenCount(body.usage.completion_tokens);
  const total = tokenCount(body.usage.total_tokens) ??
    (input !== undefined && output !== undefined ? tokenCount(input + output) : undefined);
  const usage = {};
  if (input !== undefined) usage.input_tokens = input;
  if (output !== undefined) usage.output_tokens = output;
  if (total !== undefined) usage.total_tokens = total;
  return Object.keys(usage).length ? usage : null;
}

export class StreamUsageCollector {
  usage = null;
  failed = false;
  terminal = false;
  decoder = new TextDecoder();
  buffer = "";
  data = "";
  discarded = false;
  droppingLine = false;
  warned = false;
  maxChars = 1024 * 1024;

  write(chunk) {
    this.consume(this.decoder.decode(chunk, { stream: true }));
  }

  finish() {
    this.consume(this.decoder.decode(), true);
    return this.usage;
  }

  warn() {
    if (!this.warned) console.error("Token proxy could not read an upstream usage event.");
    this.warned = true;
  }

  consume(text, final = false) {
    this.buffer += text;
    let start = 0;
    for (let i = 0; i < this.buffer.length; i++) {
      const character = this.buffer[i];
      if (character !== "\n" && character !== "\r") continue;
      if (character === "\r" && i === this.buffer.length - 1 && !final) break;
      this.line(this.buffer.slice(start, i));
      if (character === "\r" && this.buffer[i + 1] === "\n") i++;
      start = i + 1;
    }
    this.buffer = this.buffer.slice(start);
    if (this.buffer.length + this.data.length > this.maxChars) {
      this.buffer = "";
      this.data = "";
      this.discarded = true;
      this.droppingLine = true;
      this.warn();
    }
    if (final) {
      if (this.buffer) this.line(this.buffer);
      this.line("");
      this.buffer = "";
    }
  }

  line(line) {
    if (this.droppingLine) {
      this.droppingLine = false;
      return;
    }
    if (line === "") {
      if (!this.discarded && this.data === "[DONE]") this.terminal = true;
      if (!this.discarded && this.data && this.data !== "[DONE]") {
        let event;
        try {
          event = JSON.parse(this.data);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          this.warn();
        }
        if (isRecord(event)) {
          if (event.error || event.type === "error" || event.type === "response.failed") {
            this.failed = true;
            this.errorCode = upstreamCode(event.response?.error ?? event.error ?? event);
          }
          if (["response.completed", "response.incomplete", "response.failed"].includes(event.type) ||
              (Array.isArray(event.choices) && event.choices.some(choice => choice?.finish_reason))) this.terminal = true;
          const usage = reportedUsage(event) ?? (isRecord(event.response) ? reportedUsage(event.response) : null);
          if (usage) this.usage = usage;
        }
      }
      this.data = "";
      this.discarded = false;
    } else if (!this.discarded && (line === "data" || line.startsWith("data:"))) {
      let value = line.slice(5);
      if (value.startsWith(" ")) value = value.slice(1);
      if (this.data.length + value.length + 1 > this.maxChars) {
        this.data = "";
        this.discarded = true;
        this.warn();
      } else {
        this.data += (this.data ? "\n" : "") + value;
      }
    }
  }
}
