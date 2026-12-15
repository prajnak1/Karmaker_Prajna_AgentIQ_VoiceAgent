const talkButton = document.querySelector("#talkButton");
const buttonLabel = document.querySelector("#buttonLabel");
const statusText = document.querySelector("#statusText");
const statusIndicator = document.querySelector("#statusIndicator");
const callTimer = document.querySelector("#recordTimer");
const messages = document.querySelector("#messages");
const welcome = document.querySelector("#welcome");
const resetButton = document.querySelector("#resetButton");
const interruptButton = document.querySelector("#interruptButton");

const greeting = "Thank you for calling BrightSmile Dental. I'm the AI assistant for the office after hours. How can I help you today?";
const emptyRecord = {
  record_type: "none", status: "none", service: null, slot: null,
  caller_name: null, mobile: null, urgency: null, notes: null, reason: null,
};

let stream;
let history = [];
let recorder;
let chunks = [];
let callActive = false;
let isConnecting = false;
let isListening = false;
let isRecordingTurn = false;
let audioContext;
let analyser;
let audioSamples;
let vadFrame;
let lastVoiceAt = 0;
let callStartedAt = 0;
let callTimerInterval;
let speechToken = 0;
let sessionId;

function setStatus(text, mode = "") {
  statusText.textContent = text;
  statusIndicator.className = `status-indicator ${mode}`;
}

function appendMessage(role, text) {
  welcome.hidden = true;
  messages.classList.add("has-messages");
  const item = document.createElement("div");
  item.className = `message ${role}`;
  const label = document.createElement("span");
  label.className = "message-label";
  label.textContent = role === "user" ? "CALLER" : "BRIGHTSMILE DENTAL · AI";
  const content = document.createElement("p");
  content.className = "message-text";
  content.textContent = text;
  item.append(label, content);
  messages.append(item);
  messages.scrollTop = messages.scrollHeight;
}

function showError(message) {
  const toast = document.createElement("div");
  toast.className = "error-toast";
  toast.textContent = message;
  document.body.append(toast);
  window.setTimeout(() => toast.remove(), 5500);
}

function updateCallTimer() {
  const elapsed = Math.floor((Date.now() - callStartedAt) / 1000);
  callTimer.textContent = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
}

function makeRecorder() {
  const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((type) => MediaRecorder.isTypeSupported(type));
  return new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
}

function beginCallerTurn() {
  if (!callActive || isRecordingTurn || !stream) return;
  try {
    recorder = makeRecorder();
    chunks = [];
    recorder.addEventListener("dataavailable", (event) => { if (event.data.size) chunks.push(event.data); });
    recorder.addEventListener("stop", async () => {
      isRecordingTurn = false;
      if (!callActive) return;
      const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      if (!blob.size) return startListening();
      await submitTurn(blob);
    }, { once: true });
    recorder.start(250);
    isRecordingTurn = true;
    lastVoiceAt = performance.now();
    setStatus("Listening to caller…", "recording");
  } catch (error) {
    setStatus("Microphone unavailable");
    showError(error.message || "Could not record the call.");
  }
}

function stopCallerTurn() {
  if (!isRecordingTurn || recorder?.state !== "recording") return;
  isListening = false;
  if (vadFrame) cancelAnimationFrame(vadFrame);
  setStatus("Preparing your reply…", "working");
  recorder.stop();
}

function startListening() {
  if (!callActive || !analyser) return;
  isListening = true;
  setStatus("Listening for caller…", "listening");
  const listenFrame = () => {
    if (!callActive || !isListening) return;
    analyser.getByteTimeDomainData(audioSamples);
    let sum = 0;
    for (const sample of audioSamples) {
      const normalized = (sample - 128) / 128;
      sum += normalized * normalized;
    }
    const level = Math.sqrt(sum / audioSamples.length);
    const now = performance.now();
    if (level > 0.027) {
      lastVoiceAt = now;
      if (!isRecordingTurn) beginCallerTurn();
    } else if (isRecordingTurn && now - lastVoiceAt > 1100) {
      stopCallerTurn();
      return;
    }
    vadFrame = requestAnimationFrame(listenFrame);
  };
  vadFrame = requestAnimationFrame(listenFrame);
}

function speak(text) {
  if (!callActive) return;
  if (!("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) {
    startListening();
    setStatus("Listening for caller…");
    return;
  }
  const token = ++speechToken;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 1;
  utterance.onstart = () => {
    if (token !== speechToken || !callActive) return;
    isListening = false;
    if (vadFrame) cancelAnimationFrame(vadFrame);
    setStatus("Assistant speaking…", "speaking");
    interruptButton.hidden = false;
  };
  utterance.onend = () => {
    if (token !== speechToken || !callActive) return;
    interruptButton.hidden = true;
    startListening();
  };
  utterance.onerror = () => {
    if (token !== speechToken || !callActive) return;
    interruptButton.hidden = true;
    setStatus("Listening for caller…");
    startListening();
  };
  window.speechSynthesis.speak(utterance);
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the call audio."));
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(blob);
  });
}

async function submitTurn(blob) {
  setStatus("Thinking…", "working");
  try {
    const response = await fetch("/api/turn", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audio: await blobToBase64(blob), mimeType: blob.type || "audio/webm", history, sessionId }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "The voice request failed.");
    if (!callActive) return;
    appendMessage("user", result.transcript);
    appendMessage("assistant", result.reply);
    history.push(
      { role: "user", content: result.transcript },
      { role: "assistant", content: JSON.stringify({ reply: result.reply, record: result.record }) },
    );
    speak(result.reply);
  } catch (error) {
    if (!callActive) return;
    showError(error.message);
    startListening();
  }
}

async function startCall() {
  if (callActive || isConnecting) return;
  isConnecting = true;
  talkButton.disabled = true;
  buttonLabel.textContent = "Connecting call…";
  setStatus("Connecting to BrightSmile Dental…", "working");
  try {
    audioContext = new AudioContext();
    await audioContext.resume();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    audioContext.createMediaStreamSource(stream).connect(analyser);
    audioSamples = new Uint8Array(analyser.fftSize);
    callActive = true;
    isConnecting = false;
    sessionId = crypto.randomUUID();
    talkButton.disabled = false;
    talkButton.classList.add("is-call-active");
    buttonLabel.textContent = "End call";
    callStartedAt = Date.now();
    updateCallTimer();
    callTimerInterval = window.setInterval(updateCallTimer, 1000);
    appendMessage("assistant", greeting);
    history.push({ role: "assistant", content: JSON.stringify({ reply: greeting, record: emptyRecord }) });
    speak(greeting);
  } catch (error) {
    isConnecting = false;
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
    audioContext?.close();
    audioContext = undefined;
    talkButton.disabled = false;
    buttonLabel.textContent = "Call BrightSmile";
    setStatus("Ready to call");
    showError(error.name === "NotAllowedError" ? "Allow microphone access to start the call." : error.message || "Could not connect the call.");
  }
}

function endCall() {
  if (!callActive && !isConnecting) return;
  callActive = false;
  isConnecting = false;
  speechToken += 1;
  window.speechSynthesis?.cancel();
  if (vadFrame) cancelAnimationFrame(vadFrame);
  window.clearInterval(callTimerInterval);
  if (recorder?.state === "recording") recorder.stop();
  isRecordingTurn = false;
  isListening = false;
  stream?.getTracks().forEach((track) => track.stop());
  stream = undefined;
  audioContext?.close();
  audioContext = undefined;
  analyser = undefined;
  audioSamples = undefined;
  callTimer.textContent = "";
  interruptButton.hidden = true;
  talkButton.classList.remove("is-call-active");
  talkButton.disabled = false;
  buttonLabel.textContent = "Call BrightSmile";
  setStatus("Call ended");
}

function interruptAssistant() {
  if (!callActive) return;
  speechToken += 1;
  window.speechSynthesis?.cancel();
  interruptButton.hidden = true;
  beginCallerTurn();
  startListening();
}

talkButton.addEventListener("click", () => {
  if (callActive) endCall();
  else startCall();
});

interruptButton.addEventListener("click", interruptAssistant);

resetButton.addEventListener("click", () => {
  endCall();
  history = [];
  messages.replaceChildren();
  messages.classList.remove("has-messages");
  welcome.hidden = false;
  setStatus("Ready to call");
  buttonLabel.textContent = "Call BrightSmile";
  startCall();
});

function initialize() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    setStatus("This browser does not support calls");
    buttonLabel.textContent = "Use a recent browser";
    return;
  }
  setStatus("Ready to call");
  talkButton.disabled = false;
  buttonLabel.textContent = "Call BrightSmile";
}

initialize();
