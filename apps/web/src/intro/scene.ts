/**
 * The opening film: floodlights come on, a ball is chased down the pitch and hits the stumps.
 * Everything is a function of the time in seconds, so any moment can be drawn on its own.
 */
import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BackSide,
  BufferGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  Float32BufferAttribute,
  FogExp2,
  Group,
  HemisphereLight,
  LatheGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Points,
  PointsMaterial,
  RepeatWrapping,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  TorusGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Texture,
} from 'three';

/** When the shots change. */
export const RELEASE = 2.1;
export const HIT = 4.0;
export const RISE = 5.7;

const BALL = 0.045;
const STUMP = 0.71;
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** The same "random" numbers every time, so the film never changes. */
function dice(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

function paint(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext('2d');
  if (c === null) throw new Error('No 2D canvas');
  draw(c);
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function speckle(
  c: CanvasRenderingContext2D,
  n: number,
  colors: string[],
  size: number,
  rnd: () => number,
) {
  const { width: w, height: h } = c.canvas;
  for (let i = 0; i < n; i++) {
    c.fillStyle = colors[Math.floor(rnd() * colors.length)] ?? '#000';
    c.globalAlpha = 0.1 + rnd() * 0.35;
    const s = size * (0.4 + rnd());
    c.fillRect(rnd() * w, rnd() * h, s, s * (0.6 + rnd()));
  }
  c.globalAlpha = 1;
}

const glowTexture = () =>
  paint(128, 128, (c) => {
    const g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.18, 'rgba(255,255,255,0.55)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.12)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, 128, 128);
  });

const leather = () =>
  paint(1024, 512, (c) => {
    const rnd = dice(7);
    c.fillStyle = '#9c1524';
    c.fillRect(0, 0, 1024, 512);
    speckle(c, 5000, ['#7a0d19', '#b81f31', '#5f0a14'], 5, rnd);
    c.fillStyle = '#6d0c18';
    c.fillRect(0, 226, 1024, 60);
    // Six rows of stitches, three on each side of the join.
    c.fillStyle = '#efe4c9';
    for (const y of [231, 242, 253, 260, 271, 282]) {
      for (let x = 0; x < 1024; x += 13) c.fillRect(x + (y % 2 === 0 ? 5 : 0), y - 2, 8, 4);
    }
    c.fillStyle = '#3d060d';
    c.fillRect(0, 255, 1024, 3);
  });

const pitchTexture = () =>
  paint(512, 2048, (c) => {
    const rnd = dice(11);
    c.fillStyle = '#b59a6a';
    c.fillRect(0, 0, 512, 2048);
    speckle(c, 26000, ['#8f7649', '#d2b98a', '#7f8a4c', '#a38757'], 5, rnd);
    c.strokeStyle = 'rgba(70,52,26,0.5)';
    for (let i = 0; i < 90; i++) {
      let x = rnd() * 512;
      let y = rnd() * 2048;
      c.lineWidth = 0.6 + rnd() * 1.4;
      c.beginPath();
      c.moveTo(x, y);
      for (let k = 0; k < 5; k++) {
        x += (rnd() - 0.5) * 34;
        y += (rnd() - 0.3) * 40;
        c.lineTo(x, y);
      }
      c.stroke();
    }
    // Creases at both ends (the plane is 3.05 m by 23 m).
    const m = 2048 / 23;
    c.fillStyle = 'rgba(250,247,236,0.92)';
    for (const [stumps, dir] of [
      [2048 - 1.4 * m, -1],
      [1.48 * m, 1],
    ] as const) {
      c.fillRect(34, stumps - 2, 444, 5);
      c.fillRect(0, stumps + dir * 1.22 * m - 2, 512, 6);
      c.fillRect(30, Math.min(stumps - dir * 0.9 * m, stumps + dir * 1.22 * m), 5, 2.12 * m);
      c.fillRect(477, Math.min(stumps - dir * 0.9 * m, stumps + dir * 1.22 * m), 5, 2.12 * m);
    }
  });

const grass = () =>
  paint(512, 512, (c) => {
    c.fillStyle = '#2b5a2b';
    c.fillRect(0, 0, 512, 512);
    c.fillStyle = '#356a32';
    c.fillRect(0, 0, 512, 256);
    speckle(c, 16000, ['#1d441e', '#4c8440', '#26552a'], 4, dice(3));
  });

/** A burst thrown up at one moment; positions follow from the time since then. */
function burst(count: number, color: string, size: number, speed: Vector3, map: Texture) {
  const rnd = dice(count + 1);
  const v = Array.from(
    { length: count },
    () =>
      new Vector3(
        (rnd() - 0.5) * speed.x,
        (0.15 + rnd() * 0.85) * speed.y,
        (rnd() - 0.72) * speed.z,
      ),
  );
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    'position',
    new Float32BufferAttribute(new Float32Array(count * 3).fill(-50), 3),
  );
  const material = new PointsMaterial({ color, size, map, transparent: true, depthWrite: false });
  const points = new Points(geometry, material);
  points.frustumCulled = false;
  return {
    points,
    update(at: Vector3, t: number, life: number) {
      points.visible = t > 0 && t < life;
      if (!points.visible) return;
      const p = geometry.getAttribute('position');
      const drag = (1 - Math.exp(-2.5 * t)) / 2.5;
      v.forEach((d, i) => {
        p.setXYZ(
          i,
          at.x + d.x * drag,
          Math.max(0.01, at.y + d.y * drag - 1.6 * t * t),
          at.z + d.z * drag,
        );
      });
      p.needsUpdate = true;
      material.opacity = 0.75 * (1 - t / life);
    },
  };
}

export interface Film {
  render: (seconds: number) => void;
  resize: () => void;
  dispose: () => void;
}

export function createFilm(canvas: HTMLCanvasElement): Film {
  const small = Math.min(window.innerWidth, window.innerHeight) < 700;
  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, small ? 1.6 : 1.5));
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;

  const scene = new Scene();
  const night = new Color('#050d12');
  scene.background = night;
  scene.fog = new FogExp2(night, 0.0042);
  const camera = new PerspectiveCamera(42, 1, 0.02, 400);
  const glow = glowTexture();

  // The ground.
  const turf = grass();
  turf.wrapS = turf.wrapT = RepeatWrapping;
  turf.repeat.set(1, 1);
  const field = new Mesh(
    new CircleGeometry(75, 64),
    new MeshStandardMaterial({ map: turf, roughness: 1 }),
  );
  // Mowing bands across the ground, about 5 m each.
  const uv = field.geometry.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 15, uv.getY(i) * 15);
  field.rotation.x = -Math.PI / 2;
  field.position.y = -0.012;
  field.receiveShadow = true;
  const pitch = new Mesh(
    new PlaneGeometry(3.05, 23),
    new MeshStandardMaterial({ map: pitchTexture(), roughness: 0.95 }),
  );
  pitch.rotation.x = -Math.PI / 2;
  pitch.position.z = 10.1;
  pitch.receiveShadow = true;
  scene.add(field, pitch);

  // The stands, a lit ribbon round the boundary, and the crowd.
  const stands = new Mesh(
    new LatheGeometry(
      [
        [76, 0],
        [76, 2.2],
        [92, 11],
        [93, 14],
        [112, 29],
        [113, 34],
        [98, 37],
      ].map(([r = 0, y = 0]) => new Vector2(r, y)),
      96,
    ),
    new MeshStandardMaterial({ color: '#16242a', roughness: 1, side: BackSide }),
  );
  const ribbon = new Mesh(
    new TorusGeometry(75.6, 0.42, 4, 160),
    new MeshBasicMaterial({ color: '#f9ac2b', fog: false }),
  );
  ribbon.rotation.x = Math.PI / 2;
  ribbon.position.y = 1.2;
  scene.add(stands, ribbon);

  const people = small ? 7000 : 13000;
  const rnd = dice(23);
  const shirts = ['#f9ac2b', '#3f8fd6', '#f6eedb', '#d5273b', '#2fae72', '#f07f2e', '#8b98a5'].map(
    (c) => new Color(c),
  );
  const seat: number[] = [];
  const shirt: number[] = [];
  const mood: number[] = [];
  for (let i = 0; i < people; i++) {
    const a = rnd() * Math.PI * 2;
    const upper = rnd() > 0.42;
    const k = Math.floor(rnd() * 16) / 16;
    const r = upper ? mix(93.5, 111, k) : mix(77, 91, k);
    const y = upper ? mix(14.6, 28.6, k) : mix(3, 10.9, k);
    seat.push(Math.cos(a) * r, y + 0.5, Math.sin(a) * r);
    const s = shirts[Math.floor(rnd() * shirts.length)] ?? new Color();
    shirt.push(s.r, s.g, s.b);
    mood.push(rnd());
  }
  const crowdGeometry = new BufferGeometry();
  crowdGeometry.setAttribute('position', new Float32BufferAttribute(seat, 3));
  crowdGeometry.setAttribute('shirt', new Float32BufferAttribute(shirt, 3));
  crowdGeometry.setAttribute('mood', new Float32BufferAttribute(mood, 1));
  const crowd = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      time: { value: 0 },
      light: { value: 0 },
      cheer: { value: 0 },
      blur: { value: 0 },
      scale: { value: 1 },
    },
    vertexShader: `
      attribute vec3 shirt; attribute float mood;
      uniform float time, light, cheer, blur, scale; varying vec3 tint;
      void main() {
        vec3 p = position;
        p.y += cheer * abs(sin(time * (7.0 + mood * 5.0) + mood * 40.0)) * 0.9;
        float phone = step(0.93, mood) * (0.35 + 0.65 * step(0.4, sin(time * (2.0 + mood * 6.0) + mood * 90.0)));
        tint = shirt * light * (0.16 + 0.34 * fract(mood * 13.0)) + vec3(0.85, 0.93, 1.0) * phone * (1.1 - 0.6 * light + cheer);
        vec4 v = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = max(1.5, scale * (0.8 + phone * 0.4) * (1.0 + blur * (2.0 + 1.2 * phone)) / -v.z);
        gl_Position = projectionMatrix * v;
        // Only for the depth: a disc wider than its seat must not be cut by the wall beside it.
        vec4 near = projectionMatrix * (v + vec4(0.0, 0.0, 14.0 * blur, 0.0));
        gl_Position.z = near.z / near.w * gl_Position.w;
      }`,
    fragmentShader: `
      uniform float blur; varying vec3 tint;
      void main() {
        // Out of focus, each person becomes a soft disc of light, as through a long lens.
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float a = (1.0 - smoothstep(0.75, 1.0, d)) * mix(1.0, 0.24 + 0.1 * d, blur);
        if (a < 0.01) discard;
        gl_FragColor = vec4(tint, a);
        #include <colorspace_fragment>
      }`,
  });
  scene.add(new Points(crowdGeometry, crowd));

  // Four floodlight towers, each with its lamps, glow and real light.
  const lampDots: number[] = [];
  for (let x = -3; x <= 3; x++) for (let y = -2; y <= 2; y++) lampDots.push(x * 1.5, y * 1.5, 0);
  const lampGeometry = new BufferGeometry();
  lampGeometry.setAttribute('position', new Float32BufferAttribute(lampDots, 3));
  const mast = new CylinderGeometry(0.5, 1.1, 48, 8);
  const steel = new MeshStandardMaterial({ color: '#1b272c', roughness: 0.8 });
  const towers = [2.03, 1.11, 3.75, 5.67].map((angle, i) => {
    const at = new Vector3(Math.cos(angle) * 118, 54, -Math.sin(angle) * 118);
    const pole = new Mesh(mast, steel);
    pole.position.set(at.x, 24, at.z);
    const lamps = new Points(
      lampGeometry,
      new PointsMaterial({
        color: '#fff6df',
        map: glow,
        size: 4.2,
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        fog: false,
      }),
    );
    lamps.position.copy(at);
    lamps.lookAt(0, 0, 8);
    const halo = new Sprite(
      new SpriteMaterial({
        map: glow,
        color: '#cfe4ff',
        transparent: true,
        blending: AdditiveBlending,
        depthTest: false, // light spills over the stands in front of it
        depthWrite: false,
        fog: false,
      }),
    );
    halo.position.copy(at).multiplyScalar(0.98);
    halo.scale.setScalar(i < 2 ? 95 : 74);
    const beam = new DirectionalLight(i % 2 === 0 ? '#fff1d6' : '#dbe9ff', 0);
    beam.position.copy(at);
    scene.add(pole, lamps, halo, beam, beam.target);
    return { lamps, halo, beam, on: 0.45 + i * 0.33 };
  });
  const key = towers[0]?.beam;
  if (key !== undefined) {
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0004;
    Object.assign(key.shadow.camera, {
      left: -2,
      right: 2,
      top: 2,
      bottom: -2,
      near: 40,
      far: 180,
    });
  }
  const sky = new HemisphereLight('#9db8d6', '#2c4a2a', 0.05);
  scene.add(sky);

  // The ball, seam upright.
  const sphere = new SphereGeometry(BALL, 48, 32);
  sphere.rotateZ(Math.PI / 2);
  const ball = new Mesh(
    sphere,
    new MeshPhysicalMaterial({
      map: leather(),
      roughness: 0.42,
      clearcoat: 0.55,
      clearcoatRoughness: 0.3,
    }),
  );
  ball.castShadow = true;
  scene.add(ball);

  // Three stumps and two bails that light up when they are hit.
  const wood = new MeshStandardMaterial({
    color: '#e6cf9c',
    roughness: 0.5,
  });
  const led = new MeshStandardMaterial({
    color: '#f1dfb4',
    roughness: 0.4,
    emissive: '#ff2436',
    emissiveIntensity: 0,
  });
  const stumpGeometry = new CylinderGeometry(0.019, 0.019, STUMP, 20);
  const stumps = [-0.095, 0, 0.095].map((x) => {
    const g = new Group();
    const body = new Mesh(stumpGeometry, wood);
    body.position.y = STUMP / 2;
    const cap = new Mesh(new CylinderGeometry(0.0195, 0.0195, 0.05, 20), led);
    cap.position.y = STUMP - 0.025;
    body.castShadow = cap.castShadow = true;
    g.add(body, cap);
    g.position.x = x;
    scene.add(g);
    return g;
  });
  const bailGeometry = new CylinderGeometry(0.0095, 0.0095, 0.109, 12);
  bailGeometry.rotateZ(Math.PI / 2);
  const bails = [-0.0475, 0.0475].map((x) => {
    const b = new Mesh(bailGeometry, led);
    b.position.set(x, STUMP + 0.009, 0);
    b.castShadow = true;
    scene.add(b);
    return b;
  });
  const glows = [0.34, 0.34, 0.26, 0.26, 0.26].map((size) => {
    const g = new Sprite(
      new SpriteMaterial({
        map: glow,
        color: '#ff1c2e',
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
      }),
    );
    g.scale.setScalar(size);
    scene.add(g);
    return g;
  });
  const flash = new PointLight('#ff3040', 0, 6, 1.6);
  flash.position.set(0, 0.85, 0.15);
  scene.add(flash);

  const dust = burst(small ? 70 : 130, '#d9c08d', 0.028, new Vector3(2.2, 1.7, 3.2), glow);
  const chips = burst(small ? 60 : 110, '#ffd48a', 0.03, new Vector3(3.4, 2.6, 4.6), glow);
  scene.add(dust.points, chips.points);

  /** Where the ball is: released at 18.4 m, pitches at 6 m, then hits the top of middle. */
  const BOUNCE = 0.67;
  const flight = (p: number, out: Vector3) => {
    if (p < BOUNCE) {
      const k = p / BOUNCE;
      return out.set(
        mix(-0.34, 0.11, k),
        mix(2.05, BALL, k * k * 0.72 + k * 0.28),
        mix(18.4, 6, k),
      );
    }
    const k = (p - BOUNCE) / (1 - BOUNCE);
    return out.set(
      mix(0.11, 0.012, k),
      BALL + (0.6 - BALL) * (1 - (1 - k) * (1 - k)),
      mix(6, 0.06, k),
    );
  };
  /** Slow in the hand, then it goes. */
  const progress = (t: number) => {
    const k = clamp((t - RELEASE) / (HIT - RELEASE));
    return 0.32 * k + 0.68 * k * k * k;
  };
  const bounceAt = (() => {
    let t = RELEASE;
    while (progress(t) < BOUNCE) t += 0.004;
    return t;
  })();
  const pitchedAt = new Vector3(0.11, 0.02, 6);
  const hitAt = new Vector3(0.012, 0.6, 0);

  const eye = new Vector3();
  const look = new Vector3();
  const here = new Vector3();
  const ahead = new Vector3();
  let portrait = false;

  const resize = () => {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    portrait = w < h;
    (crowd.uniforms.scale as { value: number }).value = h * renderer.getPixelRatio();
  };
  resize();

  const render = (t: number) => {
    // Lamps: a flicker, then full.
    let lit = 0;
    for (const { lamps, halo, beam, on } of towers) {
      const k =
        t < on ? 0 : t < on + 0.07 ? 0.75 : t < on + 0.13 ? 0.15 : smooth(on + 0.1, on + 0.5, t);
      lit += k / 4;
      lamps.material.opacity = k;
      lamps.visible = halo.visible = k > 0;
      halo.material.opacity = k * 0.62;
      beam.intensity = k * (beam === key ? 2.5 : 0.95);
    }
    sky.intensity = 0.05 + lit * 0.7;
    ribbon.material.color.set('#f9ac2b').multiplyScalar(0.12 + lit * 0.88);

    // Slow motion once the stumps are hit.
    const since = t - HIT;
    const slow = since <= 0 ? 0 : 0.05 * Math.min(since, 0.25) + 0.24 * Math.max(0, since - 0.12);
    const cheer = smooth(HIT + 0.4, HIT + 1.4, t);
    Object.assign(crowd.uniforms.time as object, { value: t });
    Object.assign(crowd.uniforms.light as object, { value: lit });
    Object.assign(crowd.uniforms.cheer as object, { value: cheer });
    const blur = t < RELEASE ? 0 : 1 - smooth(RISE - 0.2, RISE + 1.2, t);
    Object.assign(crowd.uniforms.blur as object, { value: blur });

    const p = progress(t);
    flight(p, here);
    if (since > 0) here.add(ahead.set(0.35 * slow, 0.5 * slow - 2 * slow * slow, -5.5 * slow));
    ball.position.copy(here);
    ball.rotation.x = -(t < HIT ? 5 * (t - RELEASE) + p * 26 : 40 + slow * 30);
    ball.rotation.y = 0.16;
    ball.visible = t > RELEASE - 0.1;

    const [off, middle, leg] = stumps;
    if (off !== undefined && middle !== undefined && leg !== undefined) {
      middle.position.set(0.05 * slow, Math.max(0, 1.5 * slow - 3.2 * slow * slow), -3.4 * slow);
      middle.rotation.set(-7.5 * slow, 0, -1.6 * slow);
      off.rotation.set(-Math.min(0.75, 2.6 * slow), 0, Math.min(0.5, 1.9 * slow));
      leg.rotation.set(-Math.min(0.42, 1.5 * slow), 0, -Math.min(0.28, 1.1 * slow));
    }
    bails.forEach((b, i) => {
      const side = i === 0 ? -1 : 1;
      b.position.set(
        side * (0.0475 + 1.1 * slow),
        STUMP + 0.009 + 2.7 * slow - 4.6 * slow * slow,
        (i === 0 ? -1.7 : -0.75) * slow,
      );
      b.rotation.set(slow * 17 * side, slow * 9, slow * 23);
    });
    const blink = since <= 0 ? 0 : 0.55 + 0.45 * Math.sign(Math.sin(since * 26));
    led.color.set(since <= 0 ? '#f1dfb4' : '#3a0207');
    led.emissiveIntensity = since <= 0 ? 0 : 1.2 + 1.5 * blink;
    flash.intensity = since <= 0 ? 0 : 0.5 * blink + 2.2 * Math.exp(-since * 6);
    [...bails, ...stumps].forEach((part, i) => {
      const g = glows[i];
      if (g === undefined) return;
      g.visible = since > 0;
      g.position
        .set(0, i < 2 ? 0 : STUMP - 0.025, 0)
        .applyEuler(part.rotation)
        .add(part.position);
      g.material.opacity = 0.35 + 0.45 * blink;
    });

    dust.update(pitchedAt, (t - bounceAt) * 0.8, 0.9);
    chips.update(hitAt, slow * 2.4, 1.1);

    // Three shots and a rise.
    if (t < RELEASE) {
      const k = smooth(-0.6, RELEASE + 0.7, t);
      eye.set(mix(-13, -3.5, k), mix(8.5, 4.2, k), mix(52, 38, k));
      look.set(0, mix(27, 17, k), -60);
      camera.fov = portrait ? 74 : 48;
      camera.up.set(0, 1, 0);
    } else if (t < HIT) {
      // Just behind the ball, turning round its side as it speeds up.
      const k = smooth(RELEASE, HIT, t);
      const back = mix(0.36, 0.62, k) * (portrait ? 1.35 : 1);
      eye.set(
        here.x + mix(0.17, -0.2, k),
        Math.max(0.07, here.y + mix(0.05, 0.13, k)),
        here.z + back,
      );
      flight(Math.min(1, p + 0.06), ahead);
      look.set(mix(here.x, 0, 0.35), mix(here.y, ahead.y, 0.4), here.z - 1.1);
      const shake = 0.012 * Math.exp(-Math.max(0, t - bounceAt) * 9) * (t > bounceAt ? 1 : 0);
      eye.y += Math.sin(t * 95) * shake;
      camera.fov = mix(44, 60, k * k);
      camera.up.set(mix(0.1, -0.05, k), 1, 0);
    } else {
      // Low beside the wicket, then up into the lights.
      const k = smooth(HIT - 0.1, RISE + 0.6, t);
      const up = smooth(RISE - 0.45, RISE + 1.9, t);
      const far = portrait ? 1.75 : 1.15;
      const a = mix(0.62, 0.2, k);
      const jolt = 0.02 * Math.exp(-since * 8);
      eye.set(
        Math.sin(a) * far + Math.sin(t * 120) * jolt,
        mix(0.24, 0.42, k) + up * 5 + Math.cos(t * 101) * jolt,
        Math.cos(a) * far + up * 3,
      );
      look.set(0, mix(0.5, 0.62, k) + up * 26, up * -40);
      camera.fov = mix(44, portrait ? 74 : 54, up);
      camera.up.set(mix(-0.09, 0, k), 1, 0);
    }
    camera.near = t < RELEASE ? 0.5 : 0.02;
    camera.position.copy(eye);
    camera.lookAt(look);
    camera.updateProjectionMatrix();

    // Shadows only around the action, where they are sharp.
    if (key !== undefined) {
      const z = t < HIT ? here.z : 0;
      key.target.position.set(0, 0, z);
      key.position.set(-62, 54, -44 + z);
    }
    renderer.render(scene, camera);
  };

  return {
    render,
    resize,
    dispose: () => {
      scene.traverse((o) => {
        if (!(o instanceof Mesh || o instanceof Points)) return;
        (o.geometry as BufferGeometry).dispose();
        const m = o.material as MeshStandardMaterial;
        (m.map as Texture | null | undefined)?.dispose();
        m.dispose();
      });
      renderer.dispose();
    },
  };
}
