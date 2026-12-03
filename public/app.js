(() => {
  const isCamera = /^\/camera\/?$/.test(location.pathname);
  const $ = (id) => document.getElementById(id);
  const video = $('video');
  const frame = $('video-frame');
  const empty = $('empty-state');
  const cameraControls = $('camera-controls');
  const monitorControls = $('monitor-controls');
  let socket = null;
  let peer = null;
  let stream = null;
  let pendingCandidates = [];

  cameraControls.hidden = !isCamera;
  monitorControls.hidden = isCamera;
  document.body.classList.add(isCamera ? 'camera-page' : 'monitor-page');
  video.muted = true;
  $('camera-link').value = new URL('/camera', location.origin).href;
  if (isCamera) {
    document.querySelector('.intro h1').innerHTML = 'Your phone, <span>your camera.</span>';
    document.querySelector('.intro p').textContent = 'This device sends the video. Watch it separately on your laptop.';
    document.querySelector('.header-status').lastChild.textContent = ' PHONE CAMERA';
    $('view-title').innerHTML = 'Camera preview <span class="heading-dot">.</span>';
    $('empty-title').textContent = 'Your view starts here';
    $('empty-copy').textContent = 'Start your camera to see a preview.';
    document.title = 'Phone camera — Nearcast';
  } else {
    document.querySelector('.intro h1').innerHTML = 'Your admin, <span>your monitor.</span>';
    document.querySelector('.intro p').textContent = 'Enter the PIN from your phone to watch its camera here.';
    document.querySelector('.header-status').lastChild.textContent = ' ADMIN MONITOR';
    document.title = 'Admin monitor — Nearcast';
  }

  $('copy-link').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('camera-link').value);
      $('copy-status').textContent = 'Camera link copied.';
    } catch {
      $('camera-link').select();
      $('copy-status').textContent = 'Select and copy the camera link above.';
    }
  });

  function setStatus(text, live = false) {
    $('connection-status').textContent = text;
    $('live-label').textContent = live ? 'LIVE' : 'OFFLINE';
    $('live-dot').classList.toggle('active', live);
  }

  function showVideo(media) {
    video.srcObject = media;
    frame.classList.toggle('has-video', Boolean(media));
    empty.hidden = Boolean(media);
    if (media) video.play().catch(() => {});
  }

  function closePeer() {
    if (peer) {
      peer.onicecandidate = null;
      peer.ontrack = null;
      peer.onconnectionstatechange = null;
      peer.close();
      peer = null;
    }
    pendingCandidates = [];
    if (!isCamera) showVideo(null);
  }

  function reset() {
    closePeer();
    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
      socket = null;
    }
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      stream = null;
    }
    showVideo(null);
    $('camera-pin').textContent = '—';
    $('camera-pin-help').textContent = 'Start the camera to generate your PIN.';
    $('stop-button').hidden = true;
    $('start-button').hidden = false;
    $('start-button').disabled = false;
    $('join-form').hidden = false;
    $('disconnect-button').hidden = true;
    setStatus('Waiting for a connection');
  }

  function makePeer() {
    closePeer();
    const connection = new RTCPeerConnection({ iceServers: [] });
    peer = connection;
    if (stream) stream.getTracks().forEach(track => connection.addTrack(track, stream));
    connection.onicecandidate = ({ candidate }) => {
      if (candidate && socket) socket.emit('signal', { type: 'candidate', candidate: candidate.toJSON() });
    };
    connection.ontrack = ({ streams }) => {
      if (streams[0]) showVideo(streams[0]);
    };
    connection.onconnectionstatechange = () => {
      if (connection !== peer) return;
      if (connection.connectionState === 'connected') setStatus(isCamera ? 'Streaming to your monitor' : 'Connected to your camera', true);
      if (['failed', 'disconnected'].includes(connection.connectionState)) {
        setStatus('Connection interrupted');
        const target = isCamera ? $('camera-message') : $('monitor-message');
        target.textContent = 'The connection was interrupted. Check that both devices are on the same Wi-Fi, then reconnect.';
      }
    };
    return connection;
  }

  async function addPendingCandidates(connection) {
    for (const candidate of pendingCandidates) await connection.addIceCandidate(candidate);
    pendingCandidates = [];
  }

  function setupSocket() {
    const connection = io({ reconnection: false, timeout: 10000 });
    socket = connection;
    connection.on('connect_error', () => {
      reset();
      (isCamera ? $('camera-message') : $('monitor-message')).textContent = 'Could not reach the signaling server. Check your connection and try again.';
    });
    connection.on('disconnect', () => {
      reset();
      (isCamera ? $('camera-message') : $('monitor-message')).textContent = 'Disconnected from the server. Please reconnect.';
    });
    connection.on('peer-left', (role) => {
      closePeer();
      if (role === 'viewer') {
        setStatus('Camera ready — waiting for a monitor');
      } else {
        reset();
        $('monitor-message').textContent = 'The camera stopped. Start it again and use the new PIN.';
      }
    });
    connection.on('viewer-ready', async () => {
      try {
        const pc = makePeer();
        setStatus('Connecting to monitor');
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        connection.emit('signal', { type: 'offer', description: pc.localDescription });
      } catch {
        $('camera-message').textContent = 'Could not start the video connection. Please restart your camera.';
      }
    });
    connection.on('signal', async (message) => {
      try {
        if (message.type === 'offer' && !isCamera) {
          const pc = makePeer();
          await pc.setRemoteDescription(message.description);
          await addPendingCandidates(pc);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          connection.emit('signal', { type: 'answer', description: pc.localDescription });
        } else if (message.type === 'answer' && isCamera && peer) {
          await peer.setRemoteDescription(message.description);
          await addPendingCandidates(peer);
        } else if (message.type === 'candidate') {
          if (peer && peer.remoteDescription) await peer.addIceCandidate(message.candidate);
          else pendingCandidates.push(message.candidate);
        }
      } catch {
        (isCamera ? $('camera-message') : $('monitor-message')).textContent = 'Could not establish the video connection. Please try again.';
      }
    });
    return connection;
  }

  $('start-button').addEventListener('click', async () => {
    $('camera-message').textContent = '';
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      $('camera-message').textContent = 'Camera access requires HTTPS on your phone. Open this page using a trusted HTTPS address.';
      return;
    }
    if (typeof io !== 'function') {
      $('camera-message').textContent = 'The connection service is unavailable, so a PIN cannot be generated. Check that the app server is running and accessible.';
      return;
    }
    $('start-button').disabled = true;
    $('camera-pin-help').textContent = 'Allow camera access to continue.';
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    } catch (error) {
      reset();
      $('camera-message').textContent = error.name === 'NotAllowedError' ? 'Camera access was denied. Allow camera access in your browser settings and try again.' : 'Could not access a camera on this device. Check permissions and try again.';
      return;
    }
    showVideo(stream);
    $('camera-pin-help').textContent = 'Connecting to the server and generating your PIN…';
    const connection = setupSocket();
    connection.timeout(10000).emit('start-camera', (error, result) => {
      if (socket !== connection) return;
      if (error || !result?.ok) {
        reset();
        $('camera-message').textContent = 'Could not generate a PIN because the app server did not respond. Check the connection and try again.';
        return;
      }
      $('camera-pin').textContent = result.pin;
      $('camera-pin-help').textContent = 'Enter this PIN on your laptop. It changes every time you restart.';
      $('stop-button').hidden = false;
      $('start-button').hidden = true;
      $('start-button').disabled = false;
      setStatus('Camera ready — waiting for a monitor');
    });
  });

  $('join-form').addEventListener('submit', (event) => {
    event.preventDefault();
    $('monitor-message').textContent = '';
    if (!window.isSecureContext) {
      $('monitor-message').textContent = 'Use HTTPS to keep your PIN private on the network.';
      return;
    }
    const pin = $('pin').value.trim();
    if (!/^\d{8}$/.test(pin)) {
      $('monitor-message').textContent = 'Enter the 8-digit PIN shown on your phone.';
      return;
    }
    $('join-button').disabled = true;
    const connection = setupSocket();
    connection.timeout(10000).emit('join-camera', pin, (error, result) => {
      $('join-button').disabled = false;
      if (error || !result?.ok) {
        reset();
        $('monitor-message').textContent = result?.error || 'Could not connect. Please try again.';
        return;
      }
      $('join-form').hidden = true;
      $('disconnect-button').hidden = false;
      setStatus('Connecting to camera');
    });
  });
  $('stop-button').addEventListener('click', reset);
  $('disconnect-button').addEventListener('click', reset);
})();
