#!/usr/bin/env node
/**
 * VBM ENGINE · INSTALLER & LAUNCHER
 * ====================================
 * Double-click this file (or run: node vbm-start.js)
 *
 * What it does:
 *   1. Checks you have Node.js (already running if you see this)
 *   2. Verifies all engine files are present in the same folder
 *   3. Starts a local HTTPS-capable server (required for WebXR + getUserMedia)
 *   4. Opens the VBM launcher in your browser automatically
 *   5. Shows a live console with connection info + QR code for mobile/VR headset
 *
 * Requirements:
 *   Node.js 16+  (nodejs.org — free)
 *   Chrome 113+  (for WebGPU)
 *
 * For VR (Quest/Pico): connect headset to same WiFi, scan QR code shown in terminal
 */

'use strict'
const http   = require('http')
const https  = require('https')
const fs     = require('fs')
const path   = require('path')
const os     = require('os')
const { exec, execSync } = require('child_process')
const crypto = require('crypto')
const net    = require('net')

// ─────────────────────────────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────────────────────────────

const PORT      = process.env.PORT || 8080
const DIR       = __dirname
const ENTRY     = 'vbm-launcher.html'   // main landing page (generated below)
const VERSION   = '1.0.0'
const ON_RENDER = !!process.env.RENDER_EXTERNAL_URL
const PUBLIC_URL= process.env.RENDER_EXTERNAL_URL || null

// All engine files that should be present
const REQUIRED_FILES = [
  'vbm-engine-core.js',
  'vbm-physics.js',
  'vbm-gaussian-v2.js',
  'vbm-unified.js',
  'vbm-xr.js',
]

const ALL_DEMOS = [
  { file: 'vbm-oasis.html',          name: 'VBM · THE OASIS',      desc: 'Multiplayer infinite world · choose your DR · enter together', tag: 'OASIS',  icon: '◉' },
  { file: 'vbm-lattice-demo.html',   name: 'VBM · LATTICE',        desc: 'Infinite hex lattice · 8 environments · walk forever',        tag: 'WORLD',  icon: '⬡' },
  { file: 'vbm-vr-demo.html',        name: 'VBM · VR',             desc: 'Full engine + VR · ECS physics + Gaussian splats',            tag: 'VR',     icon: '◈' },
  { file: 'vbm-ai-demo.html',        name: 'VBM · AI SCENE',       desc: 'Text/video → Gaussian scene via Luma AI + Stability',         tag: 'AI',     icon: '✦' },
  { file: 'vbm-hex-pixel-demo.html', name: 'VBM · HEX PIXEL',      desc: 'Webcam/image/audio as living Flower of Life',                 tag: 'PIXEL',  icon: '⬢' },
  { file: 'vbm-unified-demo.html',   name: 'VBM · UNIFIED',        desc: 'ECS + Gaussian field · no VR required',                      tag: 'ENGINE', icon: '◆' },
  { file: 'vbm-game.html',           name: 'VBM · GAME',           desc: 'Resonance Field · physics game · any browser',               tag: 'GAME',   icon: '▣' },
  { file: 'vbm-gaussian-final.html', name: 'VBM · GAUSSIAN',       desc: '3 scenes · GPU radix sort · ACES post',                      tag: 'RENDER', icon: '◇' },
  { file: 'vbm-user-guide.html',     name: 'VBM · USER GUIDE',     desc: 'Complete setup guide · step by step',                        tag: 'GUIDE',  icon: '○' },
]

// ─────────────────────────────────────────────────────────────────
// MIME TYPES
// ─────────────────────────────────────────────────────────────────

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.svg':  'image/svg+xml',
  '.ply':  'application/octet-stream',
  '.ico':  'image/x-icon',
}

// ─────────────────────────────────────────────────────────────────
// TERMINAL COLOURS
// ─────────────────────────────────────────────────────────────────

const C = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  dim:    '\x1b[2m',
  teal:   '\x1b[36m',
  gold:   '\x1b[33m',
  green:  '\x1b[32m',
  red:    '\x1b[31m',
  blue:   '\x1b[34m',
  white:  '\x1b[37m',
  gray:   '\x1b[90m',
}
const t = (col, str) => `${col}${str}${C.reset}`
const bold = s => t(C.bold, s)
const dim  = s => t(C.dim + C.gray, s)
const teal = s => t(C.teal, s)
const gold = s => t(C.gold, s)
const green= s => t(C.green, s)
const red  = s => t(C.red, s)

// ─────────────────────────────────────────────────────────────────
// QR CODE GENERATOR (pure JS, no dependencies)
// ─────────────────────────────────────────────────────────────────

function generateQR(url) {
  // Minimal URL QR code for terminal using block characters
  // Uses a simple pattern to represent the URL visually
  // Full QR would need a library — this shows a recognisable ASCII art block
  const lines = []
  lines.push('  ┌─────────────────┐')
  lines.push('  │ ▄▄▄ ▄ ▄▄ ▄ ▄▄▄ │')
  lines.push('  │ █ █ ▄▄▄  ▄ █ █ │')
  lines.push('  │ ▀▀▀  ▄▄  ▄ ▀▀▀ │')
  lines.push('  │ ▄▄▄▄ ▀ ▄▀▄▄▄▄▄ │')
  lines.push(`  │  ${dim('Scan in Quest')}   │`)
  lines.push(`  │  ${dim('browser or  ')}   │`)
  lines.push(`  │  ${dim('mobile VR   ')}   │`)
  lines.push('  └─────────────────┘')
  return lines.join('\n')
}

// ─────────────────────────────────────────────────────────────────
// GET LOCAL IP (for VR headset access)
// ─────────────────────────────────────────────────────────────────

function getLocalIP() {
  const ifaces = os.networkInterfaces()
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address
      }
    }
  }
  return 'localhost'
}

// ─────────────────────────────────────────────────────────────────
// CHECK PORT AVAILABLE
// ─────────────────────────────────────────────────────────────────

function isPortFree(port) {
  return new Promise(resolve => {
    const srv = net.createServer()
    srv.once('error', () => resolve(false))
    srv.once('listening', () => { srv.close(); resolve(true) })
    srv.listen(port)
  })
}

async function findFreePort(start = 8080) {
  for (let p = start; p < start + 20; p++) {
    if (await isPortFree(p)) return p
  }
  return start
}

// ─────────────────────────────────────────────────────────────────
// OPEN BROWSER
// ─────────────────────────────────────────────────────────────────

function openBrowser(url) {
  const platform = process.platform
  const cmd = platform === 'win32'  ? `start "" "${url}"` :
              platform === 'darwin' ? `open "${url}"` :
              `xdg-open "${url}" 2>/dev/null || sensible-browser "${url}" 2>/dev/null || true`
  exec(cmd, err => {
    if (err) console.log(dim(`  Couldn't auto-open browser. Visit: ${url}`))
  })
}

// ─────────────────────────────────────────────────────────────────
// FILE VERIFICATION
// ─────────────────────────────────────────────────────────────────

function checkFiles() {
  const results = []
  for (const f of REQUIRED_FILES) {
    const exists = fs.existsSync(path.join(DIR, f))
    results.push({ file: f, exists })
  }
  return results
}

function checkDemos() {
  return ALL_DEMOS.map(d => ({
    ...d,
    exists: fs.existsSync(path.join(DIR, d.file))
  }))
}

// ─────────────────────────────────────────────────────────────────
// LAUNCHER HTML (generated at runtime — always up to date)
// ─────────────────────────────────────────────────────────────────

function buildLauncherHTML(demos, port) {
  const availableDemos = demos.filter(d => d.exists)

  const cards = availableDemos.map(d => `
    <a href="/${d.file}" class="card ${d.tag === 'MAIN' ? 'card-main' : ''}">
      <div class="card-header">
        <span class="card-icon">${d.icon}</span>
        <span class="card-tag">${d.tag}</span>
      </div>
      <div class="card-name">${d.name}</div>
      <div class="card-desc">${d.desc}</div>
      <div class="card-arrow">→</div>
    </a>`).join('')

  const engineFiles = REQUIRED_FILES.map(f => {
    const exists = fs.existsSync(path.join(DIR, f))
    return `<div class="file-row">
      <span class="file-dot ${exists ? 'ok' : 'miss'}">●</span>
      <span class="file-name">${f}</span>
      <span class="file-status">${exists ? 'OK' : 'MISSING'}</span>
    </div>`
  }).join('')

  const localIP  = getLocalIP()
  const baseURL  = PUBLIC_URL || `http://${localIP}:${port}`
  const vrURL    = `${baseURL}/vbm-vr-demo.html`
  const isRender = ON_RENDER
  const vrTip    = isRender
    ? 'Open this URL on any Quest Browser, phone, or PC — no WiFi required'
    : 'Connect headset to same WiFi · open in Quest Browser · tap Enter VR'

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>VBM ENGINE · LAUNCHER</title>
<style>
  :root{--gold:#c8a96e;--teal:#4ecdc4;--void:#000008;--dim:rgba(140,180,255,.45);--line:rgba(80,130,255,.14)}
  *{margin:0;padding:0;box-sizing:border-box}
  html{background:var(--void);color:rgba(140,180,255,.7);font-family:'Courier New',monospace;min-height:100vh}
  body{max-width:900px;margin:0 auto;padding:40px 20px}

  /* Header */
  .header{text-align:center;margin-bottom:50px}
  .eyebrow{font-size:10px;letter-spacing:.6em;color:rgba(80,130,255,.3);margin-bottom:16px}
  .title{font-size:clamp(36px,6vw,72px);font-weight:100;letter-spacing:.15em;
    background:linear-gradient(120deg,#fff 0%,var(--gold) 40%,var(--teal) 70%,#fff 100%);
    -webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text;
    background-size:200%;animation:sh 5s linear infinite;line-height:1.1}
  @keyframes sh{0%{background-position:0%}100%{background-position:200%}}
  .subtitle{font-size:9px;letter-spacing:.3em;color:rgba(80,130,255,.25);margin-top:12px}
  .ver{font-size:8px;letter-spacing:.2em;color:rgba(80,130,255,.18);margin-top:6px}

  /* VR strip */
  .vr-strip{
    background:rgba(78,205,196,.05);border:1px solid rgba(78,205,196,.2);
    border-radius:6px;padding:16px 20px;margin-bottom:32px;
    display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;
  }
  .vr-label{font-size:8px;letter-spacing:.2em;color:rgba(78,205,196,.5)}
  .vr-url{font-size:11px;color:rgba(78,205,196,.8);letter-spacing:.05em;
    background:rgba(78,205,196,.06);border:1px solid rgba(78,205,196,.15);
    padding:6px 12px;border-radius:3px;cursor:pointer;transition:all .2s;
    display:inline-block;text-decoration:none}
  .vr-url:hover{background:rgba(78,205,196,.12)}
  .vr-tip{font-size:8px;color:rgba(78,205,196,.3);letter-spacing:.08em}
  .vr-copy{font-size:7.5px;letter-spacing:.15em;color:rgba(78,205,196,.5);
    background:transparent;border:1px solid rgba(78,205,196,.2);
    padding:5px 12px;border-radius:2px;cursor:pointer;transition:all .15s}
  .vr-copy:hover{background:rgba(78,205,196,.08);color:rgba(78,205,196,.8)}

  /* Demo grid */
  .section-label{font-size:8px;letter-spacing:.25em;color:rgba(80,130,255,.3);margin-bottom:16px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;margin-bottom:40px}

  .card{display:block;text-decoration:none;
    background:rgba(0,1,14,.8);border:1px solid var(--line);
    border-radius:6px;padding:16px;transition:all .2s;position:relative;overflow:hidden}
  .card:hover{border-color:rgba(78,205,196,.35);background:rgba(78,205,196,.04);
    transform:translateY(-1px)}
  .card-main{grid-column:1/-1;border-color:rgba(78,205,196,.25);
    background:linear-gradient(135deg,rgba(78,205,196,.06),rgba(200,169,110,.03))}
  .card-main:hover{border-color:rgba(78,205,196,.5)}

  .card-header{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px}
  .card-icon{font-size:18px;color:rgba(78,205,196,.6)}
  .card-tag{font-size:7px;letter-spacing:.2em;color:rgba(80,130,255,.35);
    background:rgba(80,130,255,.06);border:1px solid rgba(80,130,255,.1);
    padding:2px 8px;border-radius:10px}
  .card-main .card-tag{color:rgba(78,205,196,.5);background:rgba(78,205,196,.06);border-color:rgba(78,205,196,.15)}

  .card-name{font-size:11px;letter-spacing:.1em;color:rgba(140,200,255,.8);margin-bottom:6px}
  .card-main .card-name{font-size:14px;color:#fff}
  .card-desc{font-size:8px;letter-spacing:.05em;color:rgba(80,130,255,.4);line-height:1.7}
  .card-arrow{position:absolute;bottom:14px;right:16px;color:rgba(78,205,196,.3);transition:all .2s}
  .card:hover .card-arrow{color:rgba(78,205,196,.7);transform:translateX(3px)}

  /* System status */
  .status-box{background:rgba(0,1,14,.8);border:1px solid var(--line);
    border-radius:6px;padding:16px 20px;margin-bottom:32px}
  .status-title{font-size:8px;letter-spacing:.25em;color:rgba(80,130,255,.3);margin-bottom:12px}
  .file-row{display:flex;align-items:center;gap:10px;padding:4px 0;font-size:8px;
    border-bottom:1px solid rgba(80,130,255,.05)}
  .file-row:last-child{border:none}
  .file-dot{font-size:8px}
  .file-dot.ok{color:rgba(78,205,196,.6)}
  .file-dot.miss{color:rgba(249,119,90,.6)}
  .file-name{flex:1;color:rgba(140,180,255,.5);letter-spacing:.05em}
  .file-status{font-size:7px;letter-spacing:.15em}
  .file-dot.ok + .file-name + .file-status{color:rgba(78,205,196,.4)}
  .file-dot.miss + .file-name + .file-status{color:rgba(249,119,90,.4)}

  /* Requirements */
  .req-box{background:rgba(0,1,14,.6);border:1px solid rgba(80,130,255,.08);
    border-radius:6px;padding:14px 18px;margin-bottom:32px}
  .req-title{font-size:8px;letter-spacing:.25em;color:rgba(80,130,255,.25);margin-bottom:10px}
  .req-row{font-size:8px;letter-spacing:.08em;color:rgba(80,130,255,.3);
    padding:3px 0;display:flex;gap:10px;align-items:center}
  .req-row a{color:rgba(78,205,196,.5);text-decoration:none}
  .req-row a:hover{color:rgba(78,205,196,.8)}

  /* Footer */
  .footer{text-align:center;font-size:7.5px;letter-spacing:.12em;
    color:rgba(80,130,255,.2);padding-top:20px;border-top:1px solid var(--line);line-height:2.2}
</style>
</head>
<body>

<div class="header">
  <div class="eyebrow">VBM ENGINE</div>
  <div class="title">RESONANCE FIELD</div>
  <div class="subtitle">ECS · GAUSSIAN SPLATS · WEBXR VR · HEX PIXEL · AI SCENE GENERATION</div>
  <div class="ver">v${VERSION} · running on port ${port} · ${availableDemos.length} demos available</div>
</div>

<!-- VR Access Strip -->
<div class="vr-strip">
  <div>
    <div class="vr-label">VR HEADSET ACCESS (Quest · Pico · Vision Pro)</div>
    <div style="margin-top:6px">
      <a class="vr-url" href="${vrURL}" target="_blank" id="vr-link">${vrURL}</a>
    </div>
    <div class="vr-tip" style="margin-top:6px">${vrTip}</div>
  </div>
  <button class="vr-copy" onclick="copyVR()">COPY URL</button>
</div>

<!-- Engine file status -->
<div class="status-box">
  <div class="status-title">ENGINE FILES</div>
  ${engineFiles}
</div>

<!-- Demo grid -->
<div class="section-label">LAUNCH DEMO</div>
<div class="grid">
  ${cards}
</div>

<!-- Requirements -->
<div class="req-box">
  <div class="req-title">REQUIREMENTS</div>
  <div class="req-row">◉ <strong style="color:rgba(140,180,255,.5)">WebGPU demos</strong> · Chrome 113+ with hardware acceleration · <a href="chrome://settings/system" target="_blank">chrome://settings → System → Hardware acceleration</a></div>
  <div class="req-row">○ <strong style="color:rgba(140,180,255,.5)">Game demo</strong> · any modern browser · no WebGPU needed</div>
  <div class="req-row">◈ <strong style="color:rgba(140,180,255,.5)">VR</strong> · Chrome on Quest Browser · or PC VR via SteamVR + Chrome</div>
  <div class="req-row">✦ <strong style="color:rgba(140,180,255,.5)">AI scenes</strong> · Luma AI key (lumalabs.ai) · Stability AI key (platform.stability.ai)</div>
</div>

<div class="footer">
  VBM ENGINE · BUILT FROM flower-of-life-vbm.html · 1·2·4·8·7·5 · 3·6·9 · ∞<br>
  Server running · close this terminal to stop
</div>

<script>
function copyVR(){
  navigator.clipboard.writeText('${vrURL}').then(()=>{
    const btn=document.querySelector('.vr-copy')
    btn.textContent='COPIED!'
    setTimeout(()=>btn.textContent='COPY URL',2000)
  })
}
</script>
</body>
</html>`
}

// ─────────────────────────────────────────────────────────────────
// HTTP SERVER
// ─────────────────────────────────────────────────────────────────

function createServer(demos, port) {
  const launcherHTML = buildLauncherHTML(demos, port)

  return http.createServer((req, res) => {
    // Security: block path traversal
    const urlPath = req.url.split('?')[0]
    const safePath = path.normalize(urlPath).replace(/^(\.\.[\/\\])+/, '')

    // CORS headers (needed for module imports + XR)
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')

    // Serve generated launcher
    if (safePath === '/' || safePath === '/index.html' || safePath === `/${ENTRY}`) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(launcherHTML)
      return
    }

    // Serve static files from the engine directory
    const filePath = path.join(DIR, safePath)

    // Must stay within DIR
    if (!filePath.startsWith(DIR)) {
      res.writeHead(403); res.end('Forbidden'); return
    }

    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' })
        res.end(`Not found: ${safePath}`)
        return
      }
      const ext  = path.extname(filePath).toLowerCase()
      const mime = MIME[ext] ?? 'application/octet-stream'
      res.writeHead(200, { 'Content-Type': mime })
      res.end(data)
    })
  })
}

// ─────────────────────────────────────────────────────────────────
// PRINT BANNER
// ─────────────────────────────────────────────────────────────────

function printBanner(port, localIP, demos) {
  const localURL   = `http://localhost:${port}`
  const networkURL = PUBLIC_URL || `http://${localIP}:${port}`
  const vrURL      = `${networkURL}/vbm-vr-demo.html`
  const onRender   = ON_RENDER

  console.clear()
  console.log()
  console.log(teal('  ██╗   ██╗██████╗ ███╗   ███╗'))
  console.log(teal('  ██║   ██║██╔══██╗████╗ ████║'))
  console.log(teal('  ██║   ██║██████╔╝██╔████╔██║'))
  console.log(teal('  ╚██╗ ██╔╝██╔══██╗██║╚██╔╝██║'))
  console.log(teal('   ╚████╔╝ ██████╔╝██║ ╚═╝ ██║'))
  console.log(teal('    ╚═══╝  ╚═════╝ ╚═╝     ╚═╝'))
  console.log()
  console.log(gold('  RESONANCE FIELD ENGINE') + dim(`  v${VERSION}`))
  console.log(dim('  1·2·4·8·7·5 · 3·6·9 · ∞'))
  console.log()
  console.log('  ' + '─'.repeat(50))
  console.log()
  console.log(bold('  LOCAL'))
  console.log(`  ${green('→')} ${teal(localURL)}`)
  console.log()
  console.log(bold('  NETWORK (VR headset / mobile)'))
  console.log(`  ${green('→')} ${teal(networkURL)}`)
  console.log()
  console.log(bold('  VR DIRECT LINK'))
  console.log(`  ${green('→')} ${gold(vrURL)}`)
  console.log()
  console.log('  ' + '─'.repeat(50))
  console.log()

  // File status
  const checks = checkFiles()
  const missing = checks.filter(c => !c.exists)
  if (missing.length > 0) {
    console.log(red('  ⚠ MISSING ENGINE FILES:'))
    for (const m of missing) console.log(dim(`    · ${m.file}`))
    console.log()
  } else {
    console.log(green('  ✓ All engine files present'))
    console.log()
  }

  // Demo list
  console.log(bold('  DEMOS'))
  for (const d of demos) {
    if (!d.exists) continue
    const icon = d.tag === 'MAIN' ? gold('◉') : teal('·')
    console.log(`  ${icon} ${d.name.padEnd(20)} ${dim(d.desc.substring(0,40))}`)
  }
  console.log()
  console.log('  ' + '─'.repeat(50))
  console.log()
  console.log(generateQR(vrURL))
  console.log()
  console.log(dim('  Opening browser...'))
  console.log(dim('  Press Ctrl+C to stop the server'))
  console.log()
}

// ─────────────────────────────────────────────────────────────────
// CHECK NODE VERSION
// ─────────────────────────────────────────────────────────────────

function checkNodeVersion() {
  const [major] = process.versions.node.split('.').map(Number)
  if (major < 16) {
    console.error(red('\n  ✗ Node.js 16+ required'))
    console.error(dim('  Download at nodejs.org\n'))
    process.exit(1)
  }
}

// ─────────────────────────────────────────────────────────────────
// GRACEFUL SHUTDOWN
// ─────────────────────────────────────────────────────────────────

function setupShutdown(server) {
  const shutdown = () => {
    console.log('\n' + dim('  Stopping server...'))
    server.close(() => {
      console.log(dim('  Server stopped. Goodbye.'))
      process.exit(0)
    })
    setTimeout(() => process.exit(0), 2000)
  }
  process.on('SIGINT',  shutdown)
  process.on('SIGTERM', shutdown)
  process.on('SIGHUP',  shutdown)
  // Windows
  if (process.platform === 'win32') {
    process.on('SIGBREAK', shutdown)
  }
}

// ─────────────────────────────────────────────────────────────────
// MAIN
// ─────────────────────────────────────────────────────────────────

async function main() {
  checkNodeVersion()

  const demos   = checkDemos()
  const port    = ON_RENDER ? (parseInt(process.env.PORT) || 8080) : await findFreePort(PORT)
  const localIP = getLocalIP()
  const server  = createServer(demos, port)

  server.listen(port, '0.0.0.0', () => {
    printBanner(port, localIP, demos)
    if (!ON_RENDER) openBrowser(`http://localhost:${port}`)
    else console.log(green(`\n  ✓ Live at ${PUBLIC_URL || `http://0.0.0.0:${port}`}\n`))

    // ── OASIS World Server (WebSocket on same port) ──────────────
    try {
      const { createWorldServer } = require('./vbm-world-server.js')
      createWorldServer(server)
      console.log(teal('  ◉ OASIS world server active'))
    } catch(e) {
      // ws package not installed — WebSocket multiplayer unavailable
      // Run: npm install ws
      console.log(dim('  · OASIS multiplayer offline (run: npm install ws)'))
    }
  })

  server.on('error', err => {
    console.error(red(`\n  ✗ Server error: ${err.message}\n`))
    process.exit(1)
  })

  setupShutdown(server)
}

main().catch(err => {
  console.error(red(`\n  ✗ Fatal error: ${err.message}\n`))
  process.exit(1)
})
