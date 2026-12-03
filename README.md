# Stillwatch — local camera monitor

Stillwatch runs the signaling server on your laptop and sends video directly between browser devices over your local network. It does not relay video through Socket.IO. This project is a browser-based local monitor; it does **not** include a native Android foreground-service client, and browser camera capture is not reliable when the screen is locked or the app is backgrounded. A physical Android device and Android development environment are required to build and validate that separate capability.

## Windows setup

1. Install Node.js LTS and [mkcert](https://github.com/FiloSottile/mkcert) on your laptop. In PowerShell in this folder run `npm install`.
2. Run `ipconfig` and note your Wi-Fi adapter's IPv4 address. Connect your phone to the same Wi-Fi.
3. Run `mkcert -install`, then `mkcert localhost 127.0.0.1 YOUR_LAPTOP_IP`. Set PowerShell environment variables to the actual certificate files created by mkcert: `$env:TLS_CERT_PATH = '.\\localhost+2.pem'` and `$env:TLS_KEY_PATH = '.\\localhost+2-key.pem'`. The names may differ; use the filenames mkcert prints.
4. Install mkcert's local root CA **only on devices you trust**, following mkcert's Android instructions. The phone must trust the root CA before opening `https://YOUR_LAPTOP_IP:3000/camera`. Do not share the CA private key. Some Android versions or browsers may not accept a user-installed CA; use a browser that does.
5. Run `npm start`. Open `https://YOUR_LAPTOP_IP:3000/monitor` on your laptop and the camera URL above on your phone. If Windows Firewall prompts, allow Node.js on **private networks only**. Otherwise add an inbound TCP rule for port 3000 restricted to the private profile and your local subnet. Do not expose this port to the internet or set up port forwarding.
6. Start the phone camera, choose **Generate PIN**, and enter the six-digit PIN on the monitor. A PIN expires after five minutes and is single-use. Keep the phone page visible and unlocked. Disconnecting either side ends the session; start a new camera session and use a new PIN.

`PORT` changes the listening port. Without both TLS variables the server starts in HTTP mode for development; phone browsers will not permit camera access over an insecure LAN address. Certificates, keys and environment files are ignored by Git. Do not commit them.

## Privacy and limits

PINs are generated with the phone's cryptographic random generator and registered as keyed hashes in server memory. Attempts are rate-limited per network address. The server is intended for a trusted local network; a six-digit PIN does not protect against a determined attacker on an untrusted network. The local session is bound to its signaling sockets, and is invalidated when either disconnects. Network interruptions require a new PIN. No external STUN server is configured by default, so discovery stays local; this may not connect on Wi-Fi networks that isolate clients. Both devices must be able to reach each other. To use your own local STUN server, set `STUN_URL` to a `stun:` or `stuns:` URL before starting the server.

The browser interface does not guarantee continuous background capture, screen-lock operation, native Android service notifications, or resuming an authenticated session after a network outage. Do not use it as a security-critical CCTV system without implementing and testing those features on real hardware.
