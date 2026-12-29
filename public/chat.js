import { setupVoiceChat } from "/voice.js";

const chat = document.getElementById("chat");
const welcome = document.getElementById("welcome");
const composer = document.getElementById("composer");
const input = document.getElementById("input");
const sendBtn = document.getElementById("send");
const voiceButton = document.getElementById("voice-toggle");
const title = document.getElementById("conversation-title");
const workspaceTitle = document.getElementById("workspace-title");
const savedChats = document.getElementById("saved-chats");
const historyNote = document.getElementById("history-note");
const mobileHistory = document.getElementById("saved-chats-mobile");
const storageStatus = document.getElementById("storage-status");
const messages = [];
let conversation = new AbortController();
let conversationId = crypto.randomUUID();
let storageWrites = Promise.resolve();
let historyRequest = 0;

function setStorageStatus(message = "") {
  storageStatus.textContent = message;
  storageStatus.hidden = !message;
}

async function refreshHistory() {
  const request = ++historyRequest;
  try {
    const response = await fetch("/conversations");
    if (!response.ok) throw new Error("History unavailable");
    const list = await response.json();
    if (request !== historyRequest) return;
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "History";
    savedChats.replaceChildren();
    mobileHistory.replaceChildren(placeholder);
    historyNote.textContent = "Your chats will appear here.";
    historyNote.hidden = list.length > 0;
    for (const item of list) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = item.title;
      if (item._id === conversationId) button.setAttribute("aria-current", "true");
      button.addEventListener("click", () => void openConversation(item._id));
      savedChats.append(button);
      const option = document.createElement("option");
      option.value = item._id;
      option.textContent = item.title;
      mobileHistory.append(option);
    }
    if (list.some((item) => item._id === conversationId)) mobileHistory.value = conversationId;
  } catch {
    if (request === historyRequest) {
      historyNote.textContent = "Saved chats are unavailable.";
      setStorageStatus("Saved chats are unavailable.");
    }
  }
}

function updateConversationUrl(id) {
  const url = new URL(location.href);
  if (id) url.searchParams.set("chat", id);
  else url.searchParams.delete("chat");
  history.replaceState(null, "", url);
}

function persistMessage(message, method = "PUT", id = conversationId) {
  const body = method === "PUT" ? JSON.stringify({ role: message.role, content: message.content, source: message.source }) : undefined;
  const write = storageWrites.then(async () => {
    try {
      const response = await fetch(`/conversations/${id}/messages/${message.id}`, {
        method, body, headers: body ? { "Content-Type": "application/json" } : undefined,
      });
      if (!response.ok) throw new Error("History unavailable");
      if (id === conversationId) {
        updateConversationUrl(id);
        setStorageStatus();
      }
    } catch {
      if (id === conversationId) setStorageStatus("That change could not be saved to MongoDB.");
    }
  });
  storageWrites = write;
  void write.then(() => {
    if (write === storageWrites) void refreshHistory();
  });
  return write;
}

function updateTitle() {
  const name = messages[0]?.content.trim() || "New conversation";
  title.textContent = name;
  workspaceTitle.textContent = name;
}

function addMessage(role, text) {
  welcome.hidden = true;
  const div = document.createElement("div");
  div.className = "msg " + role;
  div.textContent = text;
  chat.appendChild(div);
  chat.scrollTop = chat.scrollHeight;
  return div;
}

function addPendingMessage(text) {
  const bubble = addMessage("assistant", text);
  bubble.setAttribute("data-pending", "");
  bubble.setAttribute("aria-live", "polite");
  return bubble;
}

function finishReply(bubble, text) {
  bubble.removeAttribute("data-pending");
  bubble.replaceChildren();
  const parts = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g);
  for (const [index, part] of parts.entries()) {
    if (index % 2 === 0) {
      bubble.append(part);
    } else if (part.startsWith("**")) {
      const strong = document.createElement("strong");
      strong.textContent = part.slice(2, -2);
      bubble.append(strong);
    } else {
      const code = document.createElement("code");
      code.textContent = part.slice(1, -1);
      bubble.append(code);
    }
  }
  chat.scrollTop = chat.scrollHeight;
}

function addEditableVoiceMessage(message, onEdit, onDelete) {
  updateTitle();
  const bubble = addMessage("user", "");
  const text = document.createElement("div");
  text.textContent = message.content;
  const actions = document.createElement("div");
  actions.className = "message-actions";
  const edit = document.createElement("button");
  edit.type = "button";
  edit.textContent = "Edit";
  edit.setAttribute("aria-label", "Edit spoken message");
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Delete";
  remove.setAttribute("aria-label", "Delete spoken message");
  actions.append(edit, remove);
  bubble.append(text, actions);

  remove.addEventListener("click", () => {
    onDelete();
    void persistMessage(message, "DELETE");
    updateTitle();
    bubble.remove();
    welcome.hidden = chat.children.length > 1;
    input.focus();
  });

  edit.addEventListener("click", () => {
    const editor = document.createElement("form");
    editor.className = "message-editor";
    const field = document.createElement("textarea");
    field.value = message.content;
    field.required = true;
    field.rows = 2;
    field.setAttribute("aria-label", "Spoken message");
    const editorActions = document.createElement("div");
    editorActions.className = "message-actions";
    const save = document.createElement("button");
    save.type = "submit";
    save.textContent = "Save";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    editorActions.append(save, cancel);
    editor.append(field, editorActions);

    function closeEditor() {
      editor.remove();
      text.hidden = false;
      actions.hidden = false;
      edit.focus();
    }

    editor.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = field.value.trim();
      if (!value) {
        field.setCustomValidity("Enter a message or use Delete.");
        field.reportValidity();
        return;
      }
      onEdit(value);
      void persistMessage(message);
      updateTitle();
      text.textContent = value;
      closeEditor();
    });
    field.addEventListener("input", () => field.setCustomValidity(""));
    editor.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeEditor();
    });
    cancel.addEventListener("click", closeEditor);
    text.hidden = true;
    actions.hidden = true;
    bubble.append(editor);
    field.focus();
    field.select();
  });

  chat.scrollTop = chat.scrollHeight;
  return { bubble, text };
}

async function waitForReply(jobUrl, bubble, signal, label = "") {
  while (true) {
    const res = await fetch(jobUrl, { signal });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Job failed");
    }
    switch (data.status) {
      case "pending":
        bubble.textContent = label + "Waiting in queue...";
        break;
      case "processing":
        bubble.textContent = label + "Working...";
        break;
      case "done":
        return data.reply;
      default:
        throw new Error(data.error || "Job failed");
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function send() {
  if (sendBtn.disabled) return;
  const text = input.value.trim();
  if (!text) return;
  voice.end();
  const { signal } = conversation;
  const id = conversationId;
  const replyId = crypto.randomUUID();
  input.value = "";
  addMessage("user", text);
  const message = { id: crypto.randomUUID(), role: "user", source: "text", content: text };
  messages.push(message);
  const modelMessages = messages.map(({ role, content }) => ({ role, content }));
  updateTitle();
  sendBtn.disabled = true;
  const bubble = addPendingMessage("Joining queue…");

  try {
    await persistMessage(message, "PUT", id);
    signal.throwIfAborted();
    const res = await fetch("/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: modelMessages, conversationId: id, replyId }),
      signal,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);

    const reply = await waitForReply("/chat/" + data.jobId, bubble, signal);
    signal.throwIfAborted();
    finishReply(bubble, reply);
    const replyMessage = { id: replyId, role: "assistant", source: "text", content: reply };
    messages.push(replyMessage);
    void persistMessage(replyMessage, "PUT", id);
  } catch (err) {
    if (!signal.aborted) {
      finishReply(bubble, "Error: " + err.message);
    }
  } finally {
    if (!signal.aborted) {
      sendBtn.disabled = false;
      input.focus();
    }
  }
}

async function summarizeVoice(transcript) {
  const { signal } = conversation;
  const bubble = addPendingMessage("Voice summary · Joining queue…");
  try {
    const response = await fetch("/voice/summary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId, summaryId: crypto.randomUUID(), transcript }),
      signal,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    const summary = await waitForReply("/voice/summary/" + data.jobId, bubble, signal, "Voice summary · ");
    signal.throwIfAborted();
    finishReply(bubble, "**Voice summary**\n" + summary);
    void refreshHistory();
  } catch (error) {
    if (!signal.aborted) finishReply(bubble, "Voice summary unavailable. " + error.message);
  }
}

const voice = setupVoiceChat({
  addMessage,
  addEditableVoiceMessage,
  messages,
  summarizeVoice,
  saveVoiceMessage: (message) => void persistMessage(message),
});

composer.addEventListener("submit", (event) => {
  event.preventDefault();
  void send();
});
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void send();
  }
});

for (const button of document.querySelectorAll("[data-prompt]")) {
  button.addEventListener("click", () => {
    input.value = button.dataset.prompt;
    input.focus();
  });
}
const voiceExample = document.querySelector("[data-voice-example]");
const voiceSupported = !voiceButton.disabled;
voiceExample.disabled = !voiceSupported;
voiceExample.addEventListener("click", () => {
  if (!voiceButton.hasAttribute("data-active")) voiceButton.click();
});

function resetChat(id = crypto.randomUUID()) {
  voice.end({ summarize: false });
  conversation.abort();
  conversation = new AbortController();
  conversationId = id;
  voiceButton.disabled = voiceExample.disabled = !voiceSupported;
  if (voiceSupported) document.getElementById("voice-status").textContent = "Microphone ready";
  document.getElementById("voice-timing").hidden = true;
  messages.length = 0;
  chat.replaceChildren(welcome);
  welcome.hidden = false;
  input.value = "";
  sendBtn.disabled = false;
  setStorageStatus();
  updateTitle();
}

async function openConversation(id) {
  resetChat(id);
  const { signal } = conversation;
  sendBtn.disabled = true;
  voiceButton.disabled = voiceExample.disabled = true;
  setStorageStatus("Opening saved chat…");
  try {
    await storageWrites;
    const response = await fetch("/conversations/" + encodeURIComponent(id), { signal });
    if (!response.ok) throw new Error(response.status === 404 ? "That saved chat was not found." : "Could not open saved chat.");
    const result = await response.json();
    signal.throwIfAborted();
    const timeline = [...result.messages, ...result.summaries]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const record of timeline) {
      if (!record.role) {
        finishReply(addMessage("assistant", ""), "**Voice summary**\n" + record.content);
        continue;
      }
      const message = { id: record._id.messageId, role: record.role, source: record.source, content: record.content };
      messages.push(message);
      if (message.source === "voice" && message.role === "user") {
        addEditableVoiceMessage(message, (value) => { message.content = value; }, () => messages.splice(messages.indexOf(message), 1));
      } else {
        const bubble = addMessage(message.role, message.content);
        if (message.role === "assistant") finishReply(bubble, message.content);
      }
    }
    updateTitle();
    updateConversationUrl(id);
    setStorageStatus();
  } catch (error) {
    if (!signal.aborted) {
      conversationId = crypto.randomUUID();
      updateConversationUrl();
      setStorageStatus(error.message);
    }
  } finally {
    if (!signal.aborted) {
      sendBtn.disabled = false;
      voiceButton.disabled = voiceExample.disabled = !voiceSupported;
      void refreshHistory();
    }
  }
}

for (const button of document.querySelectorAll("[data-new-chat]")) {
  button.addEventListener("click", () => {
    resetChat();
    updateConversationUrl();
    void refreshHistory();
    input.focus();
  });
}
mobileHistory.addEventListener("change", () => {
  if (mobileHistory.value) void openConversation(mobileHistory.value);
});
const savedId = new URLSearchParams(location.search).get("chat");
if (savedId) void openConversation(savedId);
else void refreshHistory();
