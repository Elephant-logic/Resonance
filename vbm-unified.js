/**
 * VBM UNIFIED ENGINE
 * ===================
 * The complete integration. ECS physics drives Gaussian splats on the GPU.
 *
 * Architecture:
 *   World (ECS) + VBMPhysicsSystem + VBMEnergySystem + VBMCollisionSystem
 *       ↓  each frame, CPU reads entity state →
 *   FieldStateBuffer (GPU storage) — one VBMFieldNode per entity
 *       ↓  GPU mutation compute pass reads this →
 *   MutatedSplatBuffer — position/colour/scale modified per-splat
 *       ↓  GPU radix sort →
 *   Preprocess → Splat render → Bloom → ACES → swapchain
 *
 *   AudioAnalyser → frequency data → GPU uniform → splat ripple shader
 *   resonance-event → GPU beam splats spawned → dissolve over 60 frames
 *   family-absorb → opacity/brightness burst on Gaussian cluster
 *   player tap → VBMEnergySystem.inject() → wave propagates visibly
 */

import { World, VBM, System }           from './vbm-engine-core.js'
import {
  HexSpatialHashSystem,
  VBMFieldSystem,
  VBMEnergySystem,
  VBMParticleSystem,
  VBMCollisionSystem,
  GameStateSystem,
  spawnPhysicsFlower,
  GameMode,
  FAMILY as FAMILY_SET
} from './vbm-physics.js'
import {
  GaussianEngine,
  Camera,
  VBMAudio,
  sceneArtifact,
  sceneCathedral,
  sceneCosmos,
  loadPLY
} from './vbm-gaussian-v2.js'

// ─────────────────────────────────────────────────────────────────
// WGSL: GPU SPLAT MUTATION COMPUTE PASS
// Reads VBM field state per entity-cluster, mutates splat positions,
// colours and scales before they hit the preprocess pass.
// ─────────────────────────────────────────────────────────────────

const MUTATION_SHADER = /* wgsl */`
// One record per ECS entity, written CPU→GPU each frame
struct FieldNode {
  worldX   : f32,
  worldY   : f32,
  worldZ   : f32,
  charge   : f32,   // 0–1 energy charge
  pulse    : f32,   // vbm pulse amplitude
  phase    : f32,   // current phase angle
  dr       : f32,   // digital root 1-9
  faction  : f32,   // 0=doubling 1=family
  energy   : f32,   // vbm energy (1–3)
  _p0      : f32,
  _p1      : f32,
  _p2      : f32,
}

struct Splat {
  pos     : vec3<f32>,
  rot     : vec4<f32>,
  scale   : vec3<f32>,
  opacity : f32,
  color   : vec3<f32>,
}

struct MutUni {
  time        : f32,
  nodeCount   : u32,
  splatCount  : u32,
  globalPulse : f32,
  // Audio frequency bins (8 buckets, 432Hz-spaced)
  audio       : array<f32, 8>,
  // Beam data — up to 4 active beams
  beamActive  : array<u32, 4>,
  beamA       : array<vec4<f32>, 4>,  // start xyz + t
  beamB       : array<vec4<f32>, 4>,  // end xyz + life
  beamColor   : array<vec4<f32>, 4>,
}

@group(0) @binding(0) var<uniform>            uni     : MutUni;
@group(0) @binding(1) var<storage,read>       nodes   : array<FieldNode>;
@group(0) @binding(2) var<storage,read>       original: array<Splat>;
@group(0) @binding(3) var<storage,read_write> mutated : array<Splat>;

// VBM colour from digital root + phase
fn vbmCol(dr: f32, phase: f32, brightness: f32) -> vec3<f32> {
  let fam = dr == 3. || dr == 6. || dr == 9.;
  var h: f32;
  if (fam) {
    h = 0.48 + 0.06 * sin(phase);
  } else {
    let idx = select(0., (dr - 1.) / 5., dr >= 1.);
    h = 0.08 + 0.06 * idx;
  }
  let r = 0.5 + 0.5 * cos(6.2832 * h);
  let g = 0.5 + 0.5 * cos(6.2832 * (h + 0.333));
  let b = 0.5 + 0.5 * cos(6.2832 * (h + 0.667));
  return clamp(vec3(r, g, b) * brightness, vec3(0.), vec3(3.));
}

// Find the nearest field node to a splat world position
fn nearestNode(pos: vec3<f32>) -> u32 {
  var best = 0u;
  var bestD = 1e9;
  let N = min(uni.nodeCount, 256u); // check up to 256 nodes
  for (var i = 0u; i < N; i++) {
    let n = nodes[i];
    let d = distance(pos, vec3(n.worldX, n.worldY, n.worldZ) * 0.012);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

@compute @workgroup_size(256)
fn mutate(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= uni.splatCount) { return; }

  var sp = original[idx];
  let t  = uni.time;

  // Find nearest ECS entity
  let ni   = nearestNode(sp.pos);
  let node = nodes[ni];

  let charge   = node.charge;
  let pulse    = node.pulse;
  let phase    = node.phase;
  let dr       = node.dr;
  let faction  = node.faction;
  let energy   = node.energy;
  let isFam    = faction > 0.5;

  // ── Scale: pulse drives scale, charge inflates further ──────────
  let basePulse  = 1.0 + (pulse - 1.0) * 0.6;
  let chargeInfl = 1.0 + charge * (isFam ? 0.8 : 0.4);
  let audioIdx   = u32(dr) % 8u;
  let audioBeat  = 1.0 + uni.audio[audioIdx] * 0.25;
  let scaleMult  = basePulse * chargeInfl * audioBeat;
  sp.scale = sp.scale * scaleMult;

  // ── Colour: VBM hue + charge brightens, energy saturates ────────
  let baseBright = 1.0 + charge * (isFam ? 3.5 : 1.8) + energy * 0.3;
  let vCol = vbmCol(dr, phase, baseBright);
  // Blend toward VBM colour based on charge (at 0 charge = original colour)
  let blend = min(1.0, charge * 1.5 + (isFam ? 0.25 : 0.05));
  sp.color = mix(sp.color, vCol, blend);

  // ── Opacity: high charge = more opaque, family core = dense ─────
  let opBoost = 1.0 + charge * 0.6;
  sp.opacity = clamp(sp.opacity * opBoost, 0.0, 0.99);

  // ── Position: micro-vibration from audio + field pulse ──────────
  let vibFreq = dr * 1.618;
  let vibAmp  = uni.audio[audioIdx] * 0.008 + charge * 0.004;
  sp.pos.x += sin(t * vibFreq + sp.pos.y * 8.) * vibAmp;
  sp.pos.y += cos(t * vibFreq + sp.pos.z * 8.) * vibAmp;
  sp.pos.z += sin(t * vibFreq * 0.618 + sp.pos.x * 8.) * vibAmp;

  // ── Beam splats: if inside a resonance beam, glow intensely ─────
  for (var b = 0u; b < 4u; b++) {
    if (uni.beamActive[b] == 0u) { continue; }
    let bA    = uni.beamA[b].xyz;
    let bB    = uni.beamB[b].xyz;
    let bLife = uni.beamB[b].w;
    // Distance from splat to line segment
    let ab  = bB - bA;
    let ap  = sp.pos - bA;
    let t2  = clamp(dot(ap, ab) / (dot(ab, ab) + 0.001), 0., 1.);
    let cls = bA + t2 * ab;
    let d   = distance(sp.pos, cls);
    let infl = exp(-d * d * 60.) * bLife;
    if (infl > 0.01) {
      sp.color  = mix(sp.color, uni.beamColor[b].rgb * 4., infl);
      sp.opacity = clamp(sp.opacity + infl * 0.8, 0., 0.99);
      sp.scale  = sp.scale * (1. + infl * 1.2);
    }
  }

  mutated[idx] = sp;
}
`

// ─────────────────────────────────────────────────────────────────
// WGSL: AUDIO RIPPLE — splats near the field centre ripple
// to the VBM harmonic series (called in preprocess, replaces original)
// ─────────────────────────────────────────────────────────────────
// (Embedded into mutation pass above — no separate shader needed)

// ─────────────────────────────────────────────────────────────────
// FIELD STATE BRIDGE
// Converts ECS component data → GPU storage buffer each frame
// ─────────────────────────────────────────────────────────────────

const FIELD_NODE_FLOATS = 12  // matches FieldNode struct

export class FieldStateBridge {
  constructor(device, maxNodes = 512) {
    this.device   = device
    this.maxNodes = maxNodes
    this._cpu     = new Float32Array(maxNodes * FIELD_NODE_FLOATS)
    this._buf     = device.createBuffer({
      size:  maxNodes * FIELD_NODE_FLOATS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    })
  }

  // Called once per frame — reads ECS world state → uploads to GPU
  upload(world) {
    const { components } = world
    const ids = components.query('VBMNode', 'Transform')
    let n = 0

    for (const id of ids) {
      if (n >= this.maxNodes) break
      const vbm  = components.get(id, 'VBMNode')
      const tr   = components.get(id, 'Transform')
      const en   = components.get(id, 'Energy')

      const base = n * FIELD_NODE_FLOATS
      this._cpu[base+0]  = (tr.worldX ?? 0)
      this._cpu[base+1]  = (tr.worldY ?? 0)
      this._cpu[base+2]  = (tr.worldZ ?? 0)
      this._cpu[base+3]  = en?.charge ?? 0
      this._cpu[base+4]  = vbm.pulse  ?? 1
      this._cpu[base+5]  = vbm.phase  ?? 0
      this._cpu[base+6]  = vbm.dr     ?? 1
      this._cpu[base+7]  = vbm.faction === 'family' ? 1 : 0
      this._cpu[base+8]  = vbm.energy ?? 1
      this._cpu[base+9]  = 0
      this._cpu[base+10] = 0
      this._cpu[base+11] = 0
      n++
    }

    this.device.queue.writeBuffer(this._buf, 0,
      this._cpu.subarray(0, n * FIELD_NODE_FLOATS))
    return n
  }

  get buffer() { return this._buf }
}

// ─────────────────────────────────────────────────────────────────
// BEAM MANAGER
// Spawns resonance beams between entity pairs, dissolves over time
// ─────────────────────────────────────────────────────────────────

export class BeamManager {
  constructor() {
    this._beams = []       // { ax,ay,az, bx,by,bz, life, r,g,b }
    this._maxBeams = 4
  }

  spawn(ax, ay, az, bx, by, bz, r, g, b) {
    // Evict oldest if full
    if (this._beams.length >= this._maxBeams) this._beams.shift()
    this._beams.push({ ax, ay, az, bx, by, bz, life: 1.0, r, g, b })
  }

  update(dt) {
    for (const b of this._beams) b.life = Math.max(0, b.life - dt * 0.8)
    this._beams = this._beams.filter(b => b.life > 0.01)
  }

  // Write beam data into a Float32Array for GPU upload
  // Layout: [active(u32), ax,ay,az,t, bx,by,bz,life, r,g,b,0] × 4
  writeToBuffer(device, buf) {
    const data = new Float32Array(4 + 4*4 + 4*4 + 4*4)
    const activeData = new Uint32Array(4)
    for (let i = 0; i < 4; i++) {
      const b = this._beams[i]
      activeData[i] = b ? 1 : 0
      if (!b) continue
      const S = i * 4
      // beamActive packed as u32 separately
      // beamA: xyz + life
      data[4 + S + 0] = b.ax * 0.012
      data[4 + S + 1] = b.ay * 0.012
      data[4 + S + 2] = b.az * 0.012
      data[4 + S + 3] = b.life
      // beamB: xyz + life
      data[4 + 16 + S + 0] = b.bx * 0.012
      data[4 + 16 + S + 1] = b.by * 0.012
      data[4 + 16 + S + 2] = b.bz * 0.012
      data[4 + 16 + S + 3] = b.life
      // beamColor
      data[4 + 32 + S + 0] = b.r
      data[4 + 32 + S + 1] = b.g
      data[4 + 32 + S + 2] = b.b
      data[4 + 32 + S + 3] = 1
    }
    // We'll write active flags as f32 hack (GPU reads as u32)
    for (let i = 0; i < 4; i++) data[i] = activeData[i]
    device.queue.writeBuffer(buf, 0, data)
  }

  get count() { return this._beams.length }
}

// ─────────────────────────────────────────────────────────────────
// AUDIO ANALYSER BRIDGE
// Reads VBMAudio frequency data → GPU float array
// ─────────────────────────────────────────────────────────────────

export class AudioAnalyserBridge {
  constructor(audioCtx) {
    this._analyser = audioCtx.createAnalyser()
    this._analyser.fftSize = 256
    this._analyser.smoothingTimeConstant = 0.7
    this._fftData = new Uint8Array(this._analyser.frequencyBinCount)
    this._bins = new Float32Array(8)
  }

  get node() { return this._analyser }

  // Returns 8 normalised frequency bins mapped to VBM harmonic series
  read() {
    this._analyser.getByteFrequencyData(this._fftData)
    const len = this._fftData.length
    // Map 8 bins logarithmically across spectrum
    for (let i = 0; i < 8; i++) {
      const lo = Math.floor(len * Math.pow(i / 8, 1.5))
      const hi = Math.floor(len * Math.pow((i+1) / 8, 1.5))
      let sum = 0
      for (let j = lo; j < hi; j++) sum += this._fftData[j]
      this._bins[i] = sum / ((hi - lo + 1) * 255)
    }
    return this._bins
  }
}

// ─────────────────────────────────────────────────────────────────
// UNIFIED ENGINE
// Owns: World (ECS) + GaussianEngine + mutation pipeline
// ─────────────────────────────────────────────────────────────────

export class VBMUnifiedEngine {
  constructor() {
    this._world   = null
    this._gauss   = null
    this._bridge  = null
    this._beams   = new BeamManager()
    this._audio   = null
    this._analyser= null
    this._camera  = null
    this._energy  = null   // VBMEnergySystem ref
    this._gameState = null
    this._t       = 0
    this._running = false
    this._raf     = null

    // Mutation GPU pipeline
    this._mutPipe   = null
    this._mutBuf    = null   // mutated splats (output)
    this._mutUniBuf = null
    this._beamBuf   = null

    // Callbacks for UI
    this.onScoreChange    = null
    this.onResonance      = null
    this.onCascade        = null
    this.onFamilyAbsorb   = null
    this.onEntityMerge    = null
    this.onGameOver       = null
    this.onEntityCount    = null
    this.onFPS            = null
  }

  // ── Static factory ────────────────────────────────────────────
  static async create(canvas, opts = {}) {
    const eng = new VBMUnifiedEngine()
    await eng._init(canvas, opts)
    return eng
  }

  async _init(canvas, opts) {
    // 1. Boot Gaussian engine (WebGPU device)
    this._gauss  = await GaussianEngine.create(canvas)
    const device = this._gauss.device

    // 2. Camera
    this._camera = new Camera(opts.cameraConfig ?? {
      theta: 0.3, phi: 1.1, dist: 3.5, target: [0,0,0]
    })
    this._camera.attach(canvas)
    this._camera.autoSpin  = true
    this._camera._spinSpeed = 0.015
    this._gauss.camera = this._camera

    // 3. Build ECS World
    await this._buildWorld(opts.rings ?? 4)

    // 4. Generate initial Gaussian scene
    await this._loadScene(opts.scene ?? 'artifact', opts.splatCount ?? 800_000)

    // 5. Build mutation pipeline
    await this._buildMutationPipeline(device)

    // 6. Wire tap input
    this._wireInput(canvas)
  }

  // ── ECS World ─────────────────────────────────────────────────
  async _buildWorld(rings) {
    if (this._world) this._world.stop()

    const world = new World({ resonanceRadius: 110 })
    this._world = world

    // Extra components
    world.components.register('Physics', {
      vx:0, vy:0, vz:0, mass:1, drag:0.91, fixed:false
    })
    world.components.register('Energy', {
      charge:0, maxCharge:1, absorbing:false, emitting:false, cascadeLevel:0
    })

    // Systems
    world.addSystem(new HexSpatialHashSystem(world, 90))
    world.addSystem(new VBMFieldSystem(world, {
      attractStrength:200, repelStrength:130, familyPull:280, interactRadius:170
    }))

    this._energy = new VBMEnergySystem(world, {
      transferRadius:130, transferRate:0.4,
      familyAbsorb:0.65, chargeDecay:0.06
    })
    world.addSystem(this._energy)
    world.addSystem(new VBMParticleSystem(world, {
      particlesPerAbsorb:18, particleLife:1.4, arcSpeed:180
    }))

    this._gameState = new GameStateSystem(world, {
      startLives:3, winScore:50000,
      scorePerTransfer:12, scorePerCascade:600, scorePerMerge:300,
      comboWindow:2.5
    })
    world.addSystem(this._gameState)
    world.addSystem(new VBMCollisionSystem(world, {
      collideRadius:58, mergeRadius:30, cooldown:900
    }))

    // Spawn entities
    spawnPhysicsFlower(world, rings, 66)

    // Wire events → callbacks + beams
    world.events.on('vbm-resonance', ({ entityA, entityB, dist }) => {
      this._onResonance(entityA, entityB)
      this.onResonance?.({ entityA, entityB, dist })
    })
    world.events.on('cascade-complete', data => {
      this._audio?.cascade(data.combo ?? 1)
      this.onCascade?.(data)
    })
    world.events.on('family-absorb', data => {
      this.onFamilyAbsorb?.(data)
    })
    world.events.on('entity-merge', data => {
      this.onEntityMerge?.(data)
    })
    world.events.on('score-change', data => {
      this.onScoreChange?.(data)
    })
    world.events.on('game-over', data => {
      this.onGameOver?.(data)
    })

    // Field bridge
    this._bridge = new FieldStateBridge(this._gauss.device, 512)

    world.start()
  }

  // ── Scene loading ─────────────────────────────────────────────
  async _loadScene(name, splatCount) {
    let sceneData
    if      (name === 'artifact')  sceneData = sceneArtifact(splatCount)
    else if (name === 'cathedral') sceneData = sceneCathedral(splatCount)
    else if (name === 'cosmos')    sceneData = sceneCosmos(splatCount)
    else sceneData = sceneArtifact(splatCount)

    await this._gauss.load(sceneData)

    // Build mutated buffer (same size as input)
    const device = this._gauss.device
    this._mutBuf?.destroy()
    this._mutBuf = device.createBuffer({
      size:  sceneData.count * 14 * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    })
    // Copy original to mutated (first frame baseline)
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(this._gauss._inputBuf, 0, this._mutBuf, 0,
      sceneData.count * 14 * 4)
    device.queue.submit([enc.finish()])

    this._splatCount = sceneData.count
  }

  async loadPLYFile(file) {
    const data = await loadPLY(file)
    await this._gauss.load(data)
    const device = this._gauss.device
    this._mutBuf?.destroy()
    this._mutBuf = device.createBuffer({
      size:  data.count * 14 * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    })
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(this._gauss._inputBuf, 0, this._mutBuf, 0, data.count * 14 * 4)
    device.queue.submit([enc.finish()])
    this._splatCount = data.count
  }

  async switchScene(name, splatCount) {
    await this._loadScene(name, splatCount)
    await this._buildMutationPipeline(this._gauss.device)
  }

  // ── Mutation pipeline ─────────────────────────────────────────
  async _buildMutationPipeline(device) {
    const shader = device.createShaderModule({ code: MUTATION_SHADER })
    this._mutPipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: shader, entryPoint: 'mutate' }
    })

    this._mutUniBuf?.destroy()
    this._mutUniBuf = device.createBuffer({
      size: 256,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    })

    this._beamBuf?.destroy()
    this._beamBuf = device.createBuffer({
      size: 256,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    })
  }

  // ── Resonance beam spawn ──────────────────────────────────────
  _onResonance(idA, idB) {
    const { components } = this._world
    const trA = components.get(idA, 'Transform')
    const trB = components.get(idB, 'Transform')
    const vA  = components.get(idA, 'VBMNode')
    if (!trA || !trB || !vA) return

    // VBM colour for this DR
    const dr  = vA.dr
    const hue = [3,6,9].includes(dr) ? 0.48 : 0.08 + 0.06*(dr-1)/5
    const r   = 0.5+0.5*Math.cos(2*Math.PI*hue)
    const g   = 0.5+0.5*Math.cos(2*Math.PI*(hue+0.33))
    const b   = 0.5+0.5*Math.cos(2*Math.PI*(hue+0.67))

    this._beams.spawn(
      trA.worldX??0, trA.worldY??0, trA.worldZ??0,
      trB.worldX??0, trB.worldY??0, trB.worldZ??0,
      r, g, b
    )
  }

  // ── Input: tap → inject energy ────────────────────────────────
  _wireInput(canvas) {
    canvas.addEventListener('pointerdown', e => {
      // Don't intercept orbit drags
      if (e.button !== 0) return

      const rect  = canvas.getBoundingClientRect()
      const dpr   = window.devicePixelRatio || 1
      const cx    = (canvas.width  / dpr) * 0.5
      const cy    = (canvas.height / dpr) * 0.5
      const mx    = (e.clientX - rect.left) - cx
      const my    = (e.clientY - rect.top)  - cy

      // Find nearest entity
      let closest = -1, closestD = 90
      this._world.components.query('VBMNode', 'Transform').forEach(id => {
        const tr = this._world.components.get(id, 'Transform')
        const dx = (tr.worldX??0) * 0.012 * (canvas.width / dpr) / 2 - mx
        const dy = (tr.worldY??0) * 0.012 * (canvas.height / dpr) / 2 - my
        const d  = Math.sqrt(dx*dx + dy*dy)
        if (d < closestD) { closestD = d; closest = id }
      })

      if (closest !== -1 && this._energy) {
        const en = this._world.components.get(closest, 'Energy')
        if (en) {
          en.charge = Math.min(1, en.charge + 0.7)
          this._audio?.cascade(0.5)
        }
      }

      // Start game on first tap if in attract mode
      if (this._gameState?.mode === GameMode.ATTRACT) {
        this._gameState.startGame()
      }
    })
  }

  // ── Audio init ────────────────────────────────────────────────
  async initAudio() {
    if (this._audio) return
    this._audio = new VBMAudio()
    await this._audio.init()

    // Tap analyser into the audio graph
    if (this._audio._ctx) {
      this._analyser = new AudioAnalyserBridge(this._audio._ctx)
      // Wire master → analyser → destination
      this._audio._master.disconnect()
      this._audio._master.connect(this._analyser.node)
      this._analyser.node.connect(this._audio._ctx.destination)
    }
  }

  // ── Per-frame encode mutation compute ─────────────────────────
  _encodeMutation(enc, nodeCount) {
    if (!this._mutPipe || !this._mutBuf || !this._gauss._inputBuf) return

    const device = this._gauss.device

    // Build mutation uniform: time(1) + nodeCount(1) + splatCount(1)
    // + globalPulse(1) + audio[8] + beamActive[4] + beamA[4×4]
    // + beamB[4×4] + beamColor[4×4] = fits in 256 bytes
    const udata = new Float32Array(64)
    udata[0] = this._t
    udata[1] = nodeCount
    udata[2] = this._splatCount ?? 0
    udata[3] = 1.0 + 0.1 * Math.sin(this._t * 2)

    // Audio bins
    const bins = this._analyser?.read() ?? new Float32Array(8)
    for (let i = 0; i < 8; i++) udata[4 + i] = bins[i]

    // Beam data
    const beams = this._beams._beams
    for (let i = 0; i < 4; i++) {
      udata[12 + i] = beams[i] ? 1 : 0  // active
      if (!beams[i]) continue
      const b  = beams[i]
      const S4 = i * 4
      udata[16 + S4 + 0] = b.ax * 0.012
      udata[16 + S4 + 1] = b.ay * 0.012
      udata[16 + S4 + 2] = b.az * 0.012
      udata[16 + S4 + 3] = b.life
      udata[32 + S4 + 0] = b.bx * 0.012
      udata[32 + S4 + 1] = b.by * 0.012
      udata[32 + S4 + 2] = b.bz * 0.012
      udata[32 + S4 + 3] = b.life
      udata[48 + S4 + 0] = b.r
      udata[48 + S4 + 1] = b.g
      udata[48 + S4 + 2] = b.b
      udata[48 + S4 + 3] = 1
    }

    device.queue.writeBuffer(this._mutUniBuf, 0, udata)

    const bg = device.createBindGroup({
      layout: this._mutPipe.getBindGroupLayout(0),
      entries: [
        { binding:0, resource:{ buffer: this._mutUniBuf } },
        { binding:1, resource:{ buffer: this._bridge.buffer } },
        { binding:2, resource:{ buffer: this._gauss._inputBuf } },
        { binding:3, resource:{ buffer: this._mutBuf } },
      ]
    })

    const cp = enc.beginComputePass()
    cp.setPipeline(this._mutPipe)
    cp.setBindGroup(0, bg)
    cp.dispatchWorkgroups(Math.ceil((this._splatCount ?? 0) / 256))
    cp.end()
  }

  // ── Main render frame ─────────────────────────────────────────
  async renderFrame(dt) {
    this._t += dt
    this._beams.update(dt)

    // Upload ECS state → GPU field buffer
    const nodeCount = this._bridge?.upload(this._world) ?? 0

    // Patch gauss engine: swap input buffer for mutated buffer
    // so preprocess reads our mutated splats not originals
    const origInput = this._gauss._inputBuf
    if (this._mutBuf) this._gauss._inputBuf = this._mutBuf

    // Build command encoder for mutation + rest of pipeline
    // We inject our mutation pass before GaussianEngine runs
    const device = this._gauss.device

    if (this._mutPipe && this._mutBuf && nodeCount > 0) {
      const enc = device.createCommandEncoder()
      this._encodeMutation(enc, nodeCount)
      device.queue.submit([enc.finish()])
    }

    // Run Gaussian engine (preprocess → sort → splat → bloom → post)
    await this._gauss.render(dt)

    // Restore original input buffer
    if (this._mutBuf) this._gauss._inputBuf = origInput
  }

  // ── Game loop ─────────────────────────────────────────────────
  start() {
    if (this._running) return
    this._running = true
    let last = 0
    let frames = 0, fpsT = performance.now()

    const loop = async (ts) => {
      if (!this._running) return
      this._raf = requestAnimationFrame(loop)
      const dt = Math.min((ts - last) / 1000, 0.05)
      last = ts

      await this.renderFrame(dt)

      frames++
      const now = performance.now()
      if (now - fpsT > 600) {
        this.onFPS?.(Math.round(frames / ((now - fpsT) / 1000)))
        this.onEntityCount?.(this._world?.entities.count ?? 0)
        frames = 0; fpsT = now
      }
    }
    requestAnimationFrame(loop)
  }

  stop() {
    this._running = false
    if (this._raf) cancelAnimationFrame(this._raf)
    this._world?.stop()
  }

  // ── Exposed controls ──────────────────────────────────────────
  injectEnergy(entityId, amount = 0.7) {
    const en = this._world?.components.get(entityId, 'Energy')
    if (en) en.charge = Math.min(1, en.charge + amount)
  }

  injectEnergyAll(amount = 0.3) {
    this._world?.components.query('Energy').forEach(id => {
      const en = this._world.components.get(id, 'Energy')
      if (en) en.charge = Math.min(1, en.charge + amount)
    })
  }

  startGame() { this._gameState?.startGame() }

  get camera()     { return this._camera }
  get gameState()  { return this._gameState }
  get world()      { return this._world }
  get gaussEngine(){ return this._gauss }

  set bloom(v)      { if(this._gauss) this._gauss.bloom = v }
  set bloomThreshold(v){ if(this._gauss) this._gauss.bloomThreshold = v }
  set grain(v)      { if(this._gauss) this._gauss.grain = v }
  set ab(v)         { if(this._gauss) this._gauss.ab = v }
  set sat(v)        { if(this._gauss) this._gauss.sat = v }
  set exposure(v)   { if(this._gauss) this._gauss.exposure = v }
  set splatScale(v) { if(this._gauss) this._gauss.splatScale = v }
  set autoSpin(v)   { if(this._camera) this._camera.autoSpin = v }
}
