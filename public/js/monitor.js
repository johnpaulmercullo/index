(() => {
  const $ = id => document.getElementById(id);
  let socket = null, peer = null, pending = [], timer = null, started = 0;
  const setStatus = (text, active = false) => { $('status').textContent = text; $('status-dot').classList.toggle('active', active); };
  const message = text => { $('message').textContent = text; };
  function reset(notify = true) {
    if (peer) { peer.onicecandidate = null; peer.ontrack = null; peer.onconnectionstatechange = null; peer.close(); peer = null; }
    if (socket) { if (notify && socket.connected) socket.emit('leave'); socket.removeAllListeners(); socket.disconnect(); socket = null; }
    const media = $('video').srcObject; if (media) media.getTracks().forEach(track => track.stop()); $('video').srcObject = null;
    pending = []; clearInterval(timer); timer = null; $('duration').textContent = 'NOT CONNECTED'; $('placeholder').hidden = false; $('live').textContent = 'OFFLINE'; $('fullscreen').disabled = true; $('disconnect').hidden = true; $('join-form').hidden = false; $('join').disabled = false; setStatus('Waiting for camera');
  }
  function startDuration() { started = Date.now(); $('duration').textContent = 'CONNECTED / 00:00'; timer = setInterval(() => { const seconds = Math.floor((Date.now() - started) / 1000); $('duration').textContent = `CONNECTED / ${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`; }, 1000); }
  $('join-form').addEventListener('submit', async event => {
    event.preventDefault(); message('');
    if (!window.isSecureContext) return message('Use a trusted HTTPS address on both devices.');
    if (typeof io !== 'function') return message('The local signaling server is unavailable.');
    const pin = $('pin').value.trim(); if (!/^\d{6}$/.test(pin)) return message('Enter the six-digit PIN shown on your phone.');
    $('join').disabled = true;
    const connection = io({ reconnection: false, timeout: 10000 }); socket = connection;
    connection.on('connect_error', () => { reset(false); message('Could not reach the local server. Check the address and certificate.'); });
    connection.on('disconnect', () => { reset(false); message('Disconnected from the local server. Generate a new PIN on your phone.'); $('reconnect').hidden = false; });
    connection.on('session-ended', reason => { reset(false); message(reason); $('reconnect').hidden = false; });
    connection.on('signal', async msg => {
      try {
        if (!peer) return;
        if (msg.type === 'answer') { await peer.setRemoteDescription(msg.description); for (const candidate of pending) await peer.addIceCandidate(candidate); pending = []; }
        else if (msg.type === 'candidate') { if (peer.remoteDescription) await peer.addIceCandidate(msg.candidate); else pending.push(msg.candidate); }
      } catch { message('Could not establish the video connection. Disconnect and try a new PIN.'); }
    });
    try {
      const result = await connection.timeout(10000).emitWithAck('join-camera', pin);
      if (socket !== connection) return;
      if (!result.ok) { reset(false); return message(result.error); }
      $('join-form').hidden = true; $('disconnect').hidden = false; $('reconnect').hidden = true; setStatus('Connecting to camera');
      const config = await fetch('/client-config').then(response => response.json());
      if (socket !== connection) return;
      const pc = new RTCPeerConnection(config); peer = pc;
      pc.addTransceiver('video', { direction: 'recvonly' });
      pc.onicecandidate = ({ candidate }) => { if (candidate) connection.emit('signal', { type: 'candidate', candidate: candidate.toJSON() }); };
      pc.ontrack = ({ streams }) => { if (!streams[0]) return; $('video').srcObject = streams[0]; $('placeholder').hidden = true; $('fullscreen').disabled = false; $('video').play().catch(() => {}); };
      pc.onconnectionstatechange = () => {
        if (peer !== pc) return;
        if (pc.connectionState === 'connected') { setStatus('Camera connected', true); $('live').textContent = 'LIVE'; if (!timer) startDuration(); }
        if (['failed', 'disconnected'].includes(pc.connectionState)) { setStatus('Connection interrupted'); message('Connection interrupted. Disconnect and reconnect using a new PIN.'); }
      };
      await pc.setLocalDescription(await pc.createOffer());
      connection.emit('signal', { type: 'offer', description: pc.localDescription });
    } catch { if (socket === connection) { reset(false); message('Could not connect. Check your network and try again.'); } }
  });
  $('disconnect').addEventListener('click', () => { reset(); $('pin').value = ''; $('reconnect').hidden = false; message('Disconnected. Generate a new PIN on your phone to reconnect.'); });
  $('reconnect').addEventListener('click', () => { $('reconnect').hidden = true; $('pin').value = ''; message('Generate a new PIN on your phone, then enter it here.'); $('pin').focus(); });
  $('fullscreen').addEventListener('click', () => { $('video').requestFullscreen?.().catch(() => message('Fullscreen is unavailable in this browser.')); });
  window.addEventListener('pagehide', () => reset());
})();
