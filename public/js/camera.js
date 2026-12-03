(() => {
  const $ = id => document.getElementById(id);
  let stream = null, socket = null, peer = null, wakeLock = null, pending = [], facing = 'environment', connected = false;
  const setStatus = (text, active = false) => { $('status').textContent = text; $('status-dot').classList.toggle('active', active); };
  const message = text => { $('message').textContent = text; };
  function clearPin(note = 'Generate a PIN after starting your camera.') { $('pin').textContent = '— — —'; $('pin-note').textContent = note; }
  function closePeer() { if (peer) { peer.onicecandidate = null; peer.onconnectionstatechange = null; peer.close(); peer = null; } pending = []; connected = false; $('disconnect').hidden = true; $('transmission').textContent = 'NOT STREAMING'; }
  function stopCamera(notify = true) {
    closePeer();
    if (socket) { if (notify && socket.connected) socket.emit('leave'); socket.removeAllListeners(); socket.disconnect(); socket = null; }
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null; $('preview').srcObject = null; $('placeholder').hidden = false;
    $('start').hidden = false; $('start').disabled = false; $('stop').hidden = true; $('generate').disabled = true; $('switch').disabled = true; $('resolution').disabled = false;
    clearPin(); setStatus('Camera offline');
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  }
  async function acquireCamera() {
    const [width, height] = $('resolution').value.split('x').map(Number);
    const newStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: width }, height: { ideal: height } }, audio: false });
    const old = stream; stream = newStream;
    if (peer) { const sender = peer.getSenders().find(s => s.track?.kind === 'video'); if (sender) await sender.replaceTrack(newStream.getVideoTracks()[0]); }
    if (old) old.getTracks().forEach(t => t.stop());
    $('preview').srcObject = stream; $('placeholder').hidden = true;
    await $('preview').play().catch(() => {});
  }
  $('start').addEventListener('click', async () => {
    message('');
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return message('Camera access requires trusted HTTPS on your phone. See the setup instructions.');
    if (typeof io !== 'function') return message('The local signaling server is unavailable.');
    $('start').disabled = true;
    try {
      await acquireCamera();
      $('start').hidden = true; $('stop').hidden = false; $('generate').disabled = false; $('switch').disabled = false;
      setStatus('Waiting for connection'); clearPin('Generate a PIN to connect your monitor.');
      if ('wakeLock' in navigator) navigator.wakeLock.request('screen').then(lock => { if (stream) wakeLock = lock; else lock.release(); }).catch(() => {});
    } catch (error) { stopCamera(); message(error.name === 'NotAllowedError' ? 'Camera permission denied. Allow camera access in your browser settings.' : 'Camera unavailable. Check permissions or close other camera apps.'); }
    finally { $('start').disabled = false; }
  });
  function randomPin() {
    const array = new Uint32Array(1); let value;
    do { crypto.getRandomValues(array); value = array[0]; } while (value >= 4294000000);
    return String(value % 1000000).padStart(6, '0');
  }
  function connectSocket() {
    if (socket) return socket;
    const connection = io({ reconnection: false, timeout: 10000 }); socket = connection;
    connection.on('connect_error', () => { stopCamera(false); message('Could not reach the local server. Check the address and trusted certificate.'); });
    connection.on('disconnect', () => { stopCamera(false); message('Disconnected from the local server. Start the camera and generate a new PIN.'); });
    connection.on('session-ended', reason => { stopCamera(false); message(reason); });
    connection.on('pin-expired', () => clearPin('PIN expired. Generate a new PIN.'));
    connection.on('monitor-connected', () => { connected = true; clearPin('PIN used. A monitor is connecting.'); $('generate').disabled = true; $('disconnect').hidden = false; setStatus('Laptop connected'); });
    connection.on('signal', async msg => {
      try {
        if (msg.type === 'offer') {
          closePeer(); connected = true; $('disconnect').hidden = false;
          const config = await fetch('/client-config').then(response => response.json());
          if (!stream || socket !== connection) return;
          const pc = new RTCPeerConnection(config); peer = pc;
          stream.getTracks().forEach(track => pc.addTrack(track, stream));
          pc.onicecandidate = ({ candidate }) => { if (candidate) connection.emit('signal', { type: 'candidate', candidate: candidate.toJSON() }); };
          pc.onconnectionstatechange = () => {
            if (peer !== pc) return;
            if (pc.connectionState === 'connected') { setStatus('Streaming', true); $('transmission').textContent = 'TRANSMITTING'; }
            if (['failed', 'disconnected'].includes(pc.connectionState)) { setStatus('Connection interrupted'); message('Connection interrupted. Disconnect and pair again with a new PIN.'); }
          };
          await pc.setRemoteDescription(msg.description);
          for (const candidate of pending) await pc.addIceCandidate(candidate); pending = [];
          await pc.setLocalDescription(await pc.createAnswer());
          connection.emit('signal', { type: 'answer', description: pc.localDescription });
        } else if (msg.type === 'candidate') {
          if (peer?.remoteDescription) await peer.addIceCandidate(msg.candidate); else pending.push(msg.candidate);
        }
      } catch { message('Could not establish the video connection. Disconnect and pair again.'); }
    });
    return connection;
  }
  $('generate').addEventListener('click', async () => {
    if (!stream || connected) return;
    message(''); $('generate').disabled = true; clearPin('Registering PIN with the local server…');
    const connection = connectSocket();
    for (let i = 0; i < 5; i++) {
      const pin = randomPin();
      try {
        const result = await connection.timeout(10000).emitWithAck('register-pin', pin);
        if (socket !== connection || !stream) return;
        if (result.collision) continue;
        if (!result.ok) { message(result.error); clearPin('PIN could not be registered.'); break; }
        $('pin').textContent = pin; $('pin-note').textContent = 'Enter this PIN on your laptop. Expires in 5 minutes.'; setStatus('Waiting for connection'); break;
      } catch { if (socket === connection) { clearPin('PIN could not be registered.'); message('Could not reach the local server. Check your connection.'); } break; }
    }
    if (stream && !connected) $('generate').disabled = false;
  });
  $('switch').addEventListener('click', async () => { facing = facing === 'environment' ? 'user' : 'environment'; try { await acquireCamera(); } catch { facing = facing === 'environment' ? 'user' : 'environment'; message('Could not switch cameras on this device.'); } });
  $('resolution').addEventListener('change', async () => { if (stream) try { await acquireCamera(); } catch { message('That resolution is unavailable. Try another setting.'); } });
  $('disconnect').addEventListener('click', () => { stopCamera(); message('Monitor disconnected. Start your camera and generate a new PIN to reconnect.'); });
  $('stop').addEventListener('click', () => { stopCamera(); message(''); });
  window.addEventListener('pagehide', () => stopCamera());
})();
