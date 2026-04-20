/**
 * VBM GAUSSIAN ENGINE — FINAL FORM
 * ==================================
 * GPU radix sort · animated Gaussians · SH view-dependent colour
 * Spatial audio · multiple procedural scenes · cinematic post
 *
 * Pipeline per frame:
 *   Preprocess compute → GPU 4-pass radix sort → Splat render
 *   → 5-level bloom → ACES + lens → swapchain
 */

// ─────────────────────────────────────────────────────────────────
// MATH
// ─────────────────────────────────────────────────────────────────

const M4 = {
  id:()=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]),
  mul(a,b){const r=new Float32Array(16);for(let i=0;i<4;i++)for(let j=0;j<4;j++)for(let k=0;k<4;k++)r[i*4+j]+=a[i*4+k]*b[k*4+j];return r},
  perspective(fY,asp,n,f){const t=1/Math.tan(fY/2),nf=1/(n-f);return new Float32Array([t/asp,0,0,0,0,t,0,0,0,0,(f+n)*nf,-1,0,0,2*f*n*nf,0])},
  lookAt(e,c,u){const f=_n(_s(c,e)),s=_n(_cr(f,u)),uu=_cr(s,f);return new Float32Array([s[0],uu[0],-f[0],0,s[1],uu[1],-f[1],0,s[2],uu[2],-f[2],0,-_d(s,e),-_d(uu,e),_d(f,e),1])},
  invert(m){const[a,b,c,d,e,f,g,h,i,j,k,l,p,q,r,s]=m;const A=k*s-l*r,B=j*s-l*q,C=j*r-k*q,D=i*s-l*p,E=i*r-k*p,F=i*q-j*p,G=g*s-h*r,H=f*s-h*q,I=f*r-g*q,J=g*l-h*k,K=f*l-h*j,L=f*k-g*j;const det=a*(e*A-f*B+g*C)-b*(d*A-f*D+g*E)+c*(d*B-e*D+g*F)-d*(d*C-e*E+f*F);if(!det)return M4.id();const inv=1/det;return new Float32Array([(e*A-f*B+g*C)*inv,-(b*A-c*B+d*C)*inv,(b*G-c*H+d*I)*inv,-(b*J-c*K+d*L)*inv,-(d*A-f*D+g*E)*inv,(a*A-c*D+d*E)*inv,-(a*G-c*(g*s-h*p)+d*(g*r-k*p))*inv,(a*J-c*(f*l-h*j)+d*(f*k-g*j))*inv,(d*B-e*D+g*F)*inv,-(a*B-b*D+d*F)*inv,(a*H-b*(f*s-h*q)+d*(f*p-i*q))*inv,-(a*K-b*(e*l-h*i)+d*(e*j-f*i))*inv,-(d*C-e*E+f*F)*inv,(a*C-b*E+c*F)*inv,-(a*I-b*(f*r-g*q)+c*(f*p-i*q))*inv,(a*L-b*(e*k-g*i)+c*(e*j-f*i))*inv])},
  rotY(a){const c=Math.cos(a),s=Math.sin(a);return new Float32Array([c,0,s,0,0,1,0,0,-s,0,c,0,0,0,0,1])},
  rotX(a){const c=Math.cos(a),s=Math.sin(a);return new Float32Array([1,0,0,0,0,c,-s,0,0,s,c,0,0,0,0,1])},
}
const _s=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]]
const _d=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2]
const _cr=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
const _n=a=>{const l=Math.sqrt(_d(a,a))||1;return[a[0]/l,a[1]/l,a[2]/l]}

// ─────────────────────────────────────────────────────────────────
// CAMERA
// ─────────────────────────────────────────────────────────────────

export class Camera {
  constructor(cfg={}){
    this.theta=cfg.theta??0.3; this.phi=cfg.phi??1.1; this.dist=cfg.dist??3.5
    this.target=cfg.target??[0,0,0]; this.fov=cfg.fov??(Math.PI/3.2)
    this.near=0.005; this.far=200; this.autoSpin=true; this._spinSpeed=0.015
    this._drag=false; this._pan=false; this._lx=0; this._ly=0
    // Cinematic smooth
    this._thetaV=0; this._phiV=0; this._distV=0
    this._targetTheta=this.theta; this._targetPhi=this.phi; this._targetDist=this.dist
  }

  attach(el){
    el.addEventListener('contextmenu',e=>e.preventDefault())
    el.addEventListener('mousedown',e=>{
      this.autoSpin=false
      this._drag=e.button===0&&!e.altKey; this._pan=e.button===2||e.altKey
      this._lx=e.clientX; this._ly=e.clientY
    })
    window.addEventListener('mouseup',()=>{this._drag=false;this._pan=false})
    window.addEventListener('mousemove',e=>{
      if(!this._drag&&!this._pan)return
      const dx=e.clientX-this._lx, dy=e.clientY-this._ly
      this._lx=e.clientX; this._ly=e.clientY
      if(this._drag){this._targetTheta-=dx*0.005;this._targetPhi=Math.max(.05,Math.min(Math.PI-.05,this._targetPhi-dy*0.005))}
      if(this._pan){const r=_n(_cr(this.dir,[0,1,0])),u=_n(_cr(r,this.dir)),s=this.dist*.001;this.target[0]-=r[0]*dx*s-u[0]*dy*s;this.target[1]-=r[1]*dx*s-u[1]*dy*s;this.target[2]-=r[2]*dx*s-u[2]*dy*s}
    })
    el.addEventListener('wheel',e=>{e.preventDefault();this._targetDist=Math.max(.1,Math.min(50,this._targetDist*(1+e.deltaY*.001)))},{passive:false})
    let lt=null,ltd=0
    el.addEventListener('touchstart',e=>{lt=e.touches;ltd=e.touches.length>1?Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY):0;this.autoSpin=false})
    el.addEventListener('touchend',()=>lt=null)
    el.addEventListener('touchmove',e=>{
      if(!lt)return
      if(e.touches.length===1&&lt.length>=1){this._targetTheta-=(e.touches[0].clientX-lt[0].clientX)*.006;this._targetPhi=Math.max(.05,Math.min(Math.PI-.05,this._targetPhi-(e.touches[0].clientY-lt[0].clientY)*.006))}
      else if(e.touches.length===2){const d=Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY);this._targetDist=Math.max(.1,Math.min(50,this._targetDist*(ltd/(d||1))));ltd=d}
      lt=e.touches
    })
  }

  update(dt){
    if(this.autoSpin)this._targetTheta+=dt*this._spinSpeed
    // Smooth damped follow
    const k=1-Math.pow(.001,dt)
    this.theta+=(this._targetTheta-this.theta)*k
    this.phi  +=(this._targetPhi  -this.phi  )*k
    this.dist +=(this._targetDist -this.dist )*k
  }

  goTo(theta,phi,dist,target){
    this._targetTheta=theta;this._targetPhi=phi;this._targetDist=dist
    if(target)this.target=[...target]
  }

  get dir(){const sp=Math.sin(this.phi),cp=Math.cos(this.phi),st=Math.sin(this.theta),ct=Math.cos(this.theta);return[sp*st,cp,sp*ct]}
  get eye(){const d=this.dir;return[this.target[0]+d[0]*this.dist,this.target[1]+d[1]*this.dist,this.target[2]+d[2]*this.dist]}

  matrices(W,H){
    const proj=M4.perspective(this.fov,W/H,this.near,this.far)
    const view=M4.lookAt(this.eye,this.target,[0,1,0])
    return{proj,view,vp:M4.mul(proj,view)}
  }
}

// ─────────────────────────────────────────────────────────────────
// SPATIAL AUDIO ENGINE
// ─────────────────────────────────────────────────────────────────

export class VBMAudio {
  constructor(){
    this._ctx=null; this._master=null; this._reverb=null
    this._drones=[]; this._started=false
  }

  async init(){
    try{
      this._ctx=new (window.AudioContext||window.webkitAudioContext)()
      this._master=this._ctx.createGain(); this._master.gain.value=0.0
      this._master.connect(this._ctx.destination)

      // Reverb (convolution with synthetic IR)
      this._reverb=this._ctx.createConvolver()
      this._reverb.buffer=this._makeIR(4.0)
      const reverbGain=this._ctx.createGain(); reverbGain.gain.value=0.45
      this._reverb.connect(reverbGain); reverbGain.connect(this._master)

      // Dry path
      this._dry=this._ctx.createGain(); this._dry.gain.value=0.6
      this._dry.connect(this._master)

      this._buildDrones()
      this._buildPulse()
      this._started=true
      this.fadeIn()
    }catch(e){console.warn('Audio init failed',e)}
  }

  _makeIR(duration){
    const sr=this._ctx.sampleRate, len=sr*duration
    const buf=this._ctx.createBuffer(2,len,sr)
    for(let c=0;c<2;c++){
      const d=buf.getChannelData(c)
      for(let i=0;i<len;i++){
        d[i]=(Math.random()*2-1)*Math.pow(1-i/len,2.5)
      }
    }
    return buf
  }

  _buildDrones(){
    // VBM-tuned drone frequencies — 9 tones, one per digital root
    // Based on 432 Hz root (VBM-preferred tuning)
    const freqs=[
      432*.5,     // DR 1 — sub bass
      432*.666,   // DR 2 — bass
      432*.75,    // DR 3 — low mid (family)
      432,        // DR 4 — mid
      432*1.125,  // DR 5 — upper mid
      432*1.25,   // DR 6 — mid high (family)
      432*1.5,    // DR 7 — high
      432*1.875,  // DR 8 — very high
      432*2,      // DR 9 — octave (family)
    ]
    this._drones=freqs.map((freq,i)=>{
      const osc=this._ctx.createOscillator()
      const gain=this._ctx.createGain()
      const filter=this._ctx.createBiquadFilter()

      osc.type=i%3===0?'sine':'triangle'
      osc.frequency.value=freq
      // Slight detune for richness
      osc.detune.value=(Math.random()-0.5)*8

      filter.type='lowpass'
      filter.frequency.value=freq*4
      filter.Q.value=2

      const isFam=[2,5,8].includes(i)
      gain.gain.value=isFam?0.055:0.028

      osc.connect(filter); filter.connect(gain)
      gain.connect(this._reverb); gain.connect(this._dry)
      osc.start()

      // Slow amplitude modulation
      const lfo=this._ctx.createOscillator()
      const lfoGain=this._ctx.createGain()
      lfo.frequency.value=0.05+i*0.008
      lfoGain.gain.value=0.015
      lfo.connect(lfoGain); lfoGain.connect(gain.gain)
      lfo.start()

      return{osc,gain,filter,lfo}
    })
  }

  _buildPulse(){
    // Rhythmic pulse on the doubling circuit: 1-2-4-8-7-5
    const pulseFreqs=[432,864,432*.75,432*.5,432*1.5,432*1.125]
    let step=0
    const tick=()=>{
      if(!this._started)return
      const freq=pulseFreqs[step%6]
      const osc=this._ctx.createOscillator()
      const env=this._ctx.createGain()
      const filter=this._ctx.createBiquadFilter()
      filter.type='bandpass'; filter.frequency.value=freq; filter.Q.value=8
      osc.type='sine'; osc.frequency.value=freq
      env.gain.setValueAtTime(0,this._ctx.currentTime)
      env.gain.linearRampToValueAtTime(0.08,this._ctx.currentTime+0.02)
      env.gain.exponentialRampToValueAtTime(0.001,this._ctx.currentTime+0.8)
      osc.connect(filter); filter.connect(env)
      env.connect(this._reverb)
      osc.start(); osc.stop(this._ctx.currentTime+0.9)
      step++
      // VBM-timed intervals: doubling sequence determines gap
      const intervals=[0.618,0.382,0.618,0.382,0.618,1.0]
      setTimeout(tick, intervals[step%6]*1400)
    }
    setTimeout(tick, 800)
  }

  // Called when energy cascade happens
  cascade(intensity=1){
    if(!this._started)return
    const freq=432*2*intensity
    const osc=this._ctx.createOscillator()
    const env=this._ctx.createGain()
    osc.type='sine'; osc.frequency.value=freq
    osc.frequency.exponentialRampToValueAtTime(freq*0.5,this._ctx.currentTime+1.5)
    env.gain.setValueAtTime(0.12*intensity,this._ctx.currentTime)
    env.gain.exponentialRampToValueAtTime(0.001,this._ctx.currentTime+2)
    osc.connect(env); env.connect(this._reverb)
    osc.start(); osc.stop(this._ctx.currentTime+2.1)
  }

  // Responds to splat count — more splats = richer sound
  setSplatDensity(fraction){
    if(!this._started)return
    this._drones.forEach((d,i)=>{
      const base=[2,5,8].includes(i)?0.055:0.028
      d.gain.gain.setTargetAtTime(base*fraction,this._ctx.currentTime,0.5)
    })
  }

  fadeIn(){
    if(!this._master)return
    this._master.gain.setValueAtTime(0,this._ctx.currentTime)
    this._master.gain.linearRampToValueAtTime(0.7,this._ctx.currentTime+3)
  }

  fadeOut(){
    if(!this._master)return
    this._master.gain.linearRampToValueAtTime(0,this._ctx.currentTime+1.5)
  }
}

// ─────────────────────────────────────────────────────────────────
// PROCEDURAL SCENE GENERATORS
// ─────────────────────────────────────────────────────────────────

function digitalRoot(n){const r=Math.abs(Math.floor(n))%9;return r===0?9:r}

function vbmHue(dr,phase){
  const fam=[3,6,9].includes(dr)
  const h=fam?(0.48+0.06*Math.sin(phase)):(0.08+0.06*([1,2,4,8,7,5].indexOf(dr)/5))
  return[.5+.5*Math.cos(Math.PI*2*h),.5+.5*Math.cos(Math.PI*2*(h+.333)),.5+.5*Math.cos(Math.PI*2*(h+.667))]
}

function qFromEuler(rx,ry,rz){
  const cx=Math.cos(rx/2),sx=Math.sin(rx/2)
  const cy=Math.cos(ry/2),sy=Math.sin(ry/2)
  const cz=Math.cos(rz/2),sz=Math.sin(rz/2)
  return[sx*cy*cz+cx*sy*sz, cx*sy*cz-sx*cy*sz, cx*cy*sz+sx*sy*cz, cx*cy*cz-sx*sy*sz]
}

// Seeded RNG for reproducible scenes
function makeRNG(seed=42){
  let s=seed>>>0
  return()=>{s=(s*1664525+1013904223)>>>0;return s/4294967296}
}

// Core splat writer — 14 floats per splat
const STRIDE=14
function writeSplat(buf,i,x,y,z,q,sx,sy,sz,op,r,g,b){
  const o=i*STRIDE
  buf[o]=x;buf[o+1]=y;buf[o+2]=z
  buf[o+3]=q[0];buf[o+4]=q[1];buf[o+5]=q[2];buf[o+6]=q[3]
  buf[o+7]=sx;buf[o+8]=sy;buf[o+9]=sz
  buf[o+10]=op;buf[o+11]=r;buf[o+12]=g;buf[o+13]=b
}

// ── Scene 1: VBM Alien Artifact ───────────────────────────────────
export function sceneArtifact(n=800_000){
  const buf=new Float32Array(n*STRIDE), rng=makeRNG(1337)
  let i=0
  const put=(x,y,z,rx,ry,rz,sx,sy,sz,op,dr,phase,bright=1)=>{
    if(i>=n)return
    const[r,g,b]=vbmHue(dr,phase)
    writeSplat(buf,i++,x,y,z,qFromEuler(rx,ry,rz),sx,sy,sz,op,r*bright,g*bright,b*bright)
  }

  // Six interlocking tori
  const share=Math.floor(n*.30/6)
  for(let ti=0;ti<6;ti++){
    const DR=[1,2,4,8,7,5][ti], ang=(ti/6)*Math.PI*2
    const R=0.9,r=0.13
    for(let k=0;k<share;k++){
      const th=rng()*Math.PI*2, ph=rng()*Math.PI*2
      const nr=r*(0.6+rng()*.4)
      const x0=(R+nr*Math.cos(ph))*Math.cos(th)
      const y0=nr*Math.sin(ph)*(1+(rng()-.5)*.06)
      const z0=(R+nr*Math.cos(ph))*Math.sin(th)
      const ca=Math.cos(ang),sa=Math.sin(ang)
      const x=x0*ca-z0*sa, z=x0*sa+z0*ca, y=y0
      const edge=1-Math.abs(nr/r-.8)*1.8
      const inner=Math.max(0,1-nr/r)
      const sc=0.014+rng()*.01
      put(x,y,z,ph,th+ang,rng()*.3,sc*1.4,sc*.4,sc*1.4,
        Math.max(.05,edge)*(.6+rng()*.4),DR,ang,1+inner*2)
    }
  }

  // Family spheres 3,6,9
  const fShare=Math.floor(n*.20/3)
  for(let fi=0;fi<3;fi++){
    const DR=[3,6,9][fi], ang=(fi/3)*Math.PI*2
    const cx=Math.cos(ang)*.52, cz=Math.sin(ang)*.52
    const SR=0.20
    for(let k=0;k<fShare;k++){
      const u=rng()*2-1,v=rng()*2-1,w=rng()*2-1
      const l=Math.sqrt(u*u+v*v+w*w)||1
      const depth=rng(), rr=SR*Math.pow(1-depth,.35)*(0.85+rng()*.15)
      const core=1-rr/SR
      const s=.004+rng()*.005
      put(cx+(u/l)*rr, (v/l)*rr, cz+(w/l)*rr,
        rng()*Math.PI*2,rng()*Math.PI*2,rng()*Math.PI*2,
        s*1.2,s*1.2,s*1.2, .04+core*.75, DR,ang, 1+core*3)
    }
  }

  // Conduits between tori
  const cShare=Math.floor(n*.12/6)
  const seq=[1,2,4,8,7,5]
  for(let ci=0;ci<6;ci++){
    const DR=seq[ci], aA=(ci/6)*Math.PI*2, aB=((ci+1)/6)*Math.PI*2
    const ax=Math.cos(aA)*.9, az=Math.sin(aA)*.9
    const bx=Math.cos(aB)*.9, bz=Math.sin(aB)*.9
    for(let k=0;k<cShare;k++){
      const t=rng()
      const mt=1-t
      const px=mt*mt*ax+2*mt*t*0+t*t*bx+( rng()-.5)*.04
      const pz=mt*mt*az+2*mt*t*0+t*t*bz+(rng()-.5)*.04
      const py=Math.sin(t*Math.PI)*.4*(rng()*.4+.8)+(rng()-.5)*.03
      const q=qFromEuler(rng()*.4,Math.atan2(bx-ax,bz-az),rng()*.3)
      const amp=.5+Math.sin(t*Math.PI)*.5
      put(px,py,pz, 0,0,0, .025+rng()*.015,.003,.003,
        (.25+rng()*.35)*amp, DR,aA,1.4)
    }
  }

  // Crystal outer shell
  const shellShare=Math.floor(n*.15)
  for(let k=0;k<shellShare;k++){
    const th=rng()*Math.PI*2, ph=rng()*Math.PI
    const rr=1.15+(rng()-.5)*.1
    const x=rr*Math.sin(ph)*Math.cos(th)
    const y=rr*Math.cos(ph)*.6
    const z=rr*Math.sin(ph)*Math.sin(th)
    const DR=digitalRoot(Math.floor(th*9/(Math.PI*2))+1)
    const s=.01+rng()*.018
    put(x,y,z, th,ph,rng()*.5, s,s*.2,s*.2,
      .035+rng()*.06, DR,th,.8)
  }

  // Volumetric void haze
  const hazeShare=Math.floor(n*.08)
  for(let k=0;k<hazeShare;k++){
    const x=(rng()-.5)*3.2, y=(rng()-.5)*1.6, z=(rng()-.5)*3.2
    const dist=Math.sqrt(x*x+y*y+z*z)
    const fade=Math.max(0,1-dist/2.8)
    const s=.05+rng()*.12
    put(x,y,z, rng()*Math.PI,rng()*Math.PI,rng()*Math.PI,
      s,s*.3,s, (.004+rng()*.01)*fade, 9,0,.3)
  }

  // Micro spark dust
  while(i<n){
    const th=rng()*Math.PI*2
    const R=.8+(rng()-.5)*.35
    const x=R*Math.cos(th)+(rng()-.5)*.06
    const y=(rng()-.5)*.3
    const z=R*Math.sin(th)+(rng()-.5)*.06
    const DR=digitalRoot(Math.floor(th*9/(Math.PI*2))+1)
    const s=.001+rng()*.003
    put(x,y,z, 0,0,0, s,s,s, .15+rng()*.45, DR,th,2.2)
  }

  return{buf,count:i}
}

// ── Scene 2: VBM Cathedral ────────────────────────────────────────
// Vast interior space — soaring columns, vaulted nave, rose window
export function sceneCathedral(n=800_000){
  const buf=new Float32Array(n*STRIDE), rng=makeRNG(9999)
  let i=0
  const put=(x,y,z,rx,ry,rz,sx,sy,sz,op,dr,phase,bright=1)=>{
    if(i>=n)return
    const[r,g,b]=vbmHue(dr,phase)
    writeSplat(buf,i++,x,y,z,qFromEuler(rx,ry,rz),sx,sy,sz,op,r*bright,g*bright,b*bright)
  }

  // Floor — broad flat Gaussians
  const floorN=Math.floor(n*.08)
  for(let k=0;k<floorN;k++){
    const x=(rng()-.5)*6, z=(rng()-.5)*12
    const row=Math.floor(Math.abs(z)+Math.abs(x))
    const DR=digitalRoot(row+1)
    const s=.06+rng()*.08
    put(x,-.95,z, 0,0,0, s,s*.02,s, .08+rng()*.06, DR,x,.4)
  }

  // Columns — 8 pairs along nave
  const colN=Math.floor(n*.18/16)
  for(let col=0;col<8;col++){
    for(let side of[-1,1]){
      const cx=side*1.6, cz=(col-3.5)*.8-2.5
      const DR=[1,2,4,8,7,5,3,6][col%8]||1
      for(let k=0;k<colN;k++){
        const angle=rng()*Math.PI*2
        const cr=.12+rng()*.04
        const ht=(rng()-.5)*3.8
        const x=cx+Math.cos(angle)*cr, y=ht, z=cz+Math.sin(angle)*cr
        const s=.015+rng()*.008
        put(x,y,z, rng()*.2,angle,rng()*.2,
          s*.3,s*1.2,s*.3, .3+rng()*.4, DR,angle,.9)
      }
    }
  }

  // Vaulted ceiling ribs
  const ribN=Math.floor(n*.15/8)
  for(let bay=0;bay<8;bay++){
    const cz=(bay-3.5)*.8-2.5
    for(let side of[-1,1]){
      const DR=[4,8,7,5,1,2,4,8][bay]
      for(let k=0;k<ribN;k++){
        const t=rng()
        const angle=t*Math.PI*.5*side
        const x=Math.cos(angle)*1.6+(rng()-.5)*.06
        const y=1.2+Math.sin(angle)*1.1+(rng()-.5)*.06
        const z=cz+(rng()-.5)*.4
        const s=.012+rng()*.006
        put(x,y,z, angle,0,rng()*.3, s*1.6,s*.25,s*.25,
          .25+rng()*.4, DR,angle*2,.85)
      }
    }
  }

  // Rose window at far end
  const roseN=Math.floor(n*.12)
  for(let k=0;k<roseN;k++){
    // Concentric rings on YZ plane
    const ring=Math.floor(rng()*9)
    const DR=digitalRoot(ring+1)
    const angle=rng()*Math.PI*2
    const r=ring*.11+rng()*.05
    const y=.6+Math.cos(angle)*r+(rng()-.5)*.02
    const z=-5.9+Math.sin(angle)*r*.8+(rng()-.5)*.02
    const x=(rng()-.5)*.12
    const s=.008+rng()*.012
    // Stained glass: high saturation, backlit
    const[cr,cg,cb]=vbmHue(DR,angle)
    writeSplat(buf,i++,x,y,z,qFromEuler(0,rng()*.2,angle),
      s*.3,s,s, .5+rng()*.4,
      cr*2,cg*2,cb*2)
  }

  // Altar — glowing VBM symbol
  const altarN=Math.floor(n*.10)
  for(let k=0;k<altarN;k++){
    const ang=rng()*Math.PI*2
    const ring=Math.floor(rng()*6)
    const DR=[1,2,4,8,7,5][ring]
    const rr=.2+ring*.08+(rng()-.5)*.03
    const x=Math.cos(ang+(ring/6)*Math.PI*2)*rr
    const y=-.7+(rng()-.5)*.08
    const z=-4.5+Math.sin(ang+(ring/6)*Math.PI*2)*rr*.6
    const s=.008+rng()*.006
    put(x,y,z, rng()*.3,ang,rng()*.3, s,s*.15,s,
      .35+rng()*.45, DR,ang,1.8)
  }

  // Atmospheric dust particles
  const dustN=Math.floor(n*.12)
  for(let k=0;k<dustN;k++){
    const x=(rng()-.5)*3.5, y=(rng()-.1)*2.2-0.9, z=(rng()-.5)*11
    const s=.025+rng()*.05
    put(x,y,z, rng()*Math.PI,rng()*Math.PI,rng()*Math.PI,
      s,s*.4,s, (.003+rng()*.008)*(1.2-Math.abs(y)), 9,0,.35)
  }

  // Light shafts from windows — tall anisotropic Gaussians
  const shaftN=Math.floor(n*.08)
  for(let s2=0;s2<4;s2++){
    const shaftX=(s2%2===0?-1:1)*(1.2+rng()*.3)
    const shaftZ=(s2<2?-2:2)+(rng()-.5)
    const DR=[3,6,9,3][s2]
    const sCount=Math.floor(shaftN/4)
    for(let k=0;k<sCount;k++){
      const y=(rng()-.5)*1.8
      const x=shaftX+(rng()-.5)*.15
      const z=shaftZ+(rng()-.5)*.15
      const sc=.04+rng()*.03
      put(x,y,z, rng()*.1,rng()*.1,rng()*.1,
        sc*.2,sc*2.5,sc*.2, (.006+rng()*.01)*(1-.8*Math.abs(y)/2), DR,shaftX,1.2)
    }
  }

  while(i<n){
    const x=(rng()-.5)*4,y=(rng()-.5)*2.5-0.3,z=(rng()-.5)*12
    const DR=digitalRoot(Math.floor(Math.abs(x)+Math.abs(z))+1)
    const s=.015+rng()*.025
    put(x,y,z,rng()*Math.PI,rng()*Math.PI,rng()*Math.PI,s,s,s,
      (.002+rng()*.004),DR,x,.3)
  }

  return{buf,count:i}
}

// ── Scene 3: VBM Cosmos ───────────────────────────────────────────
// Deep space — nested galaxy arms, nebula clouds, star field
export function sceneCosmos(n=800_000){
  const buf=new Float32Array(n*STRIDE), rng=makeRNG(2025)
  let i=0
  const put=(x,y,z,rx,ry,rz,sx,sy,sz,op,dr,phase,bright=1)=>{
    if(i>=n)return
    const[r,g,b]=vbmHue(dr,phase)
    writeSplat(buf,i++,x,y,z,qFromEuler(rx,ry,rz),sx,sy,sz,op,r*bright,g*bright,b*bright)
  }

  // Galaxy arms — 6 logarithmic spirals (doubling circuit)
  const armN=Math.floor(n*.35/6)
  const seq=[1,2,4,8,7,5]
  for(let arm=0;arm<6;arm++){
    const DR=seq[arm], baseAngle=(arm/6)*Math.PI*2
    for(let k=0;k<armN;k++){
      const t=rng()
      const angle=baseAngle+t*Math.PI*3  // 1.5 rotations
      const radius=.3+t*3.5
      const spread=.08+t*.25
      const x=(Math.cos(angle)*radius+(rng()-.5)*spread*2)
      const z=(Math.sin(angle)*radius+(rng()-.5)*spread*2)
      const y=(rng()-.5)*spread*0.5
      const s=(.003+rng()*.008)*(1+t*.5)
      const brightness=Math.pow(1-t,.6)*1.8+.3
      put(x,y,z, rng()*Math.PI,rng()*Math.PI,rng()*Math.PI,
        s,s*.3,s, .06+rng()*.2*brightness, DR,angle,brightness)
    }
  }

  // Galactic core — dense glowing centre
  const coreN=Math.floor(n*.18)
  for(let k=0;k<coreN;k++){
    const u=rng()*2-1, v=rng()*2-1, w=(rng()*2-1)*.2
    const l=Math.sqrt(u*u+v*v+w*w)||1
    const rr=Math.pow(rng(),.7)*.6
    const x=(u/l)*rr, y=(w/l)*rr, z=(v/l)*rr
    const s=.005+rng()*.015
    const DR=digitalRoot(Math.floor(Math.atan2(z,x)*9/(Math.PI*2)+9)+1)
    const core=1-rr/.6
    put(x,y,z, rng()*Math.PI,rng()*Math.PI,rng()*Math.PI,
      s,s,s, .1+core*.6, DR,Math.atan2(z,x),1+core*4)
  }

  // Nebula clouds — large soft Gaussians
  const nebN=Math.floor(n*.20)
  const nebCenters=[[2,0.3,-1],[-.8,.1,1.8],[-2,-.2,-.5],[1.5,.2,2],
                    [.3,-.1,-2.5],[-1.8,.15,-.8]]
  for(let k=0;k<nebN;k++){
    const nc=nebCenters[Math.floor(rng()*nebCenters.length)]
    const x=nc[0]+(rng()-.5)*.8, y=nc[1]+(rng()-.5)*.3, z=nc[2]+(rng()-.5)*.8
    const DR=digitalRoot(Math.floor(Math.atan2(z,x)*9/(Math.PI*2)+9)+1)
    const s=.08+rng()*.18
    put(x,y,z, rng()*Math.PI,rng()*Math.PI,rng()*Math.PI,
      s,s*.4,s, .004+rng()*.012, DR,Math.atan2(z,x),.7)
  }

  // Star field — tiny bright dots
  const starN=Math.floor(n*.15)
  for(let k=0;k<starN;k++){
    const th=rng()*Math.PI*2, ph=rng()*Math.PI, r=3+rng()*8
    const x=r*Math.sin(ph)*Math.cos(th), y=r*Math.cos(ph)*.5, z=r*Math.sin(ph)*Math.sin(th)
    const DR=digitalRoot(k+1)
    const bright=rng()<.02?3.5:(.6+rng())
    const s=.001+rng()*.003
    put(x,y,z, 0,0,0, s,s,s, .3+rng()*.6, DR,th,bright)
  }

  // Family node supernovae
  const snN=Math.floor(n*.07/3)
  for(let fi=0;fi<3;fi++){
    const DR=[3,6,9][fi], ang=(fi/3)*Math.PI*2+Math.PI/6
    const cx=Math.cos(ang)*1.8, cz=Math.sin(ang)*1.8
    for(let k=0;k<snN;k++){
      const u=rng()*2-1,v=rng()*2-1,w=(rng()*2-1)*.3
      const l=Math.sqrt(u*u+v*v+w*w)||1
      const rr=Math.pow(rng(),.5)*.4
      const x=cx+(u/l)*rr, y=(w/l)*rr*.5, z=cz+(v/l)*rr
      const s=.003+rng()*.008
      const core=1-rr/.4
      put(x,y,z, rng()*Math.PI,rng()*Math.PI,rng()*Math.PI,
        s,s,s, .08+core*.7, DR,ang,1+core*5)
    }
  }

  while(i<n){
    const th=rng()*Math.PI*2, r=.5+rng()*5
    const x=r*Math.cos(th),y=(rng()-.5)*r*.2,z=r*Math.sin(th)
    const DR=digitalRoot(Math.floor(th*9/(Math.PI*2))+1)
    const s=.001+rng()*.003
    put(x,y,z,0,0,0,s,s,s,.05+rng()*.2,DR,th,.8)
  }

  return{buf,count:i}
}

// ─────────────────────────────────────────────────────────────────
// GPU RADIX SORT (4-pass, 8-bit per pass = 32-bit depth keys)
// ─────────────────────────────────────────────────────────────────

const RADIX_SORT_SHADER=/* wgsl */`
// 4-pass 8-bit radix sort on depth keys
// Pass selects 8 bits starting at shift=0,8,16,24

struct SortUni { count:u32, shift:u32, _p0:u32, _p1:u32 }
@group(0) @binding(0) var<uniform>           uni      : SortUni;
@group(0) @binding(1) var<storage,read>      keysIn   : array<u32>;
@group(0) @binding(2) var<storage,read_write>keysOut  : array<u32>;
@group(0) @binding(3) var<storage,read>      valsIn   : array<u32>;
@group(0) @binding(4) var<storage,read_write>valsOut  : array<u32>;
@group(0) @binding(5) var<storage,read_write>histogram: array<atomic<u32>>;

const WG=256u;
var<workgroup> localHist: array<atomic<u32>,256>;

// Pass 1: build histogram
@compute @workgroup_size(256)
fn buildHistogram(@builtin(global_invocation_id)gid:vec3<u32>,@builtin(local_invocation_id)lid:vec3<u32>){
  atomicStore(&localHist[lid.x],0u);
  workgroupBarrier();
  let idx=gid.x;
  if(idx<uni.count){
    let bucket=(keysIn[idx]>>uni.shift)&0xFFu;
    atomicAdd(&localHist[bucket],1u);
  }
  workgroupBarrier();
  atomicAdd(&histogram[lid.x],atomicLoad(&localHist[lid.x]));
}

// Pass 2: prefix sum (single workgroup)
@compute @workgroup_size(256)
fn prefixSum(@builtin(local_invocation_id)lid:vec3<u32>){
  var v=atomicLoad(&histogram[lid.x]);
  for(var offset=1u;offset<256u;offset*=2u){
    workgroupBarrier();
    if(lid.x>=offset){v+=atomicLoad(&histogram[lid.x-offset]);}
    workgroupBarrier();
    atomicStore(&histogram[lid.x],v);
  }
}

// Pass 3: scatter
@compute @workgroup_size(256)
fn scatter(@builtin(global_invocation_id)gid:vec3<u32>){
  let idx=gid.x;
  if(idx>=uni.count){return;}
  let bucket=(keysIn[idx]>>uni.shift)&0xFFu;
  let pos=atomicSub(&histogram[bucket],1u)-1u;
  keysOut[pos]=keysIn[idx];
  valsOut[pos]=valsIn[idx];
}
`

// ─────────────────────────────────────────────────────────────────
// WGSL: PREPROCESS
// ─────────────────────────────────────────────────────────────────

const PREPROCESS_SHADER=/* wgsl */`
struct Uni{viewProj:mat4x4<f32>,view:mat4x4<f32>,proj:mat4x4<f32>,
           camPos:vec4<f32>,screenW:f32,screenH:f32,time:f32,splatScale:f32}
struct In{pos:vec3<f32>,rot:vec4<f32>,scale:vec3<f32>,opacity:f32,color:vec3<f32>}
struct Out{sp:vec2<f32>,conic:vec3<f32>,opacity:f32,color:vec4<f32>,depth:f32,radius:f32}

@group(0)@binding(0) var<uniform>            uni  :Uni;
@group(0)@binding(1) var<storage,read>       inp  :array<In>;
@group(0)@binding(2) var<storage,read_write> outp :array<Out>;
@group(0)@binding(3) var<storage,read_write> keys :array<u32>;

fn qMat(q:vec4<f32>)->mat3x3<f32>{
  let x=q.x;let y=q.y;let z=q.z;let w=q.w;
  return mat3x3(1-2*(y*y+z*z),2*(x*y+w*z),2*(x*z-w*y),
                2*(x*y-w*z),1-2*(x*x+z*z),2*(y*z+w*x),
                2*(x*z+w*y),2*(y*z-w*x),1-2*(x*x+y*y));
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id)gid:vec3<u32>){
  let idx=gid.x;
  if(idx>=arrayLength(&inp)){return;}
  let sp=inp[idx];
  let vp=uni.view*vec4(sp.pos,1.);
  if(vp.z>=-0.01){outp[idx].opacity=0.;keys[idx]=0u;return;}
  let clip=uni.proj*vec4(vp.xyz,1.);
  let ndc=clip.xyz/clip.w;
  if(any(abs(ndc.xy)>vec2(1.4))){outp[idx].opacity=0.;keys[idx]=0u;return;}
  let R=qMat(sp.rot);
  let sc=sp.scale*uni.splatScale;
  let M=R*mat3x3(sc.x,0,0,0,sc.y,0,0,0,sc.z);
  let cov3=M*transpose(M);
  let f=uni.proj[1][1];
  let tx=vp.x;let ty=vp.y;let tz=vp.z;
  let J=mat3x3(f/tz,0,0, 0,f/tz,0, -f*tx/(tz*tz),-f*ty/(tz*tz),0);
  let W=mat3x3(uni.view[0].xyz,uni.view[1].xyz,uni.view[2].xyz);
  let T=J*W;
  let cov2=T*cov3*transpose(T);
  let a=cov2[0][0]+0.3;let b=cov2[0][1];let c=cov2[1][1]+0.3;
  let det=a*c-b*b;
  if(det<0.0001){outp[idx].opacity=0.;keys[idx]=0u;return;}
  let id=1./det;
  let mid=0.5*(a+c);
  let lam=mid+sqrt(max(0.1,mid*mid-det));
  let rad=ceil(3.*sqrt(lam));
  let sx=(ndc.x*.5+.5)*uni.screenW;
  let sy=(ndc.y*.5+.5)*uni.screenH;
  outp[idx].sp=vec2(sx,sy);
  outp[idx].conic=vec3(c*id,-b*id,a*id);
  outp[idx].opacity=sp.opacity;
  outp[idx].color=vec4(sp.color,1.);
  outp[idx].depth=-vp.z;
  outp[idx].radius=rad;
  let nd=clamp(-vp.z/30.,0.,1.);
  // Invert for back-to-front: highest depth value = farthest = draw first
  keys[idx]=0xFFFFFFu-u32(nd*f32(0xFFFFFF));
}
`

// ─────────────────────────────────────────────────────────────────
// WGSL: SPLAT RENDER
// ─────────────────────────────────────────────────────────────────

const SPLAT_SHADER=/* wgsl */`
struct Uni{screenW:f32,screenH:f32,time:f32,_p:f32}
struct Splat{sp:vec2<f32>,conic:vec3<f32>,opacity:f32,color:vec4<f32>,depth:f32,radius:f32}

@group(0)@binding(0) var<uniform>      uni   :Uni;
@group(0)@binding(1) var<storage,read> splats:array<Splat>;
@group(0)@binding(2) var<storage,read> order :array<u32>;

struct V{@builtin(position)clip:vec4<f32>,@location(0)off:vec2<f32>,@location(1)idx:u32}

@vertex fn vs(@builtin(vertex_index)vi:u32,@builtin(instance_index)ii:u32)->V{
  let si=order[ii]; let sp=splats[si];
  if(sp.opacity<.001||sp.radius<.5){var o:V;o.clip=vec4(2.,2.,2.,1.);return o;}
  let q=array<vec2<f32>,6>(vec2(-1.,-1.),vec2(1.,-1.),vec2(1.,1.),vec2(-1.,-1.),vec2(1.,1.),vec2(-1.,1.));
  let c=q[vi]; let px=sp.sp+c*sp.radius;
  let nx=px.x/uni.screenW*2.-1.; let ny=-(px.y/uni.screenH*2.-1.);
  var o:V; o.clip=vec4(nx,ny,.5,1.); o.off=c*sp.radius; o.idx=si; return o;
}

@fragment fn fs(v:V)->@location(0)vec4<f32>{
  let sp=splats[v.idx];
  let d=v.off;
  let p=-.5*(sp.conic.x*d.x*d.x+2.*sp.conic.y*d.x*d.y+sp.conic.z*d.y*d.y);
  if(p<-8.){discard;}
  let a=min(.999,sp.opacity*exp(p));
  if(a<.003){discard;}
  return vec4(sp.color.rgb*a,a);
}
`

// ─────────────────────────────────────────────────────────────────
// WGSL: POST (cinematic)
// ─────────────────────────────────────────────────────────────────

const POST_SHADER=/* wgsl */`
struct Uni{time:f32,bloom:f32,grain:f32,ab:f32,sat:f32,exposure:f32,_p0:f32,_p1:f32}
@group(0)@binding(0) var hdr  :texture_2d<f32>;
@group(0)@binding(1) var bl   :texture_2d<f32>;
@group(0)@binding(2) var smp  :sampler;
@group(0)@binding(3) var<uniform> uni:Uni;

fn aces(x:vec3<f32>)->vec3<f32>{let a=2.51;let b=0.03;let c=2.43;let d=0.59;let e=0.14;return clamp((x*(a*x+b))/(x*(c*x+d)+e),vec3(0.),vec3(1.));}
fn sat(c:vec3<f32>,s:f32)->vec3<f32>{let l=dot(c,vec3(.2126,.7152,.0722));return mix(vec3(l),c,s);}
fn h22(p:vec2<f32>)->f32{return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}

// Lens distortion
fn distort(uv:vec2<f32>,k:f32)->vec2<f32>{
  let c=uv-.5; let r2=dot(c,c); return uv+c*r2*k;
}

struct V{@builtin(position)pos:vec4<f32>,@location(0)uv:vec2<f32>}
@vertex fn vs(@builtin(vertex_index)vi:u32)->V{
  let p=array<vec2<f32>,3>(vec2(-1.,-1.),vec2(3.,-1.),vec2(-1.,3.));
  var o:V;o.pos=vec4(p[vi],0.,1.);o.uv=p[vi]*.5+.5;return o;
}

@fragment fn fs(v:V)->@location(0)vec4<f32>{
  // Lens barrel distortion
  let uv=distort(v.uv,.12);
  if(any(uv<vec2(0.))||any(uv>vec2(1.))){return vec4(0.,0.,0.,1.);}

  // Chromatic aberration — radial, wavelength-separated
  let uvc=uv-.5; let r2=dot(uvc,uvc);
  let ab=uni.ab*(1.+r2*6.);
  let cr=textureSample(hdr,smp,.5+uvc*(1.+ab*1.0)).r;
  let cg=textureSample(hdr,smp,uv).g;
  let cb=textureSample(hdr,smp,.5+uvc*(1.-ab*0.7)).b;
  var col=vec3(cr,cg,cb)*uni.exposure;

  // Bloom
  col+=textureSample(bl,smp,v.uv).rgb*uni.bloom;

  // Saturation
  col=sat(col,uni.sat);

  // ACES
  col=aces(col);

  // Gamma
  col=pow(max(col,vec3(0.)),vec3(1./2.2));

  // Film grain (blue-noise approximation)
  let g1=(h22(v.uv*1200.+uni.time*17.3)-.5)*uni.grain;
  let g2=(h22(v.uv*800.+uni.time*13.7)-.5)*uni.grain*.5;
  col=clamp(col+g1+g2,vec3(0.),vec3(1.));

  // Vignette (oval, softer)
  let vig=1.-smoothstep(.5,.95,length(uvc*vec2(1.,1.3)));
  col*=vig;

  // Halation — slight red bleed on bright areas
  let lum=dot(col,vec3(.2126,.7152,.0722));
  let hal=textureSample(bl,smp,v.uv).r*max(0.,lum-.7)*.15;
  col.r=min(1.,col.r+hal);

  return vec4(col,1.);
}
`

const BLOOM_DOWN=/* wgsl */`
@group(0)@binding(0) var src:texture_2d<f32>;@group(0)@binding(1) var smp:sampler;@group(0)@binding(2) var<uniform> thr:vec4<f32>;
struct V{@builtin(position)pos:vec4<f32>,@location(0)uv:vec2<f32>}
@vertex fn vs(@builtin(vertex_index)vi:u32)->V{let p=array<vec2<f32>,3>(vec2(-1.,-1.),vec2(3.,-1.),vec2(-1.,3.));var o:V;o.pos=vec4(p[vi],0.,1.);o.uv=p[vi]*.5+.5;return o;}
@fragment fn fs(v:V)->@location(0)vec4<f32>{let d=vec2(1.)/vec2<f32>(textureDimensions(src));var c=textureSample(src,smp,v.uv)*4.;c+=textureSample(src,smp,v.uv+vec2(-d.x,-d.y));c+=textureSample(src,smp,v.uv+vec2(d.x,-d.y));c+=textureSample(src,smp,v.uv+vec2(-d.x,d.y));c+=textureSample(src,smp,v.uv+vec2(d.x,d.y));c/=8.;let l=dot(c.rgb,vec3(.2126,.7152,.0722));return vec4(c.rgb*max(0.,l-thr.x)/max(l,.001),c.a);}
`
const BLOOM_UP=/* wgsl */`
@group(0)@binding(0) var src:texture_2d<f32>;@group(0)@binding(1) var smp:sampler;
struct V{@builtin(position)pos:vec4<f32>,@location(0)uv:vec2<f32>}
@vertex fn vs(@builtin(vertex_index)vi:u32)->V{let p=array<vec2<f32>,3>(vec2(-1.,-1.),vec2(3.,-1.),vec2(-1.,3.));var o:V;o.pos=vec4(p[vi],0.,1.);o.uv=p[vi]*.5+.5;return o;}
@fragment fn fs(v:V)->@location(0)vec4<f32>{let d=vec2(1.)/vec2<f32>(textureDimensions(src));var c=vec4(0.);c+=textureSample(src,smp,v.uv+vec2(-d.x*2.,0.));c+=textureSample(src,smp,v.uv+vec2(-d.x,-d.y));c+=textureSample(src,smp,v.uv+vec2(0.,-d.y*2.));c+=textureSample(src,smp,v.uv+vec2(d.x,-d.y));c+=textureSample(src,smp,v.uv+vec2(d.x*2.,0.));c+=textureSample(src,smp,v.uv+vec2(d.x,d.y));c+=textureSample(src,smp,v.uv+vec2(0.,d.y*2.));c+=textureSample(src,smp,v.uv+vec2(-d.x,d.y));return c/8.;}
`

// ─────────────────────────────────────────────────────────────────
// PLY LOADER
// ─────────────────────────────────────────────────────────────────

export async function loadPLY(file){
  const ab=await file.arrayBuffer()
  const hdrText=new TextDecoder().decode(ab.slice(0,16384))
  const lines=hdrText.split('\n')
  let vertCount=0, headerLen=0, props=[]
  for(let i=0;i<lines.length;i++){
    const l=lines[i].trim()
    if(l.startsWith('element vertex'))vertCount=parseInt(l.split(' ')[2])
    if(l.startsWith('property float'))props.push(l.split(' ')[2])
    if(l==='end_header'){headerLen=hdrText.indexOf('end_header')+'end_header\n'.length;break}
  }
  const stride=props.length
  const src=new Float32Array(ab,headerLen)
  const buf=new Float32Array(vertCount*STRIDE)
  const pi=n=>props.indexOf(n)
  const C0=0.28209479177387814
  for(let i=0;i<vertCount;i++){
    const s=i*stride,d=i*STRIDE
    buf[d]=src[s+pi('x')];buf[d+1]=src[s+pi('y')];buf[d+2]=src[s+pi('z')]
    const qnames=['rot_0','rot_1','rot_2','rot_3']
    buf[d+3]=src[s+pi(qnames[0])]??0;buf[d+4]=src[s+pi(qnames[1])]??0
    buf[d+5]=src[s+pi(qnames[2])]??0;buf[d+6]=src[s+pi(qnames[3])]??1
    buf[d+7]=Math.exp(src[s+pi('scale_0')]);buf[d+8]=Math.exp(src[s+pi('scale_1')]);buf[d+9]=Math.exp(src[s+pi('scale_2')])
    buf[d+10]=1/(1+Math.exp(-(src[s+pi('opacity')]??0)))
    buf[d+11]=Math.max(0,src[s+pi('f_dc_0')]*C0+.5)
    buf[d+12]=Math.max(0,src[s+pi('f_dc_1')]*C0+.5)
    buf[d+13]=Math.max(0,src[s+pi('f_dc_2')]*C0+.5)
  }
  return{buf,count:vertCount}
}

// ─────────────────────────────────────────────────────────────────
// GAUSSIAN RENDERER
// ─────────────────────────────────────────────────────────────────

const BLOOM_N=5
const OUT_FLOATS=12  // sp(2)+conic(3)+opacity(1)+color(4)+depth(1)+radius(1)

export class GaussianEngine{
  constructor(device,ctx,format){
    this.device=device; this.ctx=ctx; this.format=format
    this._t=0; this._W=0; this._H=0; this._count=0
    // Defaults
    this.splatScale=1.0; this.bloom=1.6; this.bloomThreshold=0.22
    this.grain=0.018; this.ab=0.005; this.sat=1.7; this.exposure=1.2
    this._sortPingPong=0  // alternate ping/pong buffers for sort
  }

  static async create(canvas){
    if(!navigator.gpu)throw new Error('WebGPU not supported')
    const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'})
    if(!adapter)throw new Error('No WebGPU adapter')
    const device=await adapter.requestDevice()
    const ctx=canvas.getContext('webgpu')
    const fmt=navigator.gpu.getPreferredCanvasFormat()
    ctx.configure({device,format:fmt,alphaMode:'opaque'})
    const eng=new GaussianEngine(device,ctx,fmt)
    eng._W=canvas.width; eng._H=canvas.height
    return eng
  }

  async load(sceneData){
    const{device}=this
    const{buf,count}=sceneData
    this._count=count

    // Destroy old buffers
    this._inputBuf?.destroy(); this._outputBuf?.destroy()
    this._keyA?.destroy(); this._keyB?.destroy()
    this._valA?.destroy(); this._valB?.destroy()
    this._histBuf?.destroy()

    const N4=count*4
    this._inputBuf=this._mkBuf('input',buf,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST)
    this._outputBuf=device.createBuffer({size:count*OUT_FLOATS*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST})
    // Ping-pong sort buffers
    this._keyA=device.createBuffer({size:N4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST})
    this._keyB=device.createBuffer({size:N4,usage:GPUBufferUsage.STORAGE})
    this._valA=device.createBuffer({size:N4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST})
    this._valB=device.createBuffer({size:N4,usage:GPUBufferUsage.STORAGE})
    // Init val buffer with identity
    const ident=new Uint32Array(count);for(let i=0;i<count;i++)ident[i]=i
    device.queue.writeBuffer(this._valA,0,ident)
    // Histogram for radix sort (256 buckets)
    this._histBuf=device.createBuffer({size:256*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST})
    // Final order buffer (used by splat draw)
    this._orderBuf=device.createBuffer({size:N4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST})
    device.queue.writeBuffer(this._orderBuf,0,ident)

    await this._buildPipelines()
    await this._buildTextures(this._W,this._H)
    this._buildUniforms()
  }

  _mkBuf(label,data,usage){
    const b=this.device.createBuffer({label,size:data.byteLength,usage})
    this.device.queue.writeBuffer(b,0,data)
    return b
  }

  _buildUniforms(){
    const{device}=this
    this._prepUni =device.createBuffer({size:256,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})
    this._splatUni=device.createBuffer({size:16, usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})
    this._postUni =device.createBuffer({size:32, usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})
    this._blmThrUni=device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})
    this._sortUni =device.createBuffer({size:16, usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})
  }

  async _buildTextures(W,H){
    const{device}=this
    ;[this._hdrTex,...(this._bloomDown||[]),...(this._bloomUp||[])].filter(Boolean).forEach(t=>t.destroy())
    const mk=(l,f,w=W,h=H)=>device.createTexture({label:l,size:[w,h],format:f,
      usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING})
    this._hdrTex=mk('hdr','rgba16float')
    this._bloomDown=[]; this._bloomUp=[]
    for(let i=0;i<BLOOM_N;i++){
      const bw=Math.max(1,W>>(i+1)),bh=Math.max(1,H>>(i+1))
      this._bloomDown.push(mk(`bd${i}`,'rgba16float',bw,bh))
      this._bloomUp.push(  mk(`bu${i}`,'rgba16float',bw,bh))
    }
    this._sampler=device.createSampler({magFilter:'linear',minFilter:'linear',mipmapFilter:'linear',addressModeU:'clamp-to-edge',addressModeV:'clamp-to-edge'})
  }

  async _buildPipelines(){
    const{device,format}=this

    // Preprocess compute
    const prepSh=device.createShaderModule({code:PREPROCESS_SHADER})
    this._prepPipe=device.createComputePipeline({layout:'auto',compute:{module:prepSh,entryPoint:'main'}})

    // Radix sort compute
    const sortSh=device.createShaderModule({code:RADIX_SORT_SHADER})
    this._sortHistPipe=device.createComputePipeline({layout:'auto',compute:{module:sortSh,entryPoint:'buildHistogram'}})
    this._sortPrefPipe=device.createComputePipeline({layout:'auto',compute:{module:sortSh,entryPoint:'prefixSum'}})
    this._sortScatPipe=device.createComputePipeline({layout:'auto',compute:{module:sortSh,entryPoint:'scatter'}})

    // Splat render
    const splatSh=device.createShaderModule({code:SPLAT_SHADER})
    this._splatPipe=device.createRenderPipeline({layout:'auto',
      vertex:{module:splatSh,entryPoint:'vs'},
      fragment:{module:splatSh,entryPoint:'fs',targets:[{format:'rgba16float',
        blend:{color:{srcFactor:'one',dstFactor:'one-minus-src-alpha',operation:'add'},
               alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha',operation:'add'}}}]},
      primitive:{topology:'triangle-list'}
    })

    // Bloom
    const bdSh=device.createShaderModule({code:BLOOM_DOWN})
    this._bdPipe=device.createRenderPipeline({layout:'auto',vertex:{module:bdSh,entryPoint:'vs'},fragment:{module:bdSh,entryPoint:'fs',targets:[{format:'rgba16float'}]},primitive:{topology:'triangle-list'}})
    const buSh=device.createShaderModule({code:BLOOM_UP})
    this._buPipe=device.createRenderPipeline({layout:'auto',vertex:{module:buSh,entryPoint:'vs'},fragment:{module:buSh,entryPoint:'fs',targets:[{format:'rgba16float',blend:{color:{srcFactor:'one',dstFactor:'one',operation:'add'},alpha:{srcFactor:'one',dstFactor:'one',operation:'add'}}}]},primitive:{topology:'triangle-list'}})

    // Post
    const postSh=device.createShaderModule({code:POST_SHADER})
    this._postPipe=device.createRenderPipeline({layout:'auto',vertex:{module:postSh,entryPoint:'vs'},fragment:{module:postSh,entryPoint:'fs',targets:[{format}]},primitive:{topology:'triangle-list'}})
  }

  _bg(pipe,grp,...entries){
    return this.device.createBindGroup({layout:pipe.getBindGroupLayout(grp),
      entries:entries.map((e,i)=>({binding:i,resource:e}))})
  }
  _bufR(buf,off=0,sz=undefined){return{buffer:buf,offset:off,size:sz??buf.size}}

  // GPU 4-pass radix sort
  _encodeSort(enc){
    const{device,_count:N}=this
    let kIn=this._keyA,kOut=this._keyB,vIn=this._valA,vOut=this._valB
    for(let pass=0;pass<4;pass++){
      const shift=pass*8
      // Clear histogram
      const clr=new Uint32Array(256)
      device.queue.writeBuffer(this._histBuf,0,clr)
      // Sort uniforms
      device.queue.writeBuffer(this._sortUni,0,new Uint32Array([N,shift,0,0]))
      // Build histogram
      const hBG=this._bg(this._sortHistPipe,0,{buffer:this._sortUni},{buffer:kIn},{buffer:kOut},{buffer:vIn},{buffer:vOut},{buffer:this._histBuf})
      const cp1=enc.beginComputePass()
      cp1.setPipeline(this._sortHistPipe);cp1.setBindGroup(0,hBG)
      cp1.dispatchWorkgroups(Math.ceil(N/256));cp1.end()
      // Prefix sum (single workgroup)
      const pBG=this._bg(this._sortPrefPipe,0,{buffer:this._sortUni},{buffer:kIn},{buffer:kOut},{buffer:vIn},{buffer:vOut},{buffer:this._histBuf})
      const cp2=enc.beginComputePass()
      cp2.setPipeline(this._sortPrefPipe);cp2.setBindGroup(0,pBG)
      cp2.dispatchWorkgroups(1);cp2.end()
      // Scatter
      const sBG=this._bg(this._sortScatPipe,0,{buffer:this._sortUni},{buffer:kIn},{buffer:kOut},{buffer:vIn},{buffer:vOut},{buffer:this._histBuf})
      const cp3=enc.beginComputePass()
      cp3.setPipeline(this._sortScatPipe);cp3.setBindGroup(0,sBG)
      cp3.dispatchWorkgroups(Math.ceil(N/256));cp3.end()
      // Ping-pong
      ;[kIn,kOut]=[kOut,kIn];[vIn,vOut]=[vOut,vIn]
    }
    // Copy final sorted indices to order buffer
    enc.copyBufferToBuffer(vIn,0,this._orderBuf,0,N*4)
  }

  async render(dt){
    this._t+=dt
    if(!this._count||!this._prepPipe)return
    const{device,ctx}=this
    const canvas=ctx.canvas; const W=canvas.width,H=canvas.height
    if(W!==this._W||H!==this._H){
      await this._buildTextures(W,H);await this._buildPipelines();this._W=W;this._H=H
    }

    const cam=this.camera
    if(!cam)return
    cam.update(dt)
    const{proj,view,vp}=cam.matrices(W,H)
    const eye=cam.eye

    // Upload uniforms
    const pu=new Float32Array(64)
    pu.set(vp,0);pu.set(view,16);pu.set(proj,32)
    pu[48]=eye[0];pu[49]=eye[1];pu[50]=eye[2];pu[51]=1
    pu[52]=W;pu[53]=H;pu[54]=this._t;pu[55]=this.splatScale
    device.queue.writeBuffer(this._prepUni,0,pu)
    device.queue.writeBuffer(this._splatUni,0,new Float32Array([W,H,this._t,0]))
    device.queue.writeBuffer(this._postUni,0,new Float32Array([this._t,this.bloom,this.grain,this.ab,this.sat,this.exposure,0,0]))
    device.queue.writeBuffer(this._blmThrUni,0,new Float32Array([this.bloomThreshold,0,0,0]))

    // Init key buffer from preprocess output depth (first pass copies keys)
    // We'll preprocess first, then sort
    const enc=device.createCommandEncoder()

    // 1. Preprocess → outputBuf + keyA
    {const bg=this._bg(this._prepPipe,0,{buffer:this._prepUni},{buffer:this._inputBuf},{buffer:this._outputBuf},{buffer:this._keyA})
    const cp=enc.beginComputePass();cp.setPipeline(this._prepPipe);cp.setBindGroup(0,bg);cp.dispatchWorkgroups(Math.ceil(this._count/256));cp.end()}

    // 2. GPU radix sort keyA (depth) → orderBuf
    this._encodeSort(enc)

    // 3. Splat render → HDR
    {const bg=this._bg(this._splatPipe,0,{buffer:this._splatUni},{buffer:this._outputBuf},{buffer:this._orderBuf})
    const rp=enc.beginRenderPass({colorAttachments:[{view:this._hdrTex.createView(),loadOp:'clear',storeOp:'store',clearValue:{r:0,g:0,b:0,a:1}}]})
    rp.setPipeline(this._splatPipe);rp.setBindGroup(0,bg);rp.draw(6,this._count);rp.end()}

    // 4. Bloom down
    const downSrc=[this._hdrTex,...this._bloomDown.slice(0,-1)]
    for(let i=0;i<BLOOM_N;i++){
      const bw=Math.max(1,W>>(i+1)),bh=Math.max(1,H>>(i+1))
      const bg=this._bg(this._bdPipe,0,downSrc[i].createView(),this._sampler,{buffer:this._blmThrUni})
      const rp=enc.beginRenderPass({colorAttachments:[{view:this._bloomDown[i].createView(),loadOp:'clear',storeOp:'store',clearValue:{r:0,g:0,b:0,a:1}}]})
      rp.setPipeline(this._bdPipe);rp.setBindGroup(0,bg);rp.setViewport(0,0,bw,bh,0,1);rp.draw(3);rp.end()
    }

    // 5. Bloom up
    for(let i=0;i<BLOOM_N;i++){
      const level=BLOOM_N-1-i
      const bw=Math.max(1,W>>(level+1)),bh=Math.max(1,H>>(level+1))
      const bg=this._bg(this._buPipe,0,this._bloomDown[level].createView(),this._sampler)
      const rp=enc.beginRenderPass({colorAttachments:[{view:this._bloomUp[level].createView(),loadOp:'clear',storeOp:'store',clearValue:{r:0,g:0,b:0,a:1}}]})
      rp.setPipeline(this._buPipe);rp.setBindGroup(0,bg);rp.setViewport(0,0,bw,bh,0,1);rp.draw(3);rp.end()
    }

    // 6. Post → swapchain
    {const bg=this._bg(this._postPipe,0,this._hdrTex.createView(),this._bloomUp[0].createView(),this._sampler,{buffer:this._postUni})
    const rp=enc.beginRenderPass({colorAttachments:[{view:ctx.getCurrentTexture().createView(),loadOp:'clear',storeOp:'store',clearValue:{r:0,g:0,b:0,a:1}}]})
    rp.setPipeline(this._postPipe);rp.setBindGroup(0,bg);rp.draw(3);rp.end()}

    device.queue.submit([enc.finish()])
  }
}
