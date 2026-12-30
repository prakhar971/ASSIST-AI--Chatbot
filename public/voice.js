export const liveEndpoint = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
const outputSampleRate = 24_000;
const connectionTimeoutMs = 15_000;
const maxBufferedPlaybackSeconds = 30;

export function setupVoiceChat({ addMessage, addEditableVoiceMessage, messages, summarizeVoice, saveVoiceMessage }) {
  const voiceButton = document.getElementById("voice-toggle");
  const status = document.getElementById("voice-status");
  const timing = document.getElementById("voice-timing");
  let session;
  const controls = { end: ({ summarize = true } = {}) => endSession("Voice chat ended.", summarize) };

  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode) {
    voiceButton.disabled = true;
    status.textContent = "Voice chat needs a browser with microphone access on localhost or HTTPS.";
    return controls;
  }

  function updateVoiceButton(active) {
    const label = active ? "End voice chat" : "Start voice chat";
    voiceButton.toggleAttribute("data-active", active);
    voiceButton.setAttribute("aria-label", label);
    voiceButton.title = label;
  }

  function stopPlayback(current) {
    for (const source of current.sources) source.stop();
    current.sources.clear();
    current.playAt = 0;
  }

  function closeSocket(current) {
    const { socket } = current;
    current.socket = undefined;
    current.ready = false;
    for (const request of current.toolCalls.values()) request.abort();
    current.toolCalls.clear();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
  }

  function endSession(message, summarize = true) {
    const current = session;
    if (!current) return;

    session = undefined;
    clearTimeout(current.connectionTimer);
    current.request.abort();
    current.stream?.getTracks().forEach((track) => track.stop());
    current.microphone?.disconnect();
    current.capture?.port.close();
    current.capture?.disconnect();
    stopPlayback(current);
    closeSocket(current);
    if (current.audio) void current.audio.close().catch(() => {});
    updateVoiceButton(false);
    status.textContent = message;
    flushTranscript(current);
    if (summarize && current.transcript.length) {
      void summarizeVoice(current.transcript.slice(-24).map(({ role, content }) => ({ role, content: content.slice(0, 1_000) })));
    }
  }

  function flushTranscript(current) {
    for (const message of current.transcript) {
      if (current.savedMessages.has(message)) continue;
      current.savedMessages.add(message);
      saveVoiceMessage(message);
    }
  }

  function addTranscript(current, role, text) {
    const entry = current.transcripts[role];
    if (entry) {
      if (entry.corrected) return;
      const { bubble, message, text: transcript } = entry;
      message.content += text;
      transcript.textContent = message.content;
      bubble.parentElement.scrollTop = bubble.parentElement.scrollHeight;
    } else if (text.trim()) {
      const message = { id: crypto.randomUUID(), role, source: "voice", content: text };
      const sessionTranscript = current.transcript;
      messages.push(message);
      sessionTranscript.push(message);
      const transcript = { message, corrected: false };
      if (role === "user") {
        Object.assign(transcript, addEditableVoiceMessage(message, (value) => {
          message.content = value;
          transcript.corrected = true;
        }, () => {
          transcript.corrected = true;
          messages.splice(messages.indexOf(message), 1);
          sessionTranscript.splice(sessionTranscript.indexOf(message), 1);
        }));
      } else {
        transcript.bubble = addMessage(role, text);
        transcript.text = transcript.bubble;
      }
      current.transcripts[role] = transcript;
    }
  }

  function showTiming(current) {
    const parts = ["Connected in " + current.connectMs + " ms"];
    if (current.firstReplyMs !== undefined) parts.push("first audio " + current.firstReplyMs + " ms after your transcript arrived");
    timing.textContent = parts.join(" · ");
    timing.hidden = false;
  }

  function playAudio(current, base64) {
    const { audio, sources } = current;
    const startAt = Math.max(audio.currentTime, current.playAt);
    const queuedSeconds = startAt - audio.currentTime;
    const chunkSeconds = (base64.length * 3 / 4) / (2 * outputSampleRate);
    if (queuedSeconds + chunkSeconds > maxBufferedPlaybackSeconds) {
      endSession("Voice playback fell behind. Start again to retry.");
      return;
    }
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const pcm = new DataView(bytes.buffer);
    const samples = Math.floor(pcm.byteLength / 2);
    if (!samples) return;

    const buffer = audio.createBuffer(1, samples, outputSampleRate);
    const channel = buffer.getChannelData(0);
    for (let index = 0; index < samples; index++) {
      channel[index] = pcm.getInt16(index * 2, true) / 32768;
    }
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.destination);
    source.onended = () => {
      source.disconnect();
      if (sources.delete(source) && !sources.size && session === current && !current.ending) {
        status.textContent = "Listening in English…";
      }
    };
    source.start(startAt);
    sources.add(source);
    if (current.speechAt !== undefined && current.firstReplyMs === undefined) {
      current.firstReplyMs = Math.round(performance.now() - current.speechAt);
      showTiming(current);
    }
    current.playAt = startAt + buffer.duration;
    if (!current.ending) status.textContent = "Speaking in English…";
  }

  function receive(current, data) {
    const message = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
    if (message.setupComplete && !current.ready) {
      clearTimeout(current.connectionTimer);
      if (!current.audioConnected) {
        current.microphone.connect(current.capture);
        current.capture.connect(current.audio.destination);
        current.audioConnected = true;
      }
      current.ready = true;
      current.recovering = false;
      current.ending = false;
      current.connectMs = Math.round(performance.now() - current.connectAt);
      showTiming(current);
      status.textContent = "Listening in English…";
    }
    const resume = message.sessionResumptionUpdate;
    if (resume?.resumable && resume.newHandle) current.resumeHandle = resume.newHandle;
    for (const id of message.toolCallCancellation?.ids ?? []) current.toolCalls.get(id)?.abort();
    if (message.toolCall?.functionCalls) void runTools(current, message.toolCall.functionCalls);
    if (message.goAway) {
      current.ending = true;
      status.textContent = "This voice session will end soon. Start again when it closes.";
    }
    if (message.error) {
      endSession("Gemini ended the voice session. Start again to retry.");
      return;
    }

    const content = message.serverContent;
    if (!content) return;

    if (content.interrupted) {
      stopPlayback(current);
      current.interrupted = true;
      if (current.transcripts.assistant) {
        addTranscript(current, "assistant", " (interrupted)");
      }
      if (!current.ending) status.textContent = "Listening in English…";
    }

    if (content.inputTranscription?.text) {
      current.speechAt ??= performance.now();
      addTranscript(current, "user", content.inputTranscription.text);
    }
    if (!current.interrupted) {
      if (content.outputTranscription?.text) {
        addTranscript(current, "assistant", content.outputTranscription.text);
      }
      for (const part of content.modelTurn?.parts ?? []) {
        if (part.inlineData?.mimeType?.startsWith("audio/") && part.inlineData.data) {
          playAudio(current, part.inlineData.data);
          if (session !== current) return;
        }
      }
    }
    if (content.turnComplete) {
      flushTranscript(current);
      if (!current.interrupted) current.transcripts.user = undefined;
      current.transcripts.assistant = undefined;
      current.interrupted = false;
    }
  }

  async function runTools(current, calls) {
    const socket = current.socket;
    const responses = await Promise.all(calls.map(async ({ id, name, args }) => {
      if (!id) return;
      if (name !== "get_order_status" && name !== "search_documents") {
        return { id, name, response: { error: "Unknown tool." } };
      }
      const request = new AbortController();
      current.toolCalls.set(id, request);
      try {
        const response = name === "get_order_status"
          ? await fetch("/voice/orders/" + encodeURIComponent(args?.orderNumber ?? "invalid"), {
              signal: AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]),
            })
          : await fetch("/voice/search", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ query: typeof args?.query === "string" ? args.query : "" }),
              signal: AbortSignal.any([request.signal, AbortSignal.timeout(8_000)]),
            });
        const result = await response.json();
        if (!request.signal.aborted) return { id, name, response: result };
      } catch {
        if (!request.signal.aborted) {
          return {
            id,
            name,
            response: {
              error: name === "get_order_status"
                ? "Order lookup is temporarily unavailable."
                : "Document search is temporarily unavailable.",
            },
          };
        }
      } finally {
        if (current.toolCalls.get(id) === request) current.toolCalls.delete(id);
      }
    }));
    const functionResponses = responses.filter(Boolean);
    if (session === current && current.socket === socket && functionResponses.length) {
      sendFrame(current, { toolResponse: { functionResponses } });
    }
  }

  function beginConnectionTimer(current) {
    clearTimeout(current.connectionTimer);
    current.connectAt = performance.now();
    current.connectionTimer = setTimeout(() => {
      if (session === current) endSession("Gemini took too long to connect. Start voice chat to try again.");
    }, connectionTimeoutMs);
  }

  function reconnect(current) {
    if (current.recovering || !current.resumeHandle) {
      endSession("Lost the voice connection. Start again to reconnect.");
      return;
    }
    closeSocket(current);
    stopPlayback(current);
    current.transcripts = {};
    current.interrupted = false;
    current.recovering = true;
    status.textContent = "Reconnecting to Gemini…";
    beginConnectionTimer(current);
    if (navigator.onLine !== false) openSocket(current, current.resumeHandle);
  }

  function openSocket(current, handle) {
    const { token, setup } = current.credentials;
    const url = new URL(liveEndpoint);
    url.searchParams.set("access_token", token);
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    current.socket = socket;
    const isCurrent = () => session === current && current.socket === socket;
    socket.onopen = () => {
      if (!isCurrent()) return;
      sendFrame(current, { setup: handle ? { ...setup, sessionResumption: { handle } } : setup });
    };
    socket.onmessage = ({ data }) => {
      if (!isCurrent()) return;
      try {
        receive(current, data);
      } catch {
        endSession("Could not read the voice response. Start again to retry.");
      }
    };
    socket.onclose = () => {
      if (isCurrent()) reconnect(current);
    };
  }

  async function startSession() {
    if (session) return;
    const current = {
      request: new AbortController(),
      sources: new Set(),
      playAt: 0,
      transcripts: {},
      transcript: [],
      savedMessages: new WeakSet(),
      toolCalls: new Map(),
    };
    session = current;
    updateVoiceButton(true);
    timing.hidden = true;
    status.textContent = "Requesting microphone access…";

    try {
      current.audio = new AudioContext();
      await current.audio.resume();
      if (session !== current) return;

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      if (session !== current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      current.stream = stream;
      for (const track of stream.getAudioTracks()) {
        track.addEventListener("ended", () => {
          if (session === current) endSession("Microphone disconnected. Start voice chat to try again.");
        });
      }

      status.textContent = "Connecting to Gemini…";
      beginConnectionTimer(current);
      await current.audio.audioWorklet.addModule("/voice-capture.js");
      if (session !== current) return;

      const response = await fetch("/voice/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: messages.slice(-24).map(({ role, content }) => ({ role, content: content.slice(0, 1_000) })) }),
        signal: current.request.signal,
      });
      const data = await response.json().catch(() => ({}));
      if (session !== current) return;
      if (!response.ok) throw new Error(data.error || "Could not start a voice session.");
      if (!data.token || !data.setup) throw new Error("The server did not return a voice session.");

      current.credentials = data;
      current.microphone = current.audio.createMediaStreamSource(stream);
      current.capture = new AudioWorkletNode(current.audio, "voice-capture", {
        channelCount: 1,
        channelCountMode: "explicit",
      });
      current.capture.onprocessorerror = () => {
        if (session === current) endSession("Microphone audio stopped. Start voice chat to try again.");
      };
      current.capture.port.onmessage = ({ data: chunk }) => {
        const socket = current.socket;
        if (session !== current || !current.ready || socket.readyState !== WebSocket.OPEN) return;
        if (socket.bufferedAmount > 256_000) {
          endSession("The connection is too slow for voice chat. Start again to retry.");
          return;
        }
        const bytes = new Uint8Array(chunk);
        sendFrame(current, {
          realtimeInput: {
            audio: {
              mimeType: `audio/pcm;rate=${current.audio.sampleRate}`,
              data: btoa(String.fromCharCode(...bytes)),
            },
          },
        });
      };
      openSocket(current);
    } catch (error) {
      if (session !== current) return;
      if (error.name === "NotAllowedError") {
        endSession("Microphone permission was denied. Allow the microphone and try again.");
      } else if (error.name === "NotFoundError") {
        endSession("No microphone was found. Connect a microphone and try again.");
      } else {
        endSession(error.message || "Could not start voice chat.");
      }
    }
  }

  function sendFrame(current, frame) {
    try {
      current.socket.send(JSON.stringify(frame));
    } catch {
      reconnect(current);
    }
  }

  voiceButton.addEventListener("click", () => {
    if (session) endSession("Voice chat ended.");
    else return startSession();
  });
  window.addEventListener("pagehide", () => endSession("Voice chat ended.", false));
  window.addEventListener("offline", () => {
    if (session && !session.recovering) reconnect(session);
  });
  window.addEventListener("online", () => {
    if (session?.recovering && !session.socket) openSocket(session, session.resumeHandle);
  });
  return controls;
}
