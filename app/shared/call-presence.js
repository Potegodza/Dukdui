import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { auth } from "../login/firebase.js";

const modal = document.createElement("div");
modal.className = "global-call-modal";
modal.hidden = true;
modal.setAttribute("role", "dialog");
modal.setAttribute("aria-modal", "true");
modal.setAttribute("aria-labelledby", "globalCallTitle");
modal.innerHTML = `
  <section class="global-call-panel">
    <header>
      <h2 id="globalCallTitle"></h2>
      <p data-call-status role="status" aria-live="polite"></p>
    </header>
    <div class="global-call-video" data-call-video hidden>
      <video data-remote-video autoplay playsinline></video>
      <video data-local-video autoplay muted playsinline></video>
    </div>
    <div class="global-call-audio" data-call-audio hidden>
      <span data-caller-name></span>
      <audio data-remote-audio autoplay></audio>
    </div>
    <div class="global-call-controls">
      <button type="button" data-accept>รับสาย</button>
      <button type="button" data-decline>ปฏิเสธ</button>
      <button type="button" data-mic>ปิดไมค์</button>
      <button type="button" data-camera>ปิดกล้อง</button>
      <button type="button" data-end>วางสาย</button>
    </div>
  </section>
`;
document.body.append(modal);

const title = modal.querySelector("#globalCallTitle");
const status = modal.querySelector("[data-call-status]");
const videoStage = modal.querySelector("[data-call-video]");
const audioStage = modal.querySelector("[data-call-audio]");
const remoteVideo = modal.querySelector("[data-remote-video]");
const localVideo = modal.querySelector("[data-local-video]");
const remoteAudio = modal.querySelector("[data-remote-audio]");
const callerName = modal.querySelector("[data-caller-name]");
const acceptButton = modal.querySelector("[data-accept]");
const declineButton = modal.querySelector("[data-decline]");
const micButton = modal.querySelector("[data-mic]");
const cameraButton = modal.querySelector("[data-camera]");
const endButton = modal.querySelector("[data-end]");
const notice = document.createElement("p");
notice.className = "global-call-notice";
notice.setAttribute("role", "status");
notice.setAttribute("aria-live", "polite");
notice.hidden = true;
document.body.append(notice);

const peerConfiguration = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
};

let callSocket = null;
let callPeerConnection = null;
let activeCall = null;
let localStream = null;
let waitingCandidates = [];
let connectionRequest = 0;
let pageIsLeaving = false;
let noticeTimeout = null;

function showNotice(message) {
  notice.textContent = message;
  notice.hidden = false;
  window.clearTimeout(noticeTimeout);
  noticeTimeout = window.setTimeout(() => {
    notice.hidden = true;
  }, 6000);
}

function renderCall() {
  if (!activeCall) {
    modal.hidden = true;
    acceptButton.hidden = true;
    declineButton.hidden = true;
    micButton.hidden = true;
    cameraButton.hidden = true;
    endButton.hidden = true;
    return;
  }

  const isIncoming = activeCall.status === "incoming"
    || activeCall.status === "accepting";
  const isActive = activeCall.status === "active";
  const isVideo = activeCall.callType === "video";

  modal.hidden = false;
  title.textContent = isVideo ? "วิดีโอคอล" : "โทรเสียง";
  status.textContent = activeCall.statusMessage || "";
  callerName.textContent = activeCall.displayName;
  videoStage.hidden = !isVideo || isIncoming;
  audioStage.hidden = isVideo && !isIncoming;
  localVideo.srcObject = isVideo ? localStream : null;
  acceptButton.hidden = !isIncoming;
  acceptButton.disabled = activeCall.status === "accepting";
  declineButton.hidden = activeCall.status !== "incoming";
  micButton.hidden = !isActive;
  cameraButton.hidden = !isActive || !isVideo;
  endButton.hidden = !isActive;
  micButton.textContent = localStream?.getAudioTracks()[0]?.enabled === false
    ? "เปิดไมค์"
    : "ปิดไมค์";
  cameraButton.textContent = localStream?.getVideoTracks()[0]?.enabled === false
    ? "เปิดกล้อง"
    : "ปิดกล้อง";
}

function notifyCallClosed(call) {
  if (!call?.acceptRequested || call.closedEventSent || pageIsLeaving) return;
  if (call.mediaPending) return;
  call.closedEventSent = true;
  window.dispatchEvent(new CustomEvent("dukdui:call-closed", {
    detail: { callId: call.callId }
  }));
}

function closeCall() {
  const call = activeCall;
  if (callPeerConnection) {
    callPeerConnection.close();
    callPeerConnection = null;
  }
  for (const track of localStream?.getTracks() || []) {
    track.stop();
  }
  localStream = null;
  waitingCandidates = [];
  remoteVideo.srcObject = null;
  localVideo.srcObject = null;
  remoteAudio.srcObject = null;
  activeCall = null;
  renderCall();
  notifyCallClosed(call);
}

function createPeerConnection(call) {
  const peerConnection = new RTCPeerConnection(peerConfiguration);
  callPeerConnection = peerConnection;
  for (const track of localStream.getTracks()) {
    peerConnection.addTrack(track, localStream);
  }

  peerConnection.onicecandidate = (event) => {
    if (event.candidate && activeCall === call && callSocket?.connected) {
      callSocket.emit("call:signal", {
        callId: call.callId,
        signal: { candidate: event.candidate.toJSON() }
      });
    }
  };
  peerConnection.ontrack = (event) => {
    const stream = event.streams[0];
    if (!stream || activeCall !== call) return;
    if (call.callType === "video") {
      remoteVideo.srcObject = stream;
      remoteVideo.play().catch((error) => {
        console.error("เล่นวิดีโอจากเพื่อนไม่สำเร็จ", error);
      });
    } else {
      remoteAudio.srcObject = stream;
      remoteAudio.play().catch((error) => {
        console.error("เล่นเสียงจากเพื่อนไม่สำเร็จ", error);
      });
    }
    call.statusMessage = "เชื่อมต่อแล้ว";
    status.textContent = call.statusMessage;
  };
  peerConnection.onconnectionstatechange = () => {
    if (activeCall === call && peerConnection.connectionState === "failed") {
      call.statusMessage = "การเชื่อมต่อล้มเหลว กรุณาวางสายแล้วลองอีกครั้ง";
      status.textContent = call.statusMessage;
    }
  };
  return peerConnection;
}

async function handleCallSignal(data) {
  if (
    !activeCall
    || data?.callId !== activeCall.callId
    || !callPeerConnection
  ) return;

  const peerConnection = callPeerConnection;
  try {
    if (data.signal?.description) {
      await peerConnection.setRemoteDescription(data.signal.description);
      if (callPeerConnection !== peerConnection) return;

      for (const candidate of waitingCandidates) {
        await peerConnection.addIceCandidate(candidate);
      }
      waitingCandidates = [];

      if (data.signal.description.type === "offer") {
        const answer = await peerConnection.createAnswer();
        await peerConnection.setLocalDescription(answer);
        if (callPeerConnection !== peerConnection || !activeCall) return;
        callSocket.emit("call:signal", {
          callId: activeCall.callId,
          signal: { description: peerConnection.localDescription }
        });
      }
    } else if (data.signal?.candidate) {
      if (peerConnection.remoteDescription) {
        await peerConnection.addIceCandidate(data.signal.candidate);
      } else {
        waitingCandidates.push(data.signal.candidate);
      }
    }
  } catch (error) {
    console.error("เชื่อมต่อสายจากเพื่อนไม่สำเร็จ", error);
    if (activeCall) {
      activeCall.statusMessage = "เชื่อมต่อสายไม่สำเร็จ กรุณาวางสายแล้วลองอีกครั้ง";
      status.textContent = activeCall.statusMessage;
    }
  }
}

async function acceptIncomingCall() {
  const call = activeCall;
  if (!call || call.role !== "callee" || call.status !== "incoming") return;

  call.status = "accepting";
  call.statusMessage = "กำลังเปิดไมโครโฟนและกล้อง...";
  call.acceptRequested = true;
  call.mediaPending = true;
  renderCall();
  window.dispatchEvent(new CustomEvent("dukdui:call-accepting", {
    detail: { callId: call.callId }
  }));

  let mediaStream;
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: call.callType === "video"
    });
  } catch (error) {
    console.error("เปิดไมโครโฟนหรือกล้องไม่สำเร็จ", error);
    call.mediaPending = false;
    if (activeCall !== call) {
      notifyCallClosed(call);
      return;
    }
    if (callSocket?.connected) callSocket.emit("call:decline", { callId: call.callId });
    closeCall();
    showNotice("เปิดไมโครโฟนหรือกล้องไม่ได้ กรุณาอนุญาตสิทธิ์แล้วลองอีกครั้ง");
    return;
  }

  call.mediaPending = false;
  if (activeCall !== call || !callSocket?.connected) {
    for (const track of mediaStream.getTracks()) track.stop();
    notifyCallClosed(call);
    return;
  }

  localStream = mediaStream;
  try {
    createPeerConnection(call);
  } catch (error) {
    console.error("เตรียมการเชื่อมต่อสายไม่สำเร็จ", error);
    if (callSocket.connected) callSocket.emit("call:decline", { callId: call.callId });
    closeCall();
    showNotice("เตรียมการโทรไม่สำเร็จ กรุณาลองอีกครั้ง");
    return;
  }

  callSocket.timeout(10000).emit("call:accept", { callId: call.callId }, (timeoutError, response) => {
    if (activeCall !== call) return;
    if (timeoutError || !response?.success) {
      const message = response?.message || "รับสายไม่สำเร็จ กรุณาลองอีกครั้ง";
      if (callSocket?.connected) callSocket.emit("call:decline", { callId: call.callId });
      closeCall();
      showNotice(message);
      return;
    }

    call.status = "active";
    call.statusMessage = "กำลังเชื่อมต่อ...";
    renderCall();
  });
}

function endCurrentCall() {
  const call = activeCall;
  if (!call) return;
  if (callSocket?.connected && call.callId) {
    if (call.status === "active") {
      callSocket.emit("call:hangup", { callId: call.callId });
    } else {
      callSocket.emit("call:decline", { callId: call.callId });
    }
  }
  closeCall();
}

function connectCallSocket(user, requestId) {
  fetch("/api/client-config")
    .then(async (response) => {
      const config = await response.json();
      if (!response.ok || !config.success) {
        throw new Error(config.message || "โหลดการตั้งค่าระบบโทรไม่สำเร็จ");
      }
      return config.socketOrigin;
    })
    .then((socketOrigin) => {
      if (requestId !== connectionRequest || auth.currentUser?.uid !== user.uid) return;
      if (typeof window.io !== "function") {
        throw new Error("โหลด Socket.IO ไม่สำเร็จ");
      }

      callSocket = window.io(socketOrigin || window.location.origin, {
        autoConnect: false,
        auth: (callback) => {
          const currentUser = auth.currentUser;
          if (!currentUser) {
            callback({});
            return;
          }
          currentUser.getIdToken()
            .then((token) => callback({ token }))
            .catch((error) => {
              console.error("ยืนยันบัญชีสำหรับระบบโทรไม่สำเร็จ", error);
              callback({});
            });
        }
      });

      callSocket.on("connect_error", (error) => {
        console.error("เชื่อมต่อระบบโทรไม่สำเร็จ", error);
        if (activeCall) closeCall();
        showNotice("เชื่อมต่อระบบโทรไม่ได้ กรุณาลองโหลดหน้าใหม่");
      });
      callSocket.on("disconnect", () => {
        if (activeCall) closeCall();
      });
      callSocket.on("call:incoming", (data) => {
        if (activeCall) {
          callSocket.emit("call:decline", { callId: data.callId });
          return;
        }
        activeCall = {
          callId: data.callId,
          matchId: data.matchId,
          callType: data.callType,
          role: "callee",
          displayName: data.callerName || "เพื่อน",
          status: "incoming",
          statusMessage: data.callType === "video" ? "มีสายวิดีโอเข้า" : "มีสายโทรเข้า"
        };
        renderCall();
        acceptButton.focus();
      });
      callSocket.on("call:taken", ({ callId } = {}) => {
        if (activeCall?.callId === callId) closeCall();
      });
      callSocket.on("call:ended", ({ callId, message } = {}) => {
        if (activeCall?.callId !== callId) return;
        const wasAccepted = activeCall.status === "active";
        closeCall();
        if (message) showNotice(message);
        if (wasAccepted) {
          window.dispatchEvent(new CustomEvent("dukdui:call-ended", {
            detail: { callId }
          }));
        }
      });
      callSocket.on("call:rejected", ({ callId, message } = {}) => {
        if (activeCall?.callId !== callId) return;
        closeCall();
        if (message) showNotice(message);
      });
      callSocket.on("call:signal", handleCallSignal);
      callSocket.connect();
    })
    .catch((error) => {
      if (requestId !== connectionRequest) return;
      console.error("โหลดระบบโทรไม่สำเร็จ", error);
      showNotice(error.message || "โหลดระบบโทรไม่สำเร็จ กรุณาโหลดหน้าใหม่");
    });
}

acceptButton.addEventListener("click", acceptIncomingCall);
declineButton.addEventListener("click", endCurrentCall);
endButton.addEventListener("click", endCurrentCall);
micButton.addEventListener("click", () => {
  const audioTrack = localStream?.getAudioTracks()[0];
  if (!audioTrack) return;
  audioTrack.enabled = !audioTrack.enabled;
  micButton.textContent = audioTrack.enabled ? "ปิดไมค์" : "เปิดไมค์";
});
cameraButton.addEventListener("click", () => {
  const videoTrack = localStream?.getVideoTracks()[0];
  if (!videoTrack) return;
  videoTrack.enabled = !videoTrack.enabled;
  cameraButton.textContent = videoTrack.enabled ? "ปิดกล้อง" : "เปิดกล้อง";
});

onAuthStateChanged(auth, (user) => {
  connectionRequest += 1;
  const requestId = connectionRequest;
  if (!user) {
    if (activeCall?.callId && callSocket?.connected) {
      callSocket.emit("call:hangup", { callId: activeCall.callId });
    }
    if (callSocket) {
      callSocket.disconnect();
      callSocket = null;
    }
    if (activeCall) closeCall();
    return;
  }
  if (callSocket) callSocket.disconnect();
  connectCallSocket(user, requestId);
});

window.addEventListener("pagehide", () => {
  pageIsLeaving = true;
  const call = activeCall;
  if (callSocket?.connected && call?.callId) {
    if (call.status === "active") {
      callSocket.emit("call:hangup", { callId: call.callId });
    } else {
      callSocket.emit("call:decline", { callId: call.callId });
    }
  }
  callSocket?.disconnect();
  if (activeCall) closeCall();
});
